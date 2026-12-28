import type { PrismaClient } from '@/generated/prisma/client'
import { lockOwnedAccounts } from '@/lib/accounts'
import { assignmentSelect, getUserBusinessType } from '@/lib/business-type'
import { assignmentName, canAssignProject, isBusiness } from '@/lib/assignments'
import { summarize } from './currency-summary'
import { DomainError, invalid, missing, stale } from './errors'
import { coverageEvidence } from './coverage-tier'
import { getObservedCoverage } from './observed-coverage'
import { generatedPeriodLabel } from './period-label'
import { serializable } from './receipts'
import { prepareReview } from './review-grouping'
import { broadBatchEnabled, freelancerEnabled, reviewPilotEnabled, reviewRulesEnabled, spendingFxEnabled, statementIntervalCoverageEnabled } from './review-pilot'
import { decisionLabel, reviewDecisionCounts, type ReviewDisposition } from './review-queue'
import { pendingRuleOffers } from './review-rules'
import { IsoDateSchema, type ItemInput, type ReviewPatch, type ScopeInput } from './review-schemas'
import { day, fingerprint, ownedAccounts, range, reviewScope, withoutAccountNames, type Tx } from './scope'
import type { ScopedStatementChecks } from '@/lib/source-statements/check'
import { sourceStatementCheckEnabled } from '@/lib/source-statements/flags'
import { readScopedStatementChecks } from '@/lib/source-statements/read-checks'

const reviewSelect = { id: true, periodStart: true, periodEnd: true, periodLabel: true, status: true,
  accountIds: true, completedAt: true, updatedAt: true } as const

type LabelAccount = { id: string; name: string; currency: string; type: string; institution: string; archived: boolean }

const formatAccountType = (type: string) =>
  type ? `${type.charAt(0)}${type.slice(1).toLowerCase().replaceAll('_', ' ')}` : ''

export function reviewAccountLabels(accounts: readonly LabelAccount[]) {
  const nameCounts = new Map<string, number>()
  for (const a of accounts) nameCounts.set(a.name, (nameCounts.get(a.name) ?? 0) + 1)
  const labels = new Map(accounts.map(a => [a.id,
    (nameCounts.get(a.name) ?? 0) > 1
      ? `${a.name} · ${a.institution} · ${formatAccountType(a.type)} · ${a.currency} · ref ${a.id.slice(-6)}`
      : a.name]))
  const labelCounts = new Map<string, number>()
  for (const label of labels.values()) labelCounts.set(label, (labelCounts.get(label) ?? 0) + 1)
  for (const a of accounts) {
    let label = labels.get(a.id)!
    if ((labelCounts.get(label) ?? 0) > 1) label = `${label} (${a.id})`
    if (a.archived) label = `${label} · Archived`
    labels.set(a.id, label)
  }
  return labels
}

function labelledAccounts(accounts: readonly LabelAccount[]) {
  const labels = reviewAccountLabels(accounts)
  return accounts.map(a => ({ ...a, name: labels.get(a.id)! }))
}

function isFullCalendarMonth(start: string, end: string) {
  const [year, month, startDay] = start.split('-').map(Number)
  if (!year || !month || month < 1 || month > 12 || startDay !== 1) return false
  return day(new Date(Date.UTC(year, month, 0))) === end
}

export async function listReviews(db: Tx, userId: string, today = new Date()) {
  const accounts = await db.account.findMany({ where: { userId }, select: { id: true, name: true, currency: true, type: true,
    archivedAt: true, institution: { select: { name: true } } }, orderBy: { name: 'asc' } })
  const reviews = await db.financialReview.findMany({ where: { userId }, select: reviewSelect, orderBy: { updatedAt: 'desc' } })
  const start = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - 1, 1))
  const end = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 0))
  const options: LabelAccount[] = accounts.map(a => ({ id: a.id, name: a.name, currency: a.currency, type: a.type,
    institution: a.institution.name, archived: a.archivedAt != null }))
  return { accounts: labelledAccounts(options),
    reviews: reviews.map(r => ({ ...r, periodStart: day(r.periodStart), periodEnd: day(r.periodEnd) })),
    suggested: { periodStart: day(start), periodEnd: day(end), periodLabel: generatedPeriodLabel(day(start), day(end)) } }
}

