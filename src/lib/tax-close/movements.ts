/**
 * Movement matching — link the two legs of a transfer or a card settlement.
 *
 * Pure logic, no Prisma I/O. Two legs match when they sit in opposite
 * directions (one inflow, one outflow), within a small date window, and share
 * an amount. An exact match consumes both legs; a partial match consumes the
 * smaller leg fully and leaves the remainder visible on the larger one, per the
 * SDD's "leave any unmatched remainder visible".
 */

import { Cents, assertCents } from './types'

export type MovementLegKind = 'transfer' | 'card_settlement' | 'unknown'

export type MovementLeg = {
  transactionId: string
  accountId: string
  /** Calendar date, `YYYY-MM-DD`. */
  date: string
  amountCents: Cents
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

function classifyKind(a: MovementLeg, b: MovementLeg): ProposedMatchKind {
  return a.kind === 'card_settlement' && b.kind === 'card_settlement' ? 'CARD_SETTLEMENT' : 'TRANSFER'
}

/**
 * Propose matches deterministically: exact opposite amounts first (smallest
 * date gap wins), then partial matches for the largest remaining legs.
 */
export function proposeMovementMatches(
  legs: MovementLeg[],
  options: { windowDays?: number } = {},
): MovementMatchResult {
  const windowDays = options.windowDays ?? 5
  for (const leg of legs) assertCents(leg.amountCents, `leg ${leg.transactionId} amount`)

  const ordered = [...legs].sort((a, b) => dateMs(a.date) - dateMs(b.date) || a.transactionId.localeCompare(b.transactionId))
  const consumed = new Set<string>()
  const matches: ProposedMatch[] = []

  const withinWindow = (a: MovementLeg, b: MovementLeg) =>
    Math.abs(dateMs(a.date) - dateMs(b.date)) / MS_PER_DAY <= windowDays
  const opposite = (a: MovementLeg, b: MovementLeg) => (a.amountCents < 0) !== (b.amountCents < 0)

  // Pass 1 — exact opposite amounts.
  for (const a of ordered) {
    if (consumed.has(a.transactionId)) continue
    const candidates = ordered.filter(b =>
      !consumed.has(b.transactionId) && b.transactionId !== a.transactionId &&
      opposite(a, b) && b.amountCents === -a.amountCents && withinWindow(a, b))
    if (candidates.length === 0) continue
    candidates.sort((x, y) => Math.abs(dateMs(a.date) - dateMs(x.date)) - Math.abs(dateMs(a.date) - dateMs(y.date)) || x.transactionId.localeCompare(y.transactionId))
    const b = candidates[0]
    consumed.add(a.transactionId)
    consumed.add(b.transactionId)
    matches.push({ kind: classifyKind(a, b), fromTransactionId: a.transactionId, toTransactionId: b.transactionId, matchedCents: Math.abs(a.amountCents), remainderCents: 0 })
  }

  // Pass 2 — partial matches between opposite legs of unequal size.
  const remaining = ordered.filter(leg => !consumed.has(leg.transactionId))
  for (const a of remaining) {
    if (consumed.has(a.transactionId)) continue
    const candidates = remaining.filter(b =>
      !consumed.has(b.transactionId) && b.transactionId !== a.transactionId && opposite(a, b) && withinWindow(a, b))
    if (candidates.length === 0) continue
    candidates.sort((x, y) => Math.abs(y.amountCents) - Math.abs(x.amountCents) || x.transactionId.localeCompare(y.transactionId))
    const b = candidates[0]
    const matchedCents = Math.min(Math.abs(a.amountCents), Math.abs(b.amountCents))
    const remainderCents = Math.abs(a.amountCents) - Math.abs(b.amountCents)
    consumed.add(a.transactionId)
    consumed.add(b.transactionId)
    matches.push({
      kind: classifyKind(a, b),
      fromTransactionId: a.transactionId,
      toTransactionId: b.transactionId,
      matchedCents,
      remainderCents: a.amountCents < 0 ? -remainderCents : remainderCents,
    })
  }

  return {
    matches,
    unmatchedTransactionIds: ordered.filter(leg => !consumed.has(leg.transactionId)).map(leg => leg.transactionId),
  }
}
