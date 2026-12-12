import { describe, expect, it } from 'vitest'
import {
  DEPRECIATION_DISCLAIMER,
  FixedAssetError,
  buildMonthlyRecommendedSchedule,
  buildRecommendedSchedule,
  checkMidQuarterConvention,
  computeDepreciableBasis,
  computeDisposalGainLoss,
  spreadAnnualDepreciation,
} from './depreciation'
import { FIXED_ASSET_CLASS_DEFAULTS, type FixedAssetClass } from './macrs-tables'

const sumRows = (rows: { amountCents: number }[]) =>
  rows.reduce((sum, row) => sum + row.amountCents, 0)

describe('MACRS class defaults', () => {
  it('matches Pub 946 recovery periods and never depreciates LAND', () => {
    expect(FIXED_ASSET_CLASS_DEFAULTS.LAND).toEqual({
      method: 'NONE',
      convention: 'NONE',
      recoveryMonths: null,
    })
    expect(FIXED_ASSET_CLASS_DEFAULTS.RESIDENTIAL_RENTAL_BUILDING.recoveryMonths).toBe(330)
    expect(FIXED_ASSET_CLASS_DEFAULTS.NONRESIDENTIAL_BUILDING.recoveryMonths).toBe(468)
    expect(FIXED_ASSET_CLASS_DEFAULTS.OFFICE_FURNITURE.recoveryMonths).toBe(84)
    expect(FIXED_ASSET_CLASS_DEFAULTS.LAND_IMPROVEMENT.method).toBe('DB150')
  })
})

describe('computeDepreciableBasis', () => {
  it('applies §179 first, then bonus on the remainder, half-up', () => {
    // $10,000 cost, $1,000 §179, 20% bonus on $9,000 = $1,800.
    expect(computeDepreciableBasis(1_000_000, 100_000, 20)).toEqual({
      afterSection179Cents: 900_000,
      bonusCents: 180_000,
      depreciableBasisCents: 720_000,
    })
    // 101¢ × 50% = 50.5¢ rounds half-up to 51¢.
    expect(computeDepreciableBasis(101, 0, 50).bonusCents).toBe(51)
  })

  it('refuses elections beyond the basis', () => {
    expect(() => computeDepreciableBasis(100, 101)).toThrow(FixedAssetError)
    expect(() => computeDepreciableBasis(100, 0, 101)).toThrow(FixedAssetError)
    expect(() => computeDepreciableBasis(-1)).toThrow(FixedAssetError)
  })
})

describe('buildRecommendedSchedule — straight line', () => {
  it('27.5-yr SL mid-month: Jan placement credits 11.5 months in year 1', () => {
    const schedule = buildRecommendedSchedule({
      assetClass: 'RESIDENTIAL_RENTAL_BUILDING',
      placedInServiceDate: '2025-01-15',
      costBasisCents: 27_500_000, // $275,000 -> $10,000 per full year
    })
    expect(schedule.rows[0]).toEqual({ year: 2025, amountCents: 958_333 })
    expect(schedule.rows[1].amountCents).toBe(1_000_000)
    expect(schedule.rows).toHaveLength(28)
    expect(sumRows(schedule.rows)).toBe(27_500_000)
    expect(schedule.totalScheduledCents).toBe(schedule.depreciableBasisCents)
    expect(schedule.disclaimer).toBe(DEPRECIATION_DISCLAIMER)
  })

  it('15-yr SL half-year (QIP): half year first and last, 16 calendar years', () => {
    const schedule = buildRecommendedSchedule({
      assetClass: 'QUALIFIED_IMPROVEMENT_PROPERTY',
      placedInServiceDate: '2025-09-01',
      costBasisCents: 1_500_000,
    })
    expect(schedule.rows[0].amountCents).toBe(50_000)
    expect(schedule.rows[1].amountCents).toBe(100_000)
    expect(schedule.rows[schedule.rows.length - 1]).toEqual({ year: 2040, amountCents: 50_000 })
    expect(schedule.rows).toHaveLength(16)
    expect(sumRows(schedule.rows)).toBe(1_500_000)
  })
})

