/**
 * Escrow reserve service (R3): owner-scoped CRUD for `EscrowEntry` rows plus
 * the calendar-year roll-forward. Factory pattern mirroring the mileage
 * service; split-linked contributions are written only by
 * `recordSplitContributions` inside the debt-split batch apply transaction
 * (real cascading FK to `TransactionSplit`), never through manual creation.
 * Period-lock checked here, Postgres trigger as backstop.
 */
import type { EscrowEntry, Prisma, PrismaClient } from '@/generated/prisma/client'
import { assertDatesUnlocked } from '@/lib/period-locks/guard'
import { centsFromDecimal, centsToString, type Cents } from '@/lib/tax-close/types'
import {
  ESCROW_ENTRY_KINDS,
  EscrowError,
  assertEscrowAmount,
  escrowRollforward,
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

export function serializeEscrowEntry(row: EscrowEntry): EscrowEntryRecord {
  const amountCents = centsFromDecimal(row.amount)
  return {
    id: row.id,
    debtId: row.debtId,
    workspaceId: row.workspaceId,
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
        workspaceId: input.workspaceId,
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
      select: { id: true, creditor: true, workspaceId: true, currency: true },
    })
    if (!debt) throw notFound()
    return debt
  }

  async function requireOwnedWorkspace(tx: Tx, userId: string, workspaceId: string | null | undefined) {
    if (workspaceId === null || workspaceId === undefined) return
    const workspace = await tx.workspace.findFirst({ where: { id: workspaceId, userId }, select: { id: true } })
    if (!workspace) throw notFound()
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
    const rows = await db.$transaction(tx => tx.escrowEntry.findMany({
      where: {
        userId,
        ...(filter.debtId ? { debtId: filter.debtId } : {}),
        ...(filter.workspaceId !== undefined ? { workspaceId: filter.workspaceId } : {}),
        ...(filter.from || filter.to
          ? { date: { ...(filter.from ? { gte: utcDay(assertDay(filter.from)) } : {}), ...(filter.to ? { lte: utcDay(assertDay(filter.to)) } : {}) } }
          : {}),
      },
      orderBy: [{ date: 'asc' }, { id: 'asc' }],
      take: 5001,
    }))
    if (rows.length > 5000) {
      throw new EscrowServiceError('Too many escrow entries to list; narrow the filter by debt or date range.', 400)
    }
    return rows.map(serializeEscrowEntry)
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
      const workspaceId = input.workspaceId === undefined ? debt.workspaceId : input.workspaceId
      await requireOwnedWorkspace(tx, userId, workspaceId)
      await assertDatesUnlocked(tx, userId, [utcDay(input.date)])
      const row = await tx.escrowEntry.create({
        data: {
          userId,
          debtId,
          workspaceId: workspaceId ?? null,
          date: utcDay(input.date),
          kind: input.kind,
          amount: centsToString(input.amountCents),
          currency: currency ?? debt.currency,
          evidence,
          provenance,
        },
      })
      return serializeEscrowEntry(row)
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

  async function getEscrowRollforward(
    userId: string,
    debtId: string,
    taxYear: number,
  ): Promise<EscrowRollforward & { debtId: string; debtLabel: string; workspaceId: string | null; currency: string; entries: EscrowEntryRecord[] }> {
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
      const rollforward = escrowRollforward(
        rows.map(row => ({
          id: row.id,
          debtId: row.debtId,
          workspaceId: row.workspaceId,
          date: isoDay(row.date),
          kind: row.kind,
          amountCents: centsFromDecimal(row.amount),
        })),
        debtId,
        taxYear,
      )
      return {
        ...rollforward,
        debtId,
        debtLabel: debt.creditor,
        workspaceId: debt.workspaceId,
        currency: debt.currency,
        entries: rows.map(serializeEscrowEntry),
      }
    })
  }

  return { listEscrowEntries, createEscrowEntry, deleteEscrowEntry, getEscrowRollforward }
}

export type EscrowService = ReturnType<typeof createEscrowService>
