import type { PrismaClient } from '@/generated/prisma/client'
import { money } from '@/lib/money'
import { lockedThrough } from '@/lib/period-locks/guard'
import { evaluateRules } from '@/lib/rules/engine'
import { loadUserRules } from '@/lib/rules/user-rules'
import type { TransactionFact } from '@/lib/rules/categorization'
import { DomainError, invalid, missing, stale } from './errors'
import { checkScope, checkVersion, day, fingerprint, lockRows, reviewScope, version, type Tx } from './scope'
import { linked, loadRows } from './records'
import { assignmentUndecided, prepareReview } from './review-grouping'
import { withReceipt, type Change, type Receipt } from './receipts'
import type { CategoryInput, CategoryCommit } from './review-schemas'
import { hasWinningRule, importFact, isSpecificKeyword } from './review-rules'
import { isBusiness } from '@/lib/assignments'
import { getUserBusinessType } from '@/lib/business-type'
import { assertPriorProjectsRestorable, batchCloseImpact, resolveTarget } from './broad-batch'
import { reviewRulesEnabled } from './review-pilot'

/** Read-only existing-rule dry-run (C5b): evaluate active CategorizationRules
 * against the selected rows. Never writes, never creates rules, never infers
 * a category or assignment — informational only. */
async function ruleDryRun(db: Tx, userId: string, selected: { id: string; description: string; notes?: string | null;
  amount: import('decimal.js').Decimal; date: Date; account: { name: string; currency: string } }[]) {
  const rules = await loadUserRules(userId, db)
  let matchedCount = 0
  const samples: { id: string; ruleId: string | null; ruleName: string | null; categoryName: string | null; projectId: string | null }[] = []
  const SAMPLE_LIMIT = 20
  for (const row of selected) {
    // Import-equivalent facts (shared builder): stored notes, no payee name.
    const fact: TransactionFact = importFact(row)
    const match = evaluateRules(fact, rules, 'first')[0] ?? null
    if (match) {
      matchedCount += 1
      if (samples.length < SAMPLE_LIMIT) {
        samples.push({ id: row.id, ruleId: match.ruleId, ruleName: rules.find(r => r.id === match.ruleId)?.name ?? null,
          categoryName: match.categoryName, projectId: match.workspaceId })
      }
    }
  }
  // A legacy rule may point at another owner's project: only owned project
  // ids are reported, anything else is masked to null.
  const candidateIds = [...new Set(samples.map(s => s.projectId).filter((id): id is string => !!id))]
  const ownedIds = new Set(candidateIds.length
    ? (await db.project.findMany({ where: { id: { in: candidateIds }, userId }, select: { id: true } })).map(p => p.id)
    : [])
  const masked = samples.map(s => ({ ...s, projectId: s.projectId && ownedIds.has(s.projectId) ? s.projectId : null }))
  return { activeRuleCount: rules.length, evaluatedCount: selected.length, matchedCount,
    unmatchedCount: selected.length - matchedCount, samples: masked }
}

