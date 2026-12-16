import { getObservedCoverage, reconciliationNote } from './observed-coverage'
import { day, type Tx } from './scope'
import { DomainError } from './errors'

/**
 * Stage C C5c — tax-close evidence bridge (read-only).
 *
 * Links completed `FinancialReview` receipts and `AccountObservedCoverage`
 * into `TaxClose` / `StatementPeriod` readiness so year-end handoff reuses
 * already-recorded decisions (T25). This module never writes, never
 * reconciles, and never treats a completed review as bank reconciliation:
 * `RECONCILED` / `OWNER_ATTESTED` statement statuses stay the only
 * bank-evidenced tiers; a completed review covering an unverified month is
 * reported as `unverified_reviewed`, never as reconciled. PERIOD/IP-OBSERVED
 * gaps are disclosed, never filled by inference.
 */

export type StatementStatus = 'UNVERIFIED' | 'RECONCILED' | 'OWNER_ATTESTED' | 'NEEDS_REVIEW' | 'MISMATCHED'

export type BridgeReadiness =
  | 'bank_reconciled'
  | 'owner_attested'
  | 'bank_needs_review'
  | 'bank_mismatched'
  | 'unverified_reviewed'
  | 'unverified_unreviewed'

export type BridgePeriod = {
  periodId: string
  accountId: string
  period: string
  currency: string
  statementStatus: StatementStatus
  readiness: BridgeReadiness
  /** Reviews whose scope covers this account-month (any status). */
  coveredByReviewIds: string[]
  /** Completed reviews covering this account-month (`COMPLETED*`). */
  coveredByCompletedReviewIds: string[]
  /** Observed ledger coverage for the account (year scope). */
  observed: {
    rowCountInPeriod: number
    hasZeroRowsInPeriod: boolean
    hasTrailingGap: boolean
    latestTxDateInPeriod: string | null
  }
}

export type BridgeReview = {
  id: string
  status: 'IN_PROGRESS' | 'COMPLETED' | 'COMPLETED_WITH_OPEN_ITEMS'
  periodStart: string
  periodEnd: string
  accountIds: string[]
  receiptCount: number
  receiptActionTypes: Record<string, number>
  reversedReceiptCount: number
}

export type TaxCloseReviewBridge = {
  closeId: string
  taxYear: number
  closeStatus: 'DRAFT' | 'RECONCILED' | 'NEEDS_REVIEW'
  workspaceId: string | null
  accountIds: string[]
  periods: BridgePeriod[]
  reviews: BridgeReview[]
  summary: {
    bankReconciled: number
    ownerAttested: number
    bankNeedsReview: number
    bankMismatched: number
    unverifiedReviewed: number
    unverifiedUnreviewed: number
    completedReviews: number
    totalReceipts: number
    coverageGapAccounts: string[]
  }
  note: string
}

export const bridgeNote =
  'Review evidence is linked into Tax Close readiness; a completed review does not reconcile a statement. ' +
  'Bank-reconciled and owner-attested months stay distinct from reviewed-but-unverified months.'

export function readinessFor(
  statementStatus: StatementStatus,
  coveredByCompletedReviewIds: string[],
): BridgeReadiness {
  switch (statementStatus) {
    case 'RECONCILED': return 'bank_reconciled'
    case 'OWNER_ATTESTED': return 'owner_attested'
    case 'NEEDS_REVIEW': return 'bank_needs_review'
    case 'MISMATCHED': return 'bank_mismatched'
    case 'UNVERIFIED':
      return coveredByCompletedReviewIds.length ? 'unverified_reviewed' : 'unverified_unreviewed'
  }
}

function reviewCoversMonth(
  review: { periodStart: Date; periodEnd: Date; accountIds: string[] },
  accountId: string,
  month: string,
): boolean {
  if (!review.accountIds.includes(accountId)) return false
  const start = day(review.periodStart)
  const end = day(review.periodEnd)
  return start <= `${month}-01` && end >= `${month}-01`
}

