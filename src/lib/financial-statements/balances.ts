/**
 * Dated balance anchors and roll-forward ties (SDD §4).
 *
 * `AccountAnchorInput.date` is a UTC calendar day and the balance is *at the
 * end of that day*. `balanceAt(D)` takes the nearest anchor and rolls ledger
 * activity to `D` exactly — this is how a card cycle closing on the 18th
 * produces an exact month-end balance without interpolation.
 *
 * Pure, integer cents, no I/O.
 */

import {
  AccountAnchorInput,
  ActivityRow,
  AnchorConflict,
  BalanceAtResult,
  BalanceProvenance,
  Cents,
  RollForwardCheck,
  StatementPeriodInput,
  sumCents,
} from './types'

// ── UTC calendar-day helpers (dates are `YYYY-MM-DD`) ──────────────────────

export function isoFromUtc(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10)
}

export function toUtcMs(date: string): number {
  return Date.parse(`${date}T00:00:00Z`)
}

export function addDays(date: string, days: number): string {
  return isoFromUtc(toUtcMs(date) + days * 86_400_000)
}

export function daysBetween(from: string, to: string): number {
  return Math.round((toUtcMs(to) - toUtcMs(from)) / 86_400_000)
}

/** Last day of the calendar month containing `date`. */
export function monthEnd(date: string): string {
  const [year, month] = date.split('-').map(Number)
  return isoFromUtc(Date.UTC(year, month, 0))
}

export function isMonthEnd(date: string): boolean {
  return monthEnd(date) === date
}

/** Last day of the month before `date`'s month. */
export function previousMonthEnd(date: string): string {
  const [year, month] = date.split('-').map(Number)
  return isoFromUtc(Date.UTC(year, month - 1, 0))
}

/** `YYYY-MM` of a `YYYY-MM-DD` date. */
export function monthKey(date: string): string {
  return date.slice(0, 7)
}

/** Month-end date of a `YYYY-MM` period key. */
export function periodMonthEnd(period: string): string {
  return monthEnd(`${period}-01`)
}

/** Prior fiscal year end for a set: `(fiscalYear - 1)-12-31`. */
export function priorYearEnd(fiscalYear: number): string {
  return `${fiscalYear - 1}-12-31`
}

/** Safe "same day last year": Feb-29 steps back to Feb-28. */
export function minusOneYear(date: string): string {
  const [year, month, day] = date.split('-').map(Number)
  const candidate = new Date(Date.UTC(year - 1, month - 1, day))
  if (candidate.getUTCMonth() !== month - 1) return isoFromUtc(Date.UTC(year - 1, month, 0))
  return isoFromUtc(candidate.getTime())
}

/** `PRIOR_YTD` range over `[(Y−1)-01-01, asOfDate − 1y]` (Feb-29 safe). */
export function priorYearToDateRange(asOfDate: string): { from: string; to: string } {
  return { from: `${Number(asOfDate.slice(0, 4)) - 1}-01-01`, to: minusOneYear(asOfDate) }
}

/** `PRIOR_FY` P&L range: the full prior calendar year. */
export function priorFiscalYearRange(fiscalYear: number): { from: string; to: string } {
  return { from: `${fiscalYear - 1}-01-01`, to: `${fiscalYear - 1}-12-31` }
}

// ── Activity windows ────────────────────────────────────────────────────────

/**
 * Sum of activity with `from < date <= to` (half-open at the start, inclusive
 * at the end), matching "an anchor holds the balance at the end of its day".
 */
export function activityBetween(rows: ActivityRow[], from: string, to: string): { totalCents: Cents; count: number } {
  let totalCents = 0
  let count = 0
  for (const row of rows) {
    if (row.date > from && row.date <= to) {
      totalCents += row.amountCents
      count += 1
    }
  }
  return { totalCents, count }
}

export function activityForAccount(rows: ActivityRow[], accountId: string): ActivityRow[] {
  return rows.filter(row => row.accountId === accountId)
}

// ── Anchors ─────────────────────────────────────────────────────────────────

/**
 * The existing `service.ts` blank-period predicate: a period counts as
 * *entered* only when evidence, lines, activity or balances exist.
 */
export function isEnteredStatementPeriod(period: {
  sourceEvidence: string | null
  statementActivityCents: Cents
  openingBalanceCents: Cents
  closingBalanceCents: Cents
  lineCount: number
}): boolean {
  return Boolean(period.sourceEvidence?.trim()) ||
    period.lineCount > 0 ||
    period.statementActivityCents !== 0 ||
    period.openingBalanceCents !== 0 ||
    period.closingBalanceCents !== 0
}

/**
 * Read entered statement periods through as anchors with no copying: the
 * opening balance sits at the last day of the previous month and the closing
 * balance at the last day of the period.
 */
export function anchorsFromStatementPeriods(periods: StatementPeriodInput[]): AccountAnchorInput[] {
  const anchors: AccountAnchorInput[] = []
  for (const period of periods) {
    if (!isEnteredStatementPeriod(period)) continue
    const closingDate = periodMonthEnd(period.period)
    anchors.push({
      id: `period:${period.accountId}:${period.period}:opening`,
      accountId: period.accountId,
      date: previousMonthEnd(`${period.period}-01`),
      balanceCents: period.openingBalanceCents,
      source: 'STATEMENT',
      evidence: period.sourceEvidence,
      periodStatus: period.status,
    })
    anchors.push({
      id: `period:${period.accountId}:${period.period}:closing`,
      accountId: period.accountId,
      date: closingDate,
      balanceCents: period.closingBalanceCents,
      source: 'STATEMENT',
      evidence: period.sourceEvidence,
      periodStatus: period.status,
    })
  }
  return anchors
}

