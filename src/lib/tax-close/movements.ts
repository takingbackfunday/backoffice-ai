/**
 * Movement matching — link the two legs of a transfer or a card settlement.
 *
 * Propose only unique exact opposite pairs across accounts in one currency.
 * Unequal and ambiguous legs remain for manual review.
 */

import { Cents, assertCents } from './types'

export type MovementLegKind = 'transfer' | 'card_settlement' | 'unknown'

export type MovementLeg = {
  transactionId: string
  accountId: string
  currency: string
  /** Calendar date, `YYYY-MM-DD`. */
  date: string
  amountCents: Cents
  hasSplits: boolean
  kind?: MovementLegKind
}

export type ProposedMatchKind = 'TRANSFER' | 'CARD_SETTLEMENT'

export type ProposedMatch = {
  kind: ProposedMatchKind
  fromTransactionId: string
  toTransactionId: string
  matchedCents: Cents
  /** Unmatched remainder of the larger leg, signed like that leg. */
  remainderCents: Cents
}

export type MovementMatchResult = {
  matches: ProposedMatch[]
  unmatchedTransactionIds: string[]
}

const MS_PER_DAY = 86_400_000
const dateMs = (value: string) => Date.parse(`${value}T00:00:00Z`)

export function classifyMovementKind(fromCard: boolean, toCard: boolean): ProposedMatchKind {
  return !fromCard && toCard ? 'CARD_SETTLEMENT' : 'TRANSFER'
}

/**
 * Each leg must have exactly one eligible counterpart, in both directions.
 */
export function proposeMovementMatches(
  legs: MovementLeg[],
  options: { windowDays?: number; onlyFromTransactionId?: string } = {},
): MovementMatchResult {
  const windowDays = options.windowDays ?? 5
  for (const leg of legs) assertCents(leg.amountCents, `leg ${leg.transactionId} amount`)

  const ordered = [...legs].sort((a, b) => dateMs(a.date) - dateMs(b.date) || a.transactionId.localeCompare(b.transactionId))
  const consumed = new Set<string>()
  const matches: ProposedMatch[] = []

  const withinWindow = (a: MovementLeg, b: MovementLeg) =>
    Math.abs(dateMs(a.date) - dateMs(b.date)) / MS_PER_DAY <= windowDays
  const counterparts = (a: MovementLeg) => ordered.filter(b =>
    b.accountId !== a.accountId && b.currency === a.currency &&
    b.amountCents === -a.amountCents && withinWindow(a, b))

  for (const from of ordered) {
    if (from.amountCents >= 0) continue
    // For a single confirmation, still count *all* possible legs on both sides.
    if (options.onlyFromTransactionId !== undefined && from.transactionId !== options.onlyFromTransactionId) continue
    const candidates = counterparts(from)
    if (candidates.length !== 1) continue
    const [to] = candidates
    if (counterparts(to).length !== 1) continue
    // Uniqueness is settled before this check on purpose: a split
    // counterpart must keep the other leg ambiguous in both directions.
    if (from.hasSplits || to.hasSplits) continue
    consumed.add(from.transactionId)
    consumed.add(to.transactionId)
    matches.push({
      kind: classifyMovementKind(from.kind === 'card_settlement', to.kind === 'card_settlement'),
      fromTransactionId: from.transactionId,
      toTransactionId: to.transactionId,
      matchedCents: -from.amountCents,
      remainderCents: 0,
    })
  }

  return {
    matches,
    unmatchedTransactionIds: ordered.filter(leg => !consumed.has(leg.transactionId)).map(leg => leg.transactionId),
  }
}
