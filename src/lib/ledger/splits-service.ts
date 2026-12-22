/**
 * Split write service (SDD §3.9) — the one transactional write path shared by
 * the app routes, the MCP tools and the checkpoint test suite.
 *
 * Contract:
 *   - Owner-scoped: a foreign or missing transaction is `Record not found.`
 *     (404, no leakage); foreign category/project/debt ids are not-found too.
 *   - CAS: every write carries `expectedSplitRevision` and compares it to
 *     `Transaction.splitRevision` in one conditional update. A mismatch is
 *     `409 SPLIT_REVISION_CONFLICT`.
 *   - Idempotent replay: a retry whose revision advanced by exactly one and
 *     whose lines already match the stored state returns the stored state
 *     (natural-key idempotency, mirroring `applyMovementMatch`); the optional
 *     `idempotencyKey` is validated for the caller's audit trail.
 *   - One write: parent update (clear or promote) + line replace happen in
 *     one database transaction; the lock guard checks the parent's date.
 *   - Refusals: a matched movement leg cannot be split; a split row cannot be
 *     matched; the last line is never removed (one line is the UNSLIT
 *     promotion and must equal the parent amount exactly).
 */

import type { Prisma } from '@/generated/prisma/client'
import { prisma } from '@/lib/prisma'
import { assertDatesUnlocked } from '@/lib/period-locks/guard'
import { lockRows } from '@/lib/domain/scope'
import { DomainError } from '@/lib/domain/errors'
import { centsFromDecimal, centsToString, type Cents } from '@/lib/tax-close/types'
import { ledgerLineId, orderSplitLines } from './ledger-lines'
import {
  assignSplitSortOrder,
  splitParentClearPatch,
  splitRevisionRefusal,
  splitSaveIntent,
  unsplitParentPatch,
  validateSplits,
  validateUnsplitLine,
  type SplitLineInput,
  type SplitOwnership,
} from './splits'

export const SPLIT_MATCHED_MOVEMENT = 'MATCHED_MOVEMENT'
export const SPLIT_UNSPLIT_CHOICE_REQUIRED = 'SPLIT_UNSPLIT_CHOICE_REQUIRED'
export const SPLIT_SUM_MISMATCH = 'SPLIT_SUM_MISMATCH'

export class SplitServiceError extends Error {
  constructor(message: string, public readonly status = 400, public readonly code?: string) { super(message) }
}

export type TransactionSplitView = {
  id: string
  lineId: string
  amountCents: Cents
  categoryId: string | null
  workspaceId: string | null
  debtId: string | null
  sortOrder: number
  notes: string | null
}

export type TransactionSplitsState = {
  transactionId: string
  amountCents: Cents
  currency: string
  splitRevision: number
  splits: TransactionSplitView[]
}

export type SplitWriteInput = {
  lines: SplitLineInput[]
  expectedSplitRevision: number
  /** Validated, not stored — the CAS + natural key provide the idempotency. */
  idempotencyKey?: string
}

const notFound = () => new SplitServiceError('Record not found.', 404)

const txSelect = {
  id: true, amount: true, date: true, categoryId: true, category: true, projectId: true, splitRevision: true,
  account: { select: { currency: true } },
  bill: { select: { id: true } }, securityDepositEvent: { select: { id: true } }, invoicePayment: { select: { voidedAt: true } },
} satisfies Prisma.TransactionSelect

type OwnedTransaction = Prisma.TransactionGetPayload<{ select: typeof txSelect }>

const lineSelect = {
  id: true, amount: true, categoryId: true, projectId: true, debtId: true, sortOrder: true, notes: true,
  project: { select: { userId: true } },
} satisfies Prisma.TransactionSplitSelect

type StoredLine = Prisma.TransactionSplitGetPayload<{ select: typeof lineSelect }>

async function loadStoredLines(tx: Prisma.TransactionClient, transactionId: string): Promise<StoredLine[]> {
  return orderSplitLines(await tx.transactionSplit.findMany({ where: { transactionId }, select: lineSelect }))
}