export async function previewScope(db: Tx, userId: string, input: { periodStart: string; periodEnd: string }, stable = false) {
  if (!IsoDateSchema.safeParse(input.periodStart).success || !IsoDateSchema.safeParse(input.periodEnd).success ||
    input.periodEnd < input.periodStart) throw invalid('Select a valid date range.')
  const accounts = await db.account.findMany({ where: { userId }, select: { id: true }, orderBy: { name: 'asc' } })
  const counts = await db.transaction.groupBy({ by: ['accountId'],
    where: { accountId: { in: accounts.map(a => a.id) }, account: { userId },
      date: range({ periodStart: input.periodStart, periodEnd: input.periodEnd, accountIds: [] }) }, _count: true })
  const reviews = await db.financialReview.findMany({ where: { userId, periodStart: { lte: new Date(input.periodStart) } },
    select: { id: true, periodStart: true, periodEnd: true, accountIds: true, updatedAt: true } })
  const comparable = reviews
    .filter(r => isFullCalendarMonth(day(r.periodStart), day(r.periodEnd)))
    // The scoped MCP path passes `stable` so equal end-date/update ties break
    // deterministically by review ID; the web path keeps its current order.
    .sort((a, b) => b.periodEnd.getTime() - a.periodEnd.getTime() || b.updatedAt.getTime() - a.updatedAt.getTime() ||
      (stable ? a.id.localeCompare(b.id) : 0))
  const previousIds = new Set(comparable[0]?.accountIds ?? [])
  const countById = new Map(counts.map(c => [c.accountId, c._count]))
  return { periodStart: input.periodStart, periodEnd: input.periodEnd, accounts: accounts.map(a => {
    const rowCount = countById.get(a.id) ?? 0
    const previous = previousIds.has(a.id)
    return { id: a.id, rowCount, previous, suggested: rowCount > 0 || previous }
  }) }
}

function scopeData(input: ScopeInput) {
  return { accountIds: input.accountIds, periodLabel: input.periodLabel, periodStart: new Date(input.periodStart), periodEnd: new Date(input.periodEnd) }
}

export function createReview(db: PrismaClient, userId: string, input: ScopeInput) {
  return serializable(db, async tx => {
    if (!await getUserBusinessType(userId, tx)) throw new DomainError('Choose how you use Backoffice before review.')
    await ownedAccounts(tx, userId, input)
    await lockOwnedAccounts(tx, userId, input.accountIds)
    const candidates = await tx.financialReview.findMany({
      where: { userId, periodStart: new Date(input.periodStart), periodEnd: new Date(input.periodEnd) },
      select: reviewSelect, orderBy: { updatedAt: 'desc' } })
    const existing = candidates.find(r => r.accountIds.length === input.accountIds.length &&
      r.accountIds.every(id => input.accountIds.includes(id)))
    if (existing) return existing
    return tx.financialReview.create({ data: { userId, ...scopeData(input) }, select: reviewSelect })
  })
}

async function snapshot(db: Tx, userId: string, reviewId: string) {
  const { review, rows, scope, businessType, queue } = await prepareReview(db, userId, reviewId)
  const coverage = (await getObservedCoverage(db, userId, scope)).map(a => ({ ...a, evidence: coverageEvidence(a) }))
  const items = [...queue.groups, ...queue.exceptions, ...queue.undecided]
  const unresolved = items.filter(i => i.disposition === 'DEFERRED' || i.disposition === 'OPEN')
  const gapCount = coverage.filter(a => a.evidence === 'unverified').length
  const statementMismatchCount = coverage.filter(a => a.evidence === 'mismatched').length
  const canComplete = !queue.truncated && !unresolved.length && coverage.every(a => a.evidence === 'full')
  const coverageFingerprint = coverage.map(a => ({
    accountId: a.accountId,
    hasZeroRowsInPeriod: a.hasZeroRowsInPeriod,
    hasTrailingGap: a.hasTrailingGap,
    evidence: a.evidence,
    statementIntervalTier: a.statementIntervalTier,
    statementInterval: a.statementInterval,
    statementIntervalUnknown: a.statementIntervalUnknown,
    // Slice D1: an appearing overlap changes what the owner must choose, so
    // it reopens via preparedVersion. A pure basis change (attested vs
    // bank-reconciled at the same tier) is deliberately NOT fingerprinted:
    // it updates live copy without reopening the review (canonical SDD).
    // Preserve the original fingerprint for all reviews without overlaps.
    ...(a.overlappingCloses?.length ? {
      overlappingCloses: a.overlappingCloses.map(c => [c.closeId, c.periodId, c.period]),
    } : {}),
  }))
  const preparedVersion = fingerprint([scope, businessType, withoutAccountNames(queue), coverageFingerprint])
  const status = review.status !== 'IN_PROGRESS' && review.preparedVersion !== preparedVersion ? 'IN_PROGRESS' : review.status
  const lastReviewedAt = review.completedAt?.toISOString() ?? null
  const changedSinceReview = !!review.completedAt && review.preparedVersion !== preparedVersion
  return { review, rows, businessType, queue, coverage, scope, preparedVersion, status, canComplete,
    openItems: unresolved.length, gapCount, statementMismatchCount, dismissed: items.filter(i => i.disposition === 'DISMISSED').length,
    lastReviewedAt, changedSinceReview,
    deferred: unresolved.filter(i => i.disposition === 'DEFERRED').length }
}

