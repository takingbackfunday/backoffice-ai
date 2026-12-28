import { describe, expect, it } from 'vitest'
import { MovementLeg, proposeMovementMatches } from './movements'

const leg = (over: Partial<MovementLeg> & { transactionId: string; amountCents: number }): MovementLeg => ({
  accountId: 'acct-1', currency: 'USD', date: '2025-01-10', hasSplits: false, ...over,
})

describe('proposeMovementMatches', () => {
  it('links an exact opposite pair within the window as a transfer', () => {
    const result = proposeMovementMatches([
      leg({ transactionId: 'out', amountCents: -200_000, date: '2025-01-10' }),
      leg({ transactionId: 'in', amountCents: 200_000, date: '2025-01-12', accountId: 'acct-2' }),
    ])
    expect(result.matches).toEqual([
      { kind: 'TRANSFER', fromTransactionId: 'out', toTransactionId: 'in', matchedCents: 200_000, remainderCents: 0 },
    ])
    expect(result.unmatchedTransactionIds).toEqual([])
  })

  it('classifies a bank debit and card credit as a settlement, not the purchase', () => {
    const result = proposeMovementMatches([
      leg({ transactionId: 'pay', amountCents: -200_000 }),
      leg({ transactionId: 'credit', amountCents: 200_000, accountId: 'card', kind: 'card_settlement' }),
      leg({ transactionId: 'buy', amountCents: -200_000, accountId: 'card', kind: 'card_settlement' }),
    ])
    expect(result.matches[0]).toMatchObject({ kind: 'CARD_SETTLEMENT', matchedCents: 200_000 })
    expect(result.unmatchedTransactionIds).toEqual(['buy'])
  })

  it('leaves unequal legs for manual review', () => {
    const result = proposeMovementMatches([
      leg({ transactionId: 'big', amountCents: -100_000, date: '2025-01-10' }),
      leg({ transactionId: 'small', amountCents: 60_000, date: '2025-01-11', accountId: 'acct-2' }),
    ])
    expect(result.matches).toEqual([])
    expect(result.unmatchedTransactionIds).toEqual(['big', 'small'])
  })

  it('does not match legs outside the date window', () => {
    const result = proposeMovementMatches([
      leg({ transactionId: 'out', amountCents: -200_000, date: '2025-01-01' }),
      leg({ transactionId: 'in', amountCents: 200_000, date: '2025-02-01', accountId: 'acct-2' }),
    ])
    expect(result.matches).toEqual([])
    expect(result.unmatchedTransactionIds).toEqual(['out', 'in'])
  })

  it('never matches two legs in the same direction', () => {
    const result = proposeMovementMatches([
      leg({ transactionId: 'a', amountCents: -200_000 }),
      leg({ transactionId: 'b', amountCents: -200_000 }),
    ])
    expect(result.matches).toEqual([])
  })

  it('does not break ambiguous ties by date or transaction ID', () => {
    const result = proposeMovementMatches([
      leg({ transactionId: 'out', amountCents: -200_000, date: '2025-01-10' }),
      leg({ transactionId: 'far', amountCents: 200_000, date: '2025-01-14', accountId: 'acct-2' }),
      leg({ transactionId: 'near', amountCents: 200_000, date: '2025-01-11', accountId: 'acct-2' }),
    ])
    expect(result.matches).toEqual([])
  })

  it('rejects same-account and cross-currency exact pairs', () => {
    const result = proposeMovementMatches([
      leg({ transactionId: 'out', amountCents: -200_000 }),
      leg({ transactionId: 'same-account', amountCents: 200_000 }),
      leg({ transactionId: 'different-currency', amountCents: 200_000, accountId: 'acct-2', currency: 'EUR' }),
    ])
    expect(result.matches).toEqual([])
  })

  it('never proposes a split outflow leg (P1)', () => {
    const result = proposeMovementMatches([
      leg({ transactionId: 'split-out', amountCents: -200_000, date: '2025-01-10', hasSplits: true }),
      leg({ transactionId: 'in', amountCents: 200_000, date: '2025-01-12', accountId: 'acct-2' }),
    ])
    expect(result.matches).toEqual([])
    expect(result.unmatchedTransactionIds).toEqual(['split-out', 'in'])
  })

  it('never proposes a split inflow leg (P2)', () => {
    const result = proposeMovementMatches([
      leg({ transactionId: 'out', amountCents: -200_000, date: '2025-01-10' }),
      leg({ transactionId: 'split-in', amountCents: 200_000, date: '2025-01-12', accountId: 'card', kind: 'card_settlement', hasSplits: true }),
    ])
    expect(result.matches).toEqual([])
    expect(result.unmatchedTransactionIds).toEqual(['out', 'split-in'])
  })

  it('keeps a split credit plausible, so a non-split debit stays ambiguous (P3, credit side)', () => {
    // Filtering the split credit first would manufacture the unique
    // out -> plain-in pair below; counting it keeps the debit ambiguous.
    const result = proposeMovementMatches([
      leg({ transactionId: 'out', amountCents: -200_000, date: '2025-01-10' }),
      leg({ transactionId: 'split-in', amountCents: 200_000, date: '2025-01-11', accountId: 'acct-2', hasSplits: true }),
      leg({ transactionId: 'plain-in', amountCents: 200_000, date: '2025-01-12', accountId: 'acct-3' }),
    ])
    expect(result.matches).toEqual([])
    expect(result.unmatchedTransactionIds).toEqual(['out', 'split-in', 'plain-in'])
  })

  it('keeps a split debit plausible, so a non-split credit stays ambiguous (P3, debit side)', () => {
    // The reverse direction: the credit's counterparts include the split
    // debit, so plain-out -> in is not unique either.
    const result = proposeMovementMatches([
      leg({ transactionId: 'split-out', amountCents: -200_000, date: '2025-01-10', hasSplits: true }),
      leg({ transactionId: 'plain-out', amountCents: -200_000, date: '2025-01-11' }),
      leg({ transactionId: 'in', amountCents: 200_000, date: '2025-01-12', accountId: 'acct-2' }),
    ])
    expect(result.matches).toEqual([])
    expect(result.unmatchedTransactionIds).toEqual(['split-out', 'plain-out', 'in'])
  })
})