/** Two anchors on the same account and date with different values conflict. */
export function detectAnchorConflicts(anchors: AccountAnchorInput[]): AnchorConflict[] {
  const byKey = new Map<string, AccountAnchorInput[]>()
  for (const anchor of anchors) {
    const key = `${anchor.accountId}:${anchor.date}`
    const list = byKey.get(key)
    if (list) list.push(anchor)
    else byKey.set(key, [anchor])
  }
  const conflicts: AnchorConflict[] = []
  for (const [key, list] of byKey) {
    const values = [...new Set(list.map(anchor => anchor.balanceCents))]
    if (values.length > 1) {
      const [accountId, date] = key.split(':')
      conflicts.push({ accountId, date, balancesCents: values.sort((a, b) => a - b) })
    }
  }
  return conflicts.sort((a, b) => a.accountId.localeCompare(b.accountId) || a.date.localeCompare(b.date))
}

export function anchorsForAccount(anchors: AccountAnchorInput[], accountId: string): AccountAnchorInput[] {
  return anchors
    .filter(anchor => anchor.accountId === accountId)
    .sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id))
}

/**
 * Nearest anchor to `D`; on a tie prefers the anchor at or before `D`. When
 * several anchors share a date the first (by id) is used — conflicts are
 * reported separately and never silently averaged.
 */
export function nearestAnchor(anchors: AccountAnchorInput[], accountId: string, date: string): AccountAnchorInput | null {
  const list = anchorsForAccount(anchors, accountId)
  if (list.length === 0) return null
  let best = list[0]
  let bestDistance = Math.abs(daysBetween(best.date, date))
  for (const anchor of list.slice(1)) {
    const distance = Math.abs(daysBetween(anchor.date, date))
    if (distance < bestDistance) {
      best = anchor
      bestDistance = distance
      continue
    }
    // Tie: prefer the anchor at or before the target date.
    if (distance === bestDistance && anchor.date <= date && best.date > date) best = anchor
  }
  return best
}

// ── balanceAt ───────────────────────────────────────────────────────────────

/**
 * Exact balance at `D` from the nearest anchor `A` at date `a`:
 *   - `a <= D` → `A + Σ activity(a, D]`
 *   - `a >  D` → `A − Σ activity(D, a]`
 * With no anchor at all the balance falls back to `Σ activity(≤ D]` from zero
 * and the provenance says `noAnchor` — readiness raises ANCHOR_MISSING.
 */
export function balanceAt(
  accountId: string,
  date: string,
  anchors: AccountAnchorInput[],
  activity: ActivityRow[],
): BalanceAtResult {
  const rows = activityForAccount(activity, accountId)
  const anchor = nearestAnchor(anchors, accountId, date)
  if (!anchor) {
    const total = sumCents(rows.filter(row => row.date <= date).map(row => row.amountCents))
    return {
      accountId,
      date,
      balanceCents: total,
      provenance: { anchorId: null, anchorDate: null, rowsRolled: rows.filter(row => row.date <= date).length, daysFromAnchor: 0, noAnchor: true },
    }
  }
  let balanceCents = anchor.balanceCents
  let rowsRolled = 0
  if (anchor.date <= date) {
    const rolled = activityBetween(rows, anchor.date, date)
    balanceCents += rolled.totalCents
    rowsRolled = rolled.count
  } else {
    const rolled = activityBetween(rows, date, anchor.date)
    balanceCents -= rolled.totalCents
    rowsRolled = rolled.count
  }
  const provenance: BalanceProvenance = {
    anchorId: anchor.id,
    anchorDate: anchor.date,
    rowsRolled,
    daysFromAnchor: Math.abs(daysBetween(anchor.date, date)),
    noAnchor: false,
  }
  return { accountId, date, balanceCents, provenance }
}

// ── Roll-forward ties ───────────────────────────────────────────────────────

/**
 * For each pair of consecutive anchors per account, check
 * `A₁ + Σ activity(a₁, a₂] = A₂` to the cent. Only pairs whose span touches
 * `[windowFrom, windowTo]` are returned, so a close does not chase history
 * outside `[O − 45d, D + 45d]`.
 */
export function rollForwardChecks(
  anchors: AccountAnchorInput[],
  activity: ActivityRow[],
  windowFrom: string,
  windowTo: string,
): RollForwardCheck[] {
  const checks: RollForwardCheck[] = []
  const accountIds = [...new Set(anchors.map(anchor => anchor.accountId))].sort()
  for (const accountId of accountIds) {
    const list = anchorsForAccount(anchors, accountId)
    const rows = activityForAccount(activity, accountId)
    for (let index = 0; index + 1 < list.length; index += 1) {
      const first = list[index]
      const second = list[index + 1]
      if (second.date < windowFrom || first.date >= windowTo) continue
      const rolled = activityBetween(rows, first.date, second.date)
      const expectedClosingCents = first.balanceCents + rolled.totalCents
      const differenceCents = second.balanceCents - expectedClosingCents
      const doubled = 2 * rolled.totalCents
      const signSuspicion = rolled.totalCents !== 0 &&
        Math.abs(Math.abs(differenceCents) - Math.abs(doubled)) <= Math.max(100, Math.abs(doubled) * 0.01)
      checks.push({
        accountId,
        from: first.date,
        to: second.date,
        openingCents: first.balanceCents,
        activityCents: rolled.totalCents,
        expectedClosingCents,
        actualClosingCents: second.balanceCents,
        differenceCents,
        ties: differenceCents === 0,
        signSuspicion,
      })
    }
  }
  return checks.sort((a, b) => a.accountId.localeCompare(b.accountId) || a.from.localeCompare(b.from))
}
