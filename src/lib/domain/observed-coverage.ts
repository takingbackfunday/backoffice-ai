import type { StatementPeriodStatus } from '@/generated/prisma/client'
import { day, ownedAccounts, range, type Scope, type Tx } from './scope'
import { statementIntervalCoverageEnabled } from './review-pilot'
import type { CoverageTier, StatementCloseRef, StatementEvidenceBreakdown, StatementIntervalCoverage } from './coverage-tier'

export type { CoverageEvidence, CoverageTier, StatementCloseRef, StatementEvidenceBreakdown, StatementIntervalCoverage, StatementIntervalSource, StatementPeriodStatusName } from './coverage-tier'
export { coverageEvidence, isFullyBankReconciled, statementEvidenceNote, tierNote } from './coverage-tier'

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
 * The tier is a legacy coverage signal only: `statementEvidence` (Slice D1,
 * canonical evidence-status SDD) is authoritative for bank-reconciliation
 * claims, and month resolution is strict (MISMATCHED > RECONCILED >
 * OWNER_ATTESTED > unresolved) so overlapping closes count once per month.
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
  /** Canonical evidence breakdown (Slice D1). Present whenever the coverage
   * flag is on, even for partial coverage; absent means basis unknown. */
  statementEvidence?: StatementEvidenceBreakdown
  /** Every close covering a month that >1 distinct close covers, collected
   * before precedence collapse. Present only when such an overlap exists;
   * consumers must let the owner choose a close, never combine totals. */
  overlappingCloses?: StatementCloseRef[]
  /** The sole close covering the first mismatched month, when exactly one
   * distinct close covers it. Lets Review link straight to that close;
   * absent when overlapping closes must be chosen between instead. */
  mismatchedClose?: StatementCloseRef
  /** True only when STATEMENT_INTERVAL_COVERAGE_ENABLED is off: tier,
   * interval, evidence and overlap fields are omitted (never zero counts). */
  evidenceBasisUnavailable?: boolean
  /** ISO timestamp when the account is archived; null when active. Absent on
   * legacy synthesized rows (unknown, not "active"). */
  archivedAt?: string | null
  institutionName?: string | null
  /** Owner-supplied distinguishing hint (trimmed, non-empty), else null. */
  bankAccountHint?: string | null
  /** Display reference: the trimmed hint, else `#` + last 6 of the account id
   * (mirrors `accountRef` in components/bank-accounts/account-ref.ts). */
  accountRef?: string
}

export interface TierInterval {
  periodStart: string
  periodEnd: string
}

export interface TierEvidence {
  /** Dated statement headers for the account (periodStart <= periodEnd). */
  headers: TierInterval[]
  /** Overlapping scope months: 'YYYY-MM' → StatementPeriod status, already
   * collapsed across closes by `statementMonthPrecedence`. */
  statementMonths: Record<string, StatementPeriodStatus>
  /** Every scoped statement period for the account, before collapse.
   * Optional so hand-built evidence literals stay valid. */
  closes?: StatementCloseRef[]
}

