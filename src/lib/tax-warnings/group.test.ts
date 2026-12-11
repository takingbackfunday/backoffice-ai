import { describe, expect, it } from 'vitest'
import { groupTaxWarnings, materialityForCents } from './group'
import type { TaxWarning } from './registry'

function warning(overrides: Partial<TaxWarning>): TaxWarning {
  return {
    code: 'INTEREST_AS_RENT', severity: 'warning', transactionIds: ['tx-1'], totalCents: 7,
    currency: 'USD', message: 'msg', deepLink: '/transactions?dateFrom=2025-01-01&dateTo=2025-01-01',
    ...overrides,
  }
}

describe('materialityForCents', () => {
  it('tiers by absolute dollars: HIGH >= $1,000, MEDIUM $50-$999.99, otherwise DE_MINIMIS', () => {
    expect(materialityForCents(100_000)).toBe('HIGH')
    expect(materialityForCents(-100_000)).toBe('HIGH')
    expect(materialityForCents(-219_134)).toBe('HIGH')
    expect(materialityForCents(99_999)).toBe('MEDIUM')
    expect(materialityForCents(5_000)).toBe('MEDIUM')
    expect(materialityForCents(-5_000)).toBe('MEDIUM')
    expect(materialityForCents(4_999)).toBe('DE_MINIMIS')
    expect(materialityForCents(47)).toBe('DE_MINIMIS')
    expect(materialityForCents(0)).toBe('DE_MINIMIS')
  })
})

describe('groupTaxWarnings', () => {
  it('groups by code+currency, unions ids, and ranks strictly by abs(totalCents)', () => {
    const groups = groupTaxWarnings([
      warning({ code: 'INTEREST_AS_RENT', transactionIds: ['i-1'], totalCents: 3 }),
      warning({ code: 'INTEREST_AS_RENT', transactionIds: ['i-2'], totalCents: 4 }),
      warning({ code: 'PROPERTY_TAX_TIMING', severity: 'info', transactionIds: ['t-1', 't-2'], totalCents: -8_154_245 }),
      warning({ code: 'PROPERTY_TAX_UNATTRIBUTED', transactionIds: ['p-1'], totalCents: -2_587_369 }),
      warning({ code: 'PROPERTY_TAX_UNATTRIBUTED', transactionIds: ['p-1', 'p-2'], totalCents: -100, currency: 'EUR' }),
    ])
    expect(groups.map(group => group.code)).toEqual([
      'PROPERTY_TAX_TIMING', 'PROPERTY_TAX_UNATTRIBUTED', 'PROPERTY_TAX_UNATTRIBUTED', 'INTEREST_AS_RENT',
    ])
    expect(groups[0]).toMatchObject({ severity: 'info', materiality: 'HIGH', totalCents: -8_154_245, transactionCount: 2 })
    expect(groups[1]).toMatchObject({ totalCents: -2_587_369, materiality: 'HIGH', transactionCount: 1 })
    expect(groups[2]).toMatchObject({ currency: 'EUR', totalCents: -100, materiality: 'DE_MINIMIS', transactionCount: 2 })
    expect(groups[3]).toMatchObject({ totalCents: 7, materiality: 'DE_MINIMIS', transactionCount: 2,
      sampleTransactionIds: ['i-1', 'i-2'], hasMoreTransactions: false })
  })

  it('caps sampleTransactionIds at 10 and flags hasMoreTransactions', () => {
    const ids = Array.from({ length: 12 }, (_, index) => `tx-${String(index).padStart(2, '0')}`)
    const [group] = groupTaxWarnings([warning({ transactionIds: ids, totalCents: 6000 })])
    expect(group.transactionCount).toBe(12)
    expect(group.sampleTransactionIds).toEqual(ids.slice(0, 10))
    expect(group.hasMoreTransactions).toBe(true)
    expect(group.materiality).toBe('MEDIUM')
  })

  it('returns one group for a single code (the conversational drill-down)', () => {
    const groups = groupTaxWarnings([
      warning({ code: 'LEASE_IN_LOAN_PRINCIPAL', transactionIds: ['a'], totalCents: -500_000 }),
      warning({ code: 'LEASE_IN_LOAN_PRINCIPAL', transactionIds: ['b'], totalCents: -397_588 }),
    ])
    expect(groups).toHaveLength(1)
    expect(groups[0]).toMatchObject({ code: 'LEASE_IN_LOAN_PRINCIPAL', totalCents: -897_588, transactionCount: 2 })
  })
})