async function buildState(tx: Prisma.TransactionClient, userId: string, record: OwnedTransaction, revision: number): Promise<TransactionSplitsState> {
  const rows = await loadStoredLines(tx, record.id)
  return {
    transactionId: record.id,
    amountCents: centsFromDecimal(record.amount),
    currency: record.account.currency,
    splitRevision: revision,
    splits: rows.map(row => ({
      id: row.id,
      lineId: ledgerLineId(record.id, row.id),
      amountCents: centsFromDecimal(row.amount),
      categoryId: row.categoryId,
      workspaceId: row.project?.userId === userId ? row.projectId : null,
      debtId: row.debtId,
      sortOrder: row.sortOrder,
      notes: row.notes,
    })),
  }
}

async function loadOwnedTransaction(tx: Prisma.TransactionClient, userId: string, transactionId: string): Promise<OwnedTransaction> {
  const record = await tx.transaction.findFirst({ where: { id: transactionId, account: { userId } }, select: txSelect })
  if (!record) throw notFound()
  return record
}

/** Owner-scoped read of the split state; `splits: []` on an unsplit row. */
export async function getTransactionSplits(userId: string, transactionId: string): Promise<TransactionSplitsState> {
  return prisma.$transaction(async tx => {
    const record = await loadOwnedTransaction(tx, userId, transactionId)
    return buildState(tx, userId, record, record.splitRevision)
  })
}

/** Whether a transaction has split rows — the `HAS_SPLITS` predicate for other writers. */
export async function transactionHasSplits(db: Prisma.TransactionClient, transactionId: string): Promise<boolean> {
  return (await db.transactionSplit.count({ where: { transactionId } })) > 0
}

async function assertNotMatchedMovement(tx: Prisma.TransactionClient, transactionId: string) {
  const match = await tx.movementMatch.findFirst({
    where: { OR: [{ fromTransactionId: transactionId }, { toTransactionId: transactionId }] },
    select: { id: true },
  })
  if (match) {
    throw new SplitServiceError('This transaction is a matched movement leg; a matched movement leg cannot be split (SDD §3.9).', 409, SPLIT_MATCHED_MOVEMENT)
  }
}

async function loadOwnership(tx: Prisma.TransactionClient, userId: string, lines: readonly SplitLineInput[]): Promise<SplitOwnership> {
  const categoryIds = [...new Set(lines.flatMap(line => (line.categoryId ? [line.categoryId] : [])))]
  const workspaceIds = [...new Set(lines.flatMap(line => (line.workspaceId ? [line.workspaceId] : [])))]
  const debtIds = [...new Set(lines.flatMap(line => (line.debtId ? [line.debtId] : [])))]
  const [categories, workspaces, debts] = await Promise.all([
    categoryIds.length ? tx.category.findMany({ where: { userId, id: { in: categoryIds } }, select: { id: true } }) : [],
    workspaceIds.length ? tx.project.findMany({ where: { userId, id: { in: workspaceIds } }, select: { id: true } }) : [],
    debtIds.length ? tx.debt.findMany({ where: { userId, id: { in: debtIds } }, select: { id: true } }) : [],
  ])
  return {
    categoryIds: new Set(categories.map(row => row.id)),
    workspaceIds: new Set(workspaces.map(row => row.id)),
    debtIds: new Set(debts.map(row => row.id)),
  }
}

const sameLine = (row: StoredLine, line: SplitLineInput) =>
  centsFromDecimal(row.amount) === line.amountCents &&
  row.categoryId === (line.categoryId ?? null) &&
  row.projectId === (line.workspaceId ?? null) &&
  row.debtId === (line.debtId ?? null) &&
  (row.notes ?? null) === (line.notes ?? null)

/**
 * A retry is idempotent when the revision advanced by exactly one and the
 * stored state already equals what the request asked for.
 */
