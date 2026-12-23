import type { ReceiptData } from '@/lib/domain/review-schemas'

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

export function receiptNeedsCorrection(receipt: Pick<ReceiptData, 'reversesReceiptId' | 'reversedByReceipt'>) {
  return !receipt.reversesReceiptId && !receipt.reversedByReceipt
}

export type StatementEvidence = 'full' | 'unverified' | 'mismatched'

export interface ReviewCoverageLike {
  evidence?: StatementEvidence
  statementIntervalTier?: string
}

export interface ReviewSummaryLike {
  openItems: number
  deferred: number
  dismissed?: number
  gapCount: number
  statementMismatchCount?: number
  coverage: readonly ReviewCoverageLike[]
  /** When true only the first 10,000 records were checked — never claim all-clear. */
  queue?: { truncated?: boolean }
}

export function transactionsLeft(review: Pick<ReviewSummaryLike, 'openItems' | 'deferred'>) {
  return Math.max(0, review.openItems - review.deferred)
}

export function transactionSummaryLine(review: ReviewSummaryLike) {
  const parts: string[] = []
  const left = transactionsLeft(review)
  if (left > 0) parts.push(`${left} left`)
  if (review.deferred > 0) parts.push(`${review.deferred} later`)
  if ((review.dismissed ?? 0) > 0) parts.push(`${review.dismissed} dismissed`)
  if (review.queue?.truncated) {
    // Only the first 10,000 records were checked: an empty queue in that slice
    // says nothing about the rest, so never report everything as handled.
    return parts.length
      ? `${parts.join(' · ')} · partial (first 10,000 records only)`
      : 'Handled in first 10,000 records — partial check'
  }
  return parts.length ? parts.join(' · ') : 'Imported entries handled'
}

export function statementSummary(review: ReviewSummaryLike) {
  const total = review.coverage.length
  let covered = 0
  let unverified = 0
  let mismatched = 0
  if (review.coverage.some(a => a.evidence)) {
    for (const a of review.coverage) {
      if (a.evidence === 'full') covered++
      else if (a.evidence === 'mismatched') mismatched++
      else unverified++
    }
  } else {
    covered = review.coverage.filter(a => a.statementIntervalTier === 'source-declared' || a.statementIntervalTier === 'reconciled').length
    mismatched = review.statementMismatchCount ?? review.coverage.filter(a => a.statementIntervalTier === 'mismatched').length
    unverified = Math.max(0, review.gapCount)
  }
  const parts = [`${covered} of ${total} ${total === 1 ? 'account' : 'accounts'} covered`]
  if (unverified > 0) parts.push(`${unverified} coverage unverified`)
  if (mismatched > 0) parts.push(`${mismatched} mismatched`)
  return { covered, total, unverified, mismatched, line: parts.join(' · ') }
}

export function statementSummaryLine(review: ReviewSummaryLike) {
  return statementSummary(review).line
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