/** Policy version bound into `readVersion`; bump when the logical view recipe changes. */
export const REVIEW_READ_POLICY_VERSION = 'review-read-v1'

/**
 * Shared read projection for the MCP Monthly Review reads (CAP-5 to CAP-7).
 *
 * Runs the private `snapshot()` once plus the owned-account labels, all on
 * the caller's transaction client, and projects explicit fields only: no
 * receipts, editor options, pending rules or rent candidate objects. Row
 * account IDs are resolved from the verified bank records by row ID (the
 * queue display rows carry only the raw account name), and labels come from
 * `reviewAccountLabels` across every owned account so duplicate names and
 * archived accounts stay unambiguous. `evaluatedAt` is recorded by the
 * caller at the start of the surrounding snapshot transaction and is
 * excluded from `readVersion`.
 */
export async function reviewReadSnapshot(db: Tx, userId: string, reviewId: string, evaluatedAt = new Date().toISOString()) {
  const base = await snapshot(db, userId, reviewId)
  const owned = await db.account.findMany({ where: { userId }, select: { id: true, name: true, currency: true, type: true,
    archivedAt: true, institution: { select: { name: true } } }, orderBy: { name: 'asc' } })
  const labelAccounts: LabelAccount[] = owned.map(a => ({ id: a.id, name: a.name, currency: a.currency, type: a.type,
    institution: a.institution.name, archived: a.archivedAt != null }))
  const labels = reviewAccountLabels(labelAccounts)
  const accountById = new Map(labelAccounts.map(a => [a.id, a]))
  const accounts = base.scope.accountIds.map(id => {
    const account = accountById.get(id)
    if (!account) throw missing()
    return { id, label: labels.get(id) ?? account.name, currency: account.currency, archived: account.archived }
  }).sort((a, b) => a.label.localeCompare(b.label) || a.id.localeCompare(b.id))

  const rowAccountId = new Map(base.rows.map(r => [r.id, r.accountId]))
  const rawItems = [...base.queue.groups, ...base.queue.exceptions, ...base.queue.undecided]
  const items = rawItems.map(item => {
    // Queue dispositions are only ever OPEN, DEFERRED or DISMISSED (see
    // `makeItem` in review-grouping); narrow the domain string to that union.
    const disposition: ReviewDisposition = item.disposition === 'DEFERRED' ? 'DEFERRED'
      : item.disposition === 'DISMISSED' ? 'DISMISSED' : 'OPEN'
    return {
    itemType: item.itemType,
    itemKey: item.itemKey,
    itemVersion: item.version,
    label: decisionLabel({ ...item, disposition }),
    reason: item.reason,
    disposition,
    entryCount: item.rowCount,
    totalAmount: item.totalAmount,
    currency: item.currency,
    rows: [...item.rows]
      .sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id))
      .map(row => {
        const accountId = rowAccountId.get(row.id)
        if (!accountId) throw missing()
        return {
          id: row.id,
          date: row.date,
          description: row.description,
          amount: row.amount,
          currency: row.currency,
          accountId,
          accountLabel: labels.get(accountId) ?? row.account,
          category: row.category ?? null,
          assignment: row.assignment,
          locked: row.locked,
          split: row.split,
          linked: row.linked,
          version: { updatedAt: row.version.updatedAt, splitRevision: row.version.splitRevision },
        }
      }),
    }
  })

  const coverage = base.coverage.map(a => ({
    accountId: a.accountId,
    evidence: a.evidence,
    ...(a.statementIntervalTier !== undefined ? { statementIntervalTier: a.statementIntervalTier } : {}),
    ...(a.statementIntervalUnknown !== undefined ? { statementIntervalUnknown: a.statementIntervalUnknown } : {}),
    // Slice D1 optional fields, projected only when the domain row carries
    // them (flag-off rows carry evidenceBasisUnavailable instead). The MCP
    // output schemas must mirror these exact shapes.
    ...(a.statementEvidence !== undefined ? { statementEvidence: a.statementEvidence } : {}),
    ...(a.overlappingCloses !== undefined ? { overlappingCloses: a.overlappingCloses } : {}),
    ...(a.mismatchedClose !== undefined ? { mismatchedClose: a.mismatchedClose } : {}),
    ...(a.evidenceBasisUnavailable !== undefined ? { evidenceBasisUnavailable: a.evidenceBasisUnavailable } : {}),
    ...(a.archivedAt !== undefined ? { archivedAt: a.archivedAt } : {}),
    ...(a.institutionName !== undefined ? { institutionName: a.institutionName } : {}),
    ...(a.bankAccountHint !== undefined ? { bankAccountHint: a.bankAccountHint } : {}),
    ...(a.accountRef !== undefined ? { accountRef: a.accountRef } : {}),
    rowCountInPeriod: a.rowCountInPeriod,
    earliestTxDateInPeriod: a.earliestTxDateInPeriod,
    latestTxDateInPeriod: a.latestTxDateInPeriod,
  }))

  const totals = summarize(base.rows, base.businessType, base.queue.truncated)
    .map(t => ({ currency: t.currency, transactionCount: t.transactionCount, inflow: t.inflow, outflow: t.outflow, net: t.net }))
    .sort((a, b) => a.currency.localeCompare(b.currency))

  const intervalCoverageEnabled = statementIntervalCoverageEnabled()
  const readVersion = fingerprint({
    policyVersion: REVIEW_READ_POLICY_VERSION,
    preparedVersion: base.preparedVersion,
    scope: base.scope,
    periodLabel: base.review.periodLabel,
    storedStatus: base.review.status,
    liveStatus: base.status,
    lastReviewedAt: base.lastReviewedAt,
    changedSinceReview: base.changedSinceReview,
    accounts,
    rowAccounts: base.rows.map(r => [r.id, r.accountId]),
    coverage,
    totals,
    truncated: base.queue.truncated,
    handoffAvailable: reviewPilotEnabled(),
    intervalCoverageEnabled,
  })

  return {
    evaluatedAt,
    reviewId,
    preparedVersion: base.preparedVersion,
    readVersion,
    periodStart: base.scope.periodStart,
    periodEnd: base.scope.periodEnd,
    periodLabel: base.review.periodLabel,
    accounts,
    storedStatus: base.review.status,
    liveStatus: base.status,
    lastReviewedAt: base.lastReviewedAt,
    changedSinceReview: base.changedSinceReview,
    decisionCounts: reviewDecisionCounts(items),
    queueTotal: base.queue.total,
    coverage,
    gapCount: base.gapCount,
    mismatchCount: base.statementMismatchCount,
    totals,
    canComplete: base.canComplete,
    truncated: base.queue.truncated,
    warning: base.queue.warning,
    intervalCoverageEnabled,
    items,
  }
}

