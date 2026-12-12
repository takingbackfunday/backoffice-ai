import { describe, expect, it } from 'vitest'
import { buildScheduleE } from './schedule-e'
import {
  ProrationError, apportionCents, applyProration, daysOwnedInTaxYear,
  prorateSharedOverhead, sharedOverheadPool, type ProrationTargetInfo,
} from './proration'

const targets = (overrides: Partial<ProrationTargetInfo>[] = []): ProrationTargetInfo[] =>
  [
    { workspaceId: 'prop-a', propertyType: 'RESIDENTIAL', unitCount: 2, squareFootage: 2000, grossRentCents: 60_000 },
    { workspaceId: 'prop-b', propertyType: 'MULTI_FAMILY', unitCount: 6, squareFootage: 6000, grossRentCents: 20_000 },
  ].map((target, index) => ({ ...target, ...overrides[index] }))

describe('apportionCents', () => {
  it('sums exactly to the total for awkward totals, signs and weights', () => {
    const weightSets = [
      [{ workspaceId: 'a', weight: BigInt(1) }, { workspaceId: 'b', weight: BigInt(1) }, { workspaceId: 'c', weight: BigInt(1) }],
      [{ workspaceId: 'a', weight: BigInt(7) }, { workspaceId: 'b', weight: BigInt(13) }, { workspaceId: 'c', weight: BigInt(3) }, { workspaceId: 'd', weight: BigInt(0) }],
      [{ workspaceId: 'only', weight: BigInt(5) }],
    ]
    for (const total of [0, 1, -1, 2, 99, -101, 12_345, -98_765, 999_999_937]) {
      for (const weights of weightSets) {
        const shares = apportionCents(total, weights)
        expect([...shares.values()].reduce((sum, value) => sum + value, 0), `total ${total}`).toBe(total)
      }
    }
  })

  it('breaks remainder ties by workspaceId ascending', () => {
    const shares = apportionCents(4, [
      { workspaceId: 'c', weight: BigInt(1) }, { workspaceId: 'a', weight: BigInt(1) }, { workspaceId: 'b', weight: BigInt(1) },
    ])
    expect([...shares.entries()].sort()).toEqual([['a', 2], ['b', 1], ['c', 1]])
  })
})

describe('daysOwnedInTaxYear', () => {
  it('counts the inclusive overlap, leap years and missing purchase dates', () => {
    expect(daysOwnedInTaxYear(null, null, 2025)).toEqual({ days: 365, missingPurchaseDate: true })
    expect(daysOwnedInTaxYear(null, null, 2024).days).toBe(366)
    expect(daysOwnedInTaxYear('2025-07-02', null, 2025).days).toBe(183)
    expect(daysOwnedInTaxYear('2020-01-01', '2025-06-30', 2025).days).toBe(181)
    expect(daysOwnedInTaxYear('2026-01-01', null, 2025).days).toBe(0)
    expect(daysOwnedInTaxYear('2025-12-31', null, 2025).days).toBe(1)
  })
})

