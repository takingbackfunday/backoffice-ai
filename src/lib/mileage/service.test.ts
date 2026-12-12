import { describe, expect, it, vi } from 'vitest'
import { money } from '@/lib/money'
import { createMileageService } from './service'

const day = (value: string) => new Date(`${value}T00:00:00Z`)

function tripRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'trip-1', userId: 'owner', workspaceId: 'prop-1', date: day('2026-06-30'),
    origin: 'Depot', destination: 'Site', purpose: 'Inspection', miles: money('100.00'),
    roundTrip: false, vehicleLabel: 'Truck', recordedAs: 'CONTEMPORANEOUS',
    provenance: 'APP', notes: null, createdAt: day('2026-06-30'), updatedAt: day('2026-06-30'),
    ...overrides,
  }
}

function fakeDb(overrides: {
  lockThrough?: string | null
  trip?: unknown
  trips?: unknown[]
  workspaces?: string[]
} = {}) {
  const state = {
    lockThrough: overrides.lockThrough ?? null,
    trip: overrides.trip === undefined ? tripRow() : overrides.trip,
    trips: overrides.trips ?? [] as unknown[],
    workspaces: new Set(overrides.workspaces ?? ['prop-1']),
  }
  const tx = {
    periodLock: {
      findUnique: vi.fn(async () => state.lockThrough ? { lockedThroughDate: day(state.lockThrough) } : null),
    },
    workspace: {
      findFirst: vi.fn(async ({ where }: { where: { id: string } }) =>
        state.workspaces.has(where.id) ? { id: where.id } : null),
    },
    mileageTrip: {
      findFirst: vi.fn(async ({ where }: { where: { id?: string; userId?: string } }) => {
        const row = state.trip as Record<string, unknown> | null
        if (!row) return null
        if (where.id && row.id !== where.id) return null
        return row
      }),
      findMany: vi.fn(async () => state.trips),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => tripRow({
        id: 'trip-new', workspaceId: data.workspaceId ?? null, date: data.date,
        origin: data.origin, destination: data.destination, purpose: data.purpose,
        miles: money(String(data.miles)), roundTrip: data.roundTrip ?? false,
        vehicleLabel: data.vehicleLabel, recordedAs: data.recordedAs,
        provenance: data.provenance, notes: data.notes ?? null,
      })),
      update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => tripRow({
        ...(state.trip as Record<string, unknown>),
        ...(data.date ? { date: data.date } : {}),
        ...(data.notes !== undefined ? { notes: data.notes } : {}),
        ...(data.miles ? { miles: money(String(data.miles)) } : {}),
        ...(data.recordedAs ? { recordedAs: data.recordedAs } : {}),
        ...(data.provenance ? { provenance: data.provenance } : {}),
      })),
      delete: vi.fn(async () => ({})),
    },
  }
  const db = { $transaction: vi.fn(async (run: (client: unknown) => Promise<unknown>) => run(tx)) }
  return { db: db as never, tx, state }
}

const baseInput = {
  workspaceId: 'prop-1', date: '2026-06-30', origin: 'Depot', destination: 'Site',
  purpose: 'Inspection', miles: '100.00', vehicleLabel: 'Truck', entryDate: '2026-07-03',
}

describe('mileage trip CRUD + contemporaneity', () => {
  it('records APP trips within 7 days as CONTEMPORANEOUS and late/owner-stated as RECONSTRUCTED', async () => {
    const { db } = fakeDb()
    const service = createMileageService(db)
    const fresh = await service.createMileageTrip('owner', baseInput)
    expect(fresh).toMatchObject({ recordedAs: 'CONTEMPORANEOUS', miles: '100.00', milesHundredths: 10_000 })

    const late = await service.createMileageTrip('owner', { ...baseInput, entryDate: '2026-07-08' })
    expect(late.recordedAs).toBe('RECONSTRUCTED')

    const stated = await service.createMileageTrip('owner', {
      ...baseInput, entryDate: '2026-07-01', provenance: 'OWNER_STATED',
    })
    expect(stated.recordedAs).toBe('RECONSTRUCTED')
  })

  it('fails closed on >2dp miles, zero miles, unpublished years and foreign workspaces', async () => {
    const service = createMileageService(fakeDb().db)
    await expect(service.createMileageTrip('owner', { ...baseInput, miles: '12.345' }))
      .rejects.toMatchObject({ status: 400 })
    await expect(service.createMileageTrip('owner', { ...baseInput, miles: '0.00' }))
      .rejects.toMatchObject({ status: 400 })
    await expect(service.createMileageTrip('owner', { ...baseInput, date: '2027-01-10', entryDate: '2027-01-10' }))
      .rejects.toMatchObject({ status: 400 })
    await expect(service.createMileageTrip('owner', { ...baseInput, workspaceId: 'foreign' }))
      .rejects.toMatchObject({ status: 404 })
  })

  it('enforces period locks but keeps notes-only edits allowed', async () => {
    const { db } = fakeDb({ lockThrough: '2026-06-30' })
    const service = createMileageService(db)
    await expect(service.createMileageTrip('owner', baseInput)).rejects.toMatchObject({ status: 409 })
    const noted = await service.updateMileageTrip('owner', 'trip-1', { notes: 'Corrected purpose note' })
    expect(noted.notes).toBe('Corrected purpose note')
    await expect(service.updateMileageTrip('owner', 'trip-1', { date: '2026-06-29' }))
      .rejects.toMatchObject({ status: 409 })
    await expect(service.deleteMileageTrip('owner', 'trip-1')).rejects.toMatchObject({ status: 409 })
  })

  it('recomputes recordedAs when the trip date moves past the 7-day window', async () => {
    const { db } = fakeDb()
    const service = createMileageService(db)
    const updated = await service.updateMileageTrip('owner', 'trip-1', {
      date: '2026-01-05', entryDate: '2026-07-03',
    })
    expect(updated.recordedAs).toBe('RECONSTRUCTED')
  })
})

describe('getMileageSummary', () => {
  it('buckets 2026 trips across the mid-year rate split per workspace', async () => {
    const trips = [
      tripRow({ id: 't1', date: day('2026-06-30'), miles: money('100.00'), workspaceId: 'prop-1' }),
      tripRow({ id: 't2', date: day('2026-07-01'), miles: money('100.00'), workspaceId: 'prop-1' }),
      tripRow({ id: 't3', date: day('2026-07-01'), miles: money('10.00'), roundTrip: true, workspaceId: null }),
    ]
    const service = createMileageService(fakeDb({ trips }).db)
    const summary = await service.getMileageSummary('owner', { year: 2026 })
    // H1: 100 mi × 72.5¢ = $72.50; H2: 100 × 76¢ = $76.00; round trip 20 × 76¢ = $15.20.
    expect(summary.tripCount).toBe(3)
    expect(summary.totalCents).toBe(7_250 + 7_600 + 1_520)
    expect(summary.periods).toHaveLength(3)
    // Null-workspace bucket sorts first, then prop-1 buckets by rate start.
    expect(summary.periods.map(period => period.rateTenthCents)).toEqual([760, 725, 760])
  })
})