export async function previewCategoryGroup(db: Tx, userId: string, reviewId: string, input: CategoryInput) {
  const ids = new Set(input.transactionIds)
  if (!ids.size || ids.size > 500 || ids.size !== input.transactionIds.length) throw invalid('Choose 1–500 distinct entries.')
  const category = await db.category.findFirst({ where: { id: input.targetCategoryId, userId },
    select: { id: true, name: true, updatedAt: true } })
  if (!category) throw missing()
  const { scope, rows, queue, businessType } = await prepareReview(db, userId, reviewId)
  if (queue.truncated) throw new DomainError(queue.warning!)
  // Optional atomic assignment (business types only). Omitted leaves every
  // existing assignment alone; an explicit project must be an active,
  // assignable destination — never the legacy UNATTRIBUTED project.
  const hasProject = input.projectId !== undefined
  let target: Awaited<ReturnType<typeof resolveTarget>> | null = null
  if (hasProject) {
    if (!isBusiness(businessType)) throw invalid('Only property and freelance accounts can assign a project with a category.')
    target = await resolveTarget(db, userId, businessType, input.projectId!)
  }
  const selected = rows.filter(r => ids.has(r.id))
  if (selected.length !== ids.size) {
    const owned = (await loadRows(db, userId, undefined, [...ids])).rows
    if (owned.length !== ids.size) throw missing()
    throw stale()
  }
  // C5b cross-group: any mix of CATEGORY_GROUP / OUTLIER_TX items, one target
  // category, one currency. Rent-credit / overlap exceptions stay out.
  const allowed = [...queue.groups, ...queue.exceptions].filter(i => i.itemType === 'CATEGORY_GROUP' || i.itemType === 'OUTLIER_TX')
  const byRow = new Map<string, { item: (typeof allowed)[number]; display: (typeof allowed)[number]['rows'][number] }>()
  for (const item of allowed) {
    for (const display of item.rows) byRow.set(display.id, { item, display })
  }
  const chosenPairs = input.transactionIds.map(id => byRow.get(id))
  if (chosenPairs.some(p => !p)) throw new DomainError('Choose entries from category groups.')
  const chosen = (chosenPairs as { item: (typeof allowed)[number]; display: (typeof allowed)[number]['rows'][number] }[]).map(p => p.display)
  const touched = [...new Map(chosenPairs.map(p => [(p as { item: (typeof allowed)[number] }).item.itemKey, (p as { item: (typeof allowed)[number] }).item]))
    .values()].sort((a, b) => a.itemKey.localeCompare(b.itemKey))
  const itemKeys = touched.map(i => i.itemKey)
  const currencies = new Set(chosen.map(r => r.currency))
  if (currencies.size !== 1) throw invalid('Choose entries in a single currency.')
  const itemCurrency = [...currencies][0]
  const allocations = await db.allocationSet.findMany({ where: { userId, transactionId: { in: [...ids] }, isActive: true },
    select: { transactionId: true } })
  const protectedIds = new Set(allocations.map(a => a.transactionId))
  // Changing an assignment additionally respects closed tax years, exactly as
  // previewAssignmentBatch does; a category-only change is unaffected.
  const protectedCloses = hasProject ? await db.taxClose.findMany({ where: { userId, status: { not: 'DRAFT' } },
    select: { taxYear: true, accountIds: true } }) : []
  const recordById = new Map(selected.map(r => [r.id, r]))
  const blockedRows = chosen.flatMap(r => {
    const record = recordById.get(r.id)
    const reason = r.locked ? 'Locked period' : r.split ? 'Split transaction' : r.linked ? 'Linked transaction'
      : r.personalLines ? 'Personal entry' : protectedIds.has(r.id) ? 'Active tax allocation'
      : hasProject && record && protectedCloses.some(c => c.accountIds.includes(record.accountId) && c.taxYear === record.date.getUTCFullYear())
        ? 'Review the closed period before changing this assignment.' : null
    return reason ? [{ id: r.id, reason }] : []
  })
  const eligible = chosen.filter(r => !blockedRows.some(b => b.id === r.id))
  const eligibleIds = new Set(eligible.map(r => r.id))
  const eligibleRecords = selected.filter(r => eligibleIds.has(r.id))
  const undecidedAssignmentCount = hasProject ? 0
    : selected.filter(r => eligibleIds.has(r.id) && assignmentUndecided(r, businessType)).length
  const excludedCount = touched.reduce((sum, i) => sum + i.rows.length, 0) - ids.size
  const excludedIds = touched.flatMap(i => i.rows.map(r => r.id)).filter(rowId => !ids.has(rowId))
  const itemVersions = Object.fromEntries(touched.map(i => [i.itemKey, i.version]))
  const preview = { itemKey: itemKeys[0], itemKeys, targetCategoryId: category.id, targetCategoryName: category.name,
    eligibleCount: eligible.length, excludedCount, excludedIds, currency: itemCurrency, blockedRows,
    undecidedAssignmentCount,
    totalAmount: eligible.reduce((sum, r) => sum.plus(r.amount), money(0)).toFixed(2),
    expectedVersions: Object.fromEntries(chosen.map(r => [r.id, r.version])) }
  const dryRun = input.dryRun ? await ruleDryRun(db, userId, selected) : null
  const projectFields = hasProject && target ? {
    targetProjectId: target.projectId, targetProjectName: target.name,
    reassignCount: eligibleRecords.filter(r => r.projectId != null && r.projectId !== target.projectId
      && r.project?.accountingRole !== 'UNATTRIBUTED').length,
    impact: await batchCloseImpact(db, userId, eligibleRecords),
    pendingSuggestionCount: selected.filter(r => r.invoicePaymentSuggestions.length > 0).length,
  } : {}
  return { ...preview, ...projectFields,
    previewVersion: fingerprint(hasProject && target
      ? [scope, businessType, category, itemVersions, preview, { projectId: target.projectId, role: target.role, name: target.name }, projectFields]
      : [scope, businessType, category, itemVersions, preview]),
    ...(input.dryRun ? { ruleDryRun: dryRun } : {}),
    rows: selected.map(r => ({ id: r.id, categoryId: r.categoryId, category: r.category, projectId: r.projectId })) }
}