describe('buildRecommendedSchedule — declining balance', () => {
  it('5-yr 200DB half-year reproduces the published Table A-1 amounts', () => {
    const schedule = buildRecommendedSchedule({
      assetClass: 'RENTAL_PERSONAL_PROPERTY',
      placedInServiceDate: '2025-06-01',
      costBasisCents: 1_000_000, // $10,000
    })
    expect(schedule.rows.map(row => row.amountCents)).toEqual([
      200_000, 320_000, 192_000, 115_200, 115_200, 57_600,
    ])
  })

  it('7-yr 200DB half-year reproduces the published Table A-1 amounts', () => {
    const schedule = buildRecommendedSchedule({
      assetClass: 'OFFICE_FURNITURE',
      placedInServiceDate: '2025-06-01',
      costBasisCents: 1_000_000,
    })
    expect(schedule.rows.map(row => row.amountCents)).toEqual([
      142_900, 244_900, 174_900, 124_900, 89_300, 89_200, 89_300, 44_600,
    ])
    expect(sumRows(schedule.rows)).toBe(1_000_000)
  })

  it('15-yr 150DB (formula splice) starts at 5% and sums to basis exactly', () => {
    const schedule = buildRecommendedSchedule({
      assetClass: 'LAND_IMPROVEMENT',
      placedInServiceDate: '2025-03-01',
      costBasisCents: 1_000_000,
    })
    expect(schedule.rows[0].amountCents).toBe(50_000)
    expect(schedule.rows).toHaveLength(16)
    expect(sumRows(schedule.rows)).toBe(1_000_000)
    for (const row of schedule.rows) expect(row.amountCents).toBeGreaterThan(0)
  })

  it('mid-quarter 5-yr 200DB credits 7/8 of recovery year 1 for a Q1 placement', () => {
    const schedule = buildRecommendedSchedule({
      assetClass: 'RENTAL_PERSONAL_PROPERTY',
      placedInServiceDate: '2025-02-01',
      costBasisCents: 1_000_000,
      convention: 'MID_QUARTER',
    })
    // Recovery year 1 is 40% DB; Q1 calendar year 1 gets 7/8 of it.
    expect(schedule.rows[0].amountCents).toBe(350_000)
    expect(sumRows(schedule.rows)).toBe(1_000_000)
  })

  it('mid-quarter Q2 placement: calendar DB switching to SL over remaining years', () => {
    const schedule = buildRecommendedSchedule({
      assetClass: 'RENTAL_PERSONAL_PROPERTY',
      placedInServiceDate: '2025-05-01',
      costBasisCents: 1_000_000,
      convention: 'MID_QUARTER',
    })
    // 5/8 first year, then 40% DB on remaining basis until SL (remaining /
    // remaining equivalent years) catches up in year 4.
    expect(schedule.rows.map(row => row.amountCents)).toEqual([
      250_000, 300_000, 180_000, 113_684, 113_684, 42_632,
    ])
  })

  it('never elects §179/bonus silently: none supplied, none taken', () => {
    const schedule = buildRecommendedSchedule({
      assetClass: 'RENTAL_PERSONAL_PROPERTY',
      placedInServiceDate: '2025-01-01',
      costBasisCents: 1_000_000,
      section179Cents: 100_000,
      bonusPct: 20,
    })
    expect(schedule.depreciableBasisCents).toBe(720_000)
    expect(sumRows(schedule.rows)).toBe(720_000)
    expect(schedule.rows[0].amountCents).toBe(144_000)
  })
})

