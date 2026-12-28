/**
 * Loader movement-match parity (R2a-3): the same persisted match fetched
 * twice across 4,000-id chunks counts once, distinct match ids overlapping a
 * leg fail closed with a preview note when both legs are in scope, and a
 * one-leg-in-scope match stays silent. Other loader behaviour is covered by
 * the Postgres suite; these fixtures isolate the movement block.
 */
import { describe, expect, it, vi } from 'vitest'
import { loadStatementInputs } from './load'
import type { MovementMatchInput } from './types'

const day = (value: string) => new Date(`${value}T00:00:00Z`)

type RowOverrides = {
  id?: string
  accountId?: string
  amount?: string
  splits?: unknown[]
}

function row({ id = 'tx-out', accountId = 'acc-checking', amount = '-110.00', splits = [] }: RowOverrides) {
  return {
    id, accountId, projectId: null, date: day('2026-01-20'), amount,
    description: `Row ${id}`, category: null, categoryId: null, splitRevision: 0,
    categoryRef: null, splits, account: { currency: 'USD' },
  }
}

function match(overrides: Record<string, unknown> = {}) {
  return {
    id: 'match-1', kind: 'TRANSFER', fromTransactionId: 'tx-out', toTransactionId: 'tx-in',
    matchedAmount: '100.00', remainderAmount: '10.00', closeId: 'close-a', userId: 'owner',
    ...overrides,
  }
}

const splitOut = { id: 'split-out', amount: '-110.00', categoryId: null, projectId: null, sortOrder: 0, category: null }

function fakeDb({ rows, matches }: { rows: ReturnType<typeof row>[]; matches: ReturnType<typeof match>[] }) {
  const empty = vi.fn(async () => [])
  return {
    account: { findMany: vi.fn(async () => [
      { id: 'acc-checking', name: 'Checking', type: 'CHECKING', currency: 'USD' },
      { id: 'acc-savings', name: 'Savings', type: 'CHECKING', currency: 'USD' },
    ]) },
    categoryGroup: { findMany: empty },
    category: { findMany: empty },
    accountBalanceAnchor: { findMany: empty },
    statementPeriod: { findMany: empty },
    debt: { findMany: empty },
    balanceItem: { findMany: empty },
    project: { findMany: empty },
    lease: { findMany: empty },
    securityDepositEvent: { findMany: empty },
    userPreference: { findUnique: vi.fn(async () => null) },
    transaction: { findMany: vi.fn(async () => rows) },
    allocationSet: { findMany: empty },
    movementMatch: { findMany: vi.fn(async () => matches) },
  }
}

const set = {
  id: 'set-1', entityName: 'Synthetic LLC', basis: 'CASH', fiscalYear: 2026,
  asOfDate: day('2026-01-31'), currency: 'USD',
  accountIds: ['acc-checking', 'acc-savings'], personalProjectIds: [],
  comparatives: [], includeDepreciation: false, waivers: [],
}

const pairRows = () => [row({}), row({ id: 'tx-in', accountId: 'acc-savings', amount: '100.00' })]
const load = (db: ReturnType<typeof fakeDb>) => loadStatementInputs(db as never, 'owner', set as never)
const movementsOf = (loaded: Awaited<ReturnType<typeof load>>): ReadonlyMap<string, MovementMatchInput> =>
  loaded.engine.movementMatchesByLineId!

describe('loadStatementInputs movement matches (R2a-3)', () => {
  it('deduplicates the same persisted match id fetched twice (F1b)', async () => {
    const once = await load(fakeDb({ rows: pairRows(), matches: [match()] }))
    const twice = await load(fakeDb({ rows: pairRows(), matches: [match(), match()] }))
    expect([...movementsOf(twice)]).toEqual([...movementsOf(once)])
    expect(twice.notes).toEqual(once.notes)
    expect(twice.notes).toEqual([])
    expect(movementsOf(twice).get('tx-out'))
      .toEqual({ matchId: 'match-1', kind: 'TRANSFER', matchedCents: -10_000, remainderCents: -1_000 })
    expect(movementsOf(twice).get('tx-in'))
      .toEqual({ matchId: 'match-1', kind: 'TRANSFER', matchedCents: 10_000, remainderCents: 0 })
  })

  it('keeps distinct ids with identical economics separate, fails closed, and notes each (F1)', async () => {
    // Input order is reversed to pin the deterministic sort by match id.
    const loaded = await load(fakeDb({
      rows: pairRows(),
      matches: [match({ id: 'match-2', closeId: 'close-b' }), match({ id: 'match-1' })],
    }))
    expect(movementsOf(loaded).size).toBe(0)
    expect(loaded.notes).toHaveLength(2)
    expect(loaded.notes[0]).toContain('match-1')
    expect(loaded.notes[0]).toContain('multiple conflicting')
    expect(loaded.notes[0]).toContain('tx-out')
    expect(loaded.notes[0]).toContain('tx-in')
    expect(loaded.notes[1]).toContain('match-2')
  })

  it('notes a leg covered by conflicting matches to different partners (F2)', async () => {
    const rows = [...pairRows(), row({ id: 'tx-in-2', accountId: 'acc-savings', amount: '100.00' })]
    const loaded = await load(fakeDb({
      rows,
      matches: [match(), match({ id: 'match-2', toTransactionId: 'tx-in-2', closeId: 'close-b' })],
    }))
    expect(movementsOf(loaded).size).toBe(0)
    expect(loaded.notes).toHaveLength(2)
    expect(loaded.notes.some(note => note.includes('match-1') && note.includes('tx-out'))).toBe(true)
    expect(loaded.notes.some(note => note.includes('match-2') && note.includes('tx-out'))).toBe(true)
  })

  it('skips and notes a split+matched leg when both legs are in scope (F3)', async () => {
    const loaded = await load(fakeDb({
      rows: [row({ splits: [splitOut] }), row({ id: 'tx-in', accountId: 'acc-savings', amount: '100.00' })],
      matches: [match()],
    }))
    expect(movementsOf(loaded).size).toBe(0)
    expect(loaded.notes).toHaveLength(1)
    expect(loaded.notes[0]).toContain('match-1')
    expect(loaded.notes[0]).toContain('tx-out')
    expect(loaded.notes[0]).toContain('has splits')
  })

  it('skips and notes a match whose amount no longer fits the legs (F6)', async () => {
    const loaded = await load(fakeDb({ rows: pairRows(), matches: [match({ matchedAmount: '120.00' })] }))
    expect(movementsOf(loaded).size).toBe(0)
    expect(loaded.notes).toHaveLength(1)
    expect(loaded.notes[0]).toContain('match-1')
    expect(loaded.notes[0]).toContain('matched amount are invalid')
  })

  it('stays silent when only one leg is in scope (F4)', async () => {
    const loaded = await load(fakeDb({ rows: [row({})], matches: [match()] }))
    expect(movementsOf(loaded).size).toBe(0)
    expect(loaded.notes).toEqual([])
  })
})
