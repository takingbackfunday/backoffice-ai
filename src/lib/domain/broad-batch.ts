import type { PrismaClient } from '@/generated/prisma/client'
import { assignmentSelect, getUserBusinessType, type BusinessType } from '@/lib/business-type'
import { assignmentName, builtIns, canAssignProject, isBuiltIn, type AssignmentProject } from '@/lib/assignments'
import { lockedThrough } from '@/lib/period-locks/guard'
import { money } from '@/lib/money'
import { DomainError, invalid, missing, stale } from './errors'
import { checkScope, checkVersion, day, fingerprint, lockRows, reviewScope, version, type Tx } from './scope'
import { linked, loadRows, type BankRecord } from './records'
import { prepareReview } from './review-grouping'
import { withReceipt, type Change, type Receipt } from './receipts'
import { broadBatchEnabled, reviewRulesEnabled } from './review-pilot'
import { hasWinningRule, isSpecificKeyword, keywordMatches } from './review-rules'
import type { AssignmentBatchCommit, AssignmentBatchInput } from './review-schemas'

function side(project: AssignmentProject | null, personal: boolean) {
  return { projectId: project?.id ?? null, name: project ? assignmentName(project) : personal ? 'No project' : 'Unassigned',
    role: project?.accountingRole ?? null }
}

function effect(project: AssignmentProject | null, businessType: BusinessType) {
  if (!project) return businessType === 'personal' ? 'Leave without a project.' : 'Leave undecided.'
  return isBuiltIn(project.accountingRole) ? builtIns[project.accountingRole].detail : 'Include in this activity.'
}

/** Explicit destinations the owner may choose for a batch: active assignable
 * projects for the saved business type plus the explicit no-project choice.
 * The legacy UNATTRIBUTED project is never offered. */
export async function assignmentBatchChoices(db: Tx, userId: string, reviewId: string) {
  await reviewScope(db, userId, reviewId)
  const businessType = await getUserBusinessType(userId, db)
  if (!businessType) throw new DomainError('Choose how you use Backoffice before starting review.')
  const projects = await db.project.findMany({ where: { userId, isActive: true }, select: assignmentSelect, orderBy: { name: 'asc' } })
  const choices = [...projects.filter(p => canAssignProject(businessType, p)), null].map(project => ({
    ...side(project, businessType === 'personal'), effect: effect(project, businessType),
  }))
  return { reviewId, businessType, choices }
}

export async function resolveTarget(db: Tx, userId: string, businessType: BusinessType, projectId: string | null) {
  if (projectId === null) return { project: null, ...side(null, businessType === 'personal') }
  const project = await db.project.findFirst({ where: { id: projectId, userId, isActive: true }, select: assignmentSelect })
  if (!project) throw missing()
  if (!canAssignProject(businessType, project)) throw invalid('Choose an active destination for this business type.')
  return { project, ...side(project, businessType === 'personal') }
}

export async function batchCloseImpact(db: Tx, userId: string, rows: BankRecord[]) {
  const closes = await db.taxClose.findMany({ where: { userId, status: 'DRAFT' }, select: { id: true, taxYear: true, accountIds: true } })
  const entries: { closeId: string; taxYear: number }[] = []
  for (const close of closes) {
    const from = new Date(Date.UTC(close.taxYear, 0, 1))
    const to = new Date(Date.UTC(close.taxYear + 1, 0, 1))
    if (rows.some(r => close.accountIds.includes(r.accountId) && r.date >= from && r.date < to)) {
      entries.push({ closeId: close.id, taxYear: close.taxYear })
    }
  }
  return entries.sort((a, b) => a.closeId.localeCompare(b.closeId))
}