export type ReviewReadSnapshot = Awaited<ReturnType<typeof reviewReadSnapshot>>

export async function reviewDetail(db: Tx, userId: string, reviewId: string) {
  const { review, rows, scope, preparedVersion, ...result } = await snapshot(db, userId, reviewId)
  const receipts = await db.reviewReceipt.findMany({ where: { userId, reviewId },
    select: { id: true, userId: true, actionType: true, createdAt: true, summary: true, targetIds: true, beforeState: true,
      afterState: true, reversesReceiptId: true, reversedByReceipt: { select: { id: true } }, idempotencyKey: true },
    orderBy: [{ createdAt: 'desc' }, { id: 'asc' }] })
  const categories = await db.category.findMany({ where: { userId }, select: { id: true, name: true }, orderBy: { name: 'asc' } })
  const owned = await db.account.findMany({ where: { userId }, select: { id: true, name: true, currency: true, type: true,
    archivedAt: true, institution: { select: { name: true } } }, orderBy: { name: 'asc' } })
  const labels = reviewAccountLabels(owned.map(a => ({ id: a.id, name: a.name, currency: a.currency, type: a.type,
    institution: a.institution.name, archived: a.archivedAt != null })))
  const rowLabel = new Map(rows.map(r => [r.id, labels.get(r.accountId) ?? r.account.name]))
  const relabelRow = (row: { id: string; account: string }) =>
    rowLabel.has(row.id) ? { ...row, account: rowLabel.get(row.id)! } : row
  const queue = { ...result.queue,
    groups: result.queue.groups.map(item => ({ ...item, rows: item.rows.map(relabelRow) })),
    exceptions: result.queue.exceptions.map(item => ({ ...item, rows: item.rows.map(relabelRow) })),
    undecided: result.queue.undecided.map(item => ({ ...item, rows: item.rows.map(relabelRow) })),
    personal: result.queue.personal.map(relabelRow), alreadyCategorized: result.queue.alreadyCategorized.map(relabelRow) }
  const coverage = result.coverage.map(c => ({ ...c, accountName: labels.get(c.accountId) ?? c.accountName }))
  // F4 return visit (read-only, owner UI only): after `snapshot()` has fully
  // computed the formal coverage above, attach automatic bank checks for a
  // single-account review scope. This never feeds coverageFingerprint,
  // canComplete, gapCount or statementMismatchCount. Flag off: the key is
  // completely absent and no source read runs. A loader failure degrades to
  // one failed check entry so Monthly Review itself never crashes.
  let sourceChecks: ScopedStatementChecks | undefined
  if (sourceStatementCheckEnabled() && scope.accountIds.length === 1) {
    const accountId = scope.accountIds[0]
    try {
      // `db` is typed as the transaction-client view, but app/postgres callers
      // pass the real PrismaClient; the scoped loader opens its own
      // RepeatableRead read-only transaction (see delete-transactions.ts
      // for the same cast precedent).
      sourceChecks = await readScopedStatementChecks(db as PrismaClient, userId, accountId, {
        dateFrom: scope.periodStart, dateTo: scope.periodEnd,
      })
    } catch {
      const asOf = new Date().toISOString()
      sourceChecks = { asOf, checks: [{ status: 'failed', batchId: 'unavailable', asOf, deliveryCount: 1 }] }
    }
  }
  const rulesEnabled = reviewRulesEnabled()
  const ruleOffers = rulesEnabled ? await pendingRuleOffers(db, userId, receipts) : []
  // Atomic category+project choices exist only for business types; personal
  // reviews omit the key entirely.
  const projectChoices = isBusiness(result.businessType)
    ? (await db.project.findMany({ where: { userId, isActive: true }, select: assignmentSelect }))
      .filter(p => canAssignProject(result.businessType, p))
      .map(p => ({ projectId: p.id, name: assignmentName(p), role: p.accountingRole }))
      .sort((a, b) => a.name.localeCompare(b.name) || a.projectId.localeCompare(b.projectId))
    : undefined
  return { ...result, queue, coverage, ...scope, periodLabel: review.periodLabel, preparedVersion, categories, receipts,
    ruleOffers, ...(projectChoices ? { projectChoices } : {}), ...(sourceChecks ? { sourceChecks } : {}),
    importBatchIds: review.importLinks.map(l => l.importBatchId), features: { broadBatch: broadBatchEnabled(), freelancer: freelancerEnabled(), spendingFx: spendingFxEnabled(), rules: rulesEnabled },
    totals: summarize(rows, result.businessType, result.queue.truncated) }
}