/** Transaction-level core of `commitCategoryGroup` (M4 review act): the
 * former `withReceipt` callback body verbatim (lockRows -> preview recheck
 * -> version checks -> update -> item-state resolve), returning `Change`,
 * so a caller-owned transaction can compose confirmation consumption +
 * categorize + receipt atomically. `commitCategoryGroup` keeps its
 * signature and wraps this in `withReceipt`, including the existing
 * opt-in `offerRule` handling for web callers (MCP never passes it). */
export async function commitCategoryGroupTx(tx: Tx, userId: string, reviewId: string, input: CategoryCommit): Promise<Change> {
  const ids = input.transactionIds
  await lockRows(tx, userId, ids)
  const p = await previewCategoryGroup(tx, userId, reviewId, input)
  if (p.blockedRows.length) throw new DomainError(p.blockedRows[0].reason)
  if (input.previewVersion !== p.previewVersion || ids.some(id => {
    const expected = input.expectedVersions[id], live = p.expectedVersions[id]
    return !expected || expected.updatedAt !== live.updatedAt || expected.splitRevision !== live.splitRevision
  })) throw stale()
  // The offer is decided before any writes and can never fail the commit:
  // a flag-off, invalid or non-matching keyword, unverifiable client
  // exclusions, or an already-winning rule (as for assignment batches)
  // simply stores no offer while the manual category change proceeds.
  // Excluded ids are derived server-side from the touched items minus the
  // selection (p.excludedIds): any ids the client supplied must be a
  // subset of that derived set, and the full derived set is stored.
  let ruleOffer: { keyword: string; status: 'pending'; excludedIds: string[] } | null = null
  if (input.offerRule && reviewRulesEnabled()) {
    try {
      const keyword = input.offerRule.keyword.trim()
      const clientExcluded = input.offerRule.excludedIds ?? []
      const serverExcluded = p.excludedIds
      const validExcluded = clientExcluded.every(rowId => serverExcluded.includes(rowId) && !ids.includes(rowId))
      if (validExcluded && isSpecificKeyword(keyword)) {
        const described = (await loadRows(tx, userId, undefined, ids)).rows
        const lowered = keyword.toLowerCase()
        if (described.length === ids.length
          && described.every(r => r.description.toLowerCase().includes(lowered))
          && !(await hasWinningRule(tx, userId, described))) {
          ruleOffer = { keyword, status: 'pending', excludedIds: [...serverExcluded] }
        }
      }
    } catch { ruleOffer = null }
  }
  const targetProjectId = 'targetProjectId' in p ? p.targetProjectId : null
  const saved = await tx.transaction.updateManyAndReturn({
    where: { account: { userId }, id: { in: ids }, categoryId: null, splits: { none: {} } },
    // Category and project land in the same atomic update.
    data: { categoryId: p.targetCategoryId, category: p.targetCategoryName,
      ...(targetProjectId ? { projectId: targetProjectId } : {}) },
    select: { id: true, updatedAt: true, splitRevision: true },
  })
  if (saved.length !== ids.length) throw stale()
  await tx.reviewItemState.updateMany({ where: { reviewId, itemKey: { in: p.itemKeys } }, data: {
    disposition: 'RESOLVED', factsVersion: null, note: null,
  } })
  const targetProjectName = 'targetProjectName' in p ? p.targetProjectName : null
  return { actionType: 'CATEGORY_BATCH_APPLY', reviewId, targetIds: ids,
    summary: `${ids.length} entries · ${p.currency} ${p.totalAmount} → ${p.targetCategoryName}`
      + (targetProjectId && targetProjectName ? ` · ${targetProjectName}` : ''),
    before: { rows: p.rows, versions: p.expectedVersions },
    after: { targetCategoryId: p.targetCategoryId, targetCategoryName: p.targetCategoryName, count: ids.length,
      currency: p.currency, totalAmount: p.totalAmount, excludedCount: p.excludedCount, itemKeys: p.itemKeys,
      undecidedAssignmentCount: p.undecidedAssignmentCount,
      ...(targetProjectId ? { targetProjectId, targetProjectName } : {}),
      ...(ruleOffer ? { ruleOffer } : {}),
      versions: Object.fromEntries(saved.map(r => [r.id, version(r)])) } }
}

