/**
 * Rule 1 — Reconcile by statement period.
 *
 * Verify `opening + signed statement activity = closing`, match statement
 * lines to ledger entries, and explain every ledger difference with itemized
 * timing items. Equal net totals alone are NOT sufficient: an omitted debit
 * and an omitted credit can cancel each other out, so entry-level matching is
 * required in addition to the balance equation.
 *
 * A missing statement stays `unverified`, even in a zero-activity month.
 */

import { Cents, TaxCloseError, assertCents, sumCents } from './types'

export type ReconciliationStatus = 'unverified' | 'reconciled' | 'needs_review' | 'mismatched'

export type StatementLineInput = {
  id: string
  /** Calendar date, `YYYY-MM-DD`. */
  date: string
  /** Signed amount normalized to the account's own sign convention. */
  amountCents: Cents
  reference?: string | null
  /** Explicit link to a ledger entry, when the import already knows it. */
  transactionId?: string | null
}

export type LedgerEntryInput = {
  id: string
  date: string
  amountCents: Cents
}

export type TimingItemInput = {
  id?: string | null
  amountCents: Cents
  reason: string
  /** Set once the item clears against a ledger entry. */
  clearedByTransactionId?: string | null
}

export type StatementPeriodInput = {
  accountId: string
  /** `YYYY-MM`. */
  period: string
  currency: string
  openingBalanceCents: Cents
  closingBalanceCents: Cents
  lines: StatementLineInput[]
  timingItems?: TimingItemInput[]
}

export type ReconcileInput = {
  /** Omit (or pass null) when no statement has been supplied for the period. */
  statement?: StatementPeriodInput | null
  ledgerEntries: LedgerEntryInput[]
  /** True when a later import touched a previously reconciled period. */
  reviewRequired?: boolean
}

export type ReconcileMatch = { statementLineId: string; ledgerEntryId: string }

export type TimingItemResult = {
  id: string | null
  amountCents: Cents
  reason: string
  cleared: boolean
  /** Ledger entry this item explains or clears, if any. */
  explainsLedgerEntryId: string | null
}

export type ReconcileResult = {
  status: ReconciliationStatus
  statementProvided: boolean
  statementActivityCents: Cents
  expectedClosingCents: Cents
  balanceDifferenceCents: Cents
  balanceTies: boolean
  matches: ReconcileMatch[]
  unmatchedStatementLineIds: string[]
  unmatchedLedgerEntryIds: string[]
  timingItems: TimingItemResult[]
  /** Ledger net minus statement net minus documented timing items. */
  unexplainedDifferenceCents: Cents
  reasons: string[]
}

const byId = (a: { id: string }, b: { id: string }) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)

