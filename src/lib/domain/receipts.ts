import type { Prisma, PrismaClient, ReviewActionType, ReviewReceipt } from '@/generated/prisma/client'
import { isSerializationConflict } from '@/lib/db-conflicts'
import { acquirePeriodLockGate, lockedDateFromError } from '@/lib/period-locks/guard'
import { CashRowConflictError } from '@/lib/cash-row-exclusivity'
import { DomainError, stale } from './errors'
import { fingerprint, reviewScope, type Tx } from './scope'

export async function serializable<T>(db: PrismaClient, run: (tx: Tx) => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try { return await db.$transaction(run, { isolationLevel: 'Serializable', timeout: 30000 }) }
    catch (e) {
      if (e instanceof CashRowConflictError) throw new DomainError(e.message, 409, e.code)
      if (lockedDateFromError(e)) throw new DomainError('The period is locked.', 409, 'PERIOD_LOCKED')
      if (!isSerializationConflict(e) && (e as { code?: string })?.code !== 'P2002') throw e
      if (attempt === 2) throw new DomainError('Concurrent update. Refresh the records.', 409, 'CONCURRENT_UPDATE')
    }
  }
}

export type Change = {
  actionType: ReviewActionType; summary: string; targetIds: string[]
  before: object; after: object; reviewId?: string | null; reversesReceiptId?: string
}
export type Receipt = ReviewReceipt
const json = (value: object): Prisma.InputJsonValue => JSON.parse(JSON.stringify(value))

/** The receipt tail of `withReceipt`, extracted so a caller-owned transaction
 * can compose its own work with receipt creation in a single transaction
 * (M4 review act). Behaviour-preserving: `withReceipt` below keeps its exact
 * prior order (prior-receipt lookup -> period gate -> run -> this tail). */
export async function createReceiptTx(tx: Tx, userId: string, idempotencyKey: string, requestHash: string, change: Change) {
  const { before, after, ...rest } = change
  if (rest.reviewId) {
    await reviewScope(tx, userId, rest.reviewId)
    await tx.financialReview.update({ where: { id: rest.reviewId, userId }, data: { status: 'IN_PROGRESS' } })
  }
  return tx.reviewReceipt.create({ data: {
    ...rest, userId, idempotencyKey, beforeState: json(before), afterState: json({ ...after, requestHash }),
  } })
}

/** Keys are owner-bound and reusable only for the identical approved payload.
 * The receipt is written in the financial transaction, including corrections. */
export function withReceipt(db: PrismaClient, userId: string, key: string, request: object, run: (tx: Tx) => Promise<Change>) {
  const requestHash = fingerprint(request)
  return serializable(db, async tx => {
    const prior = await tx.reviewReceipt.findUnique({ where: { userId_idempotencyKey: { userId, idempotencyKey: key } } })
    if (prior) {
      if ((prior.afterState as { requestHash?: string }).requestHash !== requestHash) throw stale()
      return prior
    }
    await acquirePeriodLockGate(tx, userId, false)
    const change = await run(tx)
    return createReceiptTx(tx, userId, key, requestHash, change)
  })
}
