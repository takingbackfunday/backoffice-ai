'use client'

import Link from 'next/link'
import { useState } from 'react'
import type { ReceiptData, ReviewDetail, ReviewItem } from '@/lib/domain/review-schemas'
import type { ReviewActions } from './hooks/use-financial-review'
import { ReviewCorrectionDialog } from './review-correction-dialog'
import { actionLabels, hasChangesSinceReview, lastReviewedLabel, receiptNeedsCorrection, receiptStamp, statementSummary, transactionSummaryLine, transactionsLeft } from './format'
import { orderedQueueItems, queueItemDescription } from './queue-order'
import { button, card } from './styles'

export function ReviewSummaryPanel({
  review, actions, error, onSelectNext, onEditScope, onFinish, receiptsOpen, onReceiptsOpenChange,
}: {
  review: ReviewDetail
  actions: ReviewActions
  error: string
  onSelectNext: (item: ReviewItem, opener?: HTMLElement) => void
  onEditScope: () => void
  onFinish: () => void
  receiptsOpen?: boolean
  onReceiptsOpenChange?: (open: boolean) => void
}) {
  const [correcting, setCorrecting] = useState<ReceiptData | null>(null)
  const [internalReceiptsOpen, setInternalReceiptsOpen] = useState(false)
  const receiptsIsOpen = receiptsOpen ?? internalReceiptsOpen
  function setReceiptsOpen(open: boolean) {
    setInternalReceiptsOpen(open)
    onReceiptsOpenChange?.(open)
  }
  const changes = review.receipts.filter(receipt => receiptNeedsCorrection(receipt)).length
  const statements = statementSummary(review)
  const mismatches = statements.mismatched
  const unverified = statements.unverified
  const left = transactionsLeft(review)
  const changedSinceReview = hasChangesSinceReview(review)
  const reviewedLabel = lastReviewedLabel(review)
  const firstOpen = orderedQueueItems([...review.queue.exceptions, ...review.queue.groups, ...(review.queue.undecided ?? [])])
    .find(item => item.disposition === 'OPEN')

  let nextInput: React.ReactNode
  if (review.queue.truncated) {
    nextInput = (
      <p>
        Partial check: only the first 10,000 records were checked. Narrow the scope to check the rest.{' '}
        <button type="button" className={button} onClick={onEditScope}>Narrow dates or accounts</button>
      </p>
    )
  } else if (mismatches > 0) {
    nextInput = <Link className={button} href="/tax-close">Resolve statement mismatch in Tax Close</Link>
  } else if (unverified > 0) {
    nextInput = <Link className={button} href={`/upload?reviewId=${encodeURIComponent(review.id)}`}>Add missing files</Link>
  } else if (firstOpen) {
    nextInput = (
      <p>
        Next: {queueItemDescription(firstOpen)}. Use <strong>Review next</strong> at the top to open it.{' '}
        <button type="button" className="underline" onClick={event => onSelectNext(firstOpen, event.currentTarget)}>Open it now</button>
      </p>
    )
  } else if (review.status === 'IN_PROGRESS') {
    nextInput = <button type="button" className={button} onClick={onFinish}>{review.canComplete ? 'Finish review' : 'Finish with open items'}</button>
  } else if (changedSinceReview) {
    nextInput = <p>Changes since review. Reopen it to check the latest work.</p>
  } else {
    nextInput = <p>Review finished. Reopen it to make more changes.</p>
  }

  return (
    <>
      <section aria-labelledby="summary-heading" className={card}>
        <h2 id="summary-heading" className="text-lg font-semibold">Summary</h2>
        {changedSinceReview && <p role="status">Changes since review</p>}
        {reviewedLabel && <p>{reviewedLabel}</p>}
        <p>Transactions: {transactionSummaryLine(review)}</p>
        <p>Statements: {statements.line}</p>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          <div className="rounded-lg border p-2"><p className="text-muted-foreground">Changes recorded</p><p className="text-base font-semibold">{changes}</p></div>
          <div className="rounded-lg border p-2"><p className="text-muted-foreground">{review.queue.truncated ? 'Open in first 10,000' : 'Still open'}</p><p className="text-base font-semibold">{left}</p></div>
          <div className="rounded-lg border p-2"><p className="text-muted-foreground">Deferred</p><p className="text-base font-semibold">{review.deferred}</p></div>
          <div className="rounded-lg border p-2"><p className="text-muted-foreground">Coverage unverified</p><p className="text-base font-semibold">{unverified}</p></div>
        </div>
        <div className="space-y-1">
          <h3 className="font-medium">Next input</h3>
          {nextInput}
          {review.status !== 'IN_PROGRESS' && (unverified > 0 || mismatches > 0 || review.openItems > 0) && (
            <p role="status" className="text-amber-800">
              This review has open items{unverified > 0 ? ' or coverage unverified' : ''}{mismatches > 0 ? `, with ${mismatches} statement mismatch${mismatches === 1 ? '' : 'es'} to resolve in Tax Close` : ''}. You can resume it at any time.
            </p>
          )}
        </div>
        {error && <p role="alert" className="text-destructive">{error}</p>}
      </section>

      <details
        id="receipts"
        aria-labelledby="receipts-heading"
        className={card}
        open={receiptsIsOpen}
        onToggle={event => setReceiptsOpen(event.currentTarget.open)}
      >
        <summary className="min-h-11 cursor-pointer">
          <h2 id="receipts-heading" tabIndex={-1} className="inline text-lg font-semibold outline-none">Receipts</h2>
          <span className="text-muted-foreground"> ({review.receipts.length})</span>
        </summary>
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
      </details>

      {correcting && (
        <ReviewCorrectionDialog key={correcting.id} receipt={correcting} actions={actions} error={error} onClose={() => setCorrecting(null)} />
      )}
    </>
  )
}