describe('buildRecommendedSchedule — guards', () => {
  it('LAND produces zero depreciation and refuses a depreciable method', () => {
    const schedule = buildRecommendedSchedule({
      assetClass: 'LAND',
      placedInServiceDate: '2025-01-01',
      costBasisCents: 5_000_000,
    })
    expect(schedule.rows).toEqual([])
    expect(schedule.totalScheduledCents).toBe(0)
    expect(() =>
      buildRecommendedSchedule({
        assetClass: 'LAND',
        placedInServiceDate: '2025-01-01',
        costBasisCents: 5_000_000,
        method: 'SL',
        recoveryMonths: 330,
      }),
    ).toThrow(FixedAssetError)
  })

  it('OTHER fails closed without an explicit recovery period', () => {
    expect(() =>
      buildRecommendedSchedule({
        assetClass: 'OTHER',
        placedInServiceDate: '2025-01-01',
        costBasisCents: 100_000,
      }),
    ).toThrow(/recoveryMonths/)
    const schedule = buildRecommendedSchedule({
      assetClass: 'OTHER',
      placedInServiceDate: '2025-01-01',
      costBasisCents: 600_000,
      method: 'SL',
      recoveryMonths: 60,
    })
    expect(sumRows(schedule.rows)).toBe(600_000)
  })

  it('long custom DB recovery (39-yr) sums to basis (fraction-reduction regression)', () => {
    const schedule = buildRecommendedSchedule({
      assetClass: 'OTHER',
      placedInServiceDate: '2025-06-01',
      costBasisCents: 3_900_000,
      method: 'DB200',
      convention: 'MID_QUARTER',
      recoveryMonths: 468,
    })
    expect(schedule.rows).toHaveLength(40)
    expect(sumRows(schedule.rows)).toBe(3_900_000)
  })

  it('rejects invalid dates and disposal before placement', () => {
    expect(() =>
      buildRecommendedSchedule({
        assetClass: 'VEHICLE',
        placedInServiceDate: '2025-02-30',
        costBasisCents: 100_000,
      }),
    ).toThrow(FixedAssetError)
    expect(() =>
      buildRecommendedSchedule({
        assetClass: 'VEHICLE',
        placedInServiceDate: '2025-06-01',
        costBasisCents: 100_000,
        disposedDate: '2025-01-01',
      }),
    ).toThrow(FixedAssetError)
  })

  it('consumes prior accumulated depreciation FIFO, never re-posting it', () => {
    const base = {
      assetClass: 'RENTAL_PERSONAL_PROPERTY' as const,
      placedInServiceDate: '2025-06-01',
      costBasisCents: 1_000_000,
    }
    const wholeYear = buildRecommendedSchedule({ ...base, priorAccumulatedDepreciationCents: 200_000 })
    expect(wholeYear.rows[0]).toEqual({ year: 2026, amountCents: 320_000 })
    expect(wholeYear.totalScheduledCents).toBe(800_000)
    expect(wholeYear.priorCarryoverCents).toBe(200_000)

    const partial = buildRecommendedSchedule({ ...base, priorAccumulatedDepreciationCents: 250_000 })
    expect(partial.rows[0]).toEqual({ year: 2026, amountCents: 270_000 })
    expect(partial.totalScheduledCents).toBe(750_000)

    expect(() =>
      buildRecommendedSchedule({ ...base, priorAccumulatedDepreciationCents: 1_000_001 }),
    ).toThrow(FixedAssetError)
  })
})

describe('buildRecommendedSchedule — disposal proration', () => {
  it('mid-month SL disposal credits half of the disposal month', () => {
    const schedule = buildRecommendedSchedule({
      assetClass: 'RESIDENTIAL_RENTAL_BUILDING',
      placedInServiceDate: '2025-01-15',
      costBasisCents: 27_500_000,
      disposedDate: '2026-06-15',
    })
    // 2026 full-year $10,000 × 11/24 (Jan–May + half of June).
    expect(schedule.rows).toEqual([
      { year: 2025, amountCents: 958_333 },
      { year: 2026, amountCents: 458_333 },
    ])
  })

  it('half-year DB disposal credits half of the disposal year', () => {
    const schedule = buildRecommendedSchedule({
      assetClass: 'RENTAL_PERSONAL_PROPERTY',
      placedInServiceDate: '2025-06-01',
      costBasisCents: 1_000_000,
      disposedDate: '2027-03-15',
    })
    expect(schedule.rows.map(row => row.amountCents)).toEqual([200_000, 320_000, 96_000])
  })

  it('same-year disposal under half-year fails closed for a preparer entry', () => {
    expect(() =>
      buildRecommendedSchedule({
        assetClass: 'RENTAL_PERSONAL_PROPERTY',
        placedInServiceDate: '2025-06-01',
        costBasisCents: 1_000_000,
        disposedDate: '2025-11-01',
      }),
    ).toThrow(FixedAssetError)
  })
})

