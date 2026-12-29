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
import { Prisma } from '@/generated/prisma/client'
import { lockOwnedAccounts } from '@/lib/accounts'
import { isSerializationConflict } from '@/lib/db-conflicts'
import { DomainError } from '@/lib/domain/errors'
import { lockRows } from '@/lib/domain/scope'
import { ownedProjectIdSet } from '@/lib/owned-projects'
import { allocationEffects, AllocationEffects, AllocationLineInput, AllocationSourceInput, AllocationTreatment, validateAllocationSet } from './allocate'
import { classifyMovementKind, proposeMovementMatches, MovementLeg, MovementMatchResult, ProposedMatch } from './movements'
import { allocationConflicts, movementReviewHash, REVIEW_WINDOW_DAYS } from './movement-review'
import { reconcilePeriod, ReconcileResult, TimingItemInput } from './reconcile'
import { triageCloseScope, type TaxCloseScopeTriage } from './scope-triage'
import { acquirePeriodLockGate, assertDatesUnlocked, lockedThrough } from '@/lib/period-locks/guard'
import type { ScopedStatementChecks } from '@/lib/source-statements/check'
import { sourceStatementCheckEnabled } from '@/lib/source-statements/flags'
import { readScopedStatementChecks } from '@/lib/source-statements/read-checks'
import { centsFromDecimal, centsToString, Cents } from './types'

export class TaxCloseServiceError extends Error {
  constructor(message: string, readonly status = 400, readonly code?: string) {
    super(message)
  }
}

export type StatementPeriodStatus = 'unverified' | 'reconciled' | 'owner_attested' | 'needs_review' | 'mismatched'

export type StatementAttestationKind = 'ZERO_ACTIVITY' | 'CLOSED_ACCOUNT' | 'BALANCE_DECLARED'

const STATUS_TO_DB: Record<ReconcileResult['status'], 'UNVERIFIED' | 'RECONCILED' | 'NEEDS_REVIEW' | 'MISMATCHED'> = {
  unverified: 'UNVERIFIED',
  reconciled: 'RECONCILED',
  needs_review: 'NEEDS_REVIEW',
  mismatched: 'MISMATCHED',
}

