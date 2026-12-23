import type { Prisma, PrismaClient } from '@/generated/prisma/client'
import { reverseAssignment } from './assignment'
import { reverseAssignmentBatch } from './broad-batch'
import { reverseRental } from './rent-deposit-commit'
import { reverseCategoryBatch } from './category-batch'
import { DomainError, missing, stale } from './errors'
import { withReceipt, type Change } from './receipts'
import type { ReverseInput } from './review-schemas'
import { fingerprint, type Tx } from './scope'

/**
 * Serialize write corrections on the receipt row itself: the same
 * `FOR UPDATE` lock the saved-rule fence (applyRuleOffer) and decline take.
 * Whichever transaction locks first linearizes first — a reversal that
 * commits first makes the rule-write fence fail (no rule saved from a
 * reversed receipt), and a rule save that commits first leaves the reversal
 * to proceed against the saved rule untouched. Preview takes no lock.
 * Lock order is always receipt row before the transaction rows the
 * reversal helpers lock afterwards.
 */
async function lockReceiptRow(tx: Tx, userId: string, receiptId: string) {
  const locked = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM "ReviewReceipt" WHERE id = ${receiptId} AND "userId" = ${userId} FOR UPDATE`
  if (!locked.length) throw missing()
}

async function correction(tx: Tx, userId: string, receiptId: string, input?: ReverseInput, allowReview = true, write = false) {
  if (write) await lockReceiptRow(tx, userId, receiptId)
  const receipt = await tx.reviewReceipt.findFirst({ where: { id: receiptId, userId, ...(!allowReview && { reviewId: null }) },
    include: { reversedByReceipt: { select: { id: true } } } })
  if (!receipt) throw missing()
  if (receipt.reversedByReceipt || receipt.reversesReceiptId) throw new DomainError('This receipt has already been corrected.')
  // Force a write to the original row when it carries a rule offer: a
  // concurrent Serializable fence transaction may have read this row (and
  // missed the reversal insert below) under an older snapshot — touching
  // the row makes SSI abort and retry it instead of committing a rule
  // saved from a now-reversed receipt. `FOR UPDATE` alone changes nothing.
  if (write && (receipt.afterState as { ruleOffer?: unknown } | null)?.ruleOffer) {
    await tx.reviewReceipt.updateMany({ where: { id: receipt.id, userId },
      data: { afterState: receipt.afterState as Prisma.InputJsonValue } })
  }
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
    const { change } = await correction(tx, userId, receiptId, input, allowReview, true)
    return { ...change, reversesReceiptId: receiptId, after: { ...change.after, reason: input.reason } }
  })
}
