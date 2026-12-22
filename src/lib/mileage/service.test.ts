import { describe, expect, it, vi } from 'vitest'
import { money } from '@/lib/money'
import { createMileageService } from './service'
import { mileageTripsToCsv } from './csv'

const day = (value: string) => new Date(`${value}T00:00:00Z`)

function tripRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'trip-1', userId: 'owner', projectId: 'prop-1', date: day('2026-06-30'),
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
  projects?: string[]
} = {}) {
  const state = {
    lockThrough: overrides.lockThrough ?? null,
    trip: overrides.trip === undefined ? tripRow() : overrides.trip,
    trips: overrides.trips ?? [] as unknown[],
    projects: new Set(overrides.projects ?? ['prop-1']),
  }
  const tx = {
    periodLock: {
      findUnique: vi.fn(async () => state.lockThrough ? { lockedThroughDate: day(state.lockThrough) } : null),
    },
    project: {
      findFirst: vi.fn(async ({ where }: { where: { id: string } }) =>
        state.projects.has(where.id) ? { id: where.id } : null),
      findMany: vi.fn(async ({ where }: { where?: { id?: string | { in: string[] } } } = {}) => {
        const wanted = typeof where?.id === 'string' ? [where.id] : where?.id?.in ?? [...state.projects]
        return wanted.filter(id => state.projects.has(id)).map(id => ({ id }))
      }),
    },
    mileageTrip: {
      findFirst: vi.fn(async ({ where }: { where: { id?: string; userId?: string } }) => {
        const row = state.trip as Record<string, unknown> | null
        if (!row) return null
        if (where.id && row.id !== where.id) return null
        return row
      }),
      findMany: vi.fn(async (args: { where?: { projectId?: string | null; project?: { userId: string } } } = {}) => {
        const { projectId, project } = args?.where ?? {}
        return (state.trips as Record<string, unknown>[]).filter(row =>
          (projectId === undefined || row.projectId === projectId) &&
          (!project || (typeof row.projectId === 'string' && state.projects.has(row.projectId))))
      }),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => tripRow({
        id: 'trip-new', projectId: data.projectId ?? null, date: data.date,
        origin: data.origin, destination: data.destination, purpose: data.purpose,
        miles: money(String(data.miles)), roundTrip: data.roundTrip ?? false,
        vehicleLabel: data.vehicleLabel, recordedAs: data.recordedAs,
        provenance: data.provenance, notes: data.notes ?? null,
      })),
      update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => tripRow({
        ...(state.trip as Record<string, unknown>),
        ...(data.projectId !== undefined ? { projectId: data.projectId } : {}),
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
      tripRow({ id: 't1', date: day('2026-06-30'), miles: money('100.00'), projectId: 'prop-1' }),
      tripRow({ id: 't2', date: day('2026-07-01'), miles: money('100.00'), projectId: 'prop-1' }),
      tripRow({ id: 't3', date: day('2026-07-01'), miles: money('10.00'), roundTrip: true, projectId: null }),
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

describe('listMileageTripsWithSummary', () => {
  it('fetches trips once with one ownership lookup, preserving per-project rounding before masking', async () => {
    const trips = [
      tripRow({ id: 'owned', miles: money('0.01'), projectId: 'prop-1' }),
      tripRow({ id: 'f1', miles: money('0.01'), projectId: 'foreign-1' }),
      tripRow({ id: 'f2', miles: money('0.01'), projectId: 'foreign-2' }),
      tripRow({ id: 'unassigned', miles: money('0.01'), projectId: null }),
    ]
    const { db, tx } = fakeDb({ trips })
    const result = await createMileageService(db).listMileageTripsWithSummary('owner', { year: 2026 })

    expect(tx.mileageTrip.findMany).toHaveBeenCalledTimes(1)
    expect(tx.project.findMany).toHaveBeenCalledTimes(1)
    expect(tx.mileageTrip.findMany.mock.calls[0][0]).toMatchObject({
      where: { userId: 'owner', date: { gte: day('2026-01-01'), lt: day('2027-01-01') } },
    })

    expect(result.trips).toHaveLength(4)
    expect(JSON.stringify(result)).not.toContain('foreign-')
    expect(JSON.stringify(result.trips)).toContain('prop-1')
    // Raw buckets first: each 0.01 mi at 72.5c rounds half-up to 1c. Masking
    // first would merge the three null-labelled buckets into one 2c bucket.
    expect(result.summary?.totalCents).toBe(4)
    expect(result.summary?.tripCount).toBe(4)
    expect(result.summary?.periods).toHaveLength(4)
    expect(result.summary?.periods.map(period => period.deductionCents)).toEqual([1, 1, 1, 1])
  })

  it('returns trips with a null summary when no rate is published, while shared filter errors propagate', async () => {
    const trips = [tripRow({ id: 'future', date: day('2027-01-10') })]
    const { db, tx } = fakeDb({ trips })
    const service = createMileageService(db)
    const result = await service.listMileageTripsWithSummary('owner', { year: 2027 })
    expect(result.trips.map(trip => trip.id)).toEqual(['future'])
    expect(result.summary).toBeNull()
    await expect(service.listMileageTripsWithSummary('owner', { year: 1800 })).rejects.toMatchObject({ status: 400 })
    expect(tx.mileageTrip.findMany).toHaveBeenCalledTimes(1)
  })
})

describe('live foreign masking (trips, summary, CSV)', () => {
  it('masks foreign project IDs in the trip list and CSV while preserving owned, null and notes', async () => {
    const trips = [
      tripRow({ id: 't-owned', projectId: 'prop-1', notes: 'owned note' }),
      tripRow({ id: 't-foreign', projectId: 'foreign-proj', notes: 'foreign note text' }),
      tripRow({ id: 't-null', projectId: null }),
    ]
    const service = createMileageService(fakeDb({ trips }).db)
    const rows = await service.listMileageTrips('owner')
    expect(rows.map(row => row.workspaceId)).toEqual(['prop-1', null, null])
    expect(rows.map(row => row.notes)).toEqual(['owned note', 'foreign note text', null])
    expect(JSON.stringify(rows)).not.toContain('foreign-proj')

    const csv = mileageTripsToCsv(rows)
    expect(csv).not.toContain('foreign-proj')
    expect(csv).toContain(',prop-1,')
    expect(csv).toContain('foreign note text')
    expect(csv.trimEnd().split('\n')).toHaveLength(4)

    // A specific non-null filter is scoped by the project relation's owner, so foreign links cannot match.
    expect(await service.listMileageTrips('owner', { workspaceId: 'foreign-proj' })).toEqual([])
    expect((await service.listMileageTrips('owner', { workspaceId: 'prop-1' })).map(row => row.id)).toEqual(['t-owned'])
    expect((await service.listMileageTrips('owner', { workspaceId: null })).map(row => row.id)).toEqual(['t-null'])
    expect(await service.getMileageSummary('owner', { workspaceId: 'foreign-proj' }))
      .toMatchObject({ totalCents: 0, tripCount: 0, periods: [] })
  })

  it('masks a pre-existing foreign project on notes-only update without rewriting the stored assignment', async () => {
    const { db, tx } = fakeDb({ trip: tripRow({ projectId: 'foreign-proj' }) })
    const service = createMileageService(db)
    const updated = await service.updateMileageTrip('owner', 'trip-1', { notes: 'Corrected note' })
    expect(updated.workspaceId).toBeNull()
    expect(updated.notes).toBe('Corrected note')
    expect(JSON.stringify(updated)).not.toContain('foreign-proj')
    const updateData = (tx.mileageTrip.update.mock.calls[0][0] as unknown as { data: Record<string, unknown> }).data
    expect(updateData).not.toHaveProperty('projectId')
  })

  it('groups by raw project IDs first, then masks periods without merging foreign buckets or changing amounts', async () => {
    const trips = [
      tripRow({ id: 'f1-h1', date: day('2026-06-30'), miles: money('100.00'), projectId: 'foreign-1' }),
      tripRow({ id: 'f2-h1', date: day('2026-06-30'), miles: money('100.00'), projectId: 'foreign-2' }),
      tripRow({ id: 'null-h1', date: day('2026-06-30'), miles: money('10.00'), projectId: null }),
      tripRow({ id: 'owned-h1', date: day('2026-06-30'), miles: money('100.00'), projectId: 'prop-1' }),
      tripRow({ id: 'f1-h2', date: day('2026-07-01'), miles: money('100.00'), projectId: 'foreign-1' }),
    ]
    const service = createMileageService(fakeDb({ trips }).db)
    const summary = await service.getMileageSummary('owner', { year: 2026 })
    expect(summary.tripCount).toBe(5)
    expect(summary.periods).toHaveLength(5)
    // Raw sort: null, foreign-1 (H1,H2), foreign-2, prop-1; masking nulls foreign labels in place.
    expect(summary.periods.map(period => period.workspaceId)).toEqual([null, null, null, null, 'prop-1'])
    expect(summary.periods.map(period => period.deductionCents)).toEqual([725, 7250, 7600, 7250, 7250])
    expect(summary.periods.map(period => period.tripCount)).toEqual([1, 1, 1, 1, 1])
    expect(summary.totalCents).toBe(725 + 7250 + 7600 + 7250 + 7250)
    expect(JSON.stringify(summary)).not.toContain('foreign-')
  })

  it('keeps per-bucket rounding for distinct foreign projects in the same rate period', async () => {
    // 0.01 mi at 72.5¢ rounds to 1¢ per bucket; merging the three buckets first would total 2¢ instead of 3¢.
    const trips = [
      tripRow({ id: 'r1', date: day('2026-06-30'), miles: money('0.01'), projectId: 'foreign-1' }),
      tripRow({ id: 'r2', date: day('2026-06-30'), miles: money('0.01'), projectId: 'foreign-2' }),
      tripRow({ id: 'r3', date: day('2026-06-30'), miles: money('0.01'), projectId: null }),
    ]
    const service = createMileageService(fakeDb({ trips }).db)
    const summary = await service.getMileageSummary('owner')
    expect(summary.periods).toHaveLength(3)
    expect(summary.periods.map(period => period.deductionCents)).toEqual([1, 1, 1])
    expect(summary.periods.map(period => period.workspaceId)).toEqual([null, null, null])
    expect(summary.totalCents).toBe(3)
    expect(JSON.stringify(summary)).not.toContain('foreign-')
  })
})
