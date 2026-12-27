/**
 * Atomic owned-transaction deletion (SDD bank-to-books Slice B / C2, §3).
 *
 * One shared core for single-row `DELETE /api/transactions/[id]` and bulk
 * `POST /api/transactions/bulk-delete`:
 *   - owner-scoped load; missing/foreign ids are indistinguishable
 *     `NOT_FOUND` blockers and never feed the linked-record queries;
 *   - app-level period-lock check (the DB guard triggers remain a backstop);
 *   - linked-record blockers for every record that would otherwise block,
 *     silently cascade, unlink, or orphan (bill, active invoice payment,
 *     security deposit, movement match, active allocation, statement line,
 *     timing item, fixed-asset source, escrow entry via split, active
 *     maintenance request, pending property change);
 *   - all-or-nothing: any blocker (or a stale cascade confirmation) deletes
 *     zero rows;
 *   - voided invoice payments are unlinked and payment suggestions removed,
 *     then each transaction is deleted individually with its cash-row links
 *     asserted null, so a concurrent link race fails the whole transaction
 *     instead of a blind `deleteMany` succeeding partially.
 *
 * The service never throws `DomainError`/`missing()` for business refusals:
 * it returns a discriminated union so each route controls its exact HTTP
 * status and envelope. Exhausted serialization conflicts and DB period-lock
 * trigger failures propagate to the route, which maps them into the same
 * `409` envelope via {@link deleteConflictFromError}.
 */

import type { Prisma, PrismaClient } from '@/generated/prisma/client'
import { isSerializationConflict } from '@/lib/db-conflicts'
import { day } from '@/lib/domain/scope'
import {
  acquirePeriodLockGate,
  lockedDateFromError,
  lockedThrough,
  periodLockedMessage,
} from '@/lib/period-locks/guard'

export interface CascadeCounts {
  splitCount: number
  receiptCount: number
}

/** Backwards-compatible alias for {@link CascadeCounts}. */
export type ConfirmCascade = CascadeCounts

export interface DeleteBlocker {
  id: string
  code: string
  message: string
  date?: string
}

export type DeleteOwnedTransactionsResult =
  | { ok: true; deletedIds: string[]; deletedCount: number; unlinkedReceiptCount: number }
  | {
      ok: false
      code: 'BULK_DELETE_BLOCKED' | 'CONFIRMATION_STALE'
      blockers: DeleteBlocker[]
      cascadeCounts?: CascadeCounts
    }

/** Alias matching the SDD §3 return-union wording. */
export type DeleteTransactionsResult = DeleteOwnedTransactionsResult

const NOT_FOUND_MESSAGE = 'Transaction not found or no longer exists.'
const CHANGED_MESSAGE = 'Transactions changed while deleting. Refresh and try again.'

type Tx = Prisma.TransactionClient

function addBlocker(
  perId: Map<string, Map<string, DeleteBlocker>>,
  blocker: DeleteBlocker,
) {
  let byCode = perId.get(blocker.id)
  if (!byCode) {
    byCode = new Map()
    perId.set(blocker.id, byCode)
  }
  if (!byCode.has(blocker.code)) byCode.set(blocker.code, blocker)
}

/**
 * The transaction-scoped core. Runs entirely on the caller's transaction so
 * the gate, blocker reads, voided-payment unlink, suggestion cleanup and
 * per-row deletes commit or roll back together.
 *
 * `confirmCascade`:
 *   - an object: the counts the caller confirmed; a mismatch against the
 *     server-side actual counts is `CONFIRMATION_STALE`;
 *   - `null`/`undefined` (missing): also `CONFIRMATION_STALE` whenever the
 *     actual cascade counts are non-zero — bulk deletion must not cascade
 *     splits or unlink receipts without an explicit confirmation;
 *   - `false`: skip the check entirely (single-row backwards compatibility;
 *     `DELETE /api/transactions/[id]` passes this).
 */
