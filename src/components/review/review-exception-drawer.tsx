'use client'

import { useState } from 'react'
import Link from 'next/link'
import type { ReceiptData, ReviewItem } from '@/lib/domain/review-schemas'
import type { BusinessType } from '@/lib/business-type'
import type { ReviewActions } from './hooks/use-financial-review'
import { ReviewAssignmentControl } from './review-assignment-control'
import { ReviewSheet } from './review-sheet'
import { assignmentLine, dispositionLabels, moneyText } from './format'
import { button, primary } from './styles'

export function ReviewExceptionDrawer({
  reviewId, item, businessType, actions, error, onChanged, onClose, onNext, onViewReceipt,
}: {
  reviewId: string
  item: ReviewItem
  businessType: BusinessType
  actions: ReviewActions
  error: string
  onChanged: () => void | Promise<void>
  onClose: () => void
  onNext?: () => void
  onViewReceipt?: () => void
}) {
  const [justAssigned, setJustAssigned] = useState(false)
  async function setDisposition(disposition: 'OPEN' | 'DEFERRED' | 'DISMISSED') {
    if (actions.busy) return
    const saved = await actions.patch({ itemKey: item.itemKey, itemType: item.itemType, disposition, version: item.version }, '/items')
    // Reopening stays on the item; only defer/dismiss advance.
    if (saved && disposition !== 'OPEN' && onNext) onNext()
  }
  async function handleAssignmentChanged(receipt?: ReceiptData) {
    await onChanged()
    // A correction (reversal receipt) is not a fresh assignment decision:
    // stay on the item instead of offering Next.
    if ((onNext || onViewReceipt) && receipt && !receipt.reversesReceiptId) setJustAssigned(true)
  }
  const title = item.itemType === 'UNDECIDED_ASSIGNMENT' ? 'Choose an assignment' : 'Review bank entry'

  if (justAssigned) {
    return (
      <ReviewSheet title={title} description={item.reason} onClose={onClose}>
        <div role="status" className="space-y-2 rounded-lg border bg-muted/30 p-3">
          <p className="font-medium">Assignment saved</p>
          <p>The assignment was saved and a receipt was recorded. You can correct it from the receipts list.</p>
        </div>
        <div className="flex flex-wrap justify-end gap-2">
          {onViewReceipt && <button type="button" className={button} onClick={onViewReceipt}>View receipt</button>}
          {onNext && <button type="button" className={primary} onClick={onNext}>Next</button>}
        </div>
      </ReviewSheet>
    )
  }

  return (
    <ReviewSheet title={title} description={item.reason} onClose={onClose}
      footer={<>
        <button type="button" className={button} disabled={actions.busy} onClick={onClose}>Back</button>
        <button type="button" className={button} disabled={actions.busy} onClick={() => setDisposition(item.disposition === 'DEFERRED' ? 'OPEN' : 'DEFERRED')}>
          {item.disposition === 'DEFERRED' ? 'Reopen item' : 'Skip for now'}
        </button>
        {item.disposition !== 'DISMISSED' && <button type="button" className={button} disabled={actions.busy} onClick={() => setDisposition('DISMISSED')}>Dismiss</button>}
      </>}>
      <p role="status" className="rounded border p-2">Status: {dispositionLabels[item.disposition] ?? item.disposition}</p>
      <ul className="space-y-2">
        {item.rows.map(row => (
          <li key={row.id} className="min-w-0 space-y-2 rounded-lg border p-3">
            <p className="font-medium">{row.description}</p>
            <p>{row.date} · {row.account} · {moneyText(row.currency, row.amount)} · {assignmentLine(row.assignment)}</p>
            <p className="text-muted-foreground">Category: {row.split ? 'Split' : row.category ?? 'No category selected'}</p>
            {row.legacy && <p className="text-amber-800">Legacy label — no category selected.</p>}
            {row.linked && <p className="text-amber-800">Linked to a payment, deposit or bill.</p>}
            {row.locked && <p className="text-amber-800">Locked period — changes are blocked.</p>}
            <div className="flex flex-wrap gap-2">
              <ReviewAssignmentControl reviewId={reviewId} row={row} businessType={businessType}
                onChanged={handleAssignmentChanged} busy={actions.busy} label="Change assignment" />
              <Link className={button} href="/transactions">Open in Transactions</Link>
            </div>
          </li>
        ))}
      </ul>
      {error && <p role="alert" className="text-destructive">{error} Nothing was applied. Make the change again once the problem is fixed.</p>}
    </ReviewSheet>
  )
}
