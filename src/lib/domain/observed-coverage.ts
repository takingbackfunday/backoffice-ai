import type { StatementPeriodStatus } from '@/generated/prisma/client'
import { day, ownedAccounts, range, type Scope, type Tx } from './scope'
import { statementIntervalCoverageEnabled } from './review-pilot'
import type { CoverageTier, StatementIntervalCoverage } from './coverage-tier'

export type { CoverageEvidence, CoverageTier, StatementIntervalCoverage, StatementIntervalSource } from './coverage-tier'
export { coverageEvidence, tierNote } from './coverage-tier'

export const reconciliationNote = 'Observed from bank records. Statement reconciliation is separate in Tax Close.'

/**
 * Stage C C2 (HA-F8 full) — 4-tier statement-interval coverage.
 *
 * Tier precedence (strongest first):
 *   mismatched      → any overlapping StatementPeriod month is MISMATCHED
 *   reconciled      → every overlapping scope month has a RECONCILED or
 *                     OWNER_ATTESTED StatementPeriod via the user's TaxClose
 *   source-declared → an ImportStatementHeader interval covers the scope
 *                     (statement-declared as-of dates; never transaction dates)
 *   observed        → fallback: Stage B observed-only coverage. When no dated
 *                     header overlaps the scope, the interval is unknown.
 *
 * Owner-confirmed dropped from v1 per owner decision 2026-12-17; the
 * reconciled tier covers genuine TaxClose OWNER_ATTESTED attestation.
 * A mismatch is a hard negative: it is never masked by a header.
 * Absent evidence is always unknown — observed dates alone
 * never read as continuous coverage. Gated by
 * STATEMENT_INTERVAL_COVERAGE_ENABLED: flag off performs no reads against
 * the C2 tables and returns Stage B rows (no tier fields — additive only).
 */

export interface AccountObservedCoverage {
  accountId: string
  accountName: string
  currency: string
  rowCountInPeriod: number
  earliestTxDateInPeriod: string | null
  latestTxDateInPeriod: string | null
  latestTxDateOverall: string | null
  lastImportAt: string | null
  hasZeroRowsInPeriod: boolean
  hasTrailingGap: boolean
  reconciliationNote: string
  /** Present only when STATEMENT_INTERVAL_COVERAGE_ENABLED=1. */
  statementIntervalTier?: CoverageTier
  /** Winning / best-overlapping interval. Null when interval evidence is unknown. */
  statementInterval?: StatementIntervalCoverage | null
  /** True when no dated statement header overlaps the scope. */
  statementIntervalUnknown?: boolean
}

export interface TierInterval {
  periodStart: string
  periodEnd: string
}

export interface TierEvidence {
  /** Dated statement headers for the account (periodStart <= periodEnd). */
  headers: TierInterval[]
  /** Overlapping scope months: 'YYYY-MM' → StatementPeriod status. */
  statementMonths: Record<string, StatementPeriodStatus>
}

// Overlapping closes: any mismatch wins, then either affirmative status.
// Equal weights have identical meaning for coverage.
const statementMonthPrecedence: Record<StatementPeriodStatus, number> = {
  UNVERIFIED: 0, NEEDS_REVIEW: 0,
  OWNER_ATTESTED: 1, RECONCILED: 1,
  MISMATCHED: 2,
}

/** All 'YYYY-MM' months touched by the scope (inclusive of both ends). */
export function scopeMonths(scope: Scope): string[] {
  const months: string[] = []
  const start = scope.periodStart.slice(0, 7)
  const end = scope.periodEnd.slice(0, 7)
  let [year, monthIdx] = start.split('-').map(Number)
  const [endYear, endIdx] = end.split('-').map(Number)
  while (year < endYear || (year === endYear && monthIdx <= endIdx)) {
    months.push(`${year}-${String(monthIdx).padStart(2, '0')}`)
    monthIdx += 1
    if (monthIdx === 13) { year += 1; monthIdx = 1 }
  }
  return months
}

function monthInterval(month: string): TierInterval {
  const [year, monthIdx] = month.split('-').map(Number)
  // Date.UTC(year, monthIdx, 0) = last day of monthIdx (1-based next-month day 0).
  const last = new Date(Date.UTC(year, monthIdx, 0)).getUTCDate()
  return { periodStart: `${month}-01`, periodEnd: `${month}-${String(last).padStart(2, '0')}` }
}

const covers = (interval: TierInterval, scope: Scope) =>
  interval.periodStart <= scope.periodStart && interval.periodEnd >= scope.periodEnd

const overlaps = (interval: TierInterval, scope: Scope) =>
  interval.periodStart <= scope.periodEnd && interval.periodEnd >= scope.periodStart

// Equal starts can have different ends. A change in query order must not
// change the interval saved by a monitor.
const byInterval = (a: TierInterval, b: TierInterval) =>
  a.periodStart.localeCompare(b.periodStart) || b.periodEnd.localeCompare(a.periodEnd)

function overlapDays(interval: TierInterval, scope: Scope): number {
  const start = Math.max(Date.parse(interval.periodStart), Date.parse(scope.periodStart))
  const end = Math.min(Date.parse(interval.periodEnd), Date.parse(scope.periodEnd))
  return Math.max(0, Math.floor((end - start) / 86_400_000) + 1)
}