const reopened = { status: 'IN_PROGRESS' } as const

function isLockNotAvailable(error: unknown): boolean {
  // 55P03 surfaces differently per driver: pg code/originalCode, Prisma
  // P2010 meta, or the Postgres message. Walk the cause/meta chain.
  const seen = new Set<object>()
  const visit = (value: unknown): boolean => {
    if (!value || typeof value !== 'object' || seen.has(value)) return false
    seen.add(value)
    const rec = value as Record<string, unknown>
    if (rec.code === '55P03' || rec.originalCode === '55P03') return true
    if (typeof rec.message === 'string' && /could not obtain lock on row in relation "Account"/i.test(rec.message)) return true
    return ['cause', 'meta', 'driverAdapterError', 'originalError'].some(k => visit(rec[k]))
  }
  return visit(error)
}

/** Ordered, owner-scoped account locks taken as the second statement of the
 * finish transaction, after the exclusive period gate. Standalone imports
 * and manual creates hold the account FOR UPDATE before inserting rows, so
 * FOR SHARE NOWAIT either succeeds before any such writer starts (the writer
 * then waits for the finish) or fails with 55P03, which is stale — never a
 * waited-for snapshot that predates the writer's commit. The review row
 * scopes the account ids, so a missing or foreign review simply locks
 * nothing and reviewScope 404s. */