describe('prorateSharedOverhead', () => {
  const pool = [{ lineCode: 'LINE_14_REPAIRS' as const, description: null, totalCents: 8_000 }]

  it('EQUAL splits evenly and ignores targets outside the policy', () => {
    const result = prorateSharedOverhead({
      policy: { method: 'EQUAL', targetWorkspaceIds: ['prop-a'], timeWeighted: false },
      targets: targets(),
      pool,
      taxYear: 2025,
    })
    expect(result.allocations).toEqual([
      { workspaceId: 'prop-a', lineCode: 'LINE_14_REPAIRS', description: null, amountCents: 8_000 },
    ])
  })

  it('UNIT_COUNT and SQUARE_FOOTAGE weight by the resolved property facts', () => {
    const byUnits = prorateSharedOverhead({
      policy: { method: 'UNIT_COUNT', targetWorkspaceIds: ['prop-a', 'prop-b'], timeWeighted: false },
      targets: targets(),
      pool,
      taxYear: 2025,
    })
    expect(byUnits.allocations.map(a => a.amountCents)).toEqual([2_000, 6_000])

    const bySqft = prorateSharedOverhead({
      policy: { method: 'SQUARE_FOOTAGE', targetWorkspaceIds: ['prop-a', 'prop-b'], timeWeighted: false },
      targets: targets(),
      pool: [{ lineCode: 'LINE_9_INSURANCE', description: null, totalCents: 8_000 }],
      taxYear: 2025,
    })
    expect(bySqft.allocations.map(a => a.amountCents)).toEqual([2_000, 6_000])
  })

  it('names the property when unit count or square footage is unusable', () => {
    expect(() => prorateSharedOverhead({
      policy: { method: 'UNIT_COUNT', targetWorkspaceIds: ['prop-a', 'prop-b'], timeWeighted: false },
      targets: targets([{ unitCount: 0 }]),
      pool,
      taxYear: 2025,
    })).toThrowError(new ProrationError('UNIT_COUNT proration needs at least one unit for property prop-a. Add units or choose another method.'))
    expect(() => prorateSharedOverhead({
      policy: { method: 'SQUARE_FOOTAGE', targetWorkspaceIds: ['prop-a'] },
      targets: targets([{ squareFootage: null }]),
      pool,
      taxYear: 2025,
    })).toThrowError(/property prop-a/)
  })

  it('GROSS_RENT_SHARE weights by Line 3 cents and fails when every target has none', () => {
    const result = prorateSharedOverhead({
      policy: { method: 'GROSS_RENT_SHARE', targetWorkspaceIds: ['prop-a', 'prop-b'], timeWeighted: false },
      targets: targets(),
      pool,
      taxYear: 2025,
    })
    expect(result.allocations.map(a => a.amountCents)).toEqual([6_000, 2_000])

    expect(() => prorateSharedOverhead({
      policy: { method: 'GROSS_RENT_SHARE', targetWorkspaceIds: ['prop-a', 'prop-b'], timeWeighted: false },
      targets: targets([{ grossRentCents: 0 }, { grossRentCents: 0 }]),
      pool,
      taxYear: 2025,
    })).toThrowError(/no positive rent/)
  })

  it('CUSTOM_WEIGHTS requires a positive integer per target', () => {
    const result = prorateSharedOverhead({
      policy: { method: 'CUSTOM_WEIGHTS', targetWorkspaceIds: ['prop-a', 'prop-b'], customWeights: { 'prop-a': 3, 'prop-b': 1 }, timeWeighted: false },
      targets: targets(),
      pool,
      taxYear: 2025,
    })
    expect(result.allocations.map(a => a.amountCents)).toEqual([6_000, 2_000])
    expect(() => prorateSharedOverhead({
      policy: { method: 'CUSTOM_WEIGHTS', targetWorkspaceIds: ['prop-a', 'prop-b'], customWeights: { 'prop-a': 3 } },
      targets: targets(),
      pool,
      taxYear: 2025,
    })).toThrowError(/positive integer weight for property prop-b/)
  })

  it('time weighting scales by days owned and warns on a missing purchase date', () => {
    const result = prorateSharedOverhead({
      policy: { method: 'EQUAL', targetWorkspaceIds: ['prop-a', 'prop-b'] },
      targets: targets([{ purchaseDate: '2025-01-01' }, { purchaseDate: '2025-07-02' }]),
      pool: [{ lineCode: 'LINE_14_REPAIRS', description: null, totalCents: 54_800 }],
      taxYear: 2025,
    })
    expect(result.weights).toEqual([
      { workspaceId: 'prop-a', weight: '365', daysOwned: 365 },
      { workspaceId: 'prop-b', weight: '183', daysOwned: 183 },
    ])
    expect(result.allocations.map(a => a.amountCents)).toEqual([36_500, 18_300])
    expect(result.warnings).toEqual([])

    const missing = prorateSharedOverhead({
      policy: { method: 'EQUAL', targetWorkspaceIds: ['prop-a'] },
      targets: targets([{ purchaseDate: null }]),
      pool,
      taxYear: 2025,
    })
    expect(missing.warnings).toEqual(['MISSING_PURCHASE_DATE:prop-a'])
    expect(missing.weights[0].daysOwned).toBe(365)
  })

  it('excludes LAND by default and includes it on request', () => {
    const landTargets = [
      { workspaceId: 'land', propertyType: 'LAND' },
      { workspaceId: 'prop-a', propertyType: 'RESIDENTIAL' },
    ]
    const excluded = prorateSharedOverhead({
      policy: { method: 'EQUAL', targetWorkspaceIds: ['land', 'prop-a'], timeWeighted: false },
      targets: landTargets,
      pool,
      taxYear: 2025,
    })
    expect(excluded.allocations.map(a => a.workspaceId)).toEqual(['prop-a'])

    const included = prorateSharedOverhead({
      policy: { method: 'EQUAL', targetWorkspaceIds: ['land', 'prop-a'], timeWeighted: false, includeLand: true },
      targets: landTargets,
      pool,
      taxYear: 2025,
    })
    expect(included.allocations.map(a => a.amountCents)).toEqual([4_000, 4_000])
    expect(() => prorateSharedOverhead({
      policy: { method: 'EQUAL', targetWorkspaceIds: ['land'], timeWeighted: false },
      targets: landTargets,
      pool,
      taxYear: 2025,
    })).toThrowError(/No eligible target/)
  })

  it('negative pool totals (expense credits) prorate symmetrically to the cent', () => {
    const result = prorateSharedOverhead({
      policy: { method: 'EQUAL', targetWorkspaceIds: ['prop-a', 'prop-b'], timeWeighted: false },
      targets: targets(),
      pool: [{ lineCode: 'LINE_16_TAXES', description: null, totalCents: -1_001 }],
      taxYear: 2025,
    })
    expect(result.allocations.map(a => a.amountCents)).toEqual([-501, -500])
  })
})

