/**
 * Escrow reserve service (R3): owner-scoped CRUD for `EscrowEntry` rows plus
 * the calendar-year roll-forward. Factory pattern mirroring the mileage
 * service; split-linked contributions are written only by
 * `recordSplitContributions` inside the debt-split batch apply transaction
 * (real cascading FK to `TransactionSplit`), never through manual creation.
 * Period-lock checked here, Postgres trigger as backstop.
 */
import type { EscrowBalanceAnchor, EscrowEntry, Prisma, PrismaClient } from '@/generated/prisma/client'
import { ownedProjectIdSet } from '@/lib/owned-projects'
import { assertDatesUnlocked } from '@/lib/period-locks/guard'
import { assertCents, centsFromDecimal, centsToString, type Cents } from '@/lib/tax-close/types'
import {
  ESCROW_ENTRY_KINDS,
  EscrowError,
  assertEscrowAmount,
  compareEscrowAnchors,
  escrowRollforward,
  latestEscrowAnchorComparison,
  type EscrowAnchorComparison,
  type EscrowEntryKind,
  type EscrowRollforward,
} from './escrow'

export class EscrowServiceError extends Error {
  constructor(message: string, readonly status = 400, readonly code?: string) {
    super(message)
    this.name = 'EscrowServiceError'
  }
}

const notFound = () => new EscrowServiceError('Record not found.', 404)

export type EscrowEntryInputData = {
  workspaceId?: string | null
  /** YYYY-MM-DD */
  date: string
  kind: EscrowEntryKind
  /** Positive magnitude cents; signed for ADJUSTMENT. */
  amountCents: Cents
  currency?: string
  evidence?: string | null
  provenance?: 'APP' | 'OWNER_STATED'
}

export type EscrowEntryChanges = EscrowEntryInputData

export type EscrowEntryRecord = {
  id: string
  debtId: string
  workspaceId: string | null
  date: string
  kind: string
  amountCents: Cents
  amount: string
  currency: string
  sourceSplitId: string | null
  evidence: string | null
  provenance: string
  createdAt: string
  updatedAt: string
}

/** ES-R4: a dated balance stated by the loan servicer (escrow analysis statement). */
export type EscrowAnchorInputData = {
  /** YYYY-MM-DD */
  date: string
  /** Servicer-stated reserve balance in cents (signed; a stated shortfall can be negative). */
  balanceCents: Cents
  evidence?: string | null
}

export type EscrowAnchorRecord = {
  id: string
  debtId: string
  date: string
  balanceCents: Cents
  balance: string
  evidence: string | null
  createdAt: string
  updatedAt: string
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const isoDay = (date: Date): string => date.toISOString().slice(0, 10)
const utcDay = (day: string): Date => new Date(`${day}T00:00:00Z`)

function assertDay(value: string): string {
  if (!DATE_RE.test(value)) throw new EscrowServiceError('Date must be a YYYY-MM-DD date.', 400)
  const parsed = new Date(`${value}T00:00:00Z`)
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
    throw new EscrowServiceError('Date must be a valid YYYY-MM-DD date.', 400)
  }
  return value
}

function mapEscrowError(error: unknown): never {
  if (error instanceof EscrowError) throw new EscrowServiceError(error.message, 400)
  throw error
}

export function serializeEscrowEntry(row: EscrowEntry, ownedProjectIds: ReadonlySet<string>): EscrowEntryRecord {
  const amountCents = centsFromDecimal(row.amount)
  return {
    id: row.id,
    debtId: row.debtId,
    workspaceId: row.projectId !== null && ownedProjectIds.has(row.projectId) ? row.projectId : null,
    date: isoDay(row.date),
    kind: row.kind,
    amountCents,
    amount: centsToString(amountCents),
    currency: row.currency,
    sourceSplitId: row.sourceSplitId,
    evidence: row.evidence,
    provenance: row.provenance,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }
}