const STATUS_FROM_DB: Record<'UNVERIFIED' | 'RECONCILED' | 'OWNER_ATTESTED' | 'NEEDS_REVIEW' | 'MISMATCHED', StatementPeriodStatus> = {
  UNVERIFIED: 'unverified',
  RECONCILED: 'reconciled',
  OWNER_ATTESTED: 'owner_attested',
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

async function requireClose(userId: string, closeId: string, db: Prisma.TransactionClient = prisma) {
  const close = await db.taxClose.findFirst({ where: { id: closeId, userId } })
  if (!close) throw new TaxCloseServiceError('Record not found.', 404)
  return close
}

/** Serialize close changes, snapshot creation and deletion before reading dependents. */
export async function lockOwnedClose(db: Prisma.TransactionClient, userId: string, closeId: string) {
  const locked = await db.$queryRaw<{ id: string }[]>`
    SELECT id FROM "TaxClose" WHERE id = ${closeId} AND "userId" = ${userId} FOR UPDATE`
  if (!locked.length) throw new TaxCloseServiceError('Record not found.', 404)
}

// A close revision must advance strictly, even for two writes in one
// millisecond or across hosts whose clocks disagree.
function nextCloseRevision(previous: Date) {
  return new Date(Math.max(Date.now(), previous.getTime() + 1))
}

/** Historical scope writes lock the parent accounts (ownership only, archived
 *  included) so account deletion cannot interleave and leave dangling IDs. */
export async function lockCloseAccounts(txn: Prisma.TransactionClient, userId: string, ids: string[]) {
  try {
    await lockOwnedAccounts(txn, userId, ids)
  } catch (error) {
    if (error instanceof DomainError && error.status === 404) throw new TaxCloseServiceError('Record not found.', 404)
    throw error
  }
}

export function closeTransactionScope(userId: string, close: { taxYear: number; accountIds: string[] }) {
  return {
    account: { userId }, accountId: { in: close.accountIds },
    date: { gte: new Date(Date.UTC(close.taxYear, 0, 1)), lt: new Date(Date.UTC(close.taxYear + 1, 0, 1)) },
  }
}

async function requireCloseTransaction(userId: string, close: { taxYear: number; accountIds: string[] }, transactionId: string) {
  const tx = await prisma.transaction.findFirst({
    where: { id: transactionId, ...closeTransactionScope(userId, close) },
    select: { id: true, amount: true, account: { select: { currency: true } } },
  })
  if (!tx) throw new TaxCloseServiceError('Record not found.', 404)
  return tx
}

/** Allocation destinations are references, not owner-scoped by the FK alone. */
async function requireOwnedAllocationProjectIds(
  userId: string,
  projectIds: readonly (string | null | undefined)[],
  db: Prisma.TransactionClient = prisma,
) {
  const owned = await ownedProjectIdSet(db, userId, projectIds)
  if (projectIds.some(id => id != null && !owned.has(id))) throw new TaxCloseServiceError('Record not found.', 404)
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
  // Phase C trap: re-deriving an owner-attested month (which has no statement
  // lines) would silently erase the owner's stamp back to unverified.
  if (period.status === 'OWNER_ATTESTED') {
    throw new TaxCloseServiceError('This period is owner-attested and cannot be reconciled from statement lines.', 409, 'ALREADY_OWNER_ATTESTED')
  }

  const { from, to } = periodRange(period.period)
  const ledger = await prisma.transaction.findMany({
    where: { accountId: period.accountId, account: { userId }, date: { gte: from, lt: to } },
    select: { id: true, date: true, amount: true },
  })

  const result = reconcilePeriod({
    statement: !period.sourceEvidence?.trim() && period.lines.length === 0 && period.statementActivity.equals(0) && period.openingBalance.equals(0) && period.closingBalance.equals(0)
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

export async function getCloseStatus(userId: string, closeId: string, db: Prisma.TransactionClient = prisma): Promise<CloseStatus> {
  const close = await db.taxClose.findFirst({ where: { id: closeId, userId } })
  if (!close) throw new TaxCloseServiceError('Record not found.', 404)
  const periods = await db.statementPeriod.findMany({
    where: { closeId, userId },
    select: { id: true, accountId: true, period: true, currency: true, status: true },
    orderBy: [{ accountId: 'asc' }, { period: 'asc' }],
  })
  const counts: CloseStatus['counts'] = { unverified: 0, reconciled: 0, owner_attested: 0, needs_review: 0, mismatched: 0 }
  const mapped: CloseStatusPeriod[] = periods.map(row => {
    const status = STATUS_FROM_DB[row.status]
    counts[status] += 1
    return { periodId: row.id, accountId: row.accountId, period: row.period, currency: row.currency, status }
  })
  return {
    closeId: close.id,
    taxYear: close.taxYear,
    workspaceId: close.projectId,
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
  const close = await requireClose(userId, input.closeId)
  const tx = await requireCloseTransaction(userId, close, input.transactionId)
  const source: AllocationSourceInput = {
    transactionId: tx.id,
    currency: tx.account.currency,
    amountCents: centsFromDecimal(tx.amount),
  }

  const active = await prisma.allocationSet.findFirst({
    where: { closeId: input.closeId, transactionId: tx.id, isActive: true },
    include: { lines: true },
  })
  // Validate both the proposed destinations and any existing active lines before
  // computing or returning effects. This also prevents legacy corrupt rows from
  // being echoed through a preview.
  await requireOwnedAllocationProjectIds(userId, [
    ...input.lines.map(line => line.workspaceId),
    ...(active?.lines.map(line => line.projectId) ?? []),
  ])

  const current = active
    ? allocationEffects(active.lines.map(line => ({
        amountCents: centsFromDecimal(line.amount),
        treatment: line.treatment.toLowerCase() as AllocationTreatment,
        workspaceId: line.projectId,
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
  const close = await requireClose(userId, input.closeId)
  const tx = await requireCloseTransaction(userId, close, input.transactionId)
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
    if (existingKey.closeId !== input.closeId || existingKey.transactionId !== tx.id) {
      throw new TaxCloseServiceError('Idempotency key belongs to another allocation.', 409)
    }
    // Replay returns the stored set, not the caller's new line payload. Validate
    // the stored references before echoing them; valid replay semantics and stale
    // revision tolerance remain unchanged.
    await requireOwnedAllocationProjectIds(userId, existingKey.lines.map(line => line.projectId))
    return {
      setId: existingKey.id,
      transactionId: existingKey.transactionId,
      version: existingKey.version,
      currency: existingKey.currency,
      sourceAmountCents: centsFromDecimal(existingKey.sourceAmount),
      lines: existingKey.lines.map(line => ({
        amountCents: centsFromDecimal(line.amount),
        treatment: line.treatment.toLowerCase() as AllocationTreatment,
        workspaceId: line.projectId,
        filingOwner: line.filingOwner,
        tenantRef: line.tenantRef,
        depositRef: line.depositRef,
        evidenceRef: line.evidenceRef,
      })),
    }
  }

  // Ownership failures are indistinguishable from missing records and take
  // precedence over payload/revision errors, matching previewAllocation.
  const inputProjectIds = input.lines.map(line => line.workspaceId)
  await requireOwnedAllocationProjectIds(userId, inputProjectIds)
  const validation = validateAllocationSet(source, input.lines)
  if (!validation.ok) throw new TaxCloseServiceError(validation.errors.join('; '), 400)

  const created = await prisma.$transaction(async txn => {
    await requireOwnedAllocationProjectIds(userId, inputProjectIds, txn)
    // Reciprocal read with confirmation's allocation check. Serializable
    // prevents both writers committing from snapshots that missed each other.
    if (input.lines.some(line => line.treatment !== 'excluded')) {
      const matched = await txn.movementMatch.findFirst({
        where: { userId, closeId: input.closeId, remainderAmount: 0,
          OR: [{ fromTransactionId: tx.id }, { toTransactionId: tx.id }] },
        select: { id: true },
      })
      if (matched) throw new TaxCloseServiceError(
        'This entry is fully matched. Unmatch it in Tax Close before allocating it.', 409, 'MATCHED_MOVEMENT')
    }
    const active = await txn.allocationSet.findFirst({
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
            projectId: line.workspaceId ?? null,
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
  }, { isolationLevel: 'Serializable' }).catch((error: unknown) => {
    if (isSerializationConflict(error)) throw new TaxCloseServiceError('Allocation changed. Refresh and retry.', 409)
    // A competing revision/key or a deleted reference can race the reads above.
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      if (error.code === 'P2003') throw new TaxCloseServiceError('Record not found.', 404)
      if (['P2002', 'P2025', 'P2034'].includes(error.code)) {
        throw new TaxCloseServiceError('Allocation changed. Refresh and retry.', 409)
      }
    }
    throw error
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

// ── Close lifecycle, periods, and in-scope reads (app UI + future tools) ──

export type TaxCloseSummary = {
  id: string
  taxYear: number
  workspaceId: string | null
  filingOwner: string | null
  /** Per-property filing-owner defaults keyed by workspace id (Gate 2). */
  propertyOwners: Record<string, string> | null
  accountIds: string[]
  status: 'DRAFT' | 'RECONCILED' | 'NEEDS_REVIEW'
  createdAt: string
  updatedAt: string
}

/** Parse a stored `propertyOwners` JSON value into a clean owner map (null when absent/empty). */
export function parsePropertyOwners(value: unknown): Record<string, string> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const owners: Record<string, string> = {}
  for (const [workspaceId, owner] of Object.entries(value)) {
    if (typeof owner === 'string' && owner.trim()) owners[workspaceId] = owner.trim()
  }
  return Object.keys(owners).length ? owners : null
}

/** Normalize caller-supplied owners: trimmed values, empty entries dropped, empty map becomes null (cleared). */
function normalizePropertyOwners(input: Record<string, string> | null | undefined): Record<string, string> | null {
  if (!input) return null
  return parsePropertyOwners(input)
}

function toCloseSummary(close: {
  id: string; taxYear: number; projectId: string | null; filingOwner: string | null
  propertyOwners?: unknown; accountIds: string[]; status: TaxCloseSummary['status']; createdAt: Date; updatedAt: Date
}): TaxCloseSummary {
  return {
    id: close.id, taxYear: close.taxYear, workspaceId: close.projectId, filingOwner: close.filingOwner,
    propertyOwners: parsePropertyOwners(close.propertyOwners),
    accountIds: close.accountIds, status: close.status,
    createdAt: close.createdAt.toISOString(), updatedAt: close.updatedAt.toISOString(),
  }
}

export async function listTaxCloses(userId: string): Promise<TaxCloseSummary[]> {
  const closes = await prisma.taxClose.findMany({
    where: { userId },
    orderBy: [{ taxYear: 'desc' }, { createdAt: 'desc' }],
  })
  return closes.map(close => toCloseSummary(close))
}

const TRIAGE_ROW_CAP = 20_000

/** Read-only pre-close scope triage (MX-R2.1): partition owned accounts by TY activity. */
export async function triageTaxCloseScope(userId: string, taxYear: number): Promise<TaxCloseScopeTriage> {
  if (!Number.isInteger(taxYear) || taxYear < 2000 || taxYear > 2100) {
    throw new TaxCloseServiceError('taxYear must be a four-digit year.', 400)
  }
  const from = new Date(Date.UTC(taxYear, 0, 1))
  const to = new Date(Date.UTC(taxYear + 1, 0, 1))
  const [accounts, transactions, workspaces, closes] = await Promise.all([
    prisma.account.findMany({
      where: { userId }, orderBy: [{ name: 'asc' }, { id: 'asc' }],
      select: { id: true, name: true, type: true, currency: true },
    }),
    prisma.transaction.findMany({
      where: { account: { userId }, date: { gte: from, lt: to } },
      select: { accountId: true, projectId: true, date: true, amount: true },
      orderBy: [{ date: 'asc' }, { id: 'asc' }], take: TRIAGE_ROW_CAP + 1,
    }),
    prisma.project.findMany({
      where: { userId }, orderBy: [{ name: 'asc' }, { id: 'asc' }],
      select: { id: true, name: true, type: true, isActive: true, accountingRole: true },
    }),
    prisma.taxClose.findMany({
      where: { userId, taxYear }, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      select: { id: true, status: true, projectId: true, filingOwner: true, accountIds: true },
    }),
  ])
  if (transactions.length > TRIAGE_ROW_CAP) {
    throw new TaxCloseServiceError('This tax year exceeds the supported review size; no partial triage was returned.', 400)
  }
  const byAccount = new Map<string, { rowCount: number; inflow: number; outflow: number; dates: string[] }>()
  const rowsByWorkspace = new Map<string, number>()
  for (const tx of transactions) {
    const cents = centsFromDecimal(tx.amount)
    const agg = byAccount.get(tx.accountId) ?? { rowCount: 0, inflow: 0, outflow: 0, dates: [] }
    agg.rowCount += 1
    if (cents >= 0) agg.inflow += cents
    else agg.outflow += Math.abs(cents)
    agg.dates.push(toIsoDate(tx.date))
    byAccount.set(tx.accountId, agg)
    if (tx.projectId) rowsByWorkspace.set(tx.projectId, (rowsByWorkspace.get(tx.projectId) ?? 0) + 1)
  }
  return triageCloseScope(
    accounts.map(account => {
      const agg = byAccount.get(account.id)
      return {
        accountId: account.id, name: account.name, type: account.type, currency: account.currency,
        rowCount: agg?.rowCount ?? 0, totalInflowCents: agg?.inflow ?? 0, totalOutflowCents: agg?.outflow ?? 0,
        firstDate: agg?.dates[0] ?? null, lastDate: agg?.dates[agg.dates.length - 1] ?? null,
        sampleDates: agg?.dates ?? [],
      }
    }),
    workspaces.map(workspace => ({
      workspaceId: workspace.id, name: workspace.name, type: workspace.type, isActive: workspace.isActive,
      accountingRole: workspace.accountingRole, rowCount: rowsByWorkspace.get(workspace.id) ?? 0,
    })),
    closes.map(close => ({
      closeId: close.id, status: close.status, workspaceId: close.projectId,
      filingOwner: close.filingOwner, accountIds: close.accountIds,
    })),
    taxYear,
  )
}

export type CreateTaxCloseInput = {
  taxYear: number
  workspaceId?: string | null
  filingOwner?: string | null
  propertyOwners?: Record<string, string> | null
  accountIds: string[]
}

/**
 * Create a close and seed one `unverified` statement period per account per
 * month, so the status view always shows explicit period coverage (a missing
 * statement stays unverified, even in a zero-activity month — PRD P0).
 */
export async function createTaxClose(userId: string, input: CreateTaxCloseInput): Promise<TaxCloseSummary> {
  if (!Number.isInteger(input.taxYear) || input.taxYear < 2000 || input.taxYear > 2100) {
    throw new TaxCloseServiceError('taxYear must be a four-digit year.', 400)
  }
  const accountIds = [...new Set(input.accountIds)]
  if (accountIds.length === 0) throw new TaxCloseServiceError('At least one account is required.', 400)

  const accounts = await prisma.account.findMany({
    where: { userId, id: { in: accountIds } },
    select: { id: true, currency: true },
  })
  if (accounts.length !== accountIds.length) throw new TaxCloseServiceError('Record not found.', 404)

  if (input.workspaceId) {
    const workspace = await prisma.project.findFirst({ where: { id: input.workspaceId, userId } })
    if (!workspace) throw new TaxCloseServiceError('Record not found.', 404)
  }

  const propertyOwners = normalizePropertyOwners(input.propertyOwners)
  if (propertyOwners) {
    for (const workspaceId of Object.keys(propertyOwners)) {
      const workspace = await prisma.project.findFirst({ where: { id: workspaceId, userId }, select: { id: true } })
      if (!workspace) throw new TaxCloseServiceError('Record not found.', 404)
    }
  }

  const created = await prisma.$transaction(async txn => {
    await acquirePeriodLockGate(txn, userId, false)
    await lockCloseAccounts(txn, userId, accountIds)
    const close = await txn.taxClose.create({
      data: {
        userId,
        taxYear: input.taxYear,
        projectId: input.workspaceId ?? null,
        filingOwner: input.filingOwner?.trim() ? input.filingOwner.trim() : null,
        propertyOwners: propertyOwners ?? undefined,
        accountIds,
      },
    })
    const periods: { userId: string; closeId: string; accountId: string; period: string; currency: string; openingBalance: string; closingBalance: string }[] = []
    for (const account of accounts) {
      for (let month = 1; month <= 12; month += 1) {
        periods.push({
          userId, closeId: close.id, accountId: account.id,
          period: `${input.taxYear}-${String(month).padStart(2, '0')}`,
          currency: account.currency,
          openingBalance: '0.00', closingBalance: '0.00',
        })
      }
    }
    await txn.statementPeriod.createMany({ data: periods })
    return close
  })

  return toCloseSummary(created)
}

/**
 * Permanently delete one owned close and its dependent rows (periods,
 * allocations, movement matches, review progress, snapshots). Frozen
 * snapshots are immutable evidence, so deletion refuses when any exist
 * unless `force` is explicitly set.
 */
export async function deleteTaxClose(
  userId: string,
  closeId: string,
  options: { force?: boolean } = {},
): Promise<{ id: string; deleted: true }> {
  return prisma.$transaction(async db => {
    await acquirePeriodLockGate(db, userId, false)
    await lockOwnedClose(db, userId, closeId)
    // A snapshot may have committed while we waited. Check in a fresh statement.
    if (!options.force && await db.closeSnapshot.findFirst({ where: { closeId }, select: { id: true } })) {
      throw new TaxCloseServiceError('Close has frozen snapshots. Pass force to delete them with the close.', 409)
    }
    const result = await db.taxClose.deleteMany({ where: { id: closeId, userId } })
    if (result.count !== 1) throw new TaxCloseServiceError('Record not found.', 404)
    return { id: closeId, deleted: true as const }
  }, { isolationLevel: 'ReadCommitted', timeout: 15_000 })
}

export type UpdateTaxCloseInput = {
  closeId: string
  expectedUpdatedAt: string
  filingOwner?: string | null
  propertyOwners?: Record<string, string> | null
  workspaceId?: string | null
  accountIds?: string[]
}

export type UpdateTaxCloseResult = TaxCloseSummary & {
  addedAccountIds: string[]
  removedAccountIds: string[]
  seededPeriods: number
  removedPeriods: number
}

/**
 * Edit a draft/needs-review close in place (MX-R1.1) instead of deleting it
 * (and its frozen snapshots) to start over. CAS on `expectedUpdatedAt`;
 * removing an account is refused while it carries close work, and changing
 * the property scope is refused while active allocation sets exist.
 */
export async function updateTaxClose(userId: string, input: UpdateTaxCloseInput): Promise<UpdateTaxCloseResult> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await prisma.$transaction(txn => updateLockedTaxClose(txn, userId, input),
        { isolationLevel: 'Serializable', timeout: 15_000 })
    } catch (error) {
      if (!isSerializationConflict(error)) throw error
      if (attempt >= 2) {
        throw new TaxCloseServiceError('This close changed since you last read it. Reload list_tax_closes and try again.', 409, 'STALE_CLOSE')
      }
    }
  }
}

async function updateLockedTaxClose(
  txn: Prisma.TransactionClient,
  userId: string,
  input: UpdateTaxCloseInput,
): Promise<UpdateTaxCloseResult> {
  await acquirePeriodLockGate(txn, userId, false)
    await lockOwnedClose(txn, userId, input.closeId)
    const close = await txn.taxClose.findFirst({ where: { id: input.closeId, userId } })
    if (!close) throw new TaxCloseServiceError('Record not found.', 404)
    if (close.updatedAt.toISOString() !== input.expectedUpdatedAt) {
      throw new TaxCloseServiceError('This close changed since you last read it. Reload list_tax_closes and try again.', 409, 'STALE_CLOSE')
    }
    if (close.status !== 'DRAFT' && close.status !== 'NEEDS_REVIEW') {
      throw new TaxCloseServiceError('This close is finalized and cannot be edited.', 409, 'CLOSE_FINALIZED')
    }
    if (await txn.closeSnapshot.findFirst({ where: { closeId: input.closeId, userId, isDraft: false }, select: { id: true } })) {
      throw new TaxCloseServiceError('This close has a finalized snapshot and cannot be edited.', 409, 'CLOSE_FINALIZED')
    }

    let addedAccountIds: string[] = []
    let removedAccountIds: string[] = []
    let seededPeriods = 0
    let removedPeriods = 0
    let nextAccountIds = close.accountIds

    if (input.accountIds !== undefined) {
      nextAccountIds = [...new Set(input.accountIds)]
      if (nextAccountIds.length === 0) throw new TaxCloseServiceError('At least one account is required.', 400)
      const accounts = await txn.account.findMany({
        where: { userId, id: { in: nextAccountIds } }, select: { id: true, name: true, currency: true },
      })
      if (accounts.length !== nextAccountIds.length) throw new TaxCloseServiceError('Record not found.', 404)
      addedAccountIds = nextAccountIds.filter(id => !close.accountIds.includes(id))
      removedAccountIds = close.accountIds.filter(id => !nextAccountIds.includes(id))
      const from = new Date(Date.UTC(close.taxYear, 0, 1))
      const to = new Date(Date.UTC(close.taxYear + 1, 0, 1))
      const monthEnds = (accountIds: string[]) => accountIds.flatMap(() =>
        Array.from({ length: 12 }, (_, index) => new Date(Date.UTC(close.taxYear, index + 1, 0))))

      if (removedAccountIds.length) {
        const removedAccounts = await txn.account.findMany({
          where: { userId, id: { in: removedAccountIds } }, select: { id: true, name: true },
        })
        const removedTxs = await txn.transaction.findMany({
          where: { accountId: { in: removedAccountIds }, account: { userId }, date: { gte: from, lt: to } },
          select: { id: true },
        })
        const removedTxIds = removedTxs.map(tx => tx.id)
        const nonUnverifiedPeriods = await txn.statementPeriod.count({
          where: { closeId: input.closeId, userId, accountId: { in: removedAccountIds }, status: { not: 'UNVERIFIED' } },
        })
        const activeSets = removedTxIds.length
          ? await txn.allocationSet.count({ where: { closeId: input.closeId, userId, isActive: true, transactionId: { in: removedTxIds } } })
          : 0
        const movementMatches = await txn.movementMatch.count({
          where: { closeId: input.closeId, userId, OR: [{ fromTransactionId: { in: removedTxIds } }, { toTransactionId: { in: removedTxIds } }] },
        })
        if (nonUnverifiedPeriods > 0 || activeSets > 0 || movementMatches > 0) {
          const names = removedAccounts.map(account => account.name).join(', ')
          throw new TaxCloseServiceError(
            `Cannot remove account(s) ${names}: this close already has work on them (${nonUnverifiedPeriods} non-unverified statement periods, ${activeSets} active allocation sets, ${movementMatches} movement matches).`,
            409, 'ACCOUNT_HAS_CLOSE_WORK')
        }
      }
      // Period validation precedes the account locks (period-gate-before-account order).
      if (removedAccountIds.length || addedAccountIds.length) {
        await assertDatesUnlocked(txn, userId, monthEnds([...removedAccountIds, ...addedAccountIds]))
      }
      await lockCloseAccounts(txn, userId, [...nextAccountIds, ...removedAccountIds])
      if (removedAccountIds.length) {
        const deleted = await txn.statementPeriod.deleteMany({
          where: { closeId: input.closeId, userId, accountId: { in: removedAccountIds }, status: 'UNVERIFIED' },
        })
        removedPeriods = deleted.count
      }
      if (addedAccountIds.length) {
        const addedAccounts = accounts.filter(account => addedAccountIds.includes(account.id))
        const periods = addedAccounts.flatMap(account =>
          Array.from({ length: 12 }, (_, index) => ({
            userId, closeId: input.closeId, accountId: account.id,
            period: `${close.taxYear}-${String(index + 1).padStart(2, '0')}`,
            currency: account.currency, openingBalance: '0.00', closingBalance: '0.00',
          })))
        await txn.statementPeriod.createMany({ data: periods })
        seededPeriods = periods.length
      }
    }

    if (input.workspaceId !== undefined && input.workspaceId !== close.projectId) {
      if (input.workspaceId !== null) {
        const workspace = await txn.project.findFirst({ where: { id: input.workspaceId, userId } })
        if (!workspace) throw new TaxCloseServiceError('Record not found.', 404)
      }
      const activeSets = await txn.allocationSet.count({ where: { closeId: input.closeId, userId, isActive: true } })
      if (activeSets > 0) {
        throw new TaxCloseServiceError(
          `Cannot change the property scope while ${activeSets} active allocation set(s) exist. Resolve or revert them first.`,
          409, 'WORKSPACE_IN_USE')
      }
    }

    let normalizedPropertyOwners: Record<string, string> | null = null
    if (input.propertyOwners !== undefined) {
      normalizedPropertyOwners = normalizePropertyOwners(input.propertyOwners)
      if (normalizedPropertyOwners) {
        for (const workspaceId of Object.keys(normalizedPropertyOwners)) {
          const workspace = await txn.project.findFirst({ where: { id: workspaceId, userId }, select: { id: true } })
          if (!workspace) throw new TaxCloseServiceError('Record not found.', 404)
        }
      }
    }

    const data: Prisma.TaxCloseUpdateManyMutationInput = {
      ...(input.filingOwner !== undefined && {
        filingOwner: input.filingOwner?.trim() ? input.filingOwner.trim() : null,
      }),
      ...(input.propertyOwners !== undefined && { propertyOwners: normalizedPropertyOwners ?? Prisma.DbNull }),
      ...(input.workspaceId !== undefined && { projectId: input.workspaceId }),
      ...(input.accountIds !== undefined && { accountIds: nextAccountIds }),
    }
    if (Object.keys(data).length === 0) {
      return { ...toCloseSummary(close), addedAccountIds, removedAccountIds, seededPeriods, removedPeriods }
    }
    data.updatedAt = nextCloseRevision(close.updatedAt)
    const updated = await txn.taxClose.updateMany({
      where: { id: input.closeId, userId, updatedAt: close.updatedAt }, data,
    })
    if (updated.count !== 1) {
      throw new TaxCloseServiceError('This close changed since you last read it. Reload list_tax_closes and try again.', 409, 'STALE_CLOSE')
    }
    const fresh = await txn.taxClose.findFirst({ where: { id: input.closeId, userId } })
    if (!fresh) throw new TaxCloseServiceError('Record not found.', 404)
    return { ...toCloseSummary(fresh), addedAccountIds, removedAccountIds, seededPeriods, removedPeriods }
}

export type StatementLineInputDto = {
  date: string
  amountCents: Cents
  reference?: string | null
  transactionId?: string | null
}

export type UpsertStatementPeriodInput = {
  closeId: string
  accountId: string
  period: string
  openingBalanceCents: Cents
  closingBalanceCents: Cents
  sourceEvidence?: string | null
  lines: StatementLineInputDto[]
  timingItems: TimingItemInput[]
}

const DECIMAL_2 = (cents: Cents) => (cents / 100).toFixed(2)

/**
 * Create or replace a statement period (balances, lines, timing items)
 * atomically. Saving new statement data resets the period to `unverified`
 * so the next `reconcileStatementPeriod` re-derives its status — a stale
 * `reconciled` badge must never survive new evidence.
 */
export async function upsertStatementPeriod(
  userId: string,
  input: UpsertStatementPeriodInput,
): Promise<{ periodId: string; status: StatementPeriodStatus }> {
  const close = await requireClose(userId, input.closeId)
  if (!close.accountIds.includes(input.accountId)) {
    throw new TaxCloseServiceError('Account is not in this close.', 400)
  }
  periodRange(input.period) // validates `YYYY-MM` shape
  if (Number(input.period.slice(0, 4)) !== close.taxYear) {
    throw new TaxCloseServiceError('Period does not belong to this tax year.', 400)
  }

  const account = await prisma.account.findFirst({
    where: { id: input.accountId, userId },
    select: { currency: true },
  })
  if (!account) throw new TaxCloseServiceError('Record not found.', 404)

  if (input.lines.length > 500) throw new TaxCloseServiceError('Too many lines.', 400)
  for (const line of input.lines) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(line.date)) throw new TaxCloseServiceError(`Invalid line date: ${line.date}`, 400)
  }

  const existing = await prisma.statementPeriod.findFirst({
    where: { closeId: input.closeId, accountId: input.accountId, period: input.period, userId },
  })

  const written = await prisma.$transaction(async txn => {
    await acquirePeriodLockGate(txn, userId, false)
    // Scope removal and period creation must serialize even when there is no
    // existing period row to lock. Re-read membership after any wait.
    await txn.$queryRaw`SELECT id FROM "TaxClose" WHERE id = ${input.closeId} AND "userId" = ${userId} FOR SHARE`
    await lockCloseAccounts(txn, userId, [input.accountId])
    const liveClose = await txn.taxClose.findFirst({
      where: { id: input.closeId, userId }, select: { accountIds: true },
    })
    if (!liveClose?.accountIds.includes(input.accountId)) {
      throw new TaxCloseServiceError('Account is not in this close.', 400)
    }
    const data = {
      userId,
      currency: account.currency,
      openingBalance: DECIMAL_2(input.openingBalanceCents),
      closingBalance: DECIMAL_2(input.closingBalanceCents),
      sourceEvidence: input.sourceEvidence?.trim() ? input.sourceEvidence.trim() : null,
      status: 'UNVERIFIED' as const,
      // New statement evidence supersedes any owner stamp (Phase C).
      attestationKind: null,
      attestationNote: null,
      attestedAt: null,
      attestedVia: null,
    }
    const period = existing
      ? await txn.statementPeriod.update({ where: { id: existing.id }, data })
      : await txn.statementPeriod.create({
          data: {
            ...data, closeId: input.closeId, accountId: input.accountId, period: input.period,
            statementActivity: '0.00',
          },
        })
    if (existing) {
      await txn.statementLine.deleteMany({ where: { periodId: period.id } })
      await txn.timingItem.deleteMany({ where: { periodId: period.id } })
    }
    if (input.lines.length > 0) {
      await txn.statementLine.createMany({
        data: input.lines.map(line => ({
          userId, periodId: period.id,
          date: new Date(`${line.date}T00:00:00Z`),
          amount: DECIMAL_2(line.amountCents),
          reference: line.reference ?? null,
          transactionId: line.transactionId ?? null,
        })),
      })
    }
    if (input.timingItems.length > 0) {
      await txn.timingItem.createMany({
        data: input.timingItems.map(item => ({
          userId, periodId: period.id,
          amount: DECIMAL_2(item.amountCents),
          reason: item.reason,
          state: item.clearedByTransactionId ? ('CLEARED' as const) : ('OUTSTANDING' as const),
          clearedTransactionId: item.clearedByTransactionId ?? null,
        })),
      })
    }
    return period
  })

  return { periodId: written.id, status: 'unverified' }
}

// ── Phase C: owner-attested statement periods (docs/phase-c-design.md) ──────
// An owner stamp is vouched-for months, never conflated with a bank-checked
// (RECONCILED) month. Stamping never overwrites RECONCILED, never touches a
// finalized close or a locked period, and a balance stamp must tie to the
// cent against the live ledger (a failed attempt is saved as MISMATCHED with
// the exact difference — decision 3).

/** Pure tie check reused by the final-review live re-check (decision 2). */
export function attestationTieHolds(input: {
  kind: StatementAttestationKind
  openingBalanceCents: Cents
  closingBalanceCents: Cents
  ledgerNetCents: Cents
  ledgerRowCount: number
}): boolean {
  if (input.kind === 'BALANCE_DECLARED') {
    return input.openingBalanceCents + input.ledgerNetCents === input.closingBalanceCents
  }
  return input.ledgerRowCount === 0
}

/** Pure balance-attestation arithmetic: expected vs declared closing, in cents. */
export function evaluateBalanceAttestation(openingBalanceCents: Cents, closingBalanceCents: Cents, ledgerNetCents: Cents) {
  const expectedClosingBalanceCents = openingBalanceCents + ledgerNetCents
  return { expectedClosingBalanceCents, differenceCents: closingBalanceCents - expectedClosingBalanceCents }
}

function normalizeAttestationNote(note: string): string {
  const trimmed = note.trim()
  if (trimmed.length < 3 || trimmed.length > 500) {
    throw new TaxCloseServiceError('An attestation note of 3 to 500 characters is required.', 400)
  }
  return trimmed
}

async function requireAttestableClose(txn: Prisma.TransactionClient, userId: string, closeId: string) {
  const close = await txn.taxClose.findFirst({ where: { id: closeId, userId } })
  if (!close) throw new TaxCloseServiceError('Record not found.', 404)
  if (close.status !== 'DRAFT' && close.status !== 'NEEDS_REVIEW') {
    throw new TaxCloseServiceError('This close is finalized and its statement periods cannot be attested.', 409, 'CLOSE_FINALIZED')
  }
  if (await txn.closeSnapshot.findFirst({ where: { closeId, userId, isDraft: false }, select: { id: true } })) {
    throw new TaxCloseServiceError('This close has a finalized snapshot and its statement periods cannot be attested.', 409, 'CLOSE_FINALIZED')
  }
  return close
}

export type AttestStatementPeriodInput = {
  periodId: string
  kind: StatementAttestationKind
  openingBalanceCents?: Cents
  closingBalanceCents?: Cents
  note: string
  attestedVia?: string
}

export type AttestStatementPeriodResult = {
  periodId: string
  status: 'owner_attested' | 'mismatched'
  kind: StatementAttestationKind
  ledgerNetCents: Cents
  expectedClosingBalanceCents: Cents | null
  declaredClosingBalanceCents: Cents | null
  differenceCents: Cents | null
  attestedAt: string | null
}

export async function attestStatementPeriod(userId: string, input: AttestStatementPeriodInput): Promise<AttestStatementPeriodResult> {
  const note = normalizeAttestationNote(input.note)
  const via = input.attestedVia?.trim() ? input.attestedVia.trim() : 'MCP'
  if (input.kind === 'BALANCE_DECLARED') {
    if (!Number.isSafeInteger(input.openingBalanceCents) || !Number.isSafeInteger(input.closingBalanceCents)) {
      throw new TaxCloseServiceError('Opening and closing balances in cents are required for a balance attestation.', 400)
    }
  }
  return prisma.$transaction(async txn => {
    const period = await txn.statementPeriod.findFirst({ where: { id: input.periodId, userId } })
    if (!period) throw new TaxCloseServiceError('Record not found.', 404)
    await requireAttestableClose(txn, userId, period.closeId)
    if (period.status === 'RECONCILED') {
      throw new TaxCloseServiceError('This period is already reconciled against a bank statement and cannot be owner-attested.', 409, 'ALREADY_RECONCILED')
    }
    const { from, to } = periodRange(period.period)
    await assertDatesUnlocked(txn, userId, [new Date(to.getTime() - 86_400_000)])
    const ledger = await txn.transaction.findMany({
      where: { accountId: period.accountId, account: { userId }, date: { gte: from, lt: to } },
      select: { amount: true },
    })
    const ledgerNetCents = ledger.reduce((sum, entry) => sum + centsFromDecimal(entry.amount), 0)

    if (input.kind !== 'BALANCE_DECLARED') {
      // A month that already has uploaded statement lines should be reconciled
      // against them, not stamped empty (same guard as the bulk path).
      if (await txn.statementLine.count({ where: { periodId: period.id } }) > 0) {
        throw new TaxCloseServiceError('This month already has bank statement lines; reconcile it instead of attesting it as empty.', 409, 'STATEMENT_LINES_PRESENT')
      }
      if (ledger.length > 0) {
        throw new TaxCloseServiceError(
          `This month has ${ledger.length} ledger row(s), so it cannot be attested as zero activity or closed.`,
          409, 'ATTESTATION_HAS_ACTIVITY')
      }
      const attestedAt = new Date()
      await txn.statementPeriod.update({
        where: { id: period.id },
        data: {
          status: 'OWNER_ATTESTED', attestationKind: input.kind, attestationNote: note,
          attestedAt, attestedVia: via, statementActivity: '0.00',
        },
      })
      return {
        periodId: period.id, status: 'owner_attested' as const, kind: input.kind, ledgerNetCents,
        expectedClosingBalanceCents: null, declaredClosingBalanceCents: null, differenceCents: null,
        attestedAt: attestedAt.toISOString(),
      }
    }

    const openingBalanceCents = input.openingBalanceCents!
    const closingBalanceCents = input.closingBalanceCents!
    const { expectedClosingBalanceCents, differenceCents } = evaluateBalanceAttestation(
      openingBalanceCents, closingBalanceCents, ledgerNetCents)
    const attestedAt = differenceCents === 0 ? new Date() : null
    await txn.statementPeriod.update({
      where: { id: period.id },
      data: {
        status: differenceCents === 0 ? 'OWNER_ATTESTED' : 'MISMATCHED',
        openingBalance: DECIMAL_2(openingBalanceCents),
        closingBalance: DECIMAL_2(closingBalanceCents),
        statementActivity: DECIMAL_2(ledgerNetCents),
        attestationKind: 'BALANCE_DECLARED', attestationNote: note, attestedAt, attestedVia: via,
      },
    })
    return {
      periodId: period.id, status: differenceCents === 0 ? 'owner_attested' as const : 'mismatched' as const,
      kind: input.kind, ledgerNetCents, expectedClosingBalanceCents,
      declaredClosingBalanceCents: closingBalanceCents, differenceCents,
      attestedAt: attestedAt?.toISOString() ?? null,
    }
  })
}

export type BulkAttestZeroActivityInput = {
  closeId: string
  accountIds: string[]
  kind: 'ZERO_ACTIVITY' | 'CLOSED_ACCOUNT'
  note: string
  attestedVia?: string
}

export type BulkAttestZeroActivityResult = {
  closeId: string
  attestedCount: number
  skippedWithActivityCount: number
  skippedNonUnverifiedCount: number
  skippedWithStatementLinesCount: number
}

export async function bulkAttestZeroActivityPeriods(userId: string, input: BulkAttestZeroActivityInput): Promise<BulkAttestZeroActivityResult> {
  const note = normalizeAttestationNote(input.note)
  const via = input.attestedVia?.trim() ? input.attestedVia.trim() : 'MCP'
  const accountIds = [...new Set(input.accountIds)]
  if (accountIds.length === 0 || accountIds.length > 50) {
    throw new TaxCloseServiceError('Between 1 and 50 accounts are required.', 400)
  }
  return prisma.$transaction(async txn => {
    const close = await requireAttestableClose(txn, userId, input.closeId)
    const accounts = await txn.account.findMany({ where: { userId, id: { in: accountIds } }, select: { id: true } })
    if (accounts.length !== accountIds.length || accountIds.some(id => !close.accountIds.includes(id))) {
      throw new TaxCloseServiceError('Record not found.', 404)
    }
    const periods = await txn.statementPeriod.findMany({
      where: { closeId: input.closeId, userId, accountId: { in: accountIds } },
      select: { id: true, accountId: true, period: true, status: true, _count: { select: { lines: true } } },
      orderBy: [{ accountId: 'asc' }, { period: 'asc' }],
    })
    const ledger = await txn.transaction.findMany({
      where: {
        accountId: { in: accountIds }, account: { userId },
        date: { gte: new Date(Date.UTC(close.taxYear, 0, 1)), lt: new Date(Date.UTC(close.taxYear + 1, 0, 1)) },
      },
      select: { accountId: true, date: true },
    })
    const activity = new Set(ledger.map(row => `${row.accountId}:${toIsoDate(row.date).slice(0, 7)}`))

    let skippedWithActivityCount = 0
    let skippedNonUnverifiedCount = 0
    let skippedWithStatementLinesCount = 0
    const candidates: typeof periods = []
    for (const period of periods) {
      if (period.status !== 'UNVERIFIED') skippedNonUnverifiedCount++
      else if (period._count.lines > 0) skippedWithStatementLinesCount++
      else if (activity.has(`${period.accountId}:${period.period}`)) skippedWithActivityCount++
      else candidates.push(period)
    }
    if (candidates.length) {
      await assertDatesUnlocked(txn, userId, candidates.map(period => new Date(periodRange(period.period).to.getTime() - 86_400_000)))
      const attestedAt = new Date()
      for (const period of candidates) {
        await txn.statementPeriod.update({
          where: { id: period.id },
          data: {
            status: 'OWNER_ATTESTED', attestationKind: input.kind, attestationNote: note,
            attestedAt, attestedVia: via, statementActivity: '0.00',
          },
        })
      }
    }
    return {
      closeId: input.closeId,
      attestedCount: candidates.length,
      skippedWithActivityCount,
      skippedNonUnverifiedCount,
      skippedWithStatementLinesCount,
    }
  })
}

/**
 * Read-only live reconciliation preview for one statement period (Slice D3).
 * Computed in memory by the pure `reconcilePeriod` during a GET — it never
 * writes, and opening it never changes the stored verification status.
 * `basis` is authoritative for evidence claims: only `bank_comparison` with
 * `status: 'reconciled'` may be described as bank-reconciled. An
 * `owner_attested` basis keeps `status: 'owner_attested'` and is never
 * relabelled reconciled; `missing_statement` means the comparison basis is
 * unavailable (insufficient evidence), not a failed check.
 */
export type StatementPeriodPreviewBasis = 'owner_attested' | 'bank_comparison' | 'missing_statement'

export type StatementPeriodPreview = {
  basis: StatementPeriodPreviewBasis
  /** Live preview status; `owner_attested` iff basis is `owner_attested`. */
  status: StatementPeriodStatus
  /** Stored period status at read time (lowercase service union). */
  storedStatus: StatementPeriodStatus
  /** Stored status no longer matches the live preview (attested periods never stale). */
  staleAgainstStoredStatus: boolean
  /** ISO timestamp the preview was computed. */
  asOf: string
  /** False only for the empty-statement sentinel (no statement supplied). */
  statementProvided: boolean
  /** Live sum of statement line amounts — never the stored `statementActivity`. */
  statementActivityCents: Cents
  /** Live sum of ledger entry amounts in the period. */
  ledgerActivityCents: Cents
  openingBalanceCents: Cents
  closingBalanceCents: Cents
  /** Opening + live statement activity. */
  expectedClosingCents: Cents
  /** Stored closing − expected closing (statement-internal tie check). */
  balanceDifferenceCents: Cents
  balanceTies: boolean
  matches: { statementLineId: string; ledgerEntryId: string }[]
  unmatchedStatementLineIds: string[]
  /** Raw unmatched ledger ids from `reconcilePeriod` (timing-explained included). */
  unmatchedLedgerEntryIds: string[]
  /** `unmatchedLedgerEntryIds` minus entries a timing item explains (each explained once). */
  unexplainedLedgerEntryIds: string[]
  timingItems: { id: string | null; amountCents: Cents; reason: string; cleared: boolean; explainsLedgerEntryId: string | null }[]
  /** Ledger net − live statement net − documented timing items. */
  unexplainedDifferenceCents: Cents
  reasons: string[]
}

export type StatementPeriodDetail = {
  periodId: string
  closeId: string
  accountId: string
  period: string
  currency: string
  status: StatementPeriodStatus
  openingBalanceCents: Cents
  closingBalanceCents: Cents
  /** Live sum of statement line amounts (recomputed; stored value is not trusted). */
  statementActivityCents: Cents
  attestationKind: StatementAttestationKind | null
  attestationNote: string | null
  attestedAt: string | null
  attestedVia: string | null
  sourceEvidence: string | null
  lines: { id: string; date: string; amountCents: Cents; reference: string | null; transactionId: string | null }[]
  timingItems: { id: string; amountCents: Cents; reason: string; state: 'OUTSTANDING' | 'CLEARED'; clearedTransactionId: string | null }[]
  ledgerEntries: { id: string; date: string; amountCents: Cents; description: string }[]
  /** Pure computed reconciliation preview (zero DB writes on read). */
  preview: StatementPeriodPreview
  /**
   * F4 read-only automatic bank check for the period month (owner UI only).
   * Separate from the formal preview above: it never changes `status`,
   * `preview`, or any stored period state, and is completely absent when
   * `SOURCE_STATEMENT_CHECK_ENABLED` is off. MCP strips this field.
   */
  sourceChecks?: ScopedStatementChecks
}

export async function getStatementPeriodDetail(userId: string, periodId: string): Promise<StatementPeriodDetail> {
  const period = await prisma.statementPeriod.findFirst({
    where: { id: periodId, userId },
    include: { lines: true, timingItems: true },
  })
  if (!period) throw new TaxCloseServiceError('Record not found.', 404)

  const { from, to } = periodRange(period.period)
  const ledger = await prisma.transaction.findMany({
    where: { accountId: period.accountId, account: { userId }, date: { gte: from, lt: to } },
    select: { id: true, date: true, amount: true, description: true },
    orderBy: { date: 'asc' },
  })

  const lines = period.lines.map(line => ({
    id: line.id,
    date: toIsoDate(line.date),
    amountCents: centsFromDecimal(line.amount),
    reference: line.reference,
    transactionId: line.transactionId,
  }))
  const ledgerEntries = ledger.map(entry => ({
    id: entry.id,
    date: toIsoDate(entry.date),
    amountCents: centsFromDecimal(entry.amount),
    description: entry.description,
  }))
  const storedStatus = STATUS_FROM_DB[period.status]
  // Exact empty-statement sentinel shared with `reconcileStatementPeriod`:
  // no evidence ref, no lines, and every stored balance/activity at zero
  // means no statement was supplied, however the row was created.
  const emptyStatement = !period.sourceEvidence?.trim() && period.lines.length === 0 &&
    period.statementActivity.equals(0) && period.openingBalance.equals(0) && period.closingBalance.equals(0)

  // Pure in-memory preview (Slice D3): zero DB writes, stored status untouched.
  // The stored `statementActivity` is never trusted — `upsertStatementPeriod`
  // seeds it at 0.00 on create and leaves it stale on update/ledger edits, so
  // activity is recomputed live from the statement lines by `reconcilePeriod`.
  const live = reconcilePeriod({
    statement: emptyStatement
      ? null
      : {
          accountId: period.accountId,
          period: period.period,
          currency: period.currency,
          openingBalanceCents: centsFromDecimal(period.openingBalance),
          closingBalanceCents: centsFromDecimal(period.closingBalance),
          lines,
          timingItems: period.timingItems.map(item => ({
            id: item.id,
            amountCents: centsFromDecimal(item.amount),
            reason: item.reason,
            clearedByTransactionId: item.clearedTransactionId,
          } satisfies TimingItemInput)),
        },
    ledgerEntries,
  })
  const explainedLedgerEntryIds = new Set(
    live.timingItems.map(item => item.explainsLedgerEntryId).filter((id): id is string => id !== null),
  )
  const basis: StatementPeriodPreviewBasis = storedStatus === 'owner_attested'
    ? 'owner_attested'
    : emptyStatement ? 'missing_statement' : 'bank_comparison'
  const previewStatus: StatementPeriodStatus = basis === 'owner_attested' ? 'owner_attested' : live.status
  const preview: StatementPeriodPreview = {
    basis,
    status: previewStatus,
    storedStatus,
    staleAgainstStoredStatus: storedStatus !== 'owner_attested' && storedStatus !== live.status,
    asOf: new Date().toISOString(),
    statementProvided: live.statementProvided,
    statementActivityCents: live.statementActivityCents,
    ledgerActivityCents: ledgerEntries.reduce((sum, entry) => sum + entry.amountCents, 0),
    openingBalanceCents: centsFromDecimal(period.openingBalance),
    closingBalanceCents: centsFromDecimal(period.closingBalance),
    expectedClosingCents: live.expectedClosingCents,
    balanceDifferenceCents: live.balanceDifferenceCents,
    balanceTies: live.balanceTies,
    matches: live.matches,
    unmatchedStatementLineIds: live.unmatchedStatementLineIds,
    unmatchedLedgerEntryIds: live.unmatchedLedgerEntryIds,
    unexplainedLedgerEntryIds: live.unmatchedLedgerEntryIds.filter(id => !explainedLedgerEntryIds.has(id)),
    timingItems: live.timingItems,
    unexplainedDifferenceCents: live.unexplainedDifferenceCents,
    reasons: live.reasons,
  }

  // F4 return visit (read-only, owner UI only): automatic bank checks for
  // this period's month, attached only after the formal preview above is
  // fully computed. It never feeds `reconcilePeriod`, the stored
  // `StatementPeriod.status`, or any formal preview figure. Flag off: no
  // source read and the key is completely absent. A loader failure
  // degrades to one failed check entry so Tax Close detail never breaks.
  let sourceChecks: ScopedStatementChecks | undefined
  if (sourceStatementCheckEnabled()) {
    try {
      sourceChecks = await readScopedStatementChecks(prisma, userId, period.accountId, {
        dateFrom: toIsoDate(from),
        dateTo: toIsoDate(new Date(to.getTime() - 86_400_000)),
      })
    } catch {
      const asOf = new Date().toISOString()
      sourceChecks = { asOf, checks: [{ status: 'failed', batchId: 'unavailable', asOf, deliveryCount: 1 }] }
    }
  }

  return {
    periodId: period.id,
    closeId: period.closeId,
    accountId: period.accountId,
    period: period.period,
    currency: period.currency,
    status: storedStatus,
    openingBalanceCents: preview.openingBalanceCents,
    closingBalanceCents: preview.closingBalanceCents,
    statementActivityCents: live.statementActivityCents,
    attestationKind: period.attestationKind ?? null,
    attestationNote: period.attestationNote ?? null,
    attestedAt: period.attestedAt?.toISOString() ?? null,
    attestedVia: period.attestedVia ?? null,
    sourceEvidence: period.sourceEvidence,
    lines,
    timingItems: period.timingItems.map(item => ({
      id: item.id,
      amountCents: centsFromDecimal(item.amount),
      reason: item.reason,
      state: item.state,
      clearedTransactionId: item.clearedTransactionId,
    })),
    ledgerEntries,
    preview,
    ...(sourceChecks ? { sourceChecks } : {}),
  }
}

export type CloseTransactionRow = {
  id: string
  accountId: string
  accountName: string
  date: string
  amountCents: Cents
  description: string
  currency: string
  splitRevision: number
  /** Split lines when the row is split; the parent is uncategorized then. */
  splits: { id: string; lineId: string; amountCents: Cents; categoryId: string | null; workspaceId: string | null;
    debtId: string | null; sortOrder: number; notes: string | null }[]
  allocation: { version: number; revision: number; lines: AllocationLineInput[] } | null
}

export type CloseTransactionPage = {
  items: CloseTransactionRow[]
  count: number
  totalCount: number
  limit: number
  offset: number
  nextOffset: number | null
  truncated: boolean
}

/**
 * In-scope transactions for the splits screen, with their active allocation.
 * `allocationState: 'unresolved'` is the DB-level approximation "no active set
 * and no matched movement" — the authoritative unresolved view is
 * `list_close_unresolved_items` (backed by the report).
 */
export async function listCloseTransactions(userId: string, closeId: string,
  options: { limit?: number; offset?: number; allocationState?: 'all' | 'allocated' | 'unresolved' } = {},
): Promise<CloseTransactionPage> {
  const limit = options.limit ?? 100
  const offset = options.offset ?? 0
  const allocationState = options.allocationState ?? 'all'
  const close = await requireClose(userId, closeId)
  const from = new Date(Date.UTC(close.taxYear, 0, 1))
  const to = new Date(Date.UTC(close.taxYear + 1, 0, 1))
  const setsPromise = prisma.allocationSet.findMany({
    where: { closeId, userId, isActive: true }, include: { lines: { orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }] } },
  })
  let idFilter: { in: string[] } | { notIn: string[] } | undefined
  if (allocationState === 'allocated') {
    const sets = await setsPromise
    idFilter = { in: [...new Set(sets.map(set => set.transactionId))] }
  } else if (allocationState === 'unresolved') {
    const [sets, movements] = await Promise.all([
      setsPromise,
      prisma.movementMatch.findMany({ where: { closeId, userId }, select: { fromTransactionId: true, toTransactionId: true } }),
    ])
    idFilter = { notIn: [...new Set([
      ...sets.map(set => set.transactionId),
      ...movements.flatMap(match => [match.fromTransactionId, match.toTransactionId]),
    ])] }
  }
  const where = {
    accountId: { in: close.accountIds }, account: { userId }, date: { gte: from, lt: to },
    ...(idFilter ? { id: idFilter } : {}),
  }
  const [transactions, totalCount] = await Promise.all([
    prisma.transaction.findMany({
      where,
      select: { id: true, accountId: true, date: true, amount: true, description: true, splitRevision: true,
        splits: { select: { id: true, amount: true, categoryId: true, projectId: true, debtId: true, sortOrder: true, notes: true },
          orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }] },
        account: { select: { name: true, currency: true } } },
      orderBy: [{ date: 'desc' }, { id: 'desc' }],
      skip: offset, take: limit,
    }),
    prisma.transaction.count({ where }),
  ])
  const sets = await setsPromise
  const ownedProjectIds = await ownedProjectIdSet(prisma, userId, [
    ...sets.flatMap(set => set.lines.map(line => line.projectId)),
    ...transactions.flatMap(tx => tx.splits.map(split => split.projectId)),
  ])
  const visibleProjectId = (projectId: string | null) => projectId !== null && ownedProjectIds.has(projectId) ? projectId : null
  const setByTx = new Map(sets.map(set => [set.transactionId, set]))
  const items = transactions.map(tx => {
    const set = setByTx.get(tx.id)
    return {
      id: tx.id,
      accountId: tx.accountId,
      accountName: tx.account.name,
      date: toIsoDate(tx.date),
      amountCents: centsFromDecimal(tx.amount),
      description: tx.description,
      currency: tx.account.currency,
      splitRevision: tx.splitRevision,
      splits: tx.splits.map(split => ({
        id: split.id,
        lineId: `${tx.id}:${split.id}`,
        amountCents: centsFromDecimal(split.amount),
        categoryId: split.categoryId,
        workspaceId: visibleProjectId(split.projectId),
        debtId: split.debtId,
        sortOrder: split.sortOrder,
        notes: split.notes,
      })),
      allocation: set
        ? {
            version: set.version,
            revision: set.version,
            lines: set.lines.map(line => ({
              amountCents: centsFromDecimal(line.amount),
              treatment: line.treatment.toLowerCase() as AllocationTreatment,
              workspaceId: visibleProjectId(line.projectId),
              filingOwner: line.filingOwner,
              tenantRef: line.tenantRef,
              depositRef: line.depositRef,
              evidenceRef: line.evidenceRef,
              splitId: line.splitId,
            })),
          }
        : null,
    }
  })
  const nextOffset = offset + items.length < totalCount ? offset + limit : null
  return { items, count: items.length, totalCount, limit, offset, nextOffset, truncated: nextOffset !== null }
}

/**
 * Proposal-only movement scan over in-scope transactions. Persists nothing —
 * writing a `MovementMatch` is a separate step after human review.
 * Each proposed pair carries both owner-visible legs so the review UI does not
 * need a second lookup or expose raw IDs as its only description.
 */
export type ProposedMatchLeg = {
  transactionId: string
  accountId: string
  accountName: string
  accountReference: string
  date: string
  description: string
  amountCents: Cents
  currency: string
}

export type EnrichedProposedMatch = ProposedMatch & {
  fromLeg: ProposedMatchLeg
  toLeg: ProposedMatchLeg
  refundLabelConflict?: true
}

export type ProposeCloseMovementsResult = Omit<MovementMatchResult, 'matches'> & {
  matches: EnrichedProposedMatch[]
  alreadyMatchedPairCount: number
}

const movementLegSelect = {
  id: true, accountId: true, date: true, amount: true, description: true,
  account: { select: { type: true, currency: true, name: true, bankAccountHint: true } },
} as const

function movementLegDetail(tx: Prisma.TransactionGetPayload<{ select: typeof movementLegSelect }>): ProposedMatchLeg {
  return {
    transactionId: tx.id,
    accountId: tx.accountId,
    accountName: tx.account.name,
    accountReference: tx.account.bankAccountHint?.trim() || `#${tx.accountId.slice(-6)}`,
    date: toIsoDate(tx.date),
    description: tx.description,
    amountCents: centsFromDecimal(tx.amount),
    currency: tx.account.currency,
  }
}

export async function proposeCloseMovements(
  userId: string,
  closeId: string,
  windowDays = 5,
  options?: { includeMatched?: boolean },
): Promise<ProposeCloseMovementsResult> {
  const close = await requireClose(userId, closeId)
  return scanMovements(prisma, userId, close, windowDays, options)
}

async function scanMovements(
  db: Prisma.TransactionClient, userId: string, close: Awaited<ReturnType<typeof requireClose>>, windowDays: number,
  options?: { includeMatched?: boolean; reviewed?: Pick<ProposedMatch, 'fromTransactionId' | 'matchedCents'> },
): Promise<ProposeCloseMovementsResult> {
  const closeId = close.id
  const existingMatches = await db.movementMatch.findMany({
    where: { closeId, userId },
    select: { fromTransactionId: true, toTransactionId: true },
  })
  const claimed = new Set(existingMatches.flatMap(match => [match.fromTransactionId, match.toTransactionId]))
  const reviewed = options?.reviewed
  const transactions = await db.transaction.findMany({
    where: {
      ...closeTransactionScope(userId, close),
      // Nothing except these two signed amounts can compete for either leg.
      ...(reviewed && { amount: { in: [centsToString(-reviewed.matchedCents), centsToString(reviewed.matchedCents)] } }),
    },
    select: { ...movementLegSelect, _count: { select: { splits: true } },
      category: true, categoryId: true, categoryRef: { select: { userId: true, name: true } } },
    orderBy: { date: 'asc' },
  })
  const legDetails = new Map<string, ProposedMatchLeg>()
  const refundLabels = new Set<string>()
  const legs: MovementLeg[] = transactions.map(tx => {
    const detail = movementLegDetail(tx)
    legDetails.set(tx.id, detail)
    const label = tx.categoryId ? (tx.categoryRef?.userId === userId ? tx.categoryRef.name : null) : tx.category
    if (label && /\brefund\b/i.test(label)) refundLabels.add(tx.id)
    return {
      transactionId: tx.id,
      accountId: tx.accountId,
      currency: tx.account.currency,
      date: detail.date,
      amountCents: detail.amountCents,
      hasSplits: tx._count.splits > 0,
      kind: tx.account.type === 'CREDIT_CARD' ? 'card_settlement' : 'unknown',
    }
  })
  const eligibleLegs = options?.includeMatched ? legs : legs.filter(leg => !claimed.has(leg.transactionId))
  const result = proposeMovementMatches(eligibleLegs, { windowDays, onlyFromTransactionId: reviewed?.fromTransactionId })
  const detailFor = (transactionId: string): ProposedMatchLeg => {
    const detail = legDetails.get(transactionId)
    if (!detail) throw new TaxCloseServiceError('Movement proposal leg is unavailable.', 500)
    return detail
  }
  return {
    ...result,
    matches: result.matches.map(match => ({
      ...match,
      ...(refundLabels.has(match.toTransactionId) && { refundLabelConflict: true as const }),
      fromLeg: detailFor(match.fromTransactionId),
      toLeg: detailFor(match.toTransactionId),
    })),
    alreadyMatchedPairCount: existingMatches.length,
  }
}

/** Browser review only. Keep the general MCP proposal and writer contracts separate. */
export async function reviewCloseMovements(userId: string, closeId: string, windowDays = REVIEW_WINDOW_DAYS) {
  return prisma.$transaction(async db => {
    await db.$executeRaw`SET TRANSACTION READ ONLY`
    const close = await requireClose(userId, closeId, db)
    const result = await scanMovements(db, userId, close, windowDays)
    const finalized = (close.status !== 'DRAFT' && close.status !== 'NEEDS_REVIEW') ||
      !!await db.closeSnapshot.findFirst({ where: { closeId, userId, isDraft: false }, select: { id: true } })
    const through = await lockedThrough(db, userId)
    const conflicts = await allocationConflicts(db, userId, closeId, result.matches)
    const closeUpdatedAt = close.updatedAt.toISOString()
    return {
      ...result, closeId, closeUpdatedAt,
      matches: result.matches.map(match => {
        let blockedReason: string | null = null
        if (finalized) blockedReason = 'This close is finalized. New matches cannot be saved.'
        else if (through && (match.fromLeg.date <= through || match.toLeg.date <= through)) {
          blockedReason = 'A bookkeeping period is locked. Review the lock in Tax Hub.'
        } else if (conflicts.has(match.fromTransactionId) || conflicts.has(match.toTransactionId)) {
          blockedReason = 'Review the existing allocation on these entries before matching.'
        } else if (windowDays !== REVIEW_WINDOW_DAYS) blockedReason = 'Use the five-day scan to confirm a match.'
        return { ...match, blockedReason, reviewHash: blockedReason ? null : movementReviewHash(closeId, closeUpdatedAt, match) }
      }),
    }
  }, { isolationLevel: 'RepeatableRead', timeout: 15_000 })
}

export type ApplyMovementMatchInput = {
  closeId: string
  /** Omission is tolerated only for a read-only replay of an existing match. */
  expectedUpdatedAt?: string
  kind: 'TRANSFER' | 'CARD_SETTLEMENT'
  fromTransactionId: string
  toTransactionId: string
  matchedCents: Cents
  remainderCents?: Cents
  idempotencyKey: string
  reviewerUserId?: string | null
}

export type AppliedMovementMatch = {
  matchId: string
  closeId: string
  kind: 'TRANSFER' | 'CARD_SETTLEMENT'
  fromTransactionId: string
  toTransactionId: string
  matchedCents: Cents
  remainderCents: Cents
  /** The close revision after this write, or the current one on an exact replay. */
  closeUpdatedAt: string
}

function toAppliedMatch(row: {
  id: string; closeId: string; kind: 'TRANSFER' | 'CARD_SETTLEMENT';
  fromTransactionId: string; toTransactionId: string;
  matchedAmount: Parameters<typeof centsFromDecimal>[0]; remainderAmount: Parameters<typeof centsFromDecimal>[0];
}, closeUpdatedAt: Date): AppliedMovementMatch {
  return {
    matchId: row.id,
    closeId: row.closeId,
    kind: row.kind,
    fromTransactionId: row.fromTransactionId,
    toTransactionId: row.toTransactionId,
    matchedCents: centsFromDecimal(row.matchedAmount),
    remainderCents: centsFromDecimal(row.remainderAmount),
    closeUpdatedAt: closeUpdatedAt.toISOString(),
  }
}

/**
 * Persist one movement match. Validates ownership, close scope, opposite
 * legs, amount consistency, and kind against the legs' account types. A
 * retry with the same natural key (close, kind, legs, amounts) returns the
 * already-applied match instead of writing again; reusing either leg for a
 * different match returns a conflict and writes nothing. No schema change is
 * required — `idempotencyKey` is validated and the natural key provides
 * idempotency until a stored unique key is added post-rotation.
 */
export async function applyMovementMatch(userId: string, input: ApplyMovementMatchInput): Promise<AppliedMovementMatch> {
  return writeMovement(userId, input)
}

type ConfirmMovementInput = Pick<ApplyMovementMatchInput, 'closeId' | 'kind' | 'fromTransactionId' | 'toTransactionId' | 'matchedCents'> &
  { expectedUpdatedAt: string; reviewHash: string; confirmed: true }

export async function confirmMovementMatch(userId: string, input: ConfirmMovementInput) {
  if (input.confirmed !== true || !input.expectedUpdatedAt || typeof input.reviewHash !== 'string' ||
      !/^[a-f0-9]{64}$/.test(input.reviewHash) || !Number.isSafeInteger(input.matchedCents)) {
    throw new TaxCloseServiceError('Review and confirm one proposed match first.', 400)
  }
  return writeMovement(userId, {
    ...input, remainderCents: 0, reviewerUserId: userId, idempotencyKey: input.reviewHash,
  }, input.reviewHash)
}

async function writeMovement(userId: string, input: ApplyMovementMatchInput, reviewHash?: string): Promise<AppliedMovementMatch> {
  const key = input.idempotencyKey.trim()
  if (!key || key.length > 200) throw new TaxCloseServiceError('idempotencyKey is required.', 400)
  const matchedCents = input.matchedCents
  const remainderCents = input.remainderCents ?? 0
  if (!Number.isInteger(matchedCents) || matchedCents <= 0) {
    throw new TaxCloseServiceError('matchedCents must be positive.', 400)
  }
  if (!Number.isInteger(remainderCents)) {
    throw new TaxCloseServiceError('remainderCents must be integer cents.', 400)
  }
  if (input.fromTransactionId === input.toTransactionId) {
    throw new TaxCloseServiceError('fromTransactionId and toTransactionId must differ.', 400)
  }
  if (input.kind !== 'TRANSFER' && input.kind !== 'CARD_SETTLEMENT') {
    throw new TaxCloseServiceError('kind is invalid.', 400)
  }

  // Deletion and batch splits also run at Serializable. A row lock alone
  // would not invalidate their earlier "no match" snapshot: the leg IDs
  // are not FKs and creating a match does not update the bank entries.
  for (let attempt = 0; ; attempt++) {
    try {
      return await prisma.$transaction(db => applyLockedMovement(db, userId, input, remainderCents, reviewHash),
        { isolationLevel: 'Serializable', timeout: 15_000 })
    } catch (error) {
      if (!isSerializationConflict(error)) throw error
      // Only retry a definitively rolled-back transaction. Recheck everything,
      // including exact replay, against a new snapshot. Never retry approval.
      if (attempt >= 2) throw new TaxCloseServiceError('The close changed. Reload the movements and try again.', 409)
    }
  }
}

async function applyLockedMovement(db: Prisma.TransactionClient, userId: string, input: ApplyMovementMatchInput, remainderCents: Cents, reviewHash?: string) {
  const { closeId, matchedCents } = input
  await acquirePeriodLockGate(db, userId, false)
  await lockOwnedClose(db, userId, closeId)
  const close = await requireClose(userId, closeId, db)
  await lockCloseAccounts(db, userId, close.accountIds)
  const legIds = [input.fromTransactionId, input.toTransactionId]
  try {
    await lockRows(db, userId, legIds)
  } catch (error) {
    if (error instanceof DomainError && error.status === 404) throw new TaxCloseServiceError('Record not found.', 404)
    throw error
  }
  const [fromTx, toTx] = await Promise.all([
    db.transaction.findFirst({
      where: { id: input.fromTransactionId, account: { userId } },
      select: { id: true, accountId: true, account: { select: { type: true, currency: true } }, amount: true, date: true },
    }),
    db.transaction.findFirst({
      where: { id: input.toTransactionId, account: { userId } },
      select: { id: true, accountId: true, account: { select: { type: true, currency: true } }, amount: true, date: true },
    }),
  ])
  if (!fromTx || !toTx) throw new TaxCloseServiceError('Record not found.', 404)
  // A split row's category and project live on its lines; matching it as a
  // movement leg would bypass them (SDD §3.9).
  const splitLegs = await db.transactionSplit.findMany({
    where: { transactionId: { in: legIds } },
    select: { transactionId: true }, take: 1,
  })
  if (splitLegs.length) throw new TaxCloseServiceError('A split transaction cannot be matched as a movement leg.', 409, 'HAS_SPLITS')
  if (!close.accountIds.includes(fromTx.accountId) || !close.accountIds.includes(toTx.accountId)) {
    throw new TaxCloseServiceError('Transaction is not in this close.', 400)
  }
  if (fromTx.accountId === toTx.accountId || fromTx.account.currency !== toTx.account.currency) {
    throw new TaxCloseServiceError('Movement legs must use different accounts in the same currency.', 400)
  }
  const fromCents = centsFromDecimal(fromTx.amount)
  const toCents = centsFromDecimal(toTx.amount)
  if (fromCents >= 0 || toCents <= 0) {
    throw new TaxCloseServiceError('Movement must run from an outflow to an inflow.', 400)
  }
  const minLeg = Math.min(Math.abs(fromCents), Math.abs(toCents))
  if (matchedCents !== minLeg) {
    throw new TaxCloseServiceError('matchedCents must equal the smaller leg.', 400)
  }
  const largerCents = Math.abs(fromCents) >= Math.abs(toCents) ? fromCents : toCents
  const expectedRemainder = largerCents - Math.sign(largerCents) * matchedCents
  if (remainderCents !== expectedRemainder) {
    throw new TaxCloseServiceError(
      `remainderCents must be ${expectedRemainder} for these legs.`, 400,
    )
  }
  const expectedKind = classifyMovementKind(fromTx.account.type === 'CREDIT_CARD', toTx.account.type === 'CREDIT_CARD')
  if (input.kind !== expectedKind) {
    throw new TaxCloseServiceError(`kind must be ${expectedKind}.`, 400)
  }
  const yearFrom = new Date(Date.UTC(close.taxYear, 0, 1))
  const yearTo = new Date(Date.UTC(close.taxYear + 1, 0, 1))
  for (const tx of [fromTx, toTx]) {
    if (tx.date < yearFrom || tx.date >= yearTo) {
      throw new TaxCloseServiceError('Transaction is outside this tax year.', 400)
    }
  }

  const sameLegs = await db.movementMatch.findMany({
    where: {
      closeId, userId,
      OR: [{ fromTransactionId: { in: legIds } }, { toTransactionId: { in: legIds } }],
    },
    take: 2,
  })
  const same = sameLegs.find(row =>
    row.kind === input.kind &&
    row.fromTransactionId === input.fromTransactionId &&
    row.toTransactionId === input.toTransactionId &&
    centsFromDecimal(row.matchedAmount) === matchedCents &&
    centsFromDecimal(row.remainderAmount) === remainderCents)
  if (same && sameLegs.length === 1) return toAppliedMatch(same, close.updatedAt)
  if (sameLegs.length > 0) {
    throw new TaxCloseServiceError('A movement leg is already matched.', 409)
  }

  if ((close.status !== 'DRAFT' && close.status !== 'NEEDS_REVIEW') ||
      await db.closeSnapshot.findFirst({ where: { closeId, userId, isDraft: false }, select: { id: true } })) {
    throw new TaxCloseServiceError('This close is finalized. New movement matches cannot be added.', 409, 'CLOSE_FINALIZED')
  }
  await assertDatesUnlocked(db, userId, [fromTx.date, toTx.date])
  if (!input.expectedUpdatedAt) {
    throw new TaxCloseServiceError(
      'A current close revision is required to save a new movement match. Reload the close and try again.',
      409, 'STALE_CLOSE',
    )
  }
  if (close.updatedAt.toISOString() !== input.expectedUpdatedAt) {
    throw new TaxCloseServiceError(
      'This close changed since you last read it. Reload list_tax_closes and try again.',
      409, 'STALE_CLOSE',
    )
  }

  if (reviewHash !== undefined) {
    // A close revision alone cannot detect a new import, memo edit, or allocation.
    // Re-run both directions of the scan inside *every* Serializable attempt.
    const { matches } = await scanMovements(db, userId, close, REVIEW_WINDOW_DAYS, { reviewed: input })
    const pair = matches.find(match => match.toTransactionId === input.toTransactionId)
    if (!pair || movementReviewHash(closeId, input.expectedUpdatedAt, pair) !== reviewHash) {
      throw new TaxCloseServiceError('The proposed match changed or is no longer unique. Scan again.', 409, 'STALE_MOVEMENT')
    }
    if ((await allocationConflicts(db, userId, closeId, [pair])).size) {
      throw new TaxCloseServiceError('Review the existing allocation before matching. Scan again.', 409, 'ALLOCATION_CONFLICT')
    }
  }
  const created = await db.movementMatch.create({
    data: {
      userId,
      closeId: input.closeId,
      kind: input.kind,
      fromTransactionId: input.fromTransactionId,
      toTransactionId: input.toTransactionId,
      matchedAmount: centsToString(matchedCents),
      remainderAmount: centsToString(remainderCents),
      reviewerUserId: input.reviewerUserId ?? null,
    },
  })
  // Advance even for two changes in the same millisecond. A waiting approval
  // with an older snapshot must fail its close lock rather than freeze stale data.
  const nextUpdatedAt = nextCloseRevision(close.updatedAt)
  const updated = await db.taxClose.updateMany({
    where: { id: closeId, userId, updatedAt: close.updatedAt },
    data: { updatedAt: nextUpdatedAt },
  })
  if (updated.count !== 1) throw new TaxCloseServiceError('Record not found.', 404)
  return toAppliedMatch(created, nextUpdatedAt)
}

export type UnmatchMovementMatchInput = {
  closeId: string
  matchId: string
  expectedUpdatedAt: string
}

export type UnmatchMovementMatchResult = {
  matchId: string
  closeId: string
  deleted: true
  closeUpdatedAt: string
}

/**
 * Owner-scoped reverse of one movement match, limited to an editable
 * draft/needs-review close. CAS on `expectedUpdatedAt` prevents a stale close
 * view from deleting a newer decision; a repeat after success cannot replay
 * because the row and token are both gone (fail closed as stale/not-found).
 */
export async function unmatchMovementMatch(
  userId: string,
  input: UnmatchMovementMatchInput,
): Promise<UnmatchMovementMatchResult> {
  if (!input.closeId.trim() || !input.matchId.trim() || !input.expectedUpdatedAt.trim()) {
    throw new TaxCloseServiceError('closeId, matchId and expectedUpdatedAt are required.', 400)
  }
  for (let attempt = 0; ; attempt++) {
    try {
      return await prisma.$transaction(db => unmatchLockedMovement(db, userId, input),
        { isolationLevel: 'Serializable', timeout: 15_000 })
    } catch (error) {
      if (!isSerializationConflict(error)) throw error
      if (attempt >= 2) throw new TaxCloseServiceError('The close changed. Reload the movements and try again.', 409)
    }
  }
}

async function unmatchLockedMovement(
  db: Prisma.TransactionClient,
  userId: string,
  input: UnmatchMovementMatchInput,
): Promise<UnmatchMovementMatchResult> {
  await acquirePeriodLockGate(db, userId, false)
  await lockOwnedClose(db, userId, input.closeId)
  const close = await requireClose(userId, input.closeId, db)
  if (close.updatedAt.toISOString() !== input.expectedUpdatedAt) {
    throw new TaxCloseServiceError('This close changed since you last read it. Reload the movements and try again.', 409, 'STALE_CLOSE')
  }
  if (close.status !== 'DRAFT' && close.status !== 'NEEDS_REVIEW') {
    throw new TaxCloseServiceError('This close is finalized and cannot be edited.', 409, 'CLOSE_FINALIZED')
  }
  if (await db.closeSnapshot.findFirst({ where: { closeId: input.closeId, userId, isDraft: false }, select: { id: true } })) {
    throw new TaxCloseServiceError('This close has a finalized snapshot and cannot be edited.', 409, 'CLOSE_FINALIZED')
  }
  await lockCloseAccounts(db, userId, close.accountIds)
  const match = await db.movementMatch.findFirst({
    where: { id: input.matchId, closeId: input.closeId, userId },
    select: { id: true, fromTransactionId: true, toTransactionId: true },
  })
  if (!match) throw new TaxCloseServiceError('Record not found.', 404)
  const legIds = [match.fromTransactionId, match.toTransactionId]
  try {
    await lockRows(db, userId, legIds)
  } catch (error) {
    if (error instanceof DomainError && error.status === 404) throw new TaxCloseServiceError('Record not found.', 404)
    throw error
  }
  const legs = await db.transaction.findMany({
    where: { id: { in: legIds }, account: { userId } },
    select: { id: true, date: true },
  })
  if (legs.length !== legIds.length) throw new TaxCloseServiceError('Record not found.', 404)
  await assertDatesUnlocked(db, userId, legs.map(leg => leg.date))
  const deleted = await db.movementMatch.deleteMany({
    where: { id: input.matchId, closeId: input.closeId, userId },
  })
  if (deleted.count !== 1) throw new TaxCloseServiceError('Record not found.', 404)
  const nextUpdatedAt = nextCloseRevision(close.updatedAt)
  const updated = await db.taxClose.updateMany({
    where: { id: input.closeId, userId, updatedAt: close.updatedAt },
    data: { updatedAt: nextUpdatedAt },
  })
  if (updated.count !== 1) {
    throw new TaxCloseServiceError('This close changed since you last read it. Reload the movements and try again.', 409, 'STALE_CLOSE')
  }
  return { matchId: input.matchId, closeId: input.closeId, deleted: true, closeUpdatedAt: nextUpdatedAt.toISOString() }
}

export type SavedMovementMatch = {
  id: string
  kind: 'TRANSFER' | 'CARD_SETTLEMENT'
  matchedCents: Cents
  remainderCents: Cents
  createdAt: string
  fromLeg: ProposedMatchLeg | null
  toLeg: ProposedMatchLeg | null
}

export type CloseMovementMatches = {
  closeId: string
  closeUpdatedAt: string
  editable: boolean
  lockedThroughDate: string | null
  matches: SavedMovementMatch[]
}

/** Owner-scoped recovery read: saved matches, their visible legs and the close revision. */
export async function listCloseMovementMatches(userId: string, closeId: string): Promise<CloseMovementMatches> {
  return prisma.$transaction(async db => {
    await db.$executeRaw`SET TRANSACTION READ ONLY`
    const close = await db.taxClose.findFirst({
      where: { id: closeId, userId },
      select: { id: true, status: true, updatedAt: true },
    })
    if (!close) throw new TaxCloseServiceError('Record not found.', 404)
    const [matches, finalSnapshot, locked] = await Promise.all([
      db.movementMatch.findMany({
        where: { closeId, userId },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: {
          id: true, kind: true, fromTransactionId: true, toTransactionId: true,
          matchedAmount: true, remainderAmount: true, createdAt: true,
        },
      }),
      db.closeSnapshot.findFirst({ where: { closeId, userId, isDraft: false }, select: { id: true } }),
      lockedThrough(db, userId),
    ])
    const legIds = [...new Set(matches.flatMap(match => [match.fromTransactionId, match.toTransactionId]))]
    const legs = legIds.length
      ? await db.transaction.findMany({ where: { id: { in: legIds }, account: { userId } }, select: movementLegSelect })
      : []
    const byId = new Map(legs.map(tx => [tx.id, movementLegDetail(tx)]))
    return {
      closeId: close.id,
      closeUpdatedAt: close.updatedAt.toISOString(),
      editable: (close.status === 'DRAFT' || close.status === 'NEEDS_REVIEW') && !finalSnapshot,
      lockedThroughDate: locked,
      matches: matches.map(match => ({
        id: match.id,
        kind: match.kind,
        matchedCents: centsFromDecimal(match.matchedAmount),
        remainderCents: centsFromDecimal(match.remainderAmount),
        createdAt: match.createdAt.toISOString(),
        fromLeg: byId.get(match.fromTransactionId) ?? null,
        toLeg: byId.get(match.toTransactionId) ?? null,
      })),
    }
  }, { isolationLevel: 'RepeatableRead', timeout: 15_000 })
}

export type CloseSnapshotSummary = {
  id: string
  revision: number
  contentHash: string
  isDraft: boolean
  taxMapVersion: string
  createdAt: string
}

export async function countCloseSnapshots(userId: string, closeId: string) {
  await requireClose(userId, closeId)
  return prisma.closeSnapshot.count({ where: { closeId, userId } })
}

export async function listCloseSnapshots(userId: string, closeId: string): Promise<CloseSnapshotSummary[]> {
  await requireClose(userId, closeId)
  const snapshots = await prisma.closeSnapshot.findMany({
    where: { closeId, userId },
    orderBy: { revision: 'desc' },
    select: { id: true, revision: true, contentHash: true, isDraft: true, taxMapVersion: true, createdAt: true },
  })
  return snapshots.map(snapshot => ({ ...snapshot, createdAt: snapshot.createdAt.toISOString() }))
}