describe('applyProration', () => {
  it('folds the overhead pool into combined property totals without touching direct cash', () => {
    const workpaper = buildScheduleE({
      workspaceRole: id => id === 'overhead' ? 'SHARED_OVERHEAD' : 'STANDARD',
      cashLines: [
        { workspaceId: 'prop-a', treatment: 'expense', amountCents: -1_000, groupName: 'Repairs' },
        { workspaceId: 'prop-b', treatment: 'expense', amountCents: -2_000, groupName: 'Repairs' },
        { workspaceId: 'overhead', treatment: 'expense', amountCents: -1_000, groupName: 'Repairs' },
        { workspaceId: 'overhead', treatment: 'expense', amountCents: -301, categoryName: 'HOA dues', groupName: 'HOA & condo fees' },
      ],
    })
    const pool = sharedOverheadPool(workpaper)
    expect(pool).toEqual([
      { lineCode: 'LINE_14_REPAIRS', description: null, totalCents: 1_000 },
      { lineCode: 'LINE_19_OTHER', description: 'HOA & condo fees: HOA dues', totalCents: 301 },
    ])

    const result = prorateSharedOverhead({
      policy: { method: 'EQUAL', targetWorkspaceIds: ['prop-a', 'prop-b'], timeWeighted: false },
      targets: targets(),
      pool,
      taxYear: 2025,
    })
    const combined = applyProration(workpaper, result)
    expect(combined.sharedOverhead).toBeNull()
    const propA = combined.properties.find(p => p.workspaceId === 'prop-a')!
    const propB = combined.properties.find(p => p.workspaceId === 'prop-b')!
    expect(propA.lines.find(l => l.lineCode === 'LINE_14_REPAIRS')).toMatchObject({ directCashCents: 1_000, proratedOverheadCents: 500, totalCents: 1_500 })
    expect(propB.lines.find(l => l.lineCode === 'LINE_14_REPAIRS')).toMatchObject({ directCashCents: 2_000, proratedOverheadCents: 500 })
    // 301 = 151 + 150 (largest remainder, tie to prop-a).
    expect(propA.line19Detail).toEqual([
      { workspaceId: 'prop-a', description: 'HOA & condo fees: HOA dues', directCashCents: 0, directNonCashCents: 0, proratedOverheadCents: 151, totalCents: 151 },
    ])
    expect(propB.line19Detail[0]).toMatchObject({ proratedOverheadCents: 150, totalCents: 150 })
    expect(propA.line20TotalExpensesCents).toBe(1_651)
    // Original workpaper is untouched.
    expect(workpaper.properties[0].lines.find(l => l.lineCode === 'LINE_14_REPAIRS')!.proratedOverheadCents).toBe(0)
    expect(workpaper.sharedOverhead?.line20TotalExpensesCents).toBe(1_301)
  })
})