export function serializeEscrowAnchor(row: EscrowBalanceAnchor): EscrowAnchorRecord {
  const balanceCents = centsFromDecimal(row.balance)
  return {
    id: row.id,
    debtId: row.debtId,
    date: isoDay(row.date),
    balanceCents,
    balance: centsToString(balanceCents),
    evidence: row.evidence,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }
}

type Db = Pick<PrismaClient, '$transaction'>
type Tx = Prisma.TransactionClient

/** Batch-apply linkage: one CONTRIBUTION per applied ESCROW split line, in the caller's transaction. */
export async function recordSplitContributions(
  tx: Tx,
  userId: string,
  input: {
    debtId: string
    workspaceId: string | null
    /** YYYY-MM-DD payment date. */
    date: string
    currency: string
    contributions: { sourceSplitId: string; amountCents: Cents }[]
  },
): Promise<string[]> {
  const created: string[] = []
  for (const contribution of input.contributions) {
    try {
      assertEscrowAmount('CONTRIBUTION', contribution.amountCents)
    } catch (error) {
      return mapEscrowError(error)
    }
    const row = await tx.escrowEntry.create({
      data: {
        userId,
        debtId: input.debtId,
        projectId: input.workspaceId,
        date: utcDay(input.date),
        kind: 'CONTRIBUTION',
        amount: centsToString(contribution.amountCents),
        currency: input.currency,
        sourceSplitId: contribution.sourceSplitId,
        provenance: 'SPLIT_APPLY',
      },
      select: { id: true },
    })
    created.push(row.id)
  }
  return created
}