// Canonical evidence-status precedence (sdd-canonical-evidence-status.md):
// strict order MISMATCHED > RECONCILED > OWNER_ATTESTED > unresolved, so a
// month covered by both a reconciliation and an attestation counts as
// bank-reconciled regardless of read order. The legacy reconciled *tier*
// still treats RECONCILED and OWNER_ATTESTED as equally covering.
const statementMonthPrecedence: Record<StatementPeriodStatus, number> = {
  UNVERIFIED: 0, NEEDS_REVIEW: 0,
  OWNER_ATTESTED: 1, RECONCILED: 2,
  MISMATCHED: 3,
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

const byCloseRef = (a: StatementCloseRef, b: StatementCloseRef) =>
  a.period.localeCompare(b.period) || a.closeId.localeCompare(b.closeId) || a.periodId.localeCompare(b.periodId)

/**
 * Pure canonical breakdown: count each scoped month once by its resolved
 * status. NEEDS_REVIEW, UNVERIFIED and absent months are all unresolved;
 * headers never affect these counts. Buckets always sum to `months`.
 */
export function resolveStatementEvidence(scope: Scope, evidence: TierEvidence): StatementEvidenceBreakdown {
  const months = scopeMonths(scope)
  const breakdown: StatementEvidenceBreakdown = { months: months.length, bankReconciled: 0, ownerAttested: 0, mismatched: 0, unresolved: 0 }
  for (const month of months) {
    const status = evidence.statementMonths[month]
    if (status === 'RECONCILED') breakdown.bankReconciled += 1
    else if (status === 'OWNER_ATTESTED') breakdown.ownerAttested += 1
    else if (status === 'MISMATCHED') breakdown.mismatched += 1
    else breakdown.unresolved += 1
  }
  return breakdown
}

/** Closures covering months that more than one distinct close covers. */
function overlappingClosesOf(evidence: TierEvidence): StatementCloseRef[] | undefined {
  const byMonth = new Map<string, StatementCloseRef[]>()
  for (const close of evidence.closes ?? []) {
    const rows = byMonth.get(close.period) ?? []
    rows.push(close)
    byMonth.set(close.period, rows)
  }
  const overlapping = [...byMonth.values()]
    .filter(rows => new Set(rows.map(r => r.closeId)).size > 1)
    .flat()
  return overlapping.length ? overlapping.sort(byCloseRef) : undefined
}

/** The sole close ref for the first mismatched scope month, if unambiguous. */
function mismatchedCloseOf(scope: Scope, evidence: TierEvidence): StatementCloseRef | undefined {
  const month = scopeMonths(scope).find(m => evidence.statementMonths[m] === 'MISMATCHED')
  if (!month) return undefined
  const rows = (evidence.closes ?? []).filter(c => c.period === month)
  return new Set(rows.map(r => r.closeId)).size === 1 ? [...rows].sort(byCloseRef)[0] : undefined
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
    select: { id: true, closeId: true, accountId: true, period: true, status: true },
    // Deterministic read order: precedence collapse and overlap lists must
    // not depend on storage order (Slice D1).
    orderBy: [{ closeId: 'asc' }, { period: 'asc' }, { id: 'asc' }],
  })
  const byAccount = new Map<string, TierEvidence>()
  const bucket = (accountId: string): TierEvidence => {
    let entry = byAccount.get(accountId)
    if (!entry) { entry = { headers: [], statementMonths: {}, closes: [] }; byAccount.set(accountId, entry) }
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
    const entry = bucket(p.accountId)
    // Collect every close before collapsing so overlaps stay visible.
    entry.closes?.push({ closeId: p.closeId, periodId: p.id, period: p.period, status: p.status })
    const current = entry.statementMonths[p.period]
    if (!current || statementMonthPrecedence[p.status] > statementMonthPrecedence[current]) {
      entry.statementMonths[p.period] = p.status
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
    const hint = account.bankAccountHint?.trim() ? account.bankAccountHint.trim() : null
    const base: AccountObservedCoverage = {
      accountId: account.id, accountName: account.name, currency: account.currency,
      rowCountInPeriod: observed?._count ?? 0, earliestTxDateInPeriod: observed?._min.date ? day(observed._min.date) : null,
      latestTxDateInPeriod: last, latestTxDateOverall: latest ? day(latest) : null,
      lastImportAt: account.lastImportAt?.toISOString() ?? null, hasZeroRowsInPeriod: !observed,
      hasTrailingGap: until >= scope.periodStart && (!last || last < until), reconciliationNote,
      archivedAt: account.archivedAt?.toISOString() ?? null,
      institutionName: account.institution?.name ?? null,
      bankAccountHint: hint,
      accountRef: hint ?? `#${account.id.slice(-6)}`,
    }
    // Flag off (Slice D1): one honest mechanism — mark the basis unavailable
    // and omit every tier/evidence field rather than emitting zero counts
    // that would read as missing statements.
    if (!tierEvidence) return { ...base, evidenceBasisUnavailable: true }
    const evidence = tierEvidence.get(account.id) ?? { headers: [], statementMonths: {}, closes: [] }
    const resolved = resolveCoverageTier(scope, evidence)
    const overlappingCloses = overlappingClosesOf(evidence)
    const mismatchedClose = mismatchedCloseOf(scope, evidence)
    return {
      ...base,
      statementIntervalTier: resolved.tier,
      statementInterval: resolved.statementInterval,
      statementIntervalUnknown: resolved.unknown,
      statementEvidence: resolveStatementEvidence(scope, evidence),
      ...(overlappingCloses ? { overlappingCloses } : {}),
      ...(mismatchedClose ? { mismatchedClose } : {}),
    }
  })
}