async function computeAssignmentPreview(db: Tx, userId: string, reviewId: string, input: AssignmentBatchInput) {
  const ids = new Set(input.transactionIds)
  if (!ids.size || ids.size > 500 || ids.size !== input.transactionIds.length) throw invalid('Choose 1–500 distinct entries.')
  const { scope, rows, queue, businessType } = await prepareReview(db, userId, reviewId)
  if (queue.truncated) throw new DomainError(queue.warning!)
  if (!broadBatchEnabled()) {
    const itemKeyByRow = new Map(queue.undecided.flatMap(item => item.rows.map(row => [row.id, item.itemKey] as const)))
    const owners = new Set([...ids].map(id => itemKeyByRow.get(id)))
    if (owners.size !== 1 || owners.has(undefined)) throw missing()
  }
  const target = await resolveTarget(db, userId, businessType, input.projectId)
  const selected = rows.filter(r => ids.has(r.id))
  if (selected.length !== ids.size) {
    const owned = (await loadRows(db, userId, undefined, [...ids])).rows
    if (owned.length !== ids.size) throw missing()
    throw stale()
  }
  const through = await lockedThrough(db, userId)
  const allocations = await db.allocationSet.findMany({ where: { userId, transactionId: { in: [...ids] }, isActive: true },
    select: { transactionId: true } })
  const protectedIds = new Set(allocations.map(a => a.transactionId))
  const protectedCloses = await db.taxClose.findMany({ where: { userId, status: { not: 'DRAFT' } },
    select: { taxYear: true, accountIds: true } })
  const blockedRows = selected.flatMap(r => {
    const reason = r.splits.length ? 'Use the split editor for this transaction.'
      : linked(r) ? 'This transaction is linked to a payment, deposit or bill.'
      : through && day(r.date) <= through ? 'The period is locked.'
      : protectedIds.has(r.id) ? 'Review the active tax allocation before changing this assignment.'
      : protectedCloses.some(c => c.accountIds.includes(r.accountId) && c.taxYear === r.date.getUTCFullYear())
        ? 'Review the closed period before changing this assignment.'
      : r.projectId === target.projectId ? 'Already assigned to this destination.'
      : null
    return reason ? [{ id: r.id, reason, description: r.description }] : []
  })
  const eligible = selected.filter(r => !blockedRows.some(b => b.id === r.id))
  const byCurrency = new Map<string, { currency: string; count: number; total: ReturnType<typeof money> }>()
  for (const r of eligible) {
    const current = byCurrency.get(r.account.currency) ?? { currency: r.account.currency, count: 0, total: money(0) }
    current.count += 1
    current.total = current.total.plus(r.amount)
    byCurrency.set(r.account.currency, current)
  }
  const currencyTotals = [...byCurrency.values()].map(c => ({ currency: c.currency, count: c.count, totalAmount: c.total.toFixed(2) }))
  const preview = { reviewId, targetProjectId: target.projectId, targetName: target.name, targetRole: target.role,
    businessType, totalSelected: selected.length, eligibleCount: eligible.length, blockedRows, currencyTotals,
    pendingSuggestionCount: selected.filter(r => r.invoicePaymentSuggestions.length > 0).length,
    impact: await batchCloseImpact(db, userId, eligible),
    expectedVersions: Object.fromEntries(selected.map(r => [r.id, version(r)])) }
  const result = { ...preview, previewVersion: fingerprint([scope, businessType, target, preview]),
    rows: selected.map(r => ({ id: r.id, projectId: r.projectId,
      assignment: r.project ? assignmentName(r.project) : businessType === 'personal' ? 'No project' : 'Unassigned' })) }
  // Queue/selected/target ride along for the commit path's rule-offer check.
  return { preview: result, queue, selected, target, businessType }
}

export async function previewAssignmentBatch(db: Tx, userId: string, reviewId: string, input: AssignmentBatchInput) {
  return (await computeAssignmentPreview(db, userId, reviewId, input)).preview
}

/** Opt-in saved-rule offer for a grouped assignment: stored only for a
 * STANDARD PROPERTY/CLIENT destination when every selected row shares one
 * owned category and the keyword matches them all, the selection and any
 * excluded rows sit inside one genuine grouped (>= 2 rows) undecided item,
 * and no active rule already wins on any selected row. Reuses the commit's
 * preview scan (queue + selected rows). Never fails: any ineligibility just
 * stores no offer while the manual assignment proceeds. */
