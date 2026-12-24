import { z } from 'zod'
import type { PrismaClient } from '@/generated/prisma/client'
import { missing } from '@/lib/domain/errors'

export const ConfirmationParamsSchema = z.object({
  id: z.string().min(1),
  confirmationId: z.string().min(1),
})
export type ConfirmationParams = z.infer<typeof ConfirmationParamsSchema>

type ConfirmationReader = Pick<PrismaClient, 'reviewConfirmation'>

/**
 * Existence + ownership + review-scope check for a confirmation, run before
 * the domain approve/reject operations (which lock by owner + id). A foreign
 * id, another owner's id, or an id from a different review all mask as the
 * same `Record not found.` — the nested review id never widens scope.
 */
export async function requireOwnedConfirmation(
  db: ConfirmationReader, userId: string, reviewId: string, confirmationId: string,
) {
  const found = await db.reviewConfirmation.findFirst({
    where: { id: confirmationId, userId, reviewId },
    select: { id: true },
  })
  if (!found) throw missing()
}

export async function getOwnedConfirmation(
  db: ConfirmationReader, userId: string, reviewId: string, confirmationId: string,
) {
  const found = await db.reviewConfirmation.findFirst({
    where: { id: confirmationId, userId, reviewId },
  })
  if (!found) throw missing()
  return found
}

export interface ReviewConfirmationRecord {
  id: string
  reviewId: string
  status: string
  itemType: string
  itemKey: string
  itemVersion: string
  actionKind: string
  disposition: string | null
  targetCategoryId: string | null
  projectId: string | null
  clientName: string | null
  boundState?: unknown
  receiptId: string | null
  expiresAt: Date | string
  approvedAt: Date | string | null
  consumedAt: Date | string | null
  createdAt?: Date | string
}

const iso = (value: Date | string | null | undefined): string | null =>
  value == null ? null : value instanceof Date ? value.toISOString() : value

/**
 * Wire shape for a confirmation: the fields the approval card needs, with
 * dates as ISO strings. Binding/preview hashes are server-side only and are
 * never emitted; `boundState` (the display facts) is included only for the
 * GET that loads the card.
 */
export function toReviewConfirmationDto(
  row: ReviewConfirmationRecord, opts?: { includeBoundState?: boolean },
) {
  return {
    id: row.id,
    reviewId: row.reviewId,
    status: row.status,
    itemType: row.itemType,
    itemKey: row.itemKey,
    itemVersion: row.itemVersion,
    actionKind: row.actionKind,
    disposition: row.disposition,
    targetCategoryId: row.targetCategoryId,
    projectId: row.projectId,
    clientName: row.clientName,
    ...(opts?.includeBoundState ? { boundState: row.boundState ?? null } : {}),
    receiptId: row.receiptId,
    expiresAt: iso(row.expiresAt),
    approvedAt: iso(row.approvedAt),
    consumedAt: iso(row.consumedAt),
    ...(row.createdAt !== undefined ? { createdAt: iso(row.createdAt) } : {}),
  }
}