export async function deleteOwnedTransactionsInTx(
  tx: Tx,
  userId: string,
  rawIds: readonly string[],
  confirmCascade?: CascadeCounts | false | null,
): Promise<DeleteOwnedTransactionsResult> {
  const uniqueIds = [...new Set(rawIds)]

  // 1. Shared period-lock gate for the whole transaction.
  await acquirePeriodLockGate(tx, userId, false)

  // 2. Load owned rows only; account.userId is the ownership boundary.
  const rows = await tx.transaction.findMany({
    where: { id: { in: uniqueIds }, account: { userId } },
    select: {
      id: true,
      date: true,
      description: true,
      amount: true,
      bill: { select: { id: true } },
      invoicePayment: { select: { id: true, voidedAt: true } },
      securityDepositEvent: { select: { id: true } },
      _count: { select: { splits: true, receipts: true } },
    },
  })
  const byId = new Map(rows.map(row => [row.id, row]))
  const ownedIds = uniqueIds.filter(id => byId.has(id))
  const ownedSet = new Set(ownedIds)

  // 4 (read). The locked-through date for the app-level period-lock check
  // below; read under the shared gate acquired in step 1.
  const through = await lockedThrough(tx, userId)

  // 5 (queries). Linked-record lookups run in parallel, strictly on ownedIds.
  const [
    movementMatches,
    allocationSets,
    statementLines,
    timingItems,
    fixedAssetSources,
    escrowEntries,
    maintenanceRequests,
    propertyChangeIntents,
  ] = ownedIds.length
    ? await Promise.all([
        tx.movementMatch.findMany({ where: { userId, OR: [{ fromTransactionId: { in: ownedIds } }, { toTransactionId: { in: ownedIds } }] }, select: { id: true, fromTransactionId: true, toTransactionId: true } }),
        tx.allocationSet.findMany({ where: { userId, transactionId: { in: ownedIds }, isActive: true }, select: { id: true, transactionId: true } }),
        tx.statementLine.findMany({ where: { userId, transactionId: { in: ownedIds } }, select: { id: true, transactionId: true } }),
        tx.timingItem.findMany({ where: { clearedTransactionId: { in: ownedIds }, period: { userId } }, select: { id: true, clearedTransactionId: true } }),
        tx.fixedAssetSource.findMany({ where: { userId, transactionId: { in: ownedIds } }, select: { id: true, transactionId: true } }),
        tx.escrowEntry.findMany({ where: { sourceSplit: { transactionId: { in: ownedIds } } }, select: { sourceSplit: { select: { transactionId: true } } } }),
        tx.maintenanceRequest.findMany({ where: { transactionId: { in: ownedIds }, status: { not: 'CANCELLED' }, unit: { propertyProfile: { project: { userId } } } }, select: { id: true, transactionId: true } }),
        tx.propertyChangeIntent.findMany({ where: { userId, transactionId: { in: ownedIds }, state: 'PENDING' }, select: { id: true, transactionId: true } }),
      ])
    : [[], [], [], [], [], [], [], []] as const

  const perId = new Map<string, Map<string, DeleteBlocker>>()

  // 3. Missing / foreign: indistinguishable, in requested order.
  for (const id of uniqueIds) {
    if (!byId.has(id)) addBlocker(perId, { id, code: 'NOT_FOUND', message: NOT_FOUND_MESSAGE })
  }

  // 4. App-level period-lock check (unconditional).
  if (through) {
    for (const id of ownedIds) {
      const date = day(byId.get(id)!.date)
      if (date <= through) {
        addBlocker(perId, { id, code: 'PERIOD_LOCKED', date, message: periodLockedMessage(date) })
      }
    }
  }

  // 5. Linked-record blockers from the loaded rows.
  for (const id of ownedIds) {
    const row = byId.get(id)!
    if (row.bill !== null) {
      addBlocker(perId, { id, code: 'LINKED_BILL', message: 'Linked to a bill. Unlink or correct the bill first.' })
    }
    if (row.invoicePayment !== null && row.invoicePayment.voidedAt == null) {
      addBlocker(perId, { id, code: 'LINKED_INVOICE_PAYMENT', message: 'Linked to an active invoice payment. Void the payment first.' })
    }
    if (row.securityDepositEvent !== null) {
      addBlocker(perId, { id, code: 'LINKED_DEPOSIT', message: 'Linked to a security deposit event.' })
    }
  }

  // 5 (continued). Linked-record blockers from the parallel queries. Each
  // (id, code) pair is emitted once however many rows reference it.
  for (const match of movementMatches ?? []) {
    for (const id of [match.fromTransactionId, match.toTransactionId]) {
      if (id && ownedSet.has(id)) {
        addBlocker(perId, { id, code: 'LINKED_MOVEMENT_MATCH', message: 'Part of a saved transfer or card-settlement match in Tax Close.' })
      }
    }
  }
  for (const row of allocationSets ?? []) {
    if (ownedSet.has(row.transactionId)) {
      addBlocker(perId, { id: row.transactionId, code: 'LINKED_ALLOCATION', message: 'Has an active Tax Close allocation.' })
    }
  }
  for (const row of statementLines ?? []) {
    if (row.transactionId && ownedSet.has(row.transactionId)) {
      addBlocker(perId, { id: row.transactionId, code: 'LINKED_STATEMENT_LINE', message: 'Linked to a Tax Close statement line.' })
    }
  }
  for (const row of timingItems ?? []) {
    if (row.clearedTransactionId && ownedSet.has(row.clearedTransactionId)) {
      addBlocker(perId, { id: row.clearedTransactionId, code: 'LINKED_TIMING_ITEM', message: 'Referenced by a Tax Close timing item.' })
    }
  }
  for (const row of fixedAssetSources ?? []) {
    if (ownedSet.has(row.transactionId)) {
      addBlocker(perId, { id: row.transactionId, code: 'LINKED_FIXED_ASSET', message: 'Linked to a fixed asset record.' })
    }
  }
  for (const row of escrowEntries ?? []) {
    const id = row.sourceSplit?.transactionId
    if (id && ownedSet.has(id)) {
      addBlocker(perId, { id, code: 'LINKED_ESCROW', message: 'Has split lines tied to an escrow reserve entry.' })
    }
  }
  for (const row of maintenanceRequests ?? []) {
    if (row.transactionId && ownedSet.has(row.transactionId)) {
      addBlocker(perId, { id: row.transactionId, code: 'LINKED_MAINTENANCE', message: 'Linked to a maintenance request.' })
    }
  }
  for (const row of propertyChangeIntents ?? []) {
    if (ownedSet.has(row.transactionId)) {
      addBlocker(perId, { id: row.transactionId, code: 'LINKED_PENDING_CHANGE', message: 'Has a pending property reassignment.' })
    }
  }

  // Flatten per requested id so the client can name every blocked entry in
  // selection order; within an entry the order above is deterministic.
  const blockers = uniqueIds.flatMap(id => [...(perId.get(id)?.values() ?? [])])

  // 6. All-or-nothing refusal.
  if (blockers.length > 0) {
    return { ok: false, code: 'BULK_DELETE_BLOCKED', blockers }
  }

  // 7. Cascade confirmation check (server-side actual counts).
  const splitCount = ownedIds.reduce((sum, id) => sum + (byId.get(id)!._count?.splits ?? 0), 0)
  const receiptCount = ownedIds.reduce((sum, id) => sum + (byId.get(id)!._count?.receipts ?? 0), 0)
  const cascadeCounts: CascadeCounts = { splitCount, receiptCount }
  if (confirmCascade !== false && (splitCount > 0 || receiptCount > 0)) {
    if (!confirmCascade || confirmCascade.splitCount !== splitCount || confirmCascade.receiptCount !== receiptCount) {
      return { ok: false, code: 'CONFIRMATION_STALE', blockers: [], cascadeCounts }
    }
  }

  // 8. Voided-payment cleanup, suggestion cleanup, asserted per-row deletes.
  // No blockers remain, so uniqueIds === ownedIds here.
  await tx.invoicePayment.updateMany({
    where: { transactionId: { in: uniqueIds }, voidedAt: { not: null } },
    data: { transactionId: null },
  })
  await tx.invoicePaymentSuggestion.deleteMany({ where: { transactionId: { in: uniqueIds } } })
  for (const id of uniqueIds) {
    await tx.transaction.delete({
      where: { id, account: { userId }, invoicePayment: null, securityDepositEvent: null, bill: null },
    })
  }

  return { ok: true, deletedIds: [...uniqueIds], deletedCount: uniqueIds.length, unlinkedReceiptCount: receiptCount }
}