export function reconcilePeriod(input: ReconcileInput): ReconcileResult {
  const ledgerEntries = [...input.ledgerEntries].sort(byId)
  for (const entry of ledgerEntries) assertCents(entry.amountCents, `ledger ${entry.id} amount`)

  const statement = input.statement ?? null
  if (!statement) {
    return {
      status: 'unverified',
      statementProvided: false,
      statementActivityCents: 0,
      expectedClosingCents: 0,
      balanceDifferenceCents: 0,
      balanceTies: false,
      matches: [],
      unmatchedStatementLineIds: [],
      unmatchedLedgerEntryIds: ledgerEntries.map(entry => entry.id),
      timingItems: [],
      unexplainedDifferenceCents: 0,
      reasons: ['missing_statement'],
    }
  }

  for (const line of statement.lines) assertCents(line.amountCents, `statement ${line.id} amount`)
  for (const item of statement.timingItems ?? []) assertCents(item.amountCents, 'timing item amount')

  const statementActivityCents = sumCents(statement.lines.map(line => line.amountCents))
  const expectedClosingCents = statement.openingBalanceCents + statementActivityCents
  const balanceDifferenceCents = statement.closingBalanceCents - expectedClosingCents
  const balanceTies = balanceDifferenceCents === 0

  const usedLedger = new Set<string>()
  const matches: ReconcileMatch[] = []
  const ledgerById = new Map(ledgerEntries.map(entry => [entry.id, entry]))

  // 1. Explicit links win.
  const remainingStatement = [...statement.lines].sort(byId)
  for (const line of remainingStatement) {
    if (!line.transactionId || usedLedger.has(line.transactionId) ||
        ledgerById.get(line.transactionId)?.amountCents !== line.amountCents) continue
    usedLedger.add(line.transactionId)
    matches.push({ statementLineId: line.id, ledgerEntryId: line.transactionId })
  }
  const matchedStatementIds = new Set(matches.map(match => match.statementLineId))

  // 2. Then match remaining lines to entries on exact amount + date.
  for (const line of remainingStatement) {
    if (matchedStatementIds.has(line.id) || line.transactionId) continue
    const candidate = ledgerEntries.find(entry =>
      !usedLedger.has(entry.id) && entry.amountCents === line.amountCents && entry.date === line.date)
    if (!candidate) continue
    usedLedger.add(candidate.id)
    matchedStatementIds.add(line.id)
    matches.push({ statementLineId: line.id, ledgerEntryId: candidate.id })
  }

  const unmatchedStatementLineIds = statement.lines.filter(line => !matchedStatementIds.has(line.id)).map(line => line.id).sort()
  const unmatchedLedgerEntryIds = ledgerEntries.filter(entry => !usedLedger.has(entry.id)).map(entry => entry.id)

  // 3. Timing items explain unmatched entries or documented differences.
  const timingItems: TimingItemResult[] = []
  const unexplainedLedger = new Set(unmatchedLedgerEntryIds)
  for (const item of statement.timingItems ?? []) {
    const cleared = Boolean(item.clearedByTransactionId && unexplainedLedger.has(item.clearedByTransactionId) &&
      ledgerById.get(item.clearedByTransactionId)?.amountCents === item.amountCents)
    let explainsLedgerEntryId: string | null = null
    if (cleared && item.clearedByTransactionId) {
      explainsLedgerEntryId = item.clearedByTransactionId
    } else if (!item.clearedByTransactionId) {
      // An outstanding item documents a ledger-only difference; bind it to one
      // unmatched entry of the same amount so the residual is not double-counted.
      const candidate = [...unexplainedLedger].find(id => ledgerById.get(id)?.amountCents === item.amountCents)
      if (candidate) explainsLedgerEntryId = candidate
    }
    if (explainsLedgerEntryId) {
      unexplainedLedger.delete(explainsLedgerEntryId)
    }
    timingItems.push({
      id: item.id ?? null,
      amountCents: item.amountCents,
      reason: item.reason,
      cleared,
      explainsLedgerEntryId,
    })
  }

  const timingNet = sumCents((statement.timingItems ?? []).map(item => item.amountCents))
  const ledgerNet = sumCents(ledgerEntries.map(entry => entry.amountCents))
  const unexplainedDifferenceCents = ledgerNet - statementActivityCents - timingNet

  const reasons: string[] = []
  if (!balanceTies) reasons.push('balance_mismatch')
  if (unmatchedStatementLineIds.length > 0) reasons.push('unmatched_statement_lines')
  if (unexplainedLedger.size > 0) reasons.push('unmatched_ledger_entries')
  if (timingItems.some(item => !item.explainsLedgerEntryId)) reasons.push('unmatched_timing_items')
  if (unexplainedDifferenceCents !== 0) reasons.push('unexplained_difference')

  let status: ReconciliationStatus
  if (input.reviewRequired) {
    status = 'needs_review'
  } else if (reasons.length > 0) {
    status = 'mismatched'
  } else {
    status = 'reconciled'
  }

  if (status === 'needs_review' && reasons.length === 0) reasons.push('review_required')

  return {
    status,
    statementProvided: true,
    statementActivityCents,
    expectedClosingCents,
    balanceDifferenceCents,
    balanceTies,
    matches,
    unmatchedStatementLineIds,
    unmatchedLedgerEntryIds,
    timingItems,
    unexplainedDifferenceCents,
    reasons,
  }
}

/** A zero-activity month still needs a statement to be reconciled. */
export function isReconciled(result: ReconcileResult): boolean {
  if (result.status !== 'reconciled') return false
  if (!result.statementProvided) throw new TaxCloseError('reconciled result must have a statement')
  return true
}