async function assignmentRuleOffer(tx: Tx, userId: string, input: AssignmentBatchCommit,
  ctx: {
    targetProjectId: string | null; targetRole: string | null; targetType: string | null
    selected: BankRecord[]; queue: Awaited<ReturnType<typeof prepareReview>>['queue']
  }) {
  try {
    if (!input.offerRule || !reviewRulesEnabled()) return null
    if (!ctx.targetProjectId || ctx.targetRole !== 'STANDARD') return null
    if (ctx.targetType !== 'PROPERTY' && ctx.targetType !== 'CLIENT') return null
    const keyword = input.offerRule.keyword.trim()
    if (!isSpecificKeyword(keyword)) return null
    const excludedIds = input.offerRule.excludedIds ?? []
    if (excludedIds.some(id => input.transactionIds.includes(id))) return null
    const described = ctx.selected
    if (described.length !== input.transactionIds.length) return null
    if (!described.every(r => keywordMatches(r, keyword))) return null
    const categoryIds = new Set(described.map(r => r.categoryId))
    if (categoryIds.size !== 1) return null
    const categoryId = [...categoryIds][0]
    if (!categoryId) return null
    const category = await tx.category.findFirst({ where: { id: categoryId, userId }, select: { id: true, name: true } })
    if (!category) return null
    const group = ctx.queue.undecided.find(item =>
      item.rowCount > 1 && item.rows.some(row => row.id === input.transactionIds[0]))
    if (!group) return null
    const members = new Set(group.rows.map(row => row.id))
    if (![...input.transactionIds, ...excludedIds].every(id => members.has(id))) return null
    if (await hasWinningRule(tx, userId, described)) return null
    // The browser may omit exclusions. Freeze the entire group minus the
    // selection before the assignment moves those entries out of the queue.
    const selectedIds = new Set(input.transactionIds)
    return { category, ruleOffer: { keyword, status: 'pending', excludedIds: [...members].filter(id => !selectedIds.has(id)) } }
  } catch { return null }
}

export function commitAssignmentBatch(db: PrismaClient, userId: string, reviewId: string, input: AssignmentBatchCommit) {
  return withReceipt(db, userId, input.idempotencyKey, { reviewId, input }, async tx => {
    const ids = input.transactionIds
    await lockRows(tx, userId, ids)
    const { preview: p, queue, selected, target } = await computeAssignmentPreview(tx, userId, reviewId, input)
    if (p.blockedRows.length) throw new DomainError(p.blockedRows[0].reason)
    if (p.eligibleCount === 0) throw stale()
    if (input.previewVersion !== p.previewVersion || ids.some(id => {
      const expected = input.expectedVersions[id], live = p.expectedVersions[id]
      return !expected || expected.updatedAt !== live.updatedAt || expected.splitRevision !== live.splitRevision
    })) throw stale()
    const offer = await assignmentRuleOffer(tx, userId, input, {
      targetProjectId: p.targetProjectId, targetRole: p.targetRole,
      targetType: target.project?.type ?? null, selected, queue,
    })
    const saved = await tx.transaction.updateManyAndReturn({
      where: { account: { userId }, id: { in: ids }, splits: { none: {} } },
      data: { projectId: p.targetProjectId },
      select: { id: true, updatedAt: true, splitRevision: true },
    })
    if (saved.length !== ids.length) throw stale()
    const totals = p.currencyTotals.map(c => `${c.currency} ${c.totalAmount}`).join(' · ')
    return { actionType: 'ASSIGNMENT_BATCH_APPLY', reviewId, targetIds: ids,
      summary: `${ids.length} ${ids.length === 1 ? 'entry' : 'entries'}${totals ? ` · ${totals}` : ''} → ${p.targetName}`,
      before: { rows: p.rows, versions: p.expectedVersions },
      after: { targetProjectId: p.targetProjectId, targetName: p.targetName, targetProjectName: p.targetName,
        targetRole: p.targetRole, count: ids.length,
        ...(offer ? { targetCategoryId: offer.category.id, targetCategoryName: offer.category.name, ruleOffer: offer.ruleOffer } : {}),
        currencyTotals: p.currencyTotals, versions: Object.fromEntries(saved.map(r => [r.id, version(r)])) } }
  })
}