/**
 * Shared service entry point (SDD §3 signature
 * `deleteOwnedTransactions(tx, userId, rawIds, confirmCascade?)`).
 *
 * When handed a client that can open transactions (the global `prisma`
 * client in the routes) the whole delete runs inside one
 * `prisma.$transaction(..., { isolationLevel: 'Serializable' })` with one
 * automatic retry on a serialization conflict (`P2034` and its driver
 * equivalents, via `isSerializationConflict`). When handed a bare
 * transaction client (an already-open caller transaction, or a test mock
 * tx) the core runs directly on it and retry ownership stays with the
 * caller.
 */
export async function deleteOwnedTransactions(
  db: Pick<PrismaClient, '$transaction'> | Tx,
  userId: string,
  rawIds: readonly string[],
  confirmCascade?: CascadeCounts | false | null,
): Promise<DeleteOwnedTransactionsResult> {
  const client = db as PrismaClient
  if (typeof client.$transaction === 'function') {
    for (let attempt = 0; ; attempt++) {
      try {
        return await client.$transaction(
          tx => deleteOwnedTransactionsInTx(tx, userId, rawIds, confirmCascade),
          // 30s: a full 200-row bulk delete runs 200 asserted per-row
          // deletes inside this transaction, well beyond Prisma's 5s
          // default on a slow connection.
          { isolationLevel: 'Serializable', timeout: 30_000 },
        )
      } catch (error) {
        // One automatic retry on a fresh Serializable transaction; an
        // exhausted conflict propagates to the route's 409 envelope.
        if (attempt === 0 && isSerializationConflict(error)) continue
        throw error
      }
    }
  }
  return deleteOwnedTransactionsInTx(db as Tx, userId, rawIds, confirmCascade)
}