/** Pure assembly, split out for unit testing without Prisma I/O. */
export function assembleBridge(input: {
  close: { id: string; taxYear: number; status: TaxCloseReviewBridge['closeStatus']; workspaceId: string | null; accountIds: string[] }
  periods: { id: string; accountId: string; period: string; currency: string; status: StatementStatus }[]
  reviews: {
    id: string; status: BridgeReview['status']; periodStart: Date; periodEnd: Date; accountIds: string[]
    receiptCount: number; receiptActionTypes: Record<string, number>; reversedReceiptCount: number
  }[]
  coverage: {
    accountId: string; rowCountInPeriod: number; hasZeroRowsInPeriod: boolean;
    hasTrailingGap: boolean; latestTxDateInPeriod: string | null
  }[]
}): TaxCloseReviewBridge {
  const { close, periods, reviews, coverage } = input
  const byAccount = new Map(coverage.map(c => [c.accountId, c]))
  const periodsOut: BridgePeriod[] = periods.map(period => {
    const covered = reviews.filter(r => reviewCoversMonth(r, period.accountId, period.period))
    const completed = covered.filter(r => r.status === 'COMPLETED' || r.status === 'COMPLETED_WITH_OPEN_ITEMS')
    const obs = byAccount.get(period.accountId)
    return {
      periodId: period.id,
      accountId: period.accountId,
      period: period.period,
      currency: period.currency,
      statementStatus: period.status,
      readiness: readinessFor(period.status, completed.map(r => r.id)),
      coveredByReviewIds: covered.map(r => r.id).sort(),
      coveredByCompletedReviewIds: completed.map(r => r.id).sort(),
      observed: {
        rowCountInPeriod: obs?.rowCountInPeriod ?? 0,
        hasZeroRowsInPeriod: obs?.hasZeroRowsInPeriod ?? true,
        hasTrailingGap: obs?.hasTrailingGap ?? false,
        latestTxDateInPeriod: obs?.latestTxDateInPeriod ?? null,
      },
    }
  }).sort((a, b) => a.accountId.localeCompare(b.accountId) || a.period.localeCompare(b.period))

  const count = (readiness: BridgeReadiness) => periodsOut.filter(p => p.readiness === readiness).length
  return {
    closeId: close.id,
    taxYear: close.taxYear,
    closeStatus: close.status,
    workspaceId: close.workspaceId,
    accountIds: [...close.accountIds],
    periods: periodsOut,
    reviews: reviews.map(r => ({
      id: r.id,
      status: r.status,
      periodStart: day(r.periodStart),
      periodEnd: day(r.periodEnd),
      accountIds: [...r.accountIds],
      receiptCount: r.receiptCount,
      receiptActionTypes: r.receiptActionTypes,
      reversedReceiptCount: r.reversedReceiptCount,
    })).sort((a, b) => a.periodStart.localeCompare(b.periodStart) || a.id.localeCompare(b.id)),
    summary: {
      bankReconciled: count('bank_reconciled'),
      ownerAttested: count('owner_attested'),
      bankNeedsReview: count('bank_needs_review'),
      bankMismatched: count('bank_mismatched'),
      unverifiedReviewed: count('unverified_reviewed'),
      unverifiedUnreviewed: count('unverified_unreviewed'),
      completedReviews: reviews.filter(r => r.status === 'COMPLETED' || r.status === 'COMPLETED_WITH_OPEN_ITEMS').length,
      totalReceipts: reviews.reduce((sum, r) => sum + r.receiptCount, 0),
      coverageGapAccounts: coverage.filter(c => c.hasZeroRowsInPeriod || c.hasTrailingGap).map(c => c.accountId).sort(),
    },
    note: `${reconciliationNote} ${bridgeNote}`,
  }
}

/**
 * Read-only bridge for one owned TaxClose. Throws 404 for a foreign/unknown
 * close (owner-scoped, never leaks existence). Callers gate with the review
 * pilot / broad-batch flags; this module itself performs no writes.
 */
export async function getTaxCloseReviewBridge(db: Tx, userId: string, closeId: string): Promise<TaxCloseReviewBridge> {
  const close = await db.taxClose.findFirst({ where: { id: closeId, userId } })
  if (!close) throw new DomainError('Record not found.', 404)
  const yearStart = new Date(Date.UTC(close.taxYear, 0, 1))
  const yearEnd = new Date(Date.UTC(close.taxYear + 1, 0, 1))
  const scope = { accountIds: close.accountIds, periodStart: `${close.taxYear}-01-01`, periodEnd: `${close.taxYear}-12-31` }

  const [periods, rawReviews, coverage] = await Promise.all([
    db.statementPeriod.findMany({
      where: { closeId, userId },
      select: { id: true, accountId: true, period: true, currency: true, status: true },
    }),
    db.financialReview.findMany({
      where: { userId, periodStart: { lt: yearEnd }, periodEnd: { gte: yearStart } },
      select: { id: true, status: true, periodStart: true, periodEnd: true, accountIds: true },
    }),
    getObservedCoverage(db, userId, scope),
  ])
  const inScope = rawReviews.filter(r => r.accountIds.some(id => close.accountIds.includes(id)))
  const receiptGroups = inScope.length
    ? await db.reviewReceipt.groupBy({
        by: ['reviewId', 'actionType'],
        where: { userId, reviewId: { in: inScope.map(r => r.id) } },
        _count: true,
      })
    : []
  const reversed = inScope.length
    ? await db.reviewReceipt.findMany({
        where: { userId, reviewId: { in: inScope.map(r => r.id) }, reversedByReceipt: { isNot: null } },
        select: { reviewId: true },
      })
    : []
  const reversedByReview = new Map<string, number>()
  for (const row of reversed) {
    if (row.reviewId) reversedByReview.set(row.reviewId, (reversedByReview.get(row.reviewId) ?? 0) + 1)
  }
  const countsByReview = new Map<string, Map<string, number>>()
  for (const group of receiptGroups) {
    if (!group.reviewId) continue
    const map = countsByReview.get(group.reviewId) ?? new Map<string, number>()
    map.set(group.actionType, (map.get(group.actionType) ?? 0) + group._count)
    countsByReview.set(group.reviewId, map)
  }
  const reviews = inScope.map(review => {
    const counts = countsByReview.get(review.id) ?? new Map<string, number>()
    return {
      id: review.id,
      status: review.status,
      periodStart: review.periodStart,
      periodEnd: review.periodEnd,
      accountIds: review.accountIds,
      receiptCount: [...counts.values()].reduce((sum, n) => sum + n, 0),
      receiptActionTypes: Object.fromEntries([...counts.entries()].sort(([a], [b]) => a.localeCompare(b))),
      reversedReceiptCount: reversedByReview.get(review.id) ?? 0,
    }
  })
  return assembleBridge({ close: { id: close.id, taxYear: close.taxYear, status: close.status, workspaceId: close.workspaceId, accountIds: close.accountIds },
    periods: periods.map(p => ({ id: p.id, accountId: p.accountId, period: p.period, currency: p.currency, status: p.status })),
    reviews, coverage })
}