/** Pure tier resolution. A missing/unoverlapping header yields observed + unknown. */
export function resolveCoverageTier(
  scope: Scope,
  evidence: TierEvidence,
): { tier: CoverageTier; statementInterval: StatementIntervalCoverage | null; unknown: boolean } {
  const months = scopeMonths(scope)
  const periods = months.map((month) => evidence.statementMonths[month])
  const mismatchedMonth = months.find((month) => evidence.statementMonths[month] === 'MISMATCHED')
  if (mismatchedMonth) {
    const interval = monthInterval(mismatchedMonth)
    return { tier: 'mismatched', statementInterval: { tier: 'mismatched', ...interval, source: 'statement-period' }, unknown: false }
  }
  if (periods.length > 0 && periods.every((status) => status === 'RECONCILED' || status === 'OWNER_ATTESTED')) {
    return { tier: 'reconciled', statementInterval: { tier: 'reconciled', periodStart: scope.periodStart, periodEnd: scope.periodEnd, source: 'statement-period' }, unknown: false }
  }
  // Union of headers: adjacent means next start <= previous end + 1 day.
  const merged: TierInterval[] = []
  for (const h of [...evidence.headers].sort(byInterval)) {
    const last = merged[merged.length - 1]
    const nextEndPlusOne = last ? new Date(Date.parse(last.periodEnd) + 86_400_000).toISOString().slice(0, 10) : null
    if (last && nextEndPlusOne && h.periodStart <= nextEndPlusOne) {
      if (h.periodEnd > last.periodEnd) last.periodEnd = h.periodEnd
    } else merged.push({ ...h })
  }
  const declared = merged.filter((h) => covers(h, scope)).sort(byInterval)[0]
  if (declared) {
    return { tier: 'source-declared', statementInterval: { tier: 'source-declared', ...declared, source: 'header' }, unknown: false }
  }
  // Fallback to observed. Partial (overlapping but non-covering) headers are
  // surfaced as evidence without upgrading the tier; a gap absorbed by a
  // covering interval will not reach here at all.
  const partial = evidence.headers.filter((h) => overlaps(h, scope))
    .sort((a, b) => overlapDays(b, scope) - overlapDays(a, scope) || byInterval(a, b))[0]
  if (partial) {
    return { tier: 'observed', statementInterval: { tier: 'observed', ...partial, source: 'header' }, unknown: false }
  }
  return { tier: 'observed', statementInterval: null, unknown: true }
}

async function loadTierEvidence(db: Tx, userId: string, scope: Scope) {
  const accountIds = scope.accountIds
  const months = scopeMonths(scope)
  const headers = await db.importStatementHeader.findMany({
    where: { accountId: { in: accountIds }, importBatch: { account: { userId } }, periodStart: { not: null }, periodEnd: { not: null } },
    select: { accountId: true, periodStart: true, periodEnd: true },
  })
  const periods = await db.statementPeriod.findMany({
    where: { userId, accountId: { in: accountIds }, period: { in: months }, close: { userId } },
    select: { accountId: true, period: true, status: true },
  })
  const byAccount = new Map<string, TierEvidence>()
  const bucket = (accountId: string): TierEvidence => {
    let entry = byAccount.get(accountId)
    if (!entry) { entry = { headers: [], statementMonths: {} }; byAccount.set(accountId, entry) }
    return entry
  }
  for (const h of headers) {
    if (h.periodStart && h.periodEnd) {
      const periodStart = day(h.periodStart)
      const periodEnd = day(h.periodEnd)
      if (periodStart <= periodEnd) bucket(h.accountId).headers.push({ periodStart, periodEnd })
    }
  }
  for (const p of periods) {
    const { statementMonths } = bucket(p.accountId)
    const current = statementMonths[p.period]
    if (!current || statementMonthPrecedence[p.status] > statementMonthPrecedence[current]) {
      statementMonths[p.period] = p.status
    }
  }
  return byAccount
}

export async function getObservedCoverage(db: Tx, userId: string, scope: Scope, today = day(new Date())): Promise<AccountObservedCoverage[]> {
  const accounts = await ownedAccounts(db, userId, scope)
  const where = { accountId: { in: scope.accountIds }, account: { userId } }
  const period = await db.transaction.groupBy({
    by: ['accountId'], where: { ...where, date: range(scope) }, _count: true, _min: { date: true }, _max: { date: true },
  })
  const overall = await db.transaction.groupBy({ by: ['accountId'], where, _max: { date: true } })
  const until = today < scope.periodEnd ? today : scope.periodEnd
  const tierEvidence = statementIntervalCoverageEnabled() ? await loadTierEvidence(db, userId, scope) : null
  return accounts.map(account => {
    const observed = period.find(p => p.accountId === account.id)
    const latest = overall.find(p => p.accountId === account.id)?._max.date
    const last = observed?._max.date ? day(observed._max.date) : null
    const base: AccountObservedCoverage = {
      accountId: account.id, accountName: account.name, currency: account.currency,
      rowCountInPeriod: observed?._count ?? 0, earliestTxDateInPeriod: observed?._min.date ? day(observed._min.date) : null,
      latestTxDateInPeriod: last, latestTxDateOverall: latest ? day(latest) : null,
      lastImportAt: account.lastImportAt?.toISOString() ?? null, hasZeroRowsInPeriod: !observed,
      hasTrailingGap: until >= scope.periodStart && (!last || last < until), reconciliationNote,
    }
    if (!tierEvidence) return base
    const evidence = tierEvidence.get(account.id) ?? { headers: [], statementMonths: {} }
    const resolved = resolveCoverageTier(scope, evidence)
    return {
      ...base,
      statementIntervalTier: resolved.tier,
      statementInterval: resolved.statementInterval,
      statementIntervalUnknown: resolved.unknown,
    }
  })
}
