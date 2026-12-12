import { describe, expect, it } from 'vitest'
import { money } from '@/lib/money'
import { loadScopedTaxWarnings } from './service'

// Fake owner-scoped db: one actual-auto ledger row, mileage trips and
// placed-this-year fixed assets. `loadWarningRows` needs transaction /
// movement-match selects; the guardrail context reads trips + assets.
function fakeDb({ trips, assets }: { trips: unknown[]; assets: unknown[] }) {
  const categoryRef = {
    id: 'cat-ins', userId: 'owner', name: 'Vehicle insurance', statementRole: null,
    group: { userId: 'owner', name: 'Auto & travel', taxType: 'expense' },
  }
  return {
    transaction: {
      findMany: async () => [{
        id: 'tx-ins', accountId: 'bank', date: new Date('2025-03-10T00:00:00Z'), updatedAt: new Date('2025-03-10T00:00:00Z'),
        amount: money('-50.00'), description: 'Vehicle insurance', workspaceId: null, splitRevision: 0,
        account: { currency: 'USD' }, workspace: null, payee: null, categoryRef,
      }],
    },
    movementMatch: { findMany: async () => [] },
    lease: { findMany: async () => [] },
    mileageTrip: { findMany: async () => trips },
    fixedAsset: { findMany: async () => assets },
  }
}

const trips = [{
  vehicleLabel: 'Truck', date: new Date('2025-06-15T00:00:00Z'), miles: money('10.00'), roundTrip: false,
}]

// Q4 basis $410.00 of $1,010.00 total non-real basis placed in 2025 (>40%).
const q4Assets = [
  { assetClass: 'RENTAL_PERSONAL_PROPERTY', placedInServiceDate: new Date('2025-01-15T00:00:00Z'), costBasis: money('600.00'), section179: money('0.00'), bonusPct: 0, currency: 'USD' },
  { assetClass: 'RENTAL_PERSONAL_PROPERTY', placedInServiceDate: new Date('2025-11-15T00:00:00Z'), costBasis: money('410.00'), section179: money('0.00'), bonusPct: 0, currency: 'USD' },
]

describe('loadScopedTaxWarnings — property-accounting guardrails', () => {
  it('names the vehicle, mileage deduction and actual spend; surfaces MID_QUARTER_REQUIRED', async () => {
    const result = await loadScopedTaxWarnings(fakeDb({ trips, assets: q4Assets }) as never, 'owner', 2025, ['bank'])
    const codes = result.warnings.map(warning => warning.code)
    expect(codes).toContain('MIXED_MILEAGE_AND_ACTUAL_AUTO')
    expect(codes).toContain('MID_QUARTER_REQUIRED')
    const mixed = result.warnings.find(warning => warning.code === 'MIXED_MILEAGE_AND_ACTUAL_AUTO')!
    expect(mixed.message).toContain('"Truck"')
    expect(mixed.message).toContain('$7.00') // 10.00 mi × 70.0¢ (2025 IRS rate)
    expect(mixed.message).toContain('$50.00')
    const midQuarter = result.warnings.find(warning => warning.code === 'MID_QUARTER_REQUIRED')!
    expect(midQuarter).toMatchObject({ totalCents: 41_000, currency: 'USD', transactionIds: [] })
  })

  it('stays silent on both guardrails without trips and without a Q4-heavy year', async () => {
    const evenlySpread = [
      { assetClass: 'RENTAL_PERSONAL_PROPERTY', placedInServiceDate: new Date('2025-01-15T00:00:00Z'), costBasis: money('600.00'), section179: money('0.00'), bonusPct: 0, currency: 'USD' },
      { assetClass: 'RENTAL_PERSONAL_PROPERTY', placedInServiceDate: new Date('2025-11-15T00:00:00Z'), costBasis: money('400.00'), section179: money('0.00'), bonusPct: 0, currency: 'USD' },
    ]
    const result = await loadScopedTaxWarnings(fakeDb({ trips: [], assets: evenlySpread }) as never, 'owner', 2025, ['bank'])
    const codes = result.warnings.map(warning => warning.code)
    expect(codes).not.toContain('MIXED_MILEAGE_AND_ACTUAL_AUTO')
    expect(codes).not.toContain('MID_QUARTER_REQUIRED')
  })
})
