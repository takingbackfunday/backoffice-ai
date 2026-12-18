'use client'

import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import type { ReviewDetail } from '@/lib/domain/review-schemas'
import { button, primary } from './styles'

export function FinishReviewDialog({ review, busy, error, onCancel, onConfirm }: {
  review: ReviewDetail
  busy: boolean
  error: string
  onCancel: () => void
  onConfirm: () => void | Promise<void>
}) {
  const withOpen = !review.canComplete
  const mismatches = review.statementMismatchCount
    ?? review.coverage.filter(a => a.statementIntervalTier === 'mismatched').length
  const undecidedOpen = (review.queue.undecided ?? []).filter(item => item.disposition === 'OPEN').length
  return (
    <Dialog open onOpenChange={open => { if (!open && !busy) onCancel() }}>
      <DialogContent className="max-h-[90dvh] w-[calc(100%-2rem)] space-y-4 overflow-auto text-sm [overflow-wrap:anywhere]">
        <DialogTitle>Finish review?</DialogTitle>
        <DialogDescription>{review.periodLabel} · {review.periodStart} – {review.periodEnd}</DialogDescription>
        <p>
          Still open: {review.openItems} · Deferred: {review.deferred} · Date gaps: {review.gapCount} · Recorded changes: {review.receipts.filter(r => !r.reversesReceiptId && !r.reversedByReceipt).length}
          {mismatches > 0 && <> · Statement mismatches: {mismatches}</>}
        </p>
        {mismatches > 0 && (
          <p role="alert" className="text-amber-900">
            Tax Close reports {mismatches === 1 ? 'a statement mismatch' : `${mismatches} statement mismatches`}. Finishing now will save this review as finished with open items until the mismatch is resolved in Tax Close.
          </p>
        )}
        {undecidedOpen > 0 && (
          <p role="status">Undecided assignments still open: {undecidedOpen}. Assign them or defer/dismiss them to finish without open items.</p>
        )}
        {review.queue.truncated ? (
          <p role="alert" className="text-amber-900">Only the first 10,000 bank records were checked. Narrow the dates or accounts before finishing.</p>
        ) : withOpen ? (
          <p>This review will be saved as finished with open items. You can reopen it later from Review.</p>
        ) : (
          <p>All groups and date gaps are handled. Finishing saves the current checked state.</p>
        )}
        {error && <p role="alert" className="text-destructive">{error}</p>}
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className={button} disabled={busy} onClick={onCancel}>Cancel</button>
          <button type="button" className={primary} disabled={busy || review.queue.truncated} onClick={onConfirm}>
            {busy ? 'Saving…' : withOpen ? 'Finish with open items' : 'Finish review'}
          </button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
