import type { PrismaClient } from '@/generated/prisma/client'
import { money } from '@/lib/money'
import { lockedThrough } from '@/lib/period-locks/guard'
import { DomainError, invalid, missing, stale } from './errors'
import { checkScope, checkVersion, day, fingerprint, lockRows, reviewScope, version, type Tx } from './scope'
import { linked, loadRows } from './records'
import { assignmentUndecided, prepareReview } from './review-grouping'
import { withReceipt, type Change, type Receipt } from './receipts'
import type { CategoryInput, CategoryCommit } from './review-schemas'

export async function previewCategoryGroup(db: Tx, userId: string, reviewId: string, input: CategoryInput) {
  const ids = new Set(input.transactionIds)
  if (!ids.size || ids.size > 500 || ids.size !== input.transactionIds.length) throw invalid('Choose 1–500 distinct entries.')
  const category = await db.category.findFirst({ where: { id: input.targetCategoryId, userId },
    select: { id: true, name: true, updatedAt: true } })
  if (!category) throw missing()
  const { scope, rows, queue, businessType } = await prepareReview(db, userId, reviewId)
  if (queue.truncated) throw new DomainError(queue.warning!)
  const selected = rows.filter(r => ids.has(r.id))
  if (selected.length !== ids.size) {
    const owned = (await loadRows(db, userId, undefined, [...ids])).rows
    if (owned.length !== ids.size) throw missing()
    throw stale()
  }
  const item = [...queue.groups, ...queue.exceptions].find(i => i.rows.some(r => r.id === input.transactionIds[0]))
  if (!item || (item.itemType !== 'CATEGORY_GROUP' && item.itemType !== 'OUTLIER_TX') ||
    item.rows.filter(r => ids.has(r.id)).length !== ids.size) throw new DomainError('Choose entries in a single current category group.')
  const chosen = item.rows.filter(r => ids.has(r.id))
  const allocations = await db.allocationSet.findMany({ where: { userId, transactionId: { in: [...ids] }, isActive: true },
    select: { transactionId: true } })
  const protectedIds = new Set(allocations.map(a => a.transactionId))
  const blockedRows = chosen.flatMap(r => {
    const reason = r.locked ? 'Locked period' : r.split ? 'Split transaction' : r.linked ? 'Linked transaction'
      : r.personalLines ? 'Personal entry' : protectedIds.has(r.id) ? 'Active tax allocation' : null
    return reason ? [{ id: r.id, reason }] : []
  })
  const eligible = chosen.filter(r => !blockedRows.some(b => b.id === r.id))
  const eligibleIds = new Set(eligible.map(r => r.id))
  const undecidedAssignmentCount = selected.filter(r => eligibleIds.has(r.id) && assignmentUndecided(r, businessType)).length
  const preview = { itemKey: item.itemKey, targetCategoryId: category.id, targetCategoryName: category.name,
    eligibleCount: eligible.length, excludedCount: item.rows.length - ids.size, currency: item.currency, blockedRows,
    undecidedAssignmentCount,
    totalAmount: eligible.reduce((sum, r) => sum.plus(r.amount), money(0)).toFixed(2),
    expectedVersions: Object.fromEntries(chosen.map(r => [r.id, r.version])) }
  return { ...preview, previewVersion: fingerprint([scope, businessType, category, item.version, preview]),
    rows: selected.map(r => ({ id: r.id, categoryId: r.categoryId, category: r.category })) }
}

export function commitCategoryGroup(db: PrismaClient, userId: string, reviewId: string, input: CategoryCommit) {
  return withReceipt(db, userId, input.idempotencyKey, { reviewId, input }, async tx => {
    const ids = input.transactionIds
    await lockRows(tx, userId, ids)
    const p = await previewCategoryGroup(tx, userId, reviewId, input)
    if (p.blockedRows.length) throw new DomainError(p.blockedRows[0].reason)
    if (input.previewVersion !== p.previewVersion || ids.some(id => {
      const expected = input.expectedVersions[id], live = p.expectedVersions[id]
      return !expected || expected.updatedAt !== live.updatedAt || expected.splitRevision !== live.splitRevision
    })) throw stale()
    const saved = await tx.transaction.updateManyAndReturn({
      where: { account: { userId }, id: { in: ids }, categoryId: null, splits: { none: {} } },
      data: { categoryId: p.targetCategoryId, category: p.targetCategoryName },
      select: { id: true, updatedAt: true, splitRevision: true },
    })
    if (saved.length !== ids.length) throw stale()
    await tx.reviewItemState.updateMany({ where: { reviewId, itemKey: p.itemKey }, data: {
      disposition: 'RESOLVED', factsVersion: null, note: null,
    } })
    return { actionType: 'CATEGORY_BATCH_APPLY', reviewId, targetIds: ids,
      summary: `${ids.length} entries · ${p.currency} ${p.totalAmount} → ${p.targetCategoryName}`,
      before: { rows: p.rows, versions: p.expectedVersions },
      after: { targetCategoryId: p.targetCategoryId, targetCategoryName: p.targetCategoryName, count: ids.length,
        currency: p.currency, totalAmount: p.totalAmount, excludedCount: p.excludedCount,
        undecidedAssignmentCount: p.undecidedAssignmentCount,
        versions: Object.fromEntries(saved.map(r => [r.id, version(r)])) } }
  })
}

export async function reverseCategoryBatch(tx: Tx, userId: string, receipt: Receipt, write: boolean): Promise<Change> {
  const { targetIds: ids, reviewId } = receipt
  if (!reviewId) throw missing()
  if (write) await lockRows(tx, userId, ids)
  const { scope } = await reviewScope(tx, userId, reviewId)
  const { rows } = await loadRows(tx, userId, undefined, ids)
  if (rows.length !== ids.length) throw stale()
  const through = await lockedThrough(tx, userId)
  const prior = receipt.beforeState as { rows: { id: string; category: string | null }[] }
  const saved = receipt.afterState as { targetCategoryId: string; targetCategoryName: string; versions: CategoryCommit['expectedVersions'] }
  if (await tx.allocationSet.count({ where: { userId, transactionId: { in: ids }, isActive: true } })) {
    throw new DomainError('Review the active tax allocation first.')
  }
  for (const row of rows) {
    checkScope(row, scope)
    checkVersion(row, saved.versions[row.id])
    if (through && day(row.date) <= through) throw new DomainError('The period is locked.', 409, 'PERIOD_LOCKED')
    if (row.splits.length || linked(row) || row.categoryId !== saved.targetCategoryId || row.categoryRef?.name !== saved.targetCategoryName) throw stale()
  }
  if (write) {
    // Most legacy strings are null; preserve even a whitespace-only original.
    const byLabel = new Map<string | null, string[]>()
    for (const row of prior.rows) byLabel.set(row.category, [...(byLabel.get(row.category) ?? []), row.id])
    for (const [category, originalIds] of byLabel) {
      const restored = await tx.transaction.updateMany({ where: { account: { userId }, id: { in: originalIds }, categoryId: saved.targetCategoryId },
        data: { category, categoryId: null } })
      if (restored.count !== originalIds.length) throw stale()
    }
  }
  return { reviewId, targetIds: ids, actionType: 'CATEGORY_BATCH_REVERSE',
    summary: `Remove ${saved.targetCategoryName} from ${ids.length} entries.`, before: saved, after: prior }
}
