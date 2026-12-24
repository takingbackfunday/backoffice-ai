import type { ReceiptData } from '@/lib/domain/review-schemas'
import { statementSummary, transactionsLeft } from '@/lib/domain/review-queue'
import type { ReviewSummaryLike } from '@/lib/domain/review-queue'

export { statementSummary, transactionsLeft }
export { statementSummaryLine, transactionSummaryLine } from '@/lib/domain/review-queue'
export type { ReviewCoverageLike, ReviewSummaryLike, StatementEvidence } from '@/lib/domain/review-queue'

export { generatedPeriodLabel, isGeneratedPeriodLabel } from '@/lib/domain/period-label'

const CONFLICTS: Record<string, string> = {
  NEEDS_ASSIGNMENT: 'Assign this credit to a property first.',
  MEMO_SUGGESTS_DEPOSIT: 'The bank memo mentions a deposit.',
  CURRENCY_MISMATCH: 'The currency does not match.',
  AMOUNT_MISMATCH: 'The amount does not match the outstanding rent.',
  MULTIPLE_EQUAL_CREDITS: 'Another credit has the same amount. Check carefully.',
  PERIOD_LOCKED: 'The period is locked.',
  INVOICE_LOCKED: 'The invoice date is locked.',
  OUTSIDE_LEASE: 'The bank date is outside this lease.',
  MIXED_CHARGE_LINES: 'This invoice includes other charges.',
  ADVANCE_RENT_REQUIRED: 'Review last month’s rent as advance rent.',
  ADVANCE_RENT_AS_DEPOSIT: 'This looks like advance rent. Confirm it is intended as a refundable deposit.',
}

export function conflictText(code: string) {
  return CONFLICTS[code] ?? code.replaceAll('_', ' ').toLowerCase()
}

export function conflictList(codes: string[]) {
  return codes.map(conflictText).join(' ')
}

export function assignmentLine(assignment: string) {
  return assignment === 'Unassigned' ? 'Not assigned yet' : `Assigned to ${assignment}`
}

export const dispositionLabels: Record<string, string> = {
  OPEN: 'Open',
  DEFERRED: 'Deferred',
  DISMISSED: 'Dismissed',
  RESOLVED: 'Resolved',
}

export const actionLabels: Record<string, string> = {
  ASSIGNMENT_SET: 'Assignment changed',
  ASSIGNMENT_REVERSE: 'Assignment corrected',
  ASSIGNMENT_BATCH_APPLY: 'Assignment batch applied',
  ASSIGNMENT_BATCH_REVERSE: 'Assignment batch corrected',
  CATEGORY_BATCH_APPLY: 'Category applied',
  CATEGORY_BATCH_REVERSE: 'Category corrected',
  RENT_PAYMENT_RECORD: 'Rent payment recorded',
  RENT_PAYMENT_REVERSE: 'Rent payment corrected',
  DEPOSIT_HELD_RECORD: 'Refundable deposit recorded',
  DEPOSIT_HELD_REVERSE: 'Refundable deposit corrected',
}

export function moneyText(currency: string, amount: string) {
  return `${currency} ${amount}`
}

export function receiptStamp(iso: string) {
  return `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`
}

// Only the action types with a correction path in corrections.ts may show
// a "Correct this" action. DISPOSITION_SET (M4) deliberately has none, so
// it never needs correction here — correction preview already fails safe.
const CORRECTABLE_ACTION_TYPES = new Set([
  'ASSIGNMENT_SET',
  'ASSIGNMENT_BATCH_APPLY',
  'CATEGORY_BATCH_APPLY',
  'RENT_PAYMENT_RECORD',
  'DEPOSIT_HELD_RECORD',
])

export function receiptNeedsCorrection(receipt: Pick<ReceiptData, 'actionType' | 'reversesReceiptId' | 'reversedByReceipt'>) {
  return CORRECTABLE_ACTION_TYPES.has(receipt.actionType) && !receipt.reversesReceiptId && !receipt.reversedByReceipt
}

export function finishOpenReasons(review: ReviewSummaryLike, undecidedOpen = 0) {
  const reasons: string[] = []
  const left = transactionsLeft(review)
  const statements = statementSummary(review)
  if (left > 0) reasons.push(`${left} left`)
  if (review.deferred > 0) reasons.push(`${review.deferred} later`)
  if (statements.unverified > 0) reasons.push(`${statements.unverified} coverage unverified`)
  if (statements.mismatched > 0) reasons.push(statements.mismatched === 1 ? '1 statement mismatch' : `${statements.mismatched} statement mismatches`)
  if (undecidedOpen > 0) reasons.push(`${undecidedOpen} undecided ${undecidedOpen === 1 ? 'assignment' : 'assignments'} still open`)
  return reasons
}

export function lastReviewedLabel(review: { lastReviewedAt?: string | null }) {
  const date = review.lastReviewedAt?.slice(0, 10)
  return date ? `Last reviewed ${date}` : null
}

export function hasChangesSinceReview(review: { changedSinceReview?: boolean }) {
  return review.changedSinceReview === true
}