export function commitCategoryGroup(db: PrismaClient, userId: string, reviewId: string, input: CategoryCommit) {
  return withReceipt(db, userId, input.idempotencyKey, { reviewId, input }, tx => commitCategoryGroupTx(tx, userId, reviewId, input))
}

export async function reverseCategoryBatch(tx: Tx, userId: string, receipt: Receipt, write: boolean): Promise<Change> {
  const { targetIds: ids, reviewId } = receipt
  if (!reviewId) throw missing()
  if (write) await lockRows(tx, userId, ids)
  const { scope } = await reviewScope(tx, userId, reviewId)
  const { rows } = await loadRows(tx, userId, undefined, ids)
  if (rows.length !== ids.length) throw stale()
  const through = await lockedThrough(tx, userId)
  const prior = receipt.beforeState as { rows: { id: string; category: string | null; projectId?: string | null }[] }
  const saved = receipt.afterState as { targetCategoryId: string; targetCategoryName: string;
    targetProjectId?: string | null; versions: CategoryCommit['expectedVersions'] }
  // Receipts written before atomic assignment carry no target project and
  // reverse exactly as before, never touching projectId.
  const targetProjectId = typeof saved.targetProjectId === 'string' ? saved.targetProjectId : null
  if (await tx.allocationSet.count({ where: { userId, transactionId: { in: ids }, isActive: true } })) {
    throw new DomainError('Review the active tax allocation first.')
  }
  const protectedCloses = targetProjectId ? await tx.taxClose.findMany({ where: { userId, status: { not: 'DRAFT' } },
    select: { taxYear: true, accountIds: true } }) : []
  for (const row of rows) {
    checkScope(row, scope)
    checkVersion(row, saved.versions[row.id])
    if (through && day(row.date) <= through) throw new DomainError('The period is locked.', 409, 'PERIOD_LOCKED')
    if (targetProjectId && protectedCloses.some(c => c.accountIds.includes(row.accountId) && c.taxYear === row.date.getUTCFullYear())) {
      throw new DomainError('Review the closed period before changing this assignment.')
    }
    // A pure category display rename (same category id, new name) still
    // reverses: the id must match, and ownership is verified by loadRows.
    // Scope, version, period-lock, tax-close and project guards above stand.
    if (row.splits.length || linked(row) || row.categoryId !== saved.targetCategoryId || row.categoryRef?.id !== saved.targetCategoryId) throw stale()
    if (targetProjectId && row.projectId !== targetProjectId) throw stale()
  }
  if (targetProjectId) {
    const businessType = await getUserBusinessType(userId, tx)
    await assertPriorProjectsRestorable(tx, userId, businessType, prior.rows.map(r => r.projectId ?? null))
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
    if (targetProjectId) {
      const byProject = new Map<string | null, string[]>()
      for (const row of prior.rows) byProject.set(row.projectId ?? null, [...(byProject.get(row.projectId ?? null) ?? []), row.id])
      for (const [projectId, originalIds] of byProject) {
        const restored = await tx.transaction.updateMany({
          where: { account: { userId }, id: { in: originalIds }, projectId: targetProjectId },
          data: { projectId },
        })
        if (restored.count !== originalIds.length) throw stale()
      }
    }
  }
  return { reviewId, targetIds: ids, actionType: 'CATEGORY_BATCH_REVERSE',
    summary: targetProjectId
      ? `Remove ${saved.targetCategoryName} from ${ids.length} entries and restore the previous assignments.`
      : `Remove ${saved.targetCategoryName} from ${ids.length} entries.`,
    before: saved, after: prior }
}
