/**
 * Ledger lines — the single aggregation input for every finance surface (SDD §3.9).
 *
 * An unsplit transaction yields exactly one line; a transaction with split rows
 * yields one line per split and none for the parent (`lineId = transactionId`,
 * or `${transactionId}:${splitId}`). Every module that aggregates by category
 * or project reads lines, not transactions.
 *
 * Pure: this module never touches the database. `loadLedgerLines()` accepts
 * already-fetched rows whose amounts are integer cents, so the same expansion
 * serves the app, MCP, tests and Checkpoint E — which runs before the split
 * writers exist (`splits` omitted/empty means `lines = transactions`).
 *
 * Trust model: a transaction is a split row iff it has at least one split row,
 * and `Σ split.amount = transaction.amount` (the split write path enforces it;
 * this module does not re-validate per-row sums on the hot read path).
 */

import { assertCents, type Cents } from '@/lib/tax-close/types'

/** SDD §3.9 ledger-line contract — serializable, database-free. */
export type LedgerLine = {
  /** `transactionId`, or `${transactionId}:${splitId}` for a split line. */
  lineId: string
  transactionId: string
  splitId: string | null
  accountId: string
  /** UTC calendar day, `YYYY-MM-DD`. */
  date: string
  /** Signed integer cents; the sign is part of the value (mixed signs allowed). */
  amountCents: Cents
  categoryId: string | null
  workspaceId: string | null
  payeeId: string | null
  description: string
}

/** A fetched split row, already converted to integer cents at the DB boundary. */
export type LedgerLineSplitSource = {
  id: string
  amountCents: Cents
  categoryId: string | null
  workspaceId: string | null
  /** Present on debt-split lines; kept on the writer's row, not on the ledger line. */
  debtId?: string | null
  sortOrder?: number
  notes?: string | null
}

/** A fetched transaction row, already converted to integer cents at the DB boundary. */
export type LedgerLineSource = {
  transactionId: string
  accountId: string
  /** UTC calendar day, `YYYY-MM-DD`. */
  date: string
  amountCents: Cents
  categoryId: string | null
  workspaceId: string | null
  payeeId: string | null
  description: string
  /**
   * Split rows. Omitted or empty => the transaction is unsplit and yields one
   * line itself. When non-empty the parent yields none.
   */
  splits?: readonly LedgerLineSplitSource[]
}

/** `transactionId`, or `${transactionId}:${splitId}` for a split line. */
export function ledgerLineId(transactionId: string, splitId: string | null | undefined): string {
  return splitId ? `${transactionId}:${splitId}` : transactionId
}

/**
 * Canonical split order: `sortOrder` ASC, then `id` ASC. Writers persist the
 * UI order as `sortOrder` 0..n-1 (see `assignSplitSortOrder`); readers use this
 * deterministic order so the same fixture always expands identically.
 */
export function orderSplitLines<T extends { sortOrder?: number; id: string }>(lines: readonly T[]): T[] {
  return [...lines].sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || a.id.localeCompare(b.id))
}

/**
 * Expand one transaction row into its ledger lines: the row itself when it has
 * no split rows, otherwise one line per split (parent excluded). Split lines
 * carry the parent's account/date/payee/description and the split's
 * category/workspace; amounts keep their exact sign.
 */
export function expandLedgerLine(source: LedgerLineSource): LedgerLine[] {
  assertCents(source.amountCents, 'transaction amount')

  const splitRows = source.splits ?? []
  if (splitRows.length === 0) {
    return [{
      lineId: source.transactionId,
      transactionId: source.transactionId,
      splitId: null,
      accountId: source.accountId,
      date: source.date,
      amountCents: source.amountCents,
      categoryId: source.categoryId,
      workspaceId: source.workspaceId,
      payeeId: source.payeeId,
      description: source.description,
    }]
  }

  return orderSplitLines(splitRows).map((split) => {
    assertCents(split.amountCents, 'split amount')
    return {
      lineId: ledgerLineId(source.transactionId, split.id),
      transactionId: source.transactionId,
      splitId: split.id,
      accountId: source.accountId,
      date: source.date,
      amountCents: split.amountCents,
      categoryId: split.categoryId,
      workspaceId: split.workspaceId,
      payeeId: source.payeeId,
      description: source.description,
    }
  })
}

/**
 * Expand rows into ledger lines, preserving input row order. This is the one
 * aggregation input: consumers pass transactions with their split rows (empty
 * or omitted when absent) and receive exactly the lines to aggregate.
 */
export function loadLedgerLines(sources: readonly LedgerLineSource[]): LedgerLine[] {
  return sources.flatMap(expandLedgerLine)
}
