import { describe, expect, it } from 'vitest'
import { MovementLeg, proposeMovementMatches } from './movements'

const leg = (over: Partial<MovementLeg> & { transactionId: string; amountCents: number }): MovementLeg => ({
  accountId: 'acct-1', date: '2025-01-10', ...over,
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

  it('classifies a card purchase and settlement pair as CARD_SETTLEMENT', () => {
    const result = proposeMovementMatches([
      leg({ transactionId: 'pay', amountCents: 200_000, date: '2025-01-10', kind: 'card_settlement' }),
      leg({ transactionId: 'buy', amountCents: -200_000, date: '2025-01-11', kind: 'card_settlement' }),
    ])
    expect(result.matches[0]).toMatchObject({ kind: 'CARD_SETTLEMENT', matchedCents: 200_000 })
  })

  it('leaves the remainder visible on a partial match', () => {
    const result = proposeMovementMatches([
      leg({ transactionId: 'big', amountCents: -100_000, date: '2025-01-10' }),
      leg({ transactionId: 'small', amountCents: 60_000, date: '2025-01-11' }),
    ])
    expect(result.matches[0]).toMatchObject({ matchedCents: 60_000, remainderCents: -40_000 })
  })

  it('does not match legs outside the date window', () => {
    const result = proposeMovementMatches([
      leg({ transactionId: 'out', amountCents: -200_000, date: '2025-01-01' }),
      leg({ transactionId: 'in', amountCents: 200_000, date: '2025-02-01' }),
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

  it('is deterministic — the smallest date gap wins', () => {
    const result = proposeMovementMatches([
      leg({ transactionId: 'out', amountCents: -200_000, date: '2025-01-10' }),
      leg({ transactionId: 'far', amountCents: 200_000, date: '2025-01-14' }),
      leg({ transactionId: 'near', amountCents: 200_000, date: '2025-01-11' }),
    ])
    expect(result.matches[0].toTransactionId).toBe('near')
  })
})
