/**
 * Rental tax-year close — shared service.
 *
 * The app, the MCP tools, and the accountant export all call into this module
 * so they share one set of reconciliation and allocation rules. All logic is
 * delegated to the pure core (`./reconcile`, `./allocate`, `./bridge`,
 * `./snapshot`); this file only handles Prisma I/O, ownership scoping, and
 * persistence.
 *
 * Persistence is owner-scoped by `userId` everywhere. A write never trusts a
 * caller-supplied revision: `applyAllocation` compares the expected revision
 * to the live active set and returns a conflict instead of writing when they
 * disagree.
 */

import { prisma } from '@/lib/prisma'
import { allocationEffects, AllocationEffects, AllocationLineInput, AllocationSourceInput, AllocationTreatment, validateAllocationSet } from './allocate'
import { reconcilePeriod, ReconcileResult, TimingItemInput } from './reconcile'
import { centsFromDecimal, Cents } from './types'

export class TaxCloseServiceError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message)
  }
}

export type StatementPeriodStatus = 'unverified' | 'reconciled' | 'needs_review' | 'mismatched'

const STATUS_TO_DB: Record<ReconcileResult['status'], 'UNVERIFIED' | 'RECONCILED' | 'NEEDS_REVIEW' | 'MISMATCHED'> = {
  unverified: 'UNVERIFIED',
  reconciled: 'RECONCILED',
  needs_review: 'NEEDS_REVIEW',
  mismatched: 'MISMATCHED',
}

const STATUS_FROM_DB: Record<'UNVERIFIED' | 'RECONCILED' | 'NEEDS_REVIEW' | 'MISMATCHED', StatementPeriodStatus> = {
  UNVERIFIED: 'unverified',
  RECONCILED: 'reconciled',
  NEEDS_REVIEW: 'needs_review',
  MISMATCHED: 'mismatched',
}

export function toIsoDate(date: Date): string {
  return date.toISOString().slice(0, 10)
}

/** Half-open [from, to) UTC range for a `YYYY-MM` period. */
export function periodRange(period: string): { from: Date; to: Date } {
  const match = /^(\d{4})-(\d{2})$/.exec(period)
  if (!match) throw new TaxCloseServiceError(`Invalid period: ${period}`)
  const year = Number(match[1])
  const month = Number(match[2])
  if (month < 1 || month > 12) throw new TaxCloseServiceError(`Invalid period: ${period}`)
  return { from: new Date(Date.UTC(year, month - 1, 1)), to: new Date(Date.UTC(year, month, 1)) }
}

async function requireClose(userId: string, closeId: string) {
  const close = await prisma.taxClose.findFirst({ where: { id: closeId, userId } })
  if (!close) throw new TaxCloseServiceError('Record not found.', 404)
  return close
}

async function requireOwnedTransaction(userId: string, transactionId: string) {
  const tx = await prisma.transaction.findFirst({
    where: { id: transactionId, account: { userId } },
    select: { id: true, amount: true, account: { select: { currency: true } } },
  })
  if (!tx) throw new TaxCloseServiceError('Record not found.', 404)
  return tx
}

/**
 * Reconcile one statement period against the ledger and persist the resulting
 * status. A period with no statement rows stays `unverified`, even when the
 * ledger is empty for that month.
 */
export async function reconcileStatementPeriod(userId: string, periodId: string): Promise<ReconcileResult> {
  const period = await prisma.statementPeriod.findFirst({
    where: { id: periodId, userId },
    include: { lines: true, timingItems: true },
  })
  if (!period) throw new TaxCloseServiceError('Record not found.', 404)

  const { from, to } = periodRange(period.period)
  const ledger = await prisma.transaction.findMany({
    where: { accountId: period.accountId, account: { userId }, date: { gte: from, lt: to } },
    select: { id: true, date: true, amount: true },
  })

  const result = reconcilePeriod({
    statement: period.lines.length === 0 && period.statementActivity.equals(0) && period.openingBalance.equals(0) && period.closingBalance.equals(0)
      ? null
      : {
          accountId: period.accountId,
          period: period.period,
          currency: period.currency,
          openingBalanceCents: centsFromDecimal(period.openingBalance),
          closingBalanceCents: centsFromDecimal(period.closingBalance),
          lines: period.lines.map(line => ({
            id: line.id,
            date: toIsoDate(line.date),
            amountCents: centsFromDecimal(line.amount),
            reference: line.reference,
            transactionId: line.transactionId,
          })),
          timingItems: period.timingItems.map(item => ({
            id: item.id,
            amountCents: centsFromDecimal(item.amount),
            reason: item.reason,
            clearedByTransactionId: item.clearedTransactionId,
          } satisfies TimingItemInput)),
        },
    ledgerEntries: ledger.map(entry => ({
      id: entry.id,
      date: toIsoDate(entry.date),
      amountCents: centsFromDecimal(entry.amount),
    })),
  })

  await prisma.statementPeriod.update({
    where: { id: period.id },
    data: { status: STATUS_TO_DB[result.status], statementActivity: (result.statementActivityCents / 100).toFixed(2) },
  })

  return result
}

