import { describe, expect, it } from 'vitest'
import { suggestPropertyAttribution, type AttributionRow, type AttributionTarget } from './suggest'

const rock: AttributionTarget = { id: 'rock', type: 'PROPERTY', accountingRole: 'STANDARD', name: 'Rockbluff', address: '3526 Rock Bluff Rd, TX' }
const mason: AttributionTarget = { id: 'mason', type: 'PROPERTY', accountingRole: 'STANDARD', name: 'Mason Ln', address: '1980 Mason Lane' }
const holding = { id: 'business', type: 'PROPERTY', accountingRole: 'UNATTRIBUTED' } as const
const row = (id: string, overrides: Partial<AttributionRow> = {}): AttributionRow => ({
  id, project: holding, description: '', notes: null, date: '2025-12-30', amountCents: -459685,
  payeeId: 'county', currency: 'USD', linked: false, ...overrides,
})
const past = (id: string, overrides: Partial<AttributionRow> = {}) => row(id, {
  project: rock, date: '2025-01-10', amountCents: -459490, ...overrides,
})

describe('property attribution preview', () => {
  it('matches owner memos by address or whole property name and flags explicit cross-project matches', () => {
    const result = suggestPropertyAttribution([
      row('road', { description: 'Zelle 3526 rock bluff' }),
      row('lot', { notes: '1980 Mason vacant lot' }),
      row('mismatch', { project: rock, notes: 'cleaned Mason Ln' }),
      row('substring', { description: '35260 Rockbluffs' }),
      row('different address', { description: '35260 Rock Bluff Rd' }),
      row('same', { project: mason, notes: '1980 Mason Lane' }),
      row('personal', { project: { ...holding, accountingRole: 'PERSONAL' }, notes: 'Mason Ln' }),
    ], [mason, rock], [])
    expect(result.suggestions).toMatchObject([
      { transactionId: 'road', targetWorkspaceId: 'rock', confidence: 'HIGH' },
      { transactionId: 'lot', targetWorkspaceId: 'mason', confidence: 'HIGH' },
      { transactionId: 'mismatch', targetWorkspaceId: 'mason', confidence: 'HIGH' },
    ])
    expect(result.exceptions).toEqual([{ transactionId: 'substring', reason: 'NO_SIGNAL' }, { transactionId: 'different address', reason: 'NO_SIGNAL' }])
    expect(JSON.stringify(result)).not.toContain('3526')
  })

  it('keeps linked rows and ambiguous destinations out of suggestions even with recurring history', () => {
    const result = suggestPropertyAttribution([
      row('linked', { description: 'Rock Bluff', linked: true }),
      row('ambiguous', { description: 'Rock Bluff and Mason Ln' }),
      row('override', { description: '1980 Mason Lane and Rock Bluff' }),
      row('conflicting street number', { description: '35260 Rock Bluff Rd' }),
    ], [rock, mason], [past('paid')])
    expect(result.suggestions).toMatchObject([{ transactionId: 'override', targetWorkspaceId: 'mason', confidence: 'HIGH' }])
    expect(result.exceptions).toEqual([
      { transactionId: 'linked', reason: 'LINKED_RECORD' }, { transactionId: 'ambiguous', reason: 'AMBIGUOUS' },
      { transactionId: 'conflicting street number', reason: 'NO_SIGNAL' },
    ])
  })

  it('uses only earlier, same-currency, same-direction history and abstains on a recurrence tie', () => {
    const unrelated = [past('foreign', { project: mason, currency: 'CAD' }), past('refund', { project: mason, amountCents: 459490 }),
      past('future', { project: mason, date: '2026-01-01' })]
    const matched = suggestPropertyAttribution([row('county')], [rock, mason], [...unrelated, past('paid')])
    expect(matched.suggestions).toMatchObject([{ transactionId: 'county', targetWorkspaceId: 'rock', confidence: 'MEDIUM' }])
    const tied = suggestPropertyAttribution([row('county')], [rock, mason], [...unrelated, past('paid'), past('other', { project: mason })])
    expect(tied).toEqual({ suggestions: [], exceptions: [{ transactionId: 'county', reason: 'AMBIGUOUS' }] })
  })

  it('uses the 80% boundary for payee dominance and excludes nonstandard targets', () => {
    const earlier = [past('m1', { project: mason }), ...Array.from({ length: 4 }, (_, i) => past(`r${i}`))]
    const shared = { ...mason, accountingRole: 'SHARED_OVERHEAD' } as const
    const result = suggestPropertyAttribution([row('service', { amountCents: -5000 }), row('shared', { notes: 'Mason Ln', payeeId: null })], [rock, shared], earlier)
    expect(result.suggestions).toMatchObject([{ transactionId: 'service', targetWorkspaceId: 'rock', confidence: 'MEDIUM' }])
    expect(result.exceptions).toEqual([{ transactionId: 'shared', reason: 'NO_SIGNAL' }])
    expect(suggestPropertyAttribution([row('service', { amountCents: -5000 })], [rock, mason], earlier.slice(0, -1)).suggestions).toEqual([])
  })
})
