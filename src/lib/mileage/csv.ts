import { tripDeductionCents } from './calc'
import type { MileageTripRecord } from './service'

const COLUMNS = [
  'date', 'entered_at', 'workspace_id', 'origin', 'destination', 'purpose',
  'vehicle_label', 'miles_one_way', 'round_trip', 'recorded_as', 'provenance', 'notes', 'deduction_cents',
] as const

function escapeCell(value: string): string {
  return /[",\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value
}

/** CSV export of a trip list; deduction is the per-trip figure (Schedule E
 *  Line 6 itself uses the per-(property, rate-period) bucketed total). */
export function mileageTripsToCsv(trips: readonly MileageTripRecord[]): string {
  const lines = [COLUMNS.join(',')]
  for (const trip of trips) {
    let deduction = ''
    try {
      deduction = String(tripDeductionCents({ date: trip.date, milesHundredths: trip.milesHundredths, roundTrip: trip.roundTrip, workspaceId: trip.workspaceId }))
    } catch { deduction = '' }
    lines.push([
      trip.date, trip.createdAt, trip.workspaceId ?? '', trip.origin, trip.destination, trip.purpose,
      trip.vehicleLabel, trip.miles, trip.roundTrip ? 'true' : 'false', trip.recordedAs,
      trip.provenance, trip.notes ?? '', deduction,
    ].map(value => escapeCell(String(value))).join(','))
  }
  return `${lines.join('\n')}\n`
}
