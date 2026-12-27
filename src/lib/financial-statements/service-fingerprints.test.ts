import { describe, expect, it } from 'vitest'
import { movementFingerprintRows, statementInputFingerprints } from './service'
import type { LoadedStatements } from './load'
import type { MovementMatchInput } from './types'

const leg = (over: Partial<MovementMatchInput> = {}): MovementMatchInput => ({
  matchId: 'match-1',
  kind: 'TRANSFER',
  matchedCents: -10_000,
  remainderCents: -1_000,
  ...over,
})

function loadedWith(movements: ReadonlyMap<string, MovementMatchInput>): LoadedStatements {
  return {
    engine: {
      scope: {
        entityName: 'Synthetic LLC', basis: 'CASH', fiscalYear: 2026, asOfDate: '2026-06-30',
        currency: 'USD', accountIds: ['checking'], comparatives: [], includeDepreciation: false,
      },
      rows: [], balanceRows: [], anchors: [], debts: [], balanceItems: [], groups: [], leases: [], properties: [],
      allocationsByLineId: new Map(),
      movementMatchesByLineId: movements,
    },
    categories: [],
    notes: [],
  } as unknown as LoadedStatements
}

describe('movement fingerprints (slice C)', () => {
  it('serializes lineId, matchId, kind and both signed cent fields sorted by lineId', () => {
    const rows = movementFingerprintRows(new Map([
      ['b-leg', leg({ matchId: 'match-b', matchedCents: 10_000, remainderCents: 1_000 })],
      ['a-leg', leg()],
    ]))
    expect(rows).toEqual([
      ['a-leg', 'match-1', 'TRANSFER', -10_000, -1_000],
      ['b-leg', 'match-b', 'TRANSFER', 10_000, 1_000],
    ])
  })

  it('is insertion-order independent but changes when matchedCents is edited', () => {
    const forward = new Map([
      ['a-leg', leg()],
      ['b-leg', leg({ matchId: 'match-b', matchedCents: 10_000, remainderCents: 1_000 })],
    ])
    const reversed = new Map([...forward.entries()].reverse())
    expect(statementInputFingerprints(loadedWith(reversed)).movements)
      .toBe(statementInputFingerprints(loadedWith(forward)).movements)

    const edited = new Map(forward)
    edited.set('a-leg', leg({ matchedCents: -9_000, remainderCents: -2_000 }))
    expect(statementInputFingerprints(loadedWith(edited)).movements)
      .not.toBe(statementInputFingerprints(loadedWith(forward)).movements)
  })

  it('changes when the match identity or kind changes', () => {
    const base = statementInputFingerprints(loadedWith(new Map([['a-leg', leg()]]))).movements
    expect(statementInputFingerprints(loadedWith(new Map([['a-leg', leg({ matchId: 'match-2' })]]))).movements).not.toBe(base)
    expect(statementInputFingerprints(loadedWith(new Map([['a-leg', leg({ kind: 'CARD_SETTLEMENT' })]]))).movements).not.toBe(base)
  })
})
