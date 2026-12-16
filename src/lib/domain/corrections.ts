import type { PrismaClient } from '@/generated/prisma/client'
import { reverseAssignment } from './assignment'
import { reverseAssignmentBatch } from './broad-batch'
import { reverseRental } from './rent-deposit-commit'
import { reverseCategoryBatch } from './category-batch'
import { DomainError, missing, stale } from './errors'
import { withReceipt, type Change } from './receipts'
import type { ReverseInput } from './review-schemas'
import { fingerprint, type Tx } from './scope'

async function correction(tx: Tx, userId: string, receiptId: string, input?: ReverseInput, allowReview = true) {
  const receipt = await tx.reviewReceipt.findFirst({ where: { id: receiptId, userId, ...(!allowReview && { reviewId: null }) },
    include: { reversedByReceipt: { select: { id: true } } } })
  if (!receipt) throw missing()
  if (receipt.reversedByReceipt || receipt.reversesReceiptId) throw new DomainError('This receipt has already been corrected.')
  let change: Change
  switch (receipt.actionType) {
    case 'ASSIGNMENT_SET':
      change = { ...await reverseAssignment(tx, userId, receipt, !!input), actionType: 'ASSIGNMENT_REVERSE' }
      break
    case 'RENT_PAYMENT_RECORD':
    case 'DEPOSIT_HELD_RECORD':
      change = await reverseRental(tx, userId, receipt, input?.reason ?? '', !!input)
      break
    case 'ASSIGNMENT_BATCH_APPLY':
      change = { ...await reverseAssignmentBatch(tx, userId, receipt, !!input), actionType: 'ASSIGNMENT_BATCH_REVERSE' }
      break
    case 'CATEGORY_BATCH_APPLY':
      change = await reverseCategoryBatch(tx, userId, receipt, !!input)
      break
    default: throw new DomainError('No correction is available for this receipt.')
  }
  const previewVersion = fingerprint([userId, receiptId, change.summary, change.before])
  if (input && input.previewVersion !== previewVersion) throw stale()
  return { change, previewVersion, original: receipt.summary }
}

export async function previewCorrection(db: Tx, userId: string, receiptId: string, allowReview = true) {
  const { change, previewVersion, original } = await correction(db, userId, receiptId, undefined, allowReview)
  return { original, effect: change.summary, previewVersion }
}

export function reverseReviewReceipt(db: PrismaClient, userId: string, receiptId: string, input: ReverseInput, allowReview = true) {
  return withReceipt(db, userId, input.idempotencyKey, { receiptId, input, allowReview }, async tx => {
    const { change } = await correction(tx, userId, receiptId, input, allowReview)
    return { ...change, reversesReceiptId: receiptId, after: { ...change.after, reason: input.reason } }
  })
}
