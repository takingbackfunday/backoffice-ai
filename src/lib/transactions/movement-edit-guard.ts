import type { Prisma, PrismaClient } from '@/generated/prisma/client'
import { prisma } from '@/lib/prisma'
import { DomainError } from '@/lib/domain/errors'
import { lockRows } from '@/lib/domain/scope'
import { isSerializationConflict } from '@/lib/db-conflicts'

export const MATCHED_MOVEMENT_EDIT_CODE = 'MATCHED_MOVEMENT'
export const MATCHED_MOVEMENT_EDIT_MESSAGE =
  'This transaction is part of a saved transfer or card-settlement match in Tax Close. Unmatch it in Tax Close before changing its amount or date if the close is editable and the period is unlocked; finalized closes and locked periods cannot be changed.'

export class MatchedMovementEditError extends Error {
  readonly status = 409
  readonly code = MATCHED_MOVEMENT_EDIT_CODE

  constructor(message = MATCHED_MOVEMENT_EDIT_MESSAGE) {
    super(message)
    this.name = 'MatchedMovementEditError'
  }
}

/** Owner-scoped active match lookup shared by every amount/date edit path. */
export async function assertTransactionNotMatchedForShapeEdit(
  db: Pick<PrismaClient, 'movementMatch'>,
  userId: string,
  transactionId: string,
): Promise<void> {
  const match = await db.movementMatch.findFirst({
    where: { userId, OR: [{ fromTransactionId: transactionId }, { toTransactionId: transactionId }] },
    select: { id: true },
  })
  if (match) throw new MatchedMovementEditError()
}

/**
 * Lock the row, recheck the active match and apply the shape edit in one
 * Serializable transaction. The row lock serializes with `applyMovementMatch`'s
 * leg lock so a concurrent match cannot commit between check and update.
 */
export async function runMatchedLegShapeEdit<T>(
  userId: string,
  transactionId: string,
  edit: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await prisma.$transaction(async tx => {
        await lockRows(tx, userId, [transactionId])
        await assertTransactionNotMatchedForShapeEdit(tx, userId, transactionId)
        return edit(tx)
      }, { isolationLevel: 'Serializable', timeout: 15_000 })
    } catch (error) {
      if (!isSerializationConflict(error)) throw error
      if (attempt >= 2) throw new DomainError('The transaction changed while saving. Refresh and try again.', 409, 'EDIT_CONFLICT')
    }
  }
}