describe('checkMidQuarterConvention', () => {
  const asset = (
    month: number,
    basisCents: number,
    assetClass: FixedAssetClass = 'OFFICE_EQUIPMENT',
  ) => ({
    assetClass,
    placedInServiceDate: `2025-${String(month).padStart(2, '0')}-10`,
    basisCents,
  })

  it('40.00% Q4 basis does not trigger; 40.01% does', () => {
    const atForty = checkMidQuarterConvention({
      taxYear: 2025,
      assets: [asset(2, 6_000), asset(11, 4_000)],
    })
    expect(atForty).toMatchObject({ required: false, code: null, q4BasisCents: 4_000 })

    const overForty = checkMidQuarterConvention({
      taxYear: 2025,
      assets: [asset(2, 5_999), asset(11, 4_001)],
    })
    expect(overForty).toMatchObject({ required: true, code: 'MID_QUARTER_REQUIRED' })
  })

  it('excludes real property and other tax years from both sides', () => {
    const result = checkMidQuarterConvention({
      taxYear: 2025,
      assets: [
        asset(2, 6_000),
        asset(11, 4_000),
        asset(12, 9_000_000, 'RESIDENTIAL_RENTAL_BUILDING'),
        { assetClass: 'OFFICE_EQUIPMENT', placedInServiceDate: '2024-11-10', basisCents: 9_000_000 },
      ],
    })
    expect(result).toMatchObject({
      required: false,
      totalNonRealBasisCents: 10_000,
      q4BasisCents: 4_000,
    })
  })
})

describe('spreadAnnualDepreciation', () => {
  it('spreads evenly over active months with largest-remainder pennies first', () => {
    const rows = spreadAnnualDepreciation({
      annualCents: 10_001,
      year: 2025,
      placedInServiceDate: '2025-06-15',
    })
    expect(rows.map(row => row.month)).toEqual([
      '2025-06', '2025-07', '2025-08', '2025-09', '2025-10', '2025-11', '2025-12',
    ])
    expect(rows.map(row => row.amountCents)).toEqual([
      1_429, 1_429, 1_429, 1_429, 1_429, 1_428, 1_428,
    ])
    expect(sumRows(rows)).toBe(10_001)
  })

  it('stops at the disposal month and refuses years outside service', () => {
    const rows = spreadAnnualDepreciation({
      annualCents: 300,
      year: 2027,
      placedInServiceDate: '2025-06-01',
      disposedDate: '2027-03-15',
    })
    expect(rows.map(row => row.month)).toEqual(['2027-01', '2027-02', '2027-03'])
    expect(() =>
      spreadAnnualDepreciation({ annualCents: 100, year: 2024, placedInServiceDate: '2025-06-01' }),
    ).toThrow(FixedAssetError)
  })

  it('monthly recommended schedule sums to the annual schedule to the cent', () => {
    const monthly = buildMonthlyRecommendedSchedule({
      assetClass: 'RENTAL_PERSONAL_PROPERTY',
      placedInServiceDate: '2025-06-01',
      costBasisCents: 1_000_000,
    })
    expect(sumRows(monthly)).toBe(1_000_000)
    expect(monthly[0].month).toBe('2025-06')
    expect(monthly[monthly.length - 1].month).toBe('2030-12')
    expect(new Set(monthly.map(row => row.month)).size).toBe(monthly.length)
  })
})

describe('computeDisposalGainLoss', () => {
  it('computes NBV after §179/bonus/prior/posted and gain over NBV', () => {
    const result = computeDisposalGainLoss({
      costBasisCents: 1_000_000,
      postedDepreciationCents: 200_000,
      disposedDate: '2026-06-15',
      saleProceedsCents: 900_000,
    })
    expect(result).toMatchObject({
      netBookValueCents: 800_000,
      gainLossCents: 100_000,
      gainLossKind: 'GAIN',
    })
  })

  it('reports a loss below NBV and recovers elections in NBV', () => {
    const result = computeDisposalGainLoss({
      costBasisCents: 1_000_000,
      section179Cents: 100_000,
      bonusPct: 20,
      priorAccumulatedDepreciationCents: 100_000,
      postedDepreciationCents: 100_000,
      disposedDate: '2026-06-15',
      saleProceedsCents: 500_000,
    })
    // Recovered 100k §179 + 180k bonus + 200k depreciation; NBV 520k.
    expect(result.netBookValueCents).toBe(520_000)
    expect(result.gainLossCents).toBe(-20_000)
    expect(result.gainLossKind).toBe('LOSS')
  })

  it('refuses recovered depreciation beyond the depreciable basis', () => {
    expect(() =>
      computeDisposalGainLoss({
        costBasisCents: 100_000,
        postedDepreciationCents: 100_001,
        disposedDate: '2026-06-15',
        saleProceedsCents: 0,
      }),
    ).toThrow(FixedAssetError)
  })
})
