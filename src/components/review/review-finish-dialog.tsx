'use client'

import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import type { ReviewDetail } from '@/lib/domain/review-schemas'
import { finishOpenReasons, hasChangesSinceReview, lastReviewedLabel, statementSummary, transactionSummaryLine } from './format'
import { button, primary } from './styles'

export function FinishReviewDialog({ review, busy, error, onCancel, onConfirm }: {
  review: ReviewDetail
  busy: boolean
  error: string
  onCancel: () => void
  onConfirm: () => void | Promise<void>
}) {
  const withOpen = !review.canComplete
  const alreadyFinished = review.status !== 'IN_PROGRESS'
  const mismatches = statementSummary(review).mismatched
  const undecidedOpen = (review.queue.undecided ?? []).filter(item => item.disposition === 'OPEN').length
  const reasons = finishOpenReasons(review, undecidedOpen)
  const reviewedLabel = lastReviewedLabel(review)
  return (
    <Dialog open onOpenChange={open => { if (!open && !busy) onCancel() }}>
      <DialogContent className="max-h-[90dvh] w-[calc(100%-2rem)] space-y-4 overflow-auto text-sm [overflow-wrap:anywhere]">
        <DialogTitle>{alreadyFinished ? 'Review already finished' : 'Finish review?'}</DialogTitle>
        <DialogDescription>{review.periodLabel} · {review.periodStart} – {review.periodEnd}</DialogDescription>
        {hasChangesSinceReview(review) && <p role="status">Changes since review</p>}
        {reviewedLabel && <p>{reviewedLabel}</p>}
        <p>Transactions: {transactionSummaryLine(review)}</p>
        <p>Statements: {statementSummary(review).line}</p>
        <p>Recorded changes: {review.receipts.filter(r => !r.reversesReceiptId && !r.reversedByReceipt).length}</p>
        {withOpen && reasons.length > 0 && (
          <div>
            <p>Finish with open items because:</p>
            <ul className="list-disc ps-5">
              {reasons.map(reason => <li key={reason}>{reason}</li>)}
            </ul>
          </div>
        )}
        {mismatches > 0 && !alreadyFinished && (
          <p role="alert" className="text-amber-900">
            Tax Close reports {mismatches === 1 ? 'a statement mismatch' : `${mismatches} statement mismatches`}. Finishing now will save this review as finished with open items until the mismatch is resolved in Tax Close.
          </p>
        )}
        {undecidedOpen > 0 && (
          <p role="status">Undecided {undecidedOpen === 1 ? 'assignment' : 'assignments'} still open: {undecidedOpen}. Assign {undecidedOpen === 1 ? 'it' : 'them'} or defer/dismiss {undecidedOpen === 1 ? 'it' : 'them'} to finish without open items.</p>
        )}
        {alreadyFinished ? (
          <p>This review is already finished. Reopen it from Review to make more changes.</p>
        ) : review.queue.truncated ? (
          <p role="alert" className="text-amber-900">Only the first 10,000 bank records were checked. Narrow the dates or accounts before finishing.</p>
        ) : withOpen ? (
          <p>This review will be saved as finished with open items. You can reopen it later from Review.</p>
        ) : (
          <p>All imported entries handled and statements covered. Finishing saves the current checked state.</p>
        )}
        {error && <p role="alert" className="text-destructive">{error}</p>}
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className={button} disabled={busy} onClick={onCancel}>{alreadyFinished ? 'Close' : 'Cancel'}</button>
          {!alreadyFinished && (
            <button type="button" className={primary} disabled={busy || review.queue.truncated} onClick={onConfirm}>
              {busy ? 'Saving…' : withOpen ? 'Finish with open items' : 'Finish review'}
            </button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