async function lockFinishAccounts(tx: Tx, userId: string, reviewId: string) {
  try {
    return await tx.$queryRaw<{ id: string }[]>`
      SELECT a.id FROM "FinancialReview" r
      JOIN "Account" a ON a.id = ANY(r."accountIds") AND a."userId" = ${userId}
      WHERE r.id = ${reviewId} AND r."userId" = ${userId}
      ORDER BY a.id FOR SHARE OF a NOWAIT`
  } catch (error) {
    if (isLockNotAvailable(error)) throw stale()
    throw error
  }
}

/** Exclusive period gate, try-locked as the first statement of the finish
 * transaction. Dated edits take the shared gate outside application locks
 * too: the triggers in docs/sql/period-lock-guard.sql (backoffice_check_period)
 * take shared on Transaction, AllocationSet/Line, TransactionSplit and other
 * dated-row writes, and application imports, manual creates and review
 * receipt commits take shared via guard.ts. An exclusive try-lock therefore
 * refuses (stale) while any such edit — or an exclusive period-lock change —
 * is in flight, instead of waiting on a snapshot taken before it commits;
 * once acquired, no dated edit can start until the finish commits. Key
 * mirrors guard.ts / backoffice_period_lock_key. */
async function tryAcquireExclusivePeriodGate(tx: Tx, userId: string) {
  const [row] = await tx.$queryRaw<{ acquired: boolean }[]>`
    SELECT pg_try_advisory_xact_lock(hashtextextended('backoffice:period-lock:' || ${userId}, 0)) AS acquired`
  if (!row?.acquired) throw stale()
}

export function patchReview(db: PrismaClient, userId: string, reviewId: string, input: ReviewPatch) {
  return serializable(db, async tx => {
    if (input.status && input.status !== 'IN_PROGRESS') {
      if (Object.keys(input).some(k => k !== 'status' && k !== 'preparedVersion')) throw invalid('Save scope changes before finishing.')
      if (!input.preparedVersion) throw stale()
      await tryAcquireExclusivePeriodGate(tx, userId)
      const locked = await lockFinishAccounts(tx, userId, reviewId)
      const { scope: finishScope } = await reviewScope(tx, userId, reviewId)
      if (locked.length !== new Set(finishScope.accountIds).size) throw missing()
      const where = { id: reviewId, userId }
      const live = await snapshot(tx, userId, reviewId)
      if (input.preparedVersion !== live.preparedVersion) throw stale()
      if (live.queue.truncated) throw new DomainError(live.queue.warning!)
      const now = new Date()
      return tx.financialReview.update({ where, select: reviewSelect, data: {
        status: live.canComplete ? 'COMPLETED' : 'COMPLETED_WITH_OPEN_ITEMS', lastPreparedAt: now,
        preparedVersion: live.preparedVersion, completedAt: now,
      } })
    }
    const { review, scope } = await reviewScope(tx, userId, reviewId)
    const where = { id: reviewId, userId }
    const next = { ...scope, periodLabel: review.periodLabel, ...input }
    const scopeUnchanged = next.periodStart === scope.periodStart && next.periodEnd === scope.periodEnd &&
      next.accountIds.length === scope.accountIds.length && next.accountIds.every(id => scope.accountIds.includes(id))
    if (scopeUnchanged && input.periodLabel !== undefined && input.status === undefined && input.preparedVersion === undefined) {
      return tx.financialReview.update({ where, select: reviewSelect, data: { periodLabel: next.periodLabel } })
    }
    await ownedAccounts(tx, userId, next)
    await lockOwnedAccounts(tx, userId, next.accountIds)
    if (review.importLinks.some(l => !next.accountIds.includes(l.importBatch.accountId))) {
      throw invalid('Keep accounts with linked imports or start a separate review.')
    }
    if (!scopeUnchanged && await tx.reviewReceipt.count({ where: { reviewId, userId } })) {
      throw new DomainError('Start a separate review to change the scope of recorded decisions.')
    }
    return tx.financialReview.update({ where, select: reviewSelect, data: { ...scopeData(next), ...reopened } })
  })
}

