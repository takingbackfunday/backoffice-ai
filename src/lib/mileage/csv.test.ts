import { describe, expect, it } from 'vitest'
import { mileageTripsToCsv } from './csv'
import type { MileageTripRecord } from './service'

const trip: MileageTripRecord = {
  id: 't1', workspaceId: 'prop-1', date: '2025-06-15', origin: 'Office, "Main"', destination: 'Property',
  purpose: 'Inspection', miles: '10.00', milesHundredths: 1000, roundTrip: true, vehicleLabel: 'Truck',
  recordedAs: 'CONTEMPORANEOUS', provenance: 'APP', notes: null,
  createdAt: '2025-06-15T12:00:00.000Z', updatedAt: '2025-06-15T12:00:00.000Z',
}

describe('mileageTripsToCsv', () => {
  it('emits a header and one escaped row per trip with the per-trip deduction', () => {
    const csv = mileageTripsToCsv([trip])
    const lines = csv.trimEnd().split('\n')
    expect(lines[0]).toContain('deduction_cents')
    expect(lines[1]).toContain('"Office, ""Main"""')
    // 10.00 mi round trip = 20 mi × 70.0¢ (2025) = 1,400¢.
    expect(lines[1].endsWith(',1400')).toBe(true)
    expect(lines[1]).toContain('true')
  })

  it('renders an empty list as header-only', () => {
    expect(mileageTripsToCsv([]).trimEnd().split('\n')).toHaveLength(1)
  })

  it('keeps masked (unassigned) trips as separate rows with an empty project column and unchanged deductions', () => {
    const masked: MileageTripRecord = { ...trip, id: 't2', workspaceId: null, notes: 'keep me' }
    const csv = mileageTripsToCsv([trip, masked])
    const lines = csv.trimEnd().split('\n')
    expect(lines).toHaveLength(3)
    expect(lines[1]).toContain(',prop-1,')
    expect(lines[2]).toContain('2025-06-15T12:00:00.000Z,,')
    expect(lines[2]).toContain('keep me')
    expect(lines[2].endsWith(',1400')).toBe(true)
  })
})
