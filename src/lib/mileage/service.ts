/**
 * Mileage log service (R2): owner-scoped trip CRUD and IRS-rate summaries.
 * Pure math lives in `./calc` + `./rates`; this module is the Prisma
 * boundary and mirrors the period-lock guard (service checks first, Postgres
 * triggers as backstop; notes-only edits stay allowed on locked rows).
 * Mileage is a tax-close Schedule E Line 6 figure only — it never enters
 * financial-statement P&L or any cash total (wiring in the follow-up slice).
 */

import type { MileageTrip, Prisma, PrismaClient } from '@/generated/prisma/client'
import { ownedProjectIdSet } from '@/lib/owned-projects'
import { assertDatesUnlocked } from '@/lib/period-locks/guard'
import {
  milesToHundredths,
  resolveRecordedAs,
  summarizeMileage,
  type MileageSummary,
} from './calc'
import { MileageRateError, mileageRateForDate } from './rates'

export class MileageServiceError extends Error {
  constructor(message: string, readonly status = 400, readonly code?: string) {
    super(message)
    this.name = 'MileageServiceError'
  }
}

const notFound = () => new MileageServiceError('Record not found.', 404)
const MAX_HUNDREDTHS = 99_999_999 // Decimal(8,2) ceiling: 999999.99 miles

export type MileageTripInput = {
  workspaceId?: string | null
  /** YYYY-MM-DD */
  date: string
  origin: string
  destination: string
  purpose: string
  /** Decimal miles string, one-way, at most 2 decimals (e.g. "12.34"). */
  miles: string
  roundTrip?: boolean
  vehicleLabel: string
  notes?: string | null
  provenance?: 'APP' | 'OWNER_STATED'
  /** YYYY-MM-DD entry date for contemporaneity; defaults to today (UTC). */
  entryDate?: string
}

export type MileageTripChanges = Partial<Omit<MileageTripInput, 'miles'>> & { miles?: string }

export type MileageTripRecord = {
  id: string
  workspaceId: string | null
  date: string
  origin: string
  destination: string
  purpose: string
  miles: string
  milesHundredths: number
  roundTrip: boolean
  vehicleLabel: string
  recordedAs: string
  provenance: string
  notes: string | null
  createdAt: string
  updatedAt: string
}

type TripFilter = { workspaceId?: string | null; year?: number; vehicleLabel?: string }

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const isoDay = (date: Date): string => date.toISOString().slice(0, 10)
const utcDay = (day: string): Date => new Date(`${day}T00:00:00Z`)

function mapRateError(error: unknown): never {
  if (error instanceof MileageRateError) throw new MileageServiceError(error.message, error.status)
  throw error
}

function assertDay(value: string, label: string): string {
  try {
    mileageRateForDate(value) // validates calendar day + published rate, fail-closed
  } catch (error) {
    if (error instanceof MileageRateError && /must be YYYY-MM-DD|not a valid date/.test(error.message)) {
      throw new MileageServiceError(`${label} must be a valid YYYY-MM-DD date.`, 400)
    }
    return mapRateError(error)
  }
  return value
}

function assertText(value: string, label: string, max = 200): string {
  const trimmed = value?.trim()
  if (!trimmed || trimmed.length > max) {
    throw new MileageServiceError(`${label} is required (max ${max} characters).`, 400)
  }
  return trimmed
}

function parseMiles(raw: string): number {
  let hundredths: number
  try {
    hundredths = milesToHundredths(raw)
  } catch (error) {
    return mapRateError(error)
  }
  if (hundredths <= 0) throw new MileageServiceError('Miles must be greater than zero.', 400)
  if (hundredths > MAX_HUNDREDTHS) throw new MileageServiceError('Miles exceed the maximum recordable amount.', 400)
  return hundredths
}

function milesStringFromHundredths(hundredths: number): string {
  const whole = Math.floor(hundredths / 100)
  return `${whole}.${String(hundredths % 100).padStart(2, '0')}`
}

export function serializeMileageTrip(row: MileageTrip, ownedProjectIds?: ReadonlySet<string>): MileageTripRecord {
  const milesHundredths = milesToHundredths(row.miles.toString())
  return {
    id: row.id,
    workspaceId: row.projectId && ownedProjectIds && !ownedProjectIds.has(row.projectId) ? null : row.projectId,
    date: isoDay(row.date),
    origin: row.origin,
    destination: row.destination,
    purpose: row.purpose,
    miles: row.miles.toFixed(2),
    milesHundredths,
    roundTrip: row.roundTrip,
    vehicleLabel: row.vehicleLabel,
    recordedAs: row.recordedAs,
    provenance: row.provenance,
    notes: row.notes,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }
}

type Db = Pick<PrismaClient, '$transaction'>
type Tx = Prisma.TransactionClient

