import { describe, expect, it } from 'vitest'
import {
  effectiveMilesHundredths,
  milesToHundredths,
  resolveRecordedAs,
  summarizeMileage,
  tripDeductionCents,
} from './calc'
import { MileageRateError, mileageRateForDate } from './rates'

describe('mileageRateForDate', () => {
  it('splits the 2026 rate at mid-year', () => {
    expect(mileageRateForDate('2026-06-30').rateTenthCents).toBe(725)
    expect(mileageRateForDate('2026-07-01').rateTenthCents).toBe(760)
    expect(mileageRateForDate('2024-06-15').rateTenthCents).toBe(670)
    expect(mileageRateForDate('2025-12-31').rateTenthCents).toBe(700)
  })

  it('fails closed for unpublished years and invalid dates', () => {
    expect(() => mileageRateForDate('2023-12-31')).toThrow(MileageRateError)
    expect(() => mileageRateForDate('2027-01-01')).toThrow(MileageRateError)
    expect(() => mileageRateForDate('2025-02-30')).toThrow(MileageRateError)
  })
})

describe('milesToHundredths', () => {
  it('parses decimal strings without floating point', () => {
    expect(milesToHundredths('12.34')).toBe(1234)
    expect(milesToHundredths('12')).toBe(1200)
    expect(milesToHundredths('0.5')).toBe(50)
    expect(milesToHundredths(' 7.05 ')).toBe(705)
  })

  it('rejects extra precision and negatives rather than rounding them', () => {
    expect(() => milesToHundredths('12.345')).toThrow(MileageRateError)
    expect(() => milesToHundredths('-1')).toThrow(MileageRateError)
    expect(() => milesToHundredths('abc')).toThrow(MileageRateError)
  })
})

describe('tripDeductionCents', () => {
  it('70¢ × 100 one-way miles = $70.00 in 2025', () => {
    expect(
      tripDeductionCents({ date: '2025-06-01', milesHundredths: 10_000 }),
    ).toBe(7_000)
  })

  it('doubles effective miles for round trips', () => {
    const trip = { date: '2026-03-01', milesHundredths: 5_000, roundTrip: true }
    expect(effectiveMilesHundredths(trip)).toBe(10_000)
    // 100 effective miles × 72.5¢ = $72.50.
    expect(tripDeductionCents(trip)).toBe(7_250)
  })

  it('rounds half-up: 0.20 mi at 72.5¢ is 14.5¢ -> 15¢', () => {
    expect(tripDeductionCents({ date: '2026-01-15', milesHundredths: 20 })).toBe(15)
  })

  it('rejects unsupported years and negative miles', () => {
    expect(() =>
      tripDeductionCents({ date: '2027-06-01', milesHundredths: 100 }),
    ).toThrow(MileageRateError)
    expect(() =>
      tripDeductionCents({ date: '2025-06-01', milesHundredths: -1 }),
    ).toThrow(MileageRateError)
  })
})

describe('summarizeMileage', () => {
  it('rounds once per rate-period bucket, not per trip', () => {
    // Two 0.01-mi trips: per-trip rounding gives 1¢ + 1¢; the bucketed
    // Schedule E total is roundHalfUp(2 × 700 / 1000) = 1¢.
    const summary = summarizeMileage([
      { date: '2025-01-10', milesHundredths: 1 },
      { date: '2025-02-10', milesHundredths: 1 },
    ])
    expect(tripDeductionCents({ date: '2025-01-10', milesHundredths: 1 })).toBe(1)
    expect(summary.totalCents).toBe(1)
    expect(summary.periods).toEqual([
      {
        workspaceId: null,
        rateFrom: '2025-01-01',
        rateTo: '2025-12-31',
        rateTenthCents: 700,
        effectiveMilesHundredths: 2,
        deductionCents: 1,
        tripCount: 2,
      },
    ])
  })

  it('separates the 2026 mid-year periods and workspaces into their own buckets', () => {
    const summary = summarizeMileage([
      { date: '2026-06-30', milesHundredths: 10_000, workspaceId: 'prop-a' },
      { date: '2026-07-01', milesHundredths: 10_000, workspaceId: 'prop-a' },
      { date: '2026-07-01', milesHundredths: 10_000, workspaceId: 'prop-b' },
    ])
    expect(summary.periods.map(period => period.rateTenthCents)).toEqual([725, 760, 760])
    expect(summary.periods.map(period => period.deductionCents)).toEqual([7_250, 7_600, 7_600])
    expect(summary.totalCents).toBe(22_450)
  })

  it('fails closed when any trip falls in an unpublished year', () => {
    expect(() =>
      summarizeMileage([
        { date: '2025-06-01', milesHundredths: 100 },
        { date: '2028-06-01', milesHundredths: 100 },
      ]),
    ).toThrow(MileageRateError)
  })
})

describe('resolveRecordedAs', () => {
  it('is contemporaneous within 7 days, reconstructed after', () => {
    expect(
      resolveRecordedAs({ tripDate: '2026-01-01', entryDate: '2026-01-08', provenance: 'APP' }),
    ).toBe('CONTEMPORANEOUS')
    expect(
      resolveRecordedAs({ tripDate: '2026-01-01', entryDate: '2026-01-09', provenance: 'APP' }),
    ).toBe('RECONSTRUCTED')
  })

  it('owner-stated (MCP) entries are always reconstructed', () => {
    expect(
      resolveRecordedAs({
        tripDate: '2026-01-01',
        entryDate: '2026-01-01',
        provenance: 'OWNER_STATED',
      }),
    ).toBe('RECONSTRUCTED')
  })
})