export type CloseStatusPeriod = {
  periodId: string
  accountId: string
  period: string
  currency: string
  status: StatementPeriodStatus
}

export type CloseStatus = {
  closeId: string
  taxYear: number
  workspaceId: string | null
  status: 'DRAFT' | 'RECONCILED' | 'NEEDS_REVIEW'
  periods: CloseStatusPeriod[]
  counts: Record<StatementPeriodStatus, number>
}

export async function getCloseStatus(userId: string, closeId: string): Promise<CloseStatus> {
  const close = await requireClose(userId, closeId)
  const periods = await prisma.statementPeriod.findMany({
    where: { closeId, userId },
    select: { id: true, accountId: true, period: true, currency: true, status: true },
    orderBy: [{ accountId: 'asc' }, { period: 'asc' }],
  })
  const counts: CloseStatus['counts'] = { unverified: 0, reconciled: 0, needs_review: 0, mismatched: 0 }
  const mapped: CloseStatusPeriod[] = periods.map(row => {
    const status = STATUS_FROM_DB[row.status]
    counts[status] += 1
    return { periodId: row.id, accountId: row.accountId, period: row.period, currency: row.currency, status }
  })
  return {
    closeId: close.id,
    taxYear: close.taxYear,
    workspaceId: close.workspaceId,
    status: close.status,
    periods: mapped,
    counts,
  }
}

/** Signed change between two effect sets, used by `preview_allocation`. */
export function allocationDelta(current: AllocationEffects, next: AllocationEffects): AllocationEffects {
  return {
    rentIncomeCents: next.rentIncomeCents - current.rentIncomeCents,
    expenseCents: next.expenseCents - current.expenseCents,
    refundableDepositCents: next.refundableDepositCents - current.refundableDepositCents,
    excludedCents: next.excludedCents - current.excludedCents,
    unresolvedCents: next.unresolvedCents - current.unresolvedCents,
    propertyTotals: [],
    depositBalances: [],
  }
}

const EMPTY_EFFECTS: AllocationEffects = {
  rentIncomeCents: 0, expenseCents: 0, refundableDepositCents: 0, excludedCents: 0, unresolvedCents: 0,
  propertyTotals: [], depositBalances: [],
}

export type AllocationPreviewInput = {
  closeId: string
  transactionId: string
  lines: AllocationLineInput[]
}

export type AllocationPreview = {
  transactionId: string
  currency: string
  sourceAmountCents: Cents
  revision: number
  validation: ReturnType<typeof validateAllocationSet>
  proposed: AllocationEffects
  delta: AllocationEffects
}

/** Read-only preview: what a proposed split would do to property totals and deposits. */
export async function previewAllocation(userId: string, input: AllocationPreviewInput): Promise<AllocationPreview> {
  await requireClose(userId, input.closeId)
  const tx = await requireOwnedTransaction(userId, input.transactionId)
  const source: AllocationSourceInput = {
    transactionId: tx.id,
    currency: tx.account.currency,
    amountCents: centsFromDecimal(tx.amount),
  }

  const active = await prisma.allocationSet.findFirst({
    where: { closeId: input.closeId, transactionId: tx.id, isActive: true },
    include: { lines: true },
  })

  const current = active
    ? allocationEffects(active.lines.map(line => ({
        amountCents: centsFromDecimal(line.amount),
        treatment: line.treatment.toLowerCase() as AllocationTreatment,
        workspaceId: line.workspaceId,
        depositRef: line.depositRef,
      })))
    : EMPTY_EFFECTS

  const proposed = allocationEffects(input.lines)

  return {
    transactionId: tx.id,
    currency: source.currency,
    sourceAmountCents: source.amountCents,
    revision: active?.version ?? 0,
    validation: validateAllocationSet(source, input.lines),
    proposed,
    delta: allocationDelta(current, proposed),
  }
}