/** Transaction-level core of `setReviewItem` (M4 review act): the former
 * `serializable` callback body verbatim, so a caller-owned transaction can
 * compose confirmation consumption + disposition + receipt atomically.
 * `setReviewItem` keeps its signature and wraps this in `serializable`. */
export async function setReviewItemTx(tx: Tx, userId: string, reviewId: string, input: ItemInput) {
  const { queue } = await prepareReview(tx, userId, reviewId)
  const { itemKey, itemType, disposition } = input
  const item = [...queue.groups, ...queue.exceptions, ...queue.undecided].find(i => i.itemKey === itemKey && i.itemType === itemType)
  if (!item || item.version !== input.version || queue.truncated) throw stale()
  const data = { disposition, note: input.note ?? null, factsVersion: item.factsVersion }
  const saved = await tx.reviewItemState.upsert({ where: { reviewId_itemKey: { reviewId, itemKey } },
    create: { reviewId, itemKey, itemType, ...data }, update: data })
  await tx.financialReview.update({ where: { id: reviewId, userId }, data: { ...reopened, lastPreparedAt: new Date() } })
  return saved
}

export function setReviewItem(db: PrismaClient, userId: string, reviewId: string, input: ItemInput) {
  return serializable(db, tx => setReviewItemTx(tx, userId, reviewId, input))
}

export async function attachImport(tx: Tx, userId: string, reviewId: string, importBatchId: string) {
  const { scope } = await reviewScope(tx, userId, reviewId)
  const batch = await tx.importBatch.findFirst({ where: { id: importBatchId, account: { userId } }, select: { accountId: true } })
  if (!batch) throw missing()
  if (!scope.accountIds.includes(batch.accountId)) throw invalid('Choose an account in this review.')
  const link = await tx.reviewImportLink.createMany({ data: [{ reviewId, importBatchId }], skipDuplicates: true })
  if (link.count) {
    const live = await snapshot(tx, userId, reviewId)
    if (live.status !== live.review.status) await tx.financialReview.update({ where: { id: reviewId, userId }, data: reopened })
  }
  return { reviewId, importBatchId }
}

export function linkReviewImport(db: PrismaClient, userId: string, reviewId: string, importBatchId: string) {
  return serializable(db, tx => attachImport(tx, userId, reviewId, importBatchId))
}

/** Standalone upload: scope to the persisted rows, not client hints or duplicate files.
 * Only reuse an identical scope; never extend a saved review to fit another file. */
export function reviewImportedRows(db: PrismaClient, userId: string, batchIds: string[]) {
  return serializable(db, async tx => {
    if (!await getUserBusinessType(userId, tx)) throw new DomainError('Choose how you use Backoffice before review.')
    const batches = await tx.importBatch.findMany({ where: { id: { in: batchIds }, account: { userId } }, select: { accountId: true } })
    if (batches.length !== batchIds.length || !batches.length) throw missing()
    const accountId = batches[0].accountId
    if (batches.some(b => b.accountId !== accountId)) throw invalid('Choose one account for this import.')
    const dates = await tx.transaction.aggregate({ where: { accountId, account: { userId }, importBatchId: { in: batchIds } },
      _min: { date: true }, _max: { date: true } })
    if (!dates._min.date || !dates._max.date) throw missing()
    const first = day(dates._min.date), last = day(dates._max.date)
    const scope = { accountIds: [accountId], periodStart: new Date(first), periodEnd: new Date(last) }
    await lockOwnedAccounts(tx, userId, scope.accountIds)
    const review = await tx.financialReview.findFirst({ where: { userId, ...scope, accountIds: { equals: scope.accountIds } },
      orderBy: { updatedAt: 'desc' }, select: { id: true } }) ?? await tx.financialReview.create({
      data: { userId, ...scope, periodLabel: `Imported · ${generatedPeriodLabel(first, last)}`.slice(0, 60) }, select: { id: true },
    })
    for (const id of batchIds) await attachImport(tx, userId, review.id, id)
    return review
  })
}
