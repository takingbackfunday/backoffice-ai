'use client'

import Link from 'next/link'
import { useState } from 'react'
import type { ReceiptData, ReviewDetail, ReviewItem } from '@/lib/domain/review-schemas'
import type { ReviewActions } from './hooks/use-financial-review'
import { ReviewCorrectionDialog } from './review-correction-dialog'
import { actionLabels, receiptNeedsCorrection, receiptStamp } from './format'
import { button, card } from './styles'

export function ReviewSummaryPanel({
  review, actions, error, onSelectNext, onEditScope, onFinish,
}: {
  review: ReviewDetail
  actions: ReviewActions
  error: string
  onSelectNext: (item: ReviewItem) => void
  onEditScope: () => void
  onFinish: () => void
}) {
  const [correcting, setCorrecting] = useState<ReceiptData | null>(null)
  const changes = review.receipts.filter(receipt => receiptNeedsCorrection(receipt)).length
  const mismatches = review.statementMismatchCount
    ?? review.coverage.filter(a => a.statementIntervalTier === 'mismatched').length
  const firstOpen = [...review.queue.exceptions, ...review.queue.groups, ...(review.queue.undecided ?? [])]
    .find(item => item.disposition === 'OPEN')

  let nextInput: React.ReactNode
  if (review.queue.truncated) {
    nextInput = <button type="button" className={button} onClick={onEditScope}>Narrow dates or accounts</button>
  } else if (mismatches > 0) {
    nextInput = <Link className={button} href="/tax-close">Resolve statement mismatch in Tax Close</Link>
  } else if (review.gapCount > 0) {
    nextInput = <Link className={button} href={`/upload?reviewId=${encodeURIComponent(review.id)}`}>Add missing files</Link>
  } else if (firstOpen) {
    nextInput = <button type="button" className={button} onClick={() => onSelectNext(firstOpen)}>Review next: {firstOpen.reason}</button>
  } else if (review.status === 'IN_PROGRESS') {
    nextInput = <button type="button" className={button} onClick={onFinish}>Finish review</button>
  } else {
    nextInput = <p>Review finished. Reopen it to make more changes.</p>
  }

  return (
    <>
      <section aria-labelledby="summary-heading" className={card}>
        <h2 id="summary-heading" className="text-lg font-semibold">Summary</h2>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          <div className="rounded-lg border p-2"><p className="text-muted-foreground">Changes recorded</p><p className="text-base font-semibold">{changes}</p></div>
          <div className="rounded-lg border p-2"><p className="text-muted-foreground">Still open</p><p className="text-base font-semibold">{review.openItems}</p></div>
          <div className="rounded-lg border p-2"><p className="text-muted-foreground">Deferred</p><p className="text-base font-semibold">{review.deferred}</p></div>
          <div className="rounded-lg border p-2"><p className="text-muted-foreground">Date gaps</p><p className="text-base font-semibold">{review.gapCount}</p></div>
        </div>
        <div className="space-y-1">
          <h3 className="font-medium">Next input</h3>
          {nextInput}
          {review.status !== 'IN_PROGRESS' && (review.gapCount > 0 || mismatches > 0 || review.openItems > 0) && (
            <p role="status" className="text-amber-800">
              This review has open items{review.gapCount > 0 ? ' or date gaps' : ''}{mismatches > 0 ? `, with ${mismatches} statement mismatch${mismatches === 1 ? '' : 'es'} to resolve in Tax Close` : ''}. You can resume it at any time.
            </p>
          )}
        </div>
        {error && <p role="alert" className="text-destructive">{error}</p>}
      </section>

      <section id="receipts" aria-labelledby="receipts-heading" className={card}>
        <h2 id="receipts-heading" className="text-lg font-semibold">Receipts</h2>
        {review.receipts.length === 0 ? <p className="text-muted-foreground">No changes recorded yet. Decisions and corrections will appear here.</p> : (
          <div className="space-y-2">
            {review.receipts.map(receipt => (
              <article key={receipt.id} className="min-w-0 space-y-1 rounded-lg border p-3">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <h3 className="font-medium">{actionLabels[receipt.actionType] ?? receipt.actionType}</h3>
                  <span className="text-muted-foreground">{receiptStamp(receipt.createdAt)}</span>
                </div>
                <p>{receipt.summary}</p>
                {receipt.reversesReceiptId && <p className="text-muted-foreground">Correction receipt.</p>}
                {receipt.reversedByReceipt && <p className="text-muted-foreground">Corrected by a later receipt.</p>}
                {receiptNeedsCorrection(receipt) && (
                  <button type="button" className={button} disabled={actions.busy} onClick={() => setCorrecting(receipt)}>Correct this</button>
                )}
              </article>
            ))}
          </div>
        )}
      </section>

      {correcting && (
        <ReviewCorrectionDialog key={correcting.id} receipt={correcting} actions={actions} error={error} onClose={() => setCorrecting(null)} />
      )}
    </>
  )
}