async function isIdempotentReplay(tx: Prisma.TransactionClient, record: OwnedTransaction, lines: readonly SplitLineInput[]): Promise<boolean> {
  const rows = await loadStoredLines(tx, record.id)
  if (lines.length === 1) {
    // The prior write was an UNSLIT promotion: the line moved to the parent.
    return rows.length === 0 &&
      record.categoryId === (lines[0].categoryId ?? null) &&
      record.projectId === (lines[0].workspaceId ?? null) &&
      record.category === null
  }
  return rows.length === lines.length && rows.every((row, index) => sameLine(row, lines[index]))
}

function splitSumMismatchFromError(error: unknown): boolean {
  if (!(error instanceof Error)) return false
  const { meta } = error as { meta?: { driverAdapterError?: { cause?: { originalMessage?: string } }; message?: string } }
  return [meta?.driverAdapterError?.cause?.originalMessage, meta?.message, error.message]
    .some(message => message?.includes('SPLIT_SUM_MISMATCH') ?? false)
}

/**
 * The one write core. Everything runs on the caller's transaction so the
 * parent update and the line replace commit or roll back together.
 */
async function writeSplits(
  tx: Prisma.TransactionClient,
  userId: string,
  transactionId: string,
  input: SplitWriteInput,
): Promise<TransactionSplitsState> {
  const expected = input.expectedSplitRevision
  if (!Number.isInteger(expected) || expected < 0) {
    throw new SplitServiceError('expectedSplitRevision must be a non-negative integer.', 400)
  }
  if (input.idempotencyKey !== undefined && (input.idempotencyKey.length < 1 || input.idempotencyKey.length > 200)) {
    throw new SplitServiceError('idempotencyKey must be 1–200 characters.', 400)
  }
  await lockRows(tx, userId, [transactionId])
  const record = await loadOwnedTransaction(tx, userId, transactionId)

  // CAS: a stale expected revision is either an idempotent replay of the write
  // that advanced the revision, or a conflict.
  if (expected !== record.splitRevision) {
    if (record.splitRevision === expected + 1 && await isIdempotentReplay(tx, record, input.lines)) {
      return buildState(tx, userId, record, record.splitRevision)
    }
    const refusal = splitRevisionRefusal(expected, record.splitRevision)!
    throw new SplitServiceError(refusal.message, 409, refusal.code)
  }

  await assertDatesUnlocked(tx, userId, [record.date])
  if (record.bill || record.securityDepositEvent || (record.invoicePayment && !record.invoicePayment.voidedAt)) {
    throw new SplitServiceError('Correct the linked payment, deposit or bill before splitting.', 409, 'CASH_ROW_ALREADY_LINKED')
  }

  const intent = splitSaveIntent(input.lines.length)
  if (intent.kind === 'INVALID') throw new SplitServiceError(intent.reason, 400)

  await assertNotMatchedMovement(tx, transactionId)
  const ownership = await loadOwnership(tx, userId, input.lines)
  const parentAmountCents = centsFromDecimal(record.amount)
  if (intent.kind === 'UNSPLIT') {
    const validation = validateUnsplitLine({ parentAmountCents, line: input.lines[0], ownership })
    if (validation.unownedIds.length) throw notFound()
    if (!validation.ok) throw new SplitServiceError(validation.errors.join(' '), 400)
  } else {
    const validation = validateSplits({ parentAmountCents, lines: input.lines, ownership })
    if (validation.unownedIds.length) throw notFound()
    if (!validation.ok) throw new SplitServiceError(validation.errors.join(' '), 400)
  }

  const patch = intent.kind === 'UNSPLIT' ? unsplitParentPatch(input.lines[0]) : splitParentClearPatch()
  const updated = await tx.transaction.updateMany({
    where: { id: transactionId, splitRevision: expected, account: { userId } },
    data: {
      splitRevision: { increment: 1 },
      categoryId: patch.categoryId,
      category: patch.category,
      projectId: patch.workspaceId,
    },
  })
  if (updated.count !== 1) throw new SplitServiceError('Splits changed while saving. Reload and try again.', 409, 'SPLIT_REVISION_CONFLICT')

  await tx.transactionSplit.deleteMany({ where: { transactionId } })
  if (intent.kind === 'SPLIT') {
    const ordered = assignSplitSortOrder(input.lines)
    await tx.transactionSplit.createMany({
      data: ordered.map(line => ({
        transactionId,
        userId,
        sortOrder: line.sortOrder,
        amount: centsToString(line.amountCents),
        categoryId: line.categoryId ?? null,
        projectId: line.workspaceId ?? null,
        debtId: line.debtId ?? null,
        notes: line.notes ?? null,
      })),
    })
  }
  return buildState(tx, userId, record, expected + 1)
}