function prismaCode(error: unknown): string | null {
  return error && typeof error === 'object' && 'code' in error
    ? String((error as { code?: unknown }).code)
    : null
}

/**
 * Map a thrown database failure from the delete transaction into the
 * route's `409 BULK_DELETE_BLOCKED` envelope pieces, or `null` when the
 * error is not a known delete conflict (the route rethrows those).
 *
 * - DB period-lock trigger (`PERIOD_LOCKED:<date>`): one `PERIOD_LOCKED`
 *   blocker per requested id carrying the trigger date.
 * - Exhausted serialization conflict (`P2034`/`40001`/`40P01` after the
 *   service's one retry) and asserted-delete `P2025` link races: no
 *   per-row blocker is knowable once the transaction rolled back, so the
 *   blockers list is empty and the message asks for a refresh.
 */
export function deleteConflictFromError(
  error: unknown,
  ids: readonly string[],
): { message: string; blockers: DeleteBlocker[]; code: 'BULK_DELETE_BLOCKED' } | null {
  const lockedDate = lockedDateFromError(error)
  if (lockedDate) {
    const message = periodLockedMessage(lockedDate)
    return {
      message,
      code: 'BULK_DELETE_BLOCKED',
      blockers: [...new Set(ids)].map(id => ({ id, code: 'PERIOD_LOCKED', date: lockedDate, message })),
    }
  }
  if (isSerializationConflict(error) || prismaCode(error) === 'P2025') {
    return { message: CHANGED_MESSAGE, blockers: [], code: 'BULK_DELETE_BLOCKED' }
  }
  return null
}