/** The exact prior destination must still be available. A legacy UNATTRIBUTED
 * project is restorable only through the original receipt that recorded it. */
export async function assertPriorProjectsRestorable(
  tx: Tx, userId: string, businessType: BusinessType | null, priorProjectIds: (string | null | undefined)[],
) {
  const priorIds = [...new Set(priorProjectIds.filter((id): id is string => !!id))]
  if (!priorIds.length) return
  const projects = await tx.project.findMany({ where: { id: { in: priorIds }, userId, isActive: true }, select: assignmentSelect })
  const byId = new Map(projects.map(p => [p.id, p]))
  for (const id of priorIds) {
    const project = byId.get(id)
    if (!project || (project.accountingRole !== 'UNATTRIBUTED' && !canAssignProject(businessType, project))) {
      throw new DomainError('The former destination is no longer available. Choose a new assignment instead.')
    }
  }
}

export async function reverseAssignmentBatch(tx: Tx, userId: string, receipt: Receipt, write: boolean): Promise<Change> {
  const { targetIds: ids, reviewId } = receipt
  if (!reviewId) throw missing()
  if (write) await lockRows(tx, userId, ids)
  const { scope } = await reviewScope(tx, userId, reviewId)
  const businessType = await getUserBusinessType(userId, tx)
  if (!businessType) throw new DomainError('Choose how you use Backoffice before starting review.')
  const { rows } = await loadRows(tx, userId, undefined, ids)
  if (rows.length !== ids.length) throw stale()
  const through = await lockedThrough(tx, userId)
  const prior = receipt.beforeState as { rows: { id: string; projectId: string | null; assignment: string }[] }
  const saved = receipt.afterState as { targetProjectId: string | null; targetName: string;
    versions: Record<string, { updatedAt: string; splitRevision: number }> }
  if (await tx.allocationSet.count({ where: { userId, transactionId: { in: ids }, isActive: true } })) {
    throw new DomainError('Review the active tax allocation first.')
  }
  const protectedCloses = await tx.taxClose.findMany({ where: { userId, status: { not: 'DRAFT' } },
    select: { taxYear: true, accountIds: true } })
  for (const row of rows) {
    checkScope(row, scope)
    checkVersion(row, saved.versions[row.id])
    if (through && day(row.date) <= through) throw new DomainError('The period is locked.', 409, 'PERIOD_LOCKED')
    if (protectedCloses.some(c => c.accountIds.includes(row.accountId) && c.taxYear === row.date.getUTCFullYear())) {
      throw new DomainError('Review the closed period before changing this assignment.')
    }
    if (row.splits.length || linked(row) || row.projectId !== saved.targetProjectId) throw stale()
  }
  await assertPriorProjectsRestorable(tx, userId, businessType, prior.rows.map(r => r.projectId))
  if (write) {
    const byProject = new Map<string | null, string[]>()
    for (const row of prior.rows) byProject.set(row.projectId, [...(byProject.get(row.projectId) ?? []), row.id])
    for (const [projectId, originalIds] of byProject) {
      const restored = await tx.transaction.updateMany({
        where: { account: { userId }, id: { in: originalIds }, projectId: saved.targetProjectId },
        data: { projectId },
      })
      if (restored.count !== originalIds.length) throw stale()
    }
  }
  return { reviewId, targetIds: ids, actionType: 'ASSIGNMENT_BATCH_REVERSE',
    summary: `Restore the prior assignment for ${ids.length} ${ids.length === 1 ? 'entry' : 'entries'}.`, before: saved, after: prior }
}