function mapWriteError(error: unknown): never {
  if (error instanceof DomainError && error.status === 404) throw notFound()
  if (splitSumMismatchFromError(error)) {
    throw new SplitServiceError('The split lines must sum to the transaction amount exactly; nothing was written.', 409, SPLIT_SUM_MISMATCH)
  }
  throw error
}

/**
 * Replace the split lines in one transaction: CAS parent update, then line
 * replace (SDD §3.9). One line is the UNSLIT promotion and must equal the
 * parent amount; zero or more than 50 lines is refused.
 */
export async function setTransactionSplits(userId: string, transactionId: string, input: SplitWriteInput): Promise<TransactionSplitsState> {
  try {
    return await prisma.$transaction(tx => writeSplits(tx, userId, transactionId, input), { timeout: 15_000 })
  } catch (error) {
    return mapWriteError(error)
  }
}

/**
 * Same write core inside a caller-owned transaction (Checkpoint C batch
 * apply): the batch claim and every payment's split commit or roll back
 * together. CAS, lock, ownership and Σ checks are identical.
 */
export async function setTransactionSplitsInTx(
  tx: Prisma.TransactionClient,
  userId: string,
  transactionId: string,
  input: SplitWriteInput,
): Promise<TransactionSplitsState> {
  try {
    return await writeSplits(tx, userId, transactionId, input)
  } catch (error) {
    return mapWriteError(error)
  }
}

/**
 * `DELETE /api/transactions/[id]/splits` — unsplit the transaction. The write
 * never removes the last line: the surviving line (named via `keepLineId`, or
 * the only line when there is exactly one) is promoted to the parent and must
 * equal the parent amount. Anything else is refused.
 */
export async function unsplitTransaction(
  userId: string,
  transactionId: string,
  input: { expectedSplitRevision: number; keepLineId?: string },
): Promise<TransactionSplitsState> {
  try {
    return await prisma.$transaction(async tx => {
      const record = await loadOwnedTransaction(tx, userId, transactionId)
      if (input.expectedSplitRevision !== record.splitRevision) {
        const rows = await loadStoredLines(tx, transactionId)
        // An unsplit retry: the revision advanced once and the promotion holds.
        if (record.splitRevision === input.expectedSplitRevision + 1 && rows.length === 0) {
          return buildState(tx, userId, record, record.splitRevision)
        }
        const refusal = splitRevisionRefusal(input.expectedSplitRevision, record.splitRevision)!
        throw new SplitServiceError(refusal.message, 409, refusal.code)
      }
      const rows = await loadStoredLines(tx, transactionId)
      if (rows.length === 0) return buildState(tx, userId, record, record.splitRevision)
      let survivor: StoredLine | undefined
      if (input.keepLineId) {
        survivor = rows.find(row => row.id === input.keepLineId)
        if (!survivor) throw notFound()
      } else if (rows.length === 1) {
        survivor = rows[0]
      }
      if (!survivor) {
        throw new SplitServiceError(
          'A multi-line split cannot be removed wholesale; name the surviving line (`keepLineId`) or save a single-line split first.',
          400,
          SPLIT_UNSPLIT_CHOICE_REQUIRED,
        )
      }
      return writeSplits(tx, userId, transactionId, {
        lines: [{
          amountCents: centsFromDecimal(survivor.amount),
          categoryId: survivor.categoryId,
          workspaceId: survivor.projectId,
          debtId: survivor.debtId,
          notes: survivor.notes,
        }],
        expectedSplitRevision: input.expectedSplitRevision,
      })
    }, { timeout: 15_000 })
  } catch (error) {
    return mapWriteError(error)
  }
}
