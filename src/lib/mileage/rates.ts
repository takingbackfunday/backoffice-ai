/**
 * Date-versioned IRS standard mileage rates — pure data + lookup.
 *
 * Rates are stored in tenths of a cent (67.0¢ = 670) so deduction math in
 * `./calc` stays in exact integers. Lookup fails closed: a trip date with
 * no published rate is rejected rather than priced at a neighbouring year.
 */

export class MileageRateError extends Error {
  readonly status = 400
}

export type MileageRatePeriod = {
  /** Inclusive YYYY-MM-DD bounds. */
  from: string
  to: string
  /** Rate in tenths of a cent (72.5¢ = 725). */
  rateTenthCents: number
  /** IRS notice/release that published the rate. */
  source: string
}

export const IRS_MILEAGE_RATES: readonly MileageRatePeriod[] = [
  { from: '2024-01-01', to: '2024-12-31', rateTenthCents: 670, source: 'IR-2023-239' },
  { from: '2025-01-01', to: '2025-12-31', rateTenthCents: 700, source: 'IR-2024-312' },
  { from: '2026-01-01', to: '2026-06-30', rateTenthCents: 725, source: 'IR-2025-128' },
  { from: '2026-07-01', to: '2026-12-31', rateTenthCents: 760, source: 'IR-2026-29' },
]

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

/** Validate a YYYY-MM-DD calendar day (rejects rollovers like 2025-02-30). */
export function assertCalendarDay(value: string, label = 'date'): void {
  if (!DATE_RE.test(value)) throw new MileageRateError(`${label} must be YYYY-MM-DD, got ${value}`)
  const ms = Date.parse(`${value}T00:00:00Z`)
  if (!Number.isFinite(ms)) throw new MileageRateError(`${label} is not a valid date: ${value}`)
  const parsed = new Date(ms)
  const canonical = `${parsed.getUTCFullYear()}-${String(parsed.getUTCMonth() + 1).padStart(2, '0')}-${String(parsed.getUTCDate()).padStart(2, '0')}`
  if (canonical !== value) throw new MileageRateError(`${label} is not a valid date: ${value}`)
}

/** The IRS rate period covering `date` (YYYY-MM-DD); throws when unpublished. */
export function mileageRateForDate(date: string): MileageRatePeriod {
  assertCalendarDay(date, 'trip date')
  const period = IRS_MILEAGE_RATES.find(rate => date >= rate.from && date <= rate.to)
  if (!period) {
    throw new MileageRateError(
      `No IRS standard mileage rate is published for ${date}. Add the year's rate from the IRS release before calculating.`,
    )
  }
  return period
}
