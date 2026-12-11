/**
 * 1099-NEC reporting thresholds (SDD §3.13.6, gate 1).
 *
 * The rule is "or more" — a vendor total **at or above** the threshold is
 * reportable. Years without a published threshold refuse rather than guess:
 * 2028 onward is inflation-adjusted and entered here only when published.
 * (2027: $2,100 per IRS Rev. Proc. 2026-35, §.52 — verified against the
 * IRS-published PDF; the inflation adjustment rounds to the nearest $100.)
 */
import type { Cents } from '@/lib/tax-close/types'

export class Tax1099Error extends Error {}

const THRESHOLDS_CENTS: Readonly<Record<number, Cents>> = {
  2025: 60_000, // $600.00
  2026: 200_000, // $2,000.00
  2027: 210_000, // $2,100.00 — Rev. Proc. 2026-35 §.52
}

/** Reporting threshold in cents for a tax year; throws when not published. */
export function thresholdCentsForYear(taxYear: number): Cents {
  const threshold = THRESHOLDS_CENTS[taxYear]
  if (threshold === undefined) {
    throw new Tax1099Error(`1099 threshold not published for tax year ${taxYear}`)
  }
  return threshold
}

/** The "or more" rule: totals are compared as positive magnitudes. */
export function meetsThreshold(totalCents: Cents, thresholdCents: Cents): boolean {
  return totalCents >= thresholdCents
}