export function createMileageService(db: Db) {
  async function requireOwnedProject(tx: Tx, userId: string, projectId: string | null | undefined) {
    if (projectId === null || projectId === undefined) return
    const project = await tx.project.findFirst({ where: { id: projectId, userId }, select: { id: true } })
    if (!project) throw notFound()
  }

  async function requireTrip(tx: Tx, userId: string, tripId: string): Promise<MileageTrip> {
    const trip = await tx.mileageTrip.findFirst({ where: { id: tripId, userId } })
    if (!trip) throw notFound()
    return trip
  }

  function todayUtc(): string {
    return isoDay(new Date())
  }

  function recordedAsFor(input: { date: string; provenance?: 'APP' | 'OWNER_STATED'; entryDate?: string }): string {
    try {
      return resolveRecordedAs({
        tripDate: input.date,
        entryDate: input.entryDate ?? todayUtc(),
        provenance: input.provenance ?? 'APP',
      })
    } catch (error) {
      return mapRateError(error)
    }
  }

  async function loadMileageTrips(userId: string, filter: TripFilter) {
    if (filter.year !== undefined && (!Number.isSafeInteger(filter.year) || filter.year < 1900 || filter.year > 2100)) {
      throw new MileageServiceError('Year must be a four-digit year.', 400)
    }
    const projectId = filter.workspaceId
    const rows = await db.$transaction(tx => tx.mileageTrip.findMany({
      where: {
        userId,
        ...(projectId !== undefined
          ? { projectId, ...(projectId ? { project: { userId } } : {}) }
          : {}),
        ...(filter.year !== undefined
          ? { date: { gte: utcDay(`${filter.year}-01-01`), lt: utcDay(`${filter.year + 1}-01-01`) } }
          : {}),
        ...(filter.vehicleLabel ? { vehicleLabel: filter.vehicleLabel } : {}),
      },
      orderBy: [{ date: 'asc' }, { id: 'asc' }],
      take: 5001,
    }))
    if (rows.length > 5000) {
      throw new MileageServiceError('Too many mileage trips to list; narrow the filter by year or property.', 400)
    }
    const ownedProjectIds = await db.$transaction(tx => ownedProjectIdSet(tx, userId, rows.map(row => row.projectId)))
    return { rows, ownedProjectIds }
  }

  /** Group and round on raw project IDs, then mask period labels in place. */
  function summarizeRows(
    rows: MileageTrip[],
    ownedProjectIds: ReadonlySet<string>,
  ): MileageSummary & { tripCount: number } {
    let summary: MileageSummary
    try {
      summary = summarizeMileage(rows.map(row => ({
        date: isoDay(row.date),
        milesHundredths: milesToHundredths(row.miles.toString()),
        roundTrip: row.roundTrip,
        workspaceId: row.projectId,
      })))
    } catch (error) {
      return mapRateError(error)
    }
    return {
      ...summary,
      periods: summary.periods.map(period => ({
        ...period,
        workspaceId: period.workspaceId && ownedProjectIds.has(period.workspaceId) ? period.workspaceId : null,
      })),
      tripCount: rows.length,
    }
  }

  async function listMileageTrips(
    userId: string,
    filter: TripFilter = {},
  ): Promise<MileageTripRecord[]> {
    const { rows, ownedProjectIds } = await loadMileageTrips(userId, filter)
    return rows.map(row => serializeMileageTrip(row, ownedProjectIds))
  }

  /** The page can still show trips for years without a published rate. */
  async function listMileageTripsWithSummary(userId: string, filter: TripFilter = {}) {
    const { rows, ownedProjectIds } = await loadMileageTrips(userId, filter)
    const trips = rows.map(row => serializeMileageTrip(row, ownedProjectIds))
    try {
      return { trips, summary: summarizeRows(rows, ownedProjectIds) }
    } catch {
      return { trips, summary: null }
    }
  }

  async function createMileageTrip(userId: string, input: MileageTripInput): Promise<MileageTripRecord> {
    assertDay(input.date, 'date')
    if (input.entryDate) {
      if (!DATE_RE.test(input.entryDate)) throw new MileageServiceError('entryDate must be a YYYY-MM-DD date.', 400)
    }
    const origin = assertText(input.origin, 'Origin', 500)
    const destination = assertText(input.destination, 'Destination', 500)
    const purpose = assertText(input.purpose, 'Purpose', 500)
    const vehicleLabel = assertText(input.vehicleLabel, 'Vehicle label', 100)
    const milesHundredths = parseMiles(input.miles)
    const recordedAs = recordedAsFor(input)
    const provenance = input.provenance ?? 'APP'
    if (provenance !== 'APP' && provenance !== 'OWNER_STATED') {
      throw new MileageServiceError("Provenance must be 'APP' or 'OWNER_STATED'.", 400)
    }
    const notes = input.notes?.trim() ? input.notes.trim() : null
    if (notes && notes.length > 500) throw new MileageServiceError('Notes are capped at 500 characters.', 400)
    return db.$transaction(async tx => {
      await requireOwnedProject(tx, userId, input.workspaceId ?? null)
      await assertDatesUnlocked(tx, userId, [utcDay(input.date)])
      const row = await tx.mileageTrip.create({
        data: {
          userId,
          projectId: input.workspaceId ?? null,
          date: utcDay(input.date),
          origin,
          destination,
          purpose,
          miles: milesStringFromHundredths(milesHundredths),
          roundTrip: input.roundTrip ?? false,
          vehicleLabel,
          recordedAs,
          provenance,
          notes,
        },
      })
      return serializeMileageTrip(row, await ownedProjectIdSet(tx, userId, [row.projectId]))
    })
  }

  async function updateMileageTrip(userId: string, tripId: string, changes: MileageTripChanges): Promise<MileageTripRecord> {
    return db.$transaction(async tx => {
      const existing = await requireTrip(tx, userId, tripId)
      const keys = Object.keys(changes).filter(key => changes[key as keyof MileageTripChanges] !== undefined)
      const notesOnly = keys.length > 0 && keys.every(key => key === 'notes')
      if (changes.workspaceId !== undefined) await requireOwnedProject(tx, userId, changes.workspaceId)

      const mergedDate = changes.date ?? isoDay(existing.date)
      if (changes.date !== undefined) assertDay(changes.date, 'date')
      const mergedProvenance = (changes.provenance ?? existing.provenance) as MileageTripInput['provenance']
      if (mergedProvenance !== 'APP' && mergedProvenance !== 'OWNER_STATED') {
        throw new MileageServiceError("Provenance must be 'APP' or 'OWNER_STATED'.", 400)
      }
      let recordedAs = existing.recordedAs
      if (!notesOnly && (changes.date !== undefined || changes.provenance !== undefined || changes.entryDate !== undefined)) {
        recordedAs = recordedAsFor({
          date: mergedDate,
          provenance: mergedProvenance,
          entryDate: changes.entryDate,
        })
      }

      if (!notesOnly) {
        const lockDates = [existing.date]
        if (changes.date !== undefined && changes.date !== isoDay(existing.date)) lockDates.push(utcDay(changes.date))
        await assertDatesUnlocked(tx, userId, lockDates)
      }

      const data: Prisma.MileageTripUncheckedUpdateInput = {}
      if (changes.workspaceId !== undefined) data.projectId = changes.workspaceId
      if (changes.date !== undefined) data.date = utcDay(changes.date)
      if (changes.origin !== undefined) data.origin = assertText(changes.origin, 'Origin', 500)
      if (changes.destination !== undefined) data.destination = assertText(changes.destination, 'Destination', 500)
      if (changes.purpose !== undefined) data.purpose = assertText(changes.purpose, 'Purpose', 500)
      if (changes.miles !== undefined) data.miles = milesStringFromHundredths(parseMiles(changes.miles))
      if (changes.roundTrip !== undefined) data.roundTrip = changes.roundTrip
      if (changes.vehicleLabel !== undefined) data.vehicleLabel = assertText(changes.vehicleLabel, 'Vehicle label', 100)
      if (changes.notes !== undefined) {
        const notes = changes.notes?.trim() ? changes.notes.trim() : null
        if (notes && notes.length > 500) throw new MileageServiceError('Notes are capped at 500 characters.', 400)
        data.notes = notes
      }
      if (changes.provenance !== undefined) data.provenance = mergedProvenance
      if (data.recordedAs === undefined && (changes.date !== undefined || changes.provenance !== undefined || changes.entryDate !== undefined)) {
        data.recordedAs = recordedAs
      }
      const row = await tx.mileageTrip.update({ where: { id: tripId }, data })
      return serializeMileageTrip(row, await ownedProjectIdSet(tx, userId, [row.projectId]))
    })
  }

  async function deleteMileageTrip(userId: string, tripId: string) {
    return db.$transaction(async tx => {
      const existing = await requireTrip(tx, userId, tripId)
      await assertDatesUnlocked(tx, userId, [existing.date])
      await tx.mileageTrip.delete({ where: { id: tripId } })
      return { id: tripId, deleted: true as const }
    })
  }

  /** Schedule E Line 6 figure; unlike the page, fail closed on missing rates. */
  async function getMileageSummary(
    userId: string,
    filter: Omit<TripFilter, 'vehicleLabel'> = {},
  ): Promise<MileageSummary & { tripCount: number }> {
    const { rows, ownedProjectIds } = await loadMileageTrips(userId, filter)
    return summarizeRows(rows, ownedProjectIds)
  }

  return { listMileageTrips, createMileageTrip, updateMileageTrip, deleteMileageTrip, getMileageSummary, listMileageTripsWithSummary }
}