export function createEscrowService(db: Db) {
  async function requireOwnedDebt(tx: Tx, userId: string, debtId: string) {
    const debt = await tx.debt.findFirst({
      where: { id: debtId, userId },
      select: { id: true, creditor: true, projectId: true, currency: true },
    })
    if (!debt) throw notFound()
    return debt
  }

  async function requireOwnedProject(tx: Tx, userId: string, projectId: string | null | undefined) {
    if (projectId == null) return
    const project = await tx.project.findFirst({ where: { id: projectId, userId }, select: { id: true } })
    if (!project) throw notFound()
  }

  function normalizeEvidence(evidence?: string | null): string | null {
    const trimmed = evidence?.trim()
    if (!trimmed) return null
    if (trimmed.length > 500) throw new EscrowServiceError('Evidence is capped at 500 characters.', 400)
    return trimmed
  }

  async function listEscrowEntries(
    userId: string,
    filter: { debtId?: string; workspaceId?: string | null; from?: string; to?: string } = {},
  ): Promise<EscrowEntryRecord[]> {
    const projectId = filter.workspaceId
    return db.$transaction(async tx => {
      const rows = await tx.escrowEntry.findMany({
        where: {
          userId,
          ...(filter.debtId ? { debtId: filter.debtId } : {}),
          ...(projectId !== undefined ? { projectId, ...(projectId !== null ? { project: { userId } } : {}) } : {}),
          ...(filter.from || filter.to
            ? { date: { ...(filter.from ? { gte: utcDay(assertDay(filter.from)) } : {}), ...(filter.to ? { lte: utcDay(assertDay(filter.to)) } : {}) } }
            : {}),
        },
        orderBy: [{ date: 'asc' }, { id: 'asc' }],
        take: 5001,
      })
      if (rows.length > 5000) {
        throw new EscrowServiceError('Too many escrow entries to list; narrow the filter by debt or date range.', 400)
      }
      const ownedProjectIds = await ownedProjectIdSet(tx, userId, rows.map(row => row.projectId))
      return rows.map(row => serializeEscrowEntry(row, ownedProjectIds))
    })
  }

  async function createEscrowEntry(userId: string, debtId: string, input: EscrowEntryInputData): Promise<EscrowEntryRecord> {
    assertDay(input.date)
    if (!(ESCROW_ENTRY_KINDS as readonly string[]).includes(input.kind)) {
      throw new EscrowServiceError(`Unknown escrow entry kind: ${input.kind}`, 400)
    }
    try {
      assertEscrowAmount(input.kind, input.amountCents)
    } catch (error) {
      return mapEscrowError(error)
    }
    const provenance = input.provenance ?? 'APP'
    if (provenance !== 'APP' && provenance !== 'OWNER_STATED') {
      throw new EscrowServiceError("Provenance must be 'APP' or 'OWNER_STATED'.", 400)
    }
    const currency = input.currency?.trim() ? input.currency.trim().toUpperCase() : null
    if (currency && currency.length > 3) throw new EscrowServiceError('Currency must be a three-letter code.', 400)
    const evidence = normalizeEvidence(input.evidence)
    return db.$transaction(async tx => {
      const debt = await requireOwnedDebt(tx, userId, debtId)
      const projectId = input.workspaceId === undefined ? debt.projectId : input.workspaceId
      await requireOwnedProject(tx, userId, projectId)
      await assertDatesUnlocked(tx, userId, [utcDay(input.date)])
      const row = await tx.escrowEntry.create({
        data: {
          userId,
          debtId,
          projectId: projectId ?? null,
          date: utcDay(input.date),
          kind: input.kind,
          amount: centsToString(input.amountCents),
          currency: currency ?? debt.currency,
          evidence,
          provenance,
        },
      })
      return serializeEscrowEntry(row, projectId ? new Set([projectId]) : new Set())
    })
  }

  async function deleteEscrowEntry(userId: string, debtId: string, entryId: string) {
    return db.$transaction(async tx => {
      await requireOwnedDebt(tx, userId, debtId)
      const existing = await tx.escrowEntry.findFirst({ where: { id: entryId, debtId, userId } })
      if (!existing) throw notFound()
      if (existing.sourceSplitId !== null) {
        throw new EscrowServiceError(
          'This entry is linked to a payment split line. Change or remove the split instead; the entry follows it.',
          409,
        )
      }
      await assertDatesUnlocked(tx, userId, [existing.date])
      await tx.escrowEntry.delete({ where: { id: entryId } })
      return { id: entryId, deleted: true as const }
    })
  }

  /** Guarded like the loaders: narrower test doubles without the anchor model read as no anchors. */
  async function fetchEscrowAnchors(tx: Tx, userId: string, debtId: string): Promise<EscrowBalanceAnchor[]> {
    if (typeof tx.escrowBalanceAnchor?.findMany !== 'function') return []
    const rows = await tx.escrowBalanceAnchor.findMany({
      where: { userId, debtId },
      orderBy: [{ date: 'asc' }, { id: 'asc' }],
      take: 1001,
    })
    if (rows.length > 1000) {
      throw new EscrowServiceError('Too many escrow balance anchors to summarize.', 400)
    }
    return rows
  }

  async function listEscrowAnchors(userId: string, debtId: string): Promise<EscrowAnchorRecord[]> {
    return db.$transaction(async tx => {
      await requireOwnedDebt(tx, userId, debtId)
      const rows = await fetchEscrowAnchors(tx, userId, debtId)
      return rows.map(serializeEscrowAnchor)
    })
  }

  /** Record (or correct, for the same date) a servicer-stated escrow balance. Attended, period-lock checked. */
  async function upsertEscrowAnchor(userId: string, debtId: string, input: EscrowAnchorInputData): Promise<EscrowAnchorRecord> {
    assertDay(input.date)
    try {
      assertCents(input.balanceCents, 'escrow anchor balance')
    } catch (error) {
      return mapEscrowError(error)
    }
    const evidence = normalizeEvidence(input.evidence)
    return db.$transaction(async tx => {
      await requireOwnedDebt(tx, userId, debtId)
      await assertDatesUnlocked(tx, userId, [utcDay(input.date)])
      const row = await tx.escrowBalanceAnchor.upsert({
        where: { debtId_date: { debtId, date: utcDay(input.date) } },
        create: {
          userId,
          debtId,
          date: utcDay(input.date),
          balance: centsToString(input.balanceCents),
          evidence,
        },
        update: {
          balance: centsToString(input.balanceCents),
          evidence,
        },
      })
      return serializeEscrowAnchor(row)
    })
  }

  async function deleteEscrowAnchor(userId: string, debtId: string, anchorId: string) {
    return db.$transaction(async tx => {
      await requireOwnedDebt(tx, userId, debtId)
      const existing = await tx.escrowBalanceAnchor.findFirst({ where: { id: anchorId, debtId, userId } })
      if (!existing) throw notFound()
      await assertDatesUnlocked(tx, userId, [existing.date])
      await tx.escrowBalanceAnchor.delete({ where: { id: anchorId } })
      return { id: anchorId, deleted: true as const }
    })
  }

  async function getEscrowRollforward(
    userId: string,
    debtId: string,
    taxYear: number,
  ): Promise<EscrowRollforward & {
    debtId: string; debtLabel: string; workspaceId: string | null; currency: string; entries: EscrowEntryRecord[]
    /** ES-R4: servicer anchors on/before the tax-year end, each compared at its own date. */
    anchors: EscrowAnchorRecord[]
    anchorComparisons: EscrowAnchorComparison[]
    latestAnchorComparison: EscrowAnchorComparison | null
  }> {
    if (!Number.isSafeInteger(taxYear) || taxYear < 1900 || taxYear > 2100) {
      throw new EscrowServiceError('Tax year must be a four-digit year.', 400)
    }
    return db.$transaction(async tx => {
      const debt = await requireOwnedDebt(tx, userId, debtId)
      const rows = await tx.escrowEntry.findMany({
        where: { userId, debtId },
        orderBy: [{ date: 'asc' }, { id: 'asc' }],
        take: 5001,
      })
      if (rows.length > 5000) {
        throw new EscrowServiceError('Too many escrow entries to summarize.', 400)
      }
      const entryInputs = rows.map(row => ({
        id: row.id,
        debtId: row.debtId,
        workspaceId: row.projectId,
        date: isoDay(row.date),
        kind: row.kind,
        amountCents: centsFromDecimal(row.amount),
      }))
      const rollforward = escrowRollforward(entryInputs, debtId, taxYear)
      const anchorRows = await fetchEscrowAnchors(tx, userId, debtId)
      const anchorInputs = anchorRows.map(row => ({
        id: row.id,
        debtId: row.debtId,
        date: isoDay(row.date),
        balanceCents: centsFromDecimal(row.balance),
      }))
      const asOf = `${taxYear}-12-31`
      // Live display only: computation inputs above keep the stored links.
      const ownedProjectIds = await ownedProjectIdSet(tx, userId, [debt.projectId, ...rows.map(row => row.projectId)])
      return {
        ...rollforward,
        debtId,
        debtLabel: debt.creditor,
        workspaceId: debt.projectId !== null && ownedProjectIds.has(debt.projectId) ? debt.projectId : null,
        currency: debt.currency,
        entries: rows.map(row => serializeEscrowEntry(row, ownedProjectIds)),
        anchors: anchorRows.map(serializeEscrowAnchor),
        anchorComparisons: compareEscrowAnchors(entryInputs, anchorInputs, debtId, asOf),
        latestAnchorComparison: latestEscrowAnchorComparison(entryInputs, anchorInputs, debtId, asOf),
      }
    })
  }

  return {
    listEscrowEntries, createEscrowEntry, deleteEscrowEntry, getEscrowRollforward,
    listEscrowAnchors, upsertEscrowAnchor, deleteEscrowAnchor,
  }
}

export type EscrowService = ReturnType<typeof createEscrowService>