export type ApplyAllocationInput = AllocationPreviewInput & {
  expectedRevision: number
  idempotencyKey: string
  reviewerUserId?: string | null
}

export type AppliedAllocation = {
  setId: string
  transactionId: string
  version: number
  currency: string
  sourceAmountCents: Cents
  lines: AllocationLineInput[]
}

/**
 * Atomically replace the active allocation set for a transaction. A stale
 * `expectedRevision` returns a conflict and writes nothing. A repeated
 * `idempotencyKey` returns the already-applied set instead of writing again.
 */
export async function applyAllocation(userId: string, input: ApplyAllocationInput): Promise<AppliedAllocation> {
  await requireClose(userId, input.closeId)
  const tx = await requireOwnedTransaction(userId, input.transactionId)
  const source: AllocationSourceInput = {
    transactionId: tx.id,
    currency: tx.account.currency,
    amountCents: centsFromDecimal(tx.amount),
  }

  const existingKey = await prisma.allocationSet.findFirst({
    where: { userId, idempotencyKey: input.idempotencyKey },
    include: { lines: { orderBy: { sortOrder: 'asc' } } },
  })
  if (existingKey) {
    return {
      setId: existingKey.id,
      transactionId: existingKey.transactionId,
      version: existingKey.version,
      currency: existingKey.currency,
      sourceAmountCents: centsFromDecimal(existingKey.sourceAmount),
      lines: existingKey.lines.map(line => ({
        amountCents: centsFromDecimal(line.amount),
        treatment: line.treatment.toLowerCase() as AllocationTreatment,
        workspaceId: line.workspaceId,
        filingOwner: line.filingOwner,
        tenantRef: line.tenantRef,
        depositRef: line.depositRef,
        evidenceRef: line.evidenceRef,
      })),
    }
  }

  const validation = validateAllocationSet(source, input.lines)
  if (!validation.ok) throw new TaxCloseServiceError(validation.errors.join('; '), 400)

  const active = await prisma.allocationSet.findFirst({
    where: { closeId: input.closeId, transactionId: tx.id, isActive: true },
    select: { id: true, version: true },
  })
  const currentRevision = active?.version ?? 0
  if (input.expectedRevision !== currentRevision) {
    throw new TaxCloseServiceError(
      `Stale revision: expected ${input.expectedRevision}, current ${currentRevision}.`,
      409,
    )
  }

  const created = await prisma.$transaction(async txn => {
    const set = await txn.allocationSet.create({
      data: {
        userId,
        closeId: input.closeId,
        transactionId: tx.id,
        version: currentRevision + 1,
        isActive: true,
        currency: source.currency,
        sourceAmount: (source.amountCents / 100).toFixed(2),
        idempotencyKey: input.idempotencyKey,
        reviewerUserId: input.reviewerUserId ?? null,
        lines: {
          create: input.lines.map((line, index) => ({
            userId,
            amount: (line.amountCents / 100).toFixed(2),
            treatment: line.treatment.toUpperCase() as Uppercase<AllocationTreatment>,
            workspaceId: line.workspaceId ?? null,
            filingOwner: line.filingOwner ?? null,
            tenantRef: line.tenantRef ?? null,
            depositRef: line.depositRef ?? null,
            evidenceRef: line.evidenceRef ?? null,
            sortOrder: index,
          })),
        },
      },
    })
    if (active) {
      await txn.allocationSet.update({
        where: { id: active.id },
        data: { isActive: false, supersededById: set.id },
      })
    }
    return set
  })

  return {
    setId: created.id,
    transactionId: created.transactionId,
    version: created.version,
    currency: created.currency,
    sourceAmountCents: source.amountCents,
    lines: input.lines,
  }
}
