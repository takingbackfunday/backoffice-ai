/**
 * Mileage deduction math — pure integer arithmetic.
 *
 * Miles are carried as integer hundredths (the cents analogue for distance;
 * `Decimal(8,2)` at the DB boundary converts via `milesToHundredths`).
 * Deductions round half-up exactly once per (workspace, rate-period) bucket:
 * `roundHalfUp(Σ milesHundredths × (roundTrip ? 2 : 1) × rateTenthCents / 1000)`
 * cents. Summing per-trip rounded deductions can therefore differ by a cent
 * from `summarizeMileage` — the bucketed total is the Schedule E figure.
 */

import type { Cents } from '@/lib/tax-close/types'
import { MileageRateError, assertCalendarDay, mileageRateForDate } from './rates'

export type MileageTripCalcInput = {
  /** YYYY-MM-DD */
  date: string
  /** One-way miles × 100, safe integer >= 0. */
  milesHundredths: number
  roundTrip?: boolean
  /** Optional property/workspace bucket for Schedule E Line 6 totals. */
  workspaceId?: string | null
}

export type RecordedAs = 'CONTEMPORANEOUS' | 'RECONSTRUCTED'

/**
 * Parse a decimal miles string ("12.34", "12", "0.5") to integer hundredths
 * without floating point. More than two decimals are rejected, never rounded.
 */
export function milesToHundredths(raw: string): number {
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(raw.trim())
  if (!match) throw new MileageRateError(`Invalid miles value: ${raw}`)
  const hundredths = Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0') || '0')
  if (!Number.isSafeInteger(hundredths)) throw new MileageRateError(`Miles value out of range: ${raw}`)
  return hundredths
}

function assertMilesHundredths(value: number): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new MileageRateError(`Miles hundredths must be a safe integer >= 0, got ${value}.`)
  }
}

/** One-way miles doubled for round trips, still in hundredths. */
export function effectiveMilesHundredths(trip: MileageTripCalcInput): number {
  assertMilesHundredths(trip.milesHundredths)
  return trip.roundTrip ? trip.milesHundredths * 2 : trip.milesHundredths
}

/** roundHalfUp(effectiveHundredths × rateTenthCents / 1000); BigInt product. */
function deductionForBucket(effectiveHundredths: bigint, rateTenthCents: number): Cents {
  const numerator = effectiveHundredths * BigInt(rateTenthCents)
  const quotient = numerator / BigInt(1000)
  const remainder = numerator % BigInt(1000)
  const rounded = remainder * BigInt(2) >= BigInt(1000) ? quotient + BigInt(1) : quotient
  if (rounded > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new MileageRateError('Mileage deduction exceeds safe integer cents.')
  }
  return Number(rounded)
}

/** Single-trip deduction (rounded per trip; see module header for totals). */
export function tripDeductionCents(trip: MileageTripCalcInput): Cents {
  const rate = mileageRateForDate(trip.date)
  return deductionForBucket(BigInt(effectiveMilesHundredths(trip)), rate.rateTenthCents)
}

export type MileagePeriodTotal = {
  workspaceId: string | null
  rateFrom: string
  rateTo: string
  rateTenthCents: number
  effectiveMilesHundredths: number
  deductionCents: Cents
  tripCount: number
}

export type MileageSummary = {
  totalCents: Cents
  periods: MileagePeriodTotal[]
}

/**
 * Total trips per (workspace, rate period) with one half-up rounding per
 * bucket. Periods are sorted by workspace (null first), then rate start.
 */
export function summarizeMileage(trips: readonly MileageTripCalcInput[]): MileageSummary {
  type Bucket = MileagePeriodTotal & { effective: bigint }
  const buckets = new Map<string, Bucket>()
  for (const trip of trips) {
    const rate = mileageRateForDate(trip.date)
    const workspaceId = trip.workspaceId ?? null
    const key = JSON.stringify([workspaceId, rate.from])
    const existing = buckets.get(key)
    const effective = BigInt(effectiveMilesHundredths(trip))
    if (existing) {
      existing.effective += effective
      existing.tripCount += 1
    } else {
      buckets.set(key, {
        workspaceId,
        rateFrom: rate.from,
        rateTo: rate.to,
        rateTenthCents: rate.rateTenthCents,
        effectiveMilesHundredths: 0,
        deductionCents: 0,
        tripCount: 1,
        effective,
      })
    }
  }
  const periods: MileagePeriodTotal[] = [...buckets.values()]
    .map(bucket => {
      if (bucket.effective > BigInt(Number.MAX_SAFE_INTEGER)) {
        throw new MileageRateError('Mileage total exceeds safe integer hundredths.')
      }
      return {
        workspaceId: bucket.workspaceId,
        rateFrom: bucket.rateFrom,
        rateTo: bucket.rateTo,
        rateTenthCents: bucket.rateTenthCents,
        effectiveMilesHundredths: Number(bucket.effective),
        deductionCents: deductionForBucket(bucket.effective, bucket.rateTenthCents),
        tripCount: bucket.tripCount,
      }
    })
    .sort(
      (a, b) =>
        String(a.workspaceId ?? '').localeCompare(String(b.workspaceId ?? '')) ||
        a.rateFrom.localeCompare(b.rateFrom),
    )
  return {
    totalCents: periods.reduce((sum, period) => sum + period.deductionCents, 0),
    periods,
  }
}

const DAY_MS = 86_400_000

/**
 * Contemporaneity: entries recorded more than 7 days after the trip, and
 * every owner-stated (MCP) entry, are `RECONSTRUCTED`. Dates are YYYY-MM-DD.
 */
export function resolveRecordedAs(input: {
  tripDate: string
  entryDate: string
  provenance: 'APP' | 'OWNER_STATED'
}): RecordedAs {
  assertCalendarDay(input.tripDate, 'trip date')
  assertCalendarDay(input.entryDate, 'entry date')
  if (input.provenance === 'OWNER_STATED') return 'RECONSTRUCTED'
  const tripMs = Date.parse(`${input.tripDate}T00:00:00Z`)
  const entryMs = Date.parse(`${input.entryDate}T00:00:00Z`)
  const daysLate = Math.round((entryMs - tripMs) / DAY_MS)
  return daysLate > 7 ? 'RECONSTRUCTED' : 'CONTEMPORANEOUS'
}
