'use client'

import Link from 'next/link'
import type { ReviewItem } from '@/lib/domain/review-schemas'
import type { BusinessType } from '@/lib/business-type'
import type { ReviewActions } from './hooks/use-financial-review'
import { ReviewAssignmentControl } from './review-assignment-control'
import { ReviewSheet } from './review-sheet'
import { dispositionLabels, moneyText } from './format'
import { button } from './styles'

export function ReviewExceptionDrawer({
  reviewId, item, businessType, actions, error, onChanged, onClose,
}: {
  reviewId: string
  item: ReviewItem
  businessType: BusinessType
  actions: ReviewActions
  error: string
  onChanged: () => void | Promise<void>
  onClose: () => void
}) {
  async function setDisposition(disposition: 'OPEN' | 'DEFERRED' | 'DISMISSED') {
    if (actions.busy) return
    await actions.patch({ itemKey: item.itemKey, itemType: item.itemType, disposition, version: item.version }, '/items')
  }
  return (
    <ReviewSheet title={item.itemType === 'UNDECIDED_ASSIGNMENT' ? 'Choose an assignment' : 'Review bank entry'} description={item.reason} onClose={onClose}
      footer={<>
        <button type="button" className={button} disabled={actions.busy} onClick={onClose}>Not now</button>
        <button type="button" className={button} disabled={actions.busy} onClick={() => setDisposition(item.disposition === 'DEFERRED' ? 'OPEN' : 'DEFERRED')}>
          {item.disposition === 'DEFERRED' ? 'Reopen item' : 'Defer for later'}
        </button>
        {item.disposition !== 'DISMISSED' && <button type="button" className={button} disabled={actions.busy} onClick={() => setDisposition('DISMISSED')}>Dismiss</button>}
      </>}>
      <p role="status" className="rounded border p-2">Status: {dispositionLabels[item.disposition] ?? item.disposition}</p>
      <ul className="space-y-2">
        {item.rows.map(row => (
          <li key={row.id} className="min-w-0 space-y-2 rounded-lg border p-3">
            <p className="font-medium">{row.description}</p>
            <p>{row.date} · {row.account} · {moneyText(row.currency, row.amount)} · Assigned to {row.assignment}</p>
            <p className="text-muted-foreground">Category: {row.split ? 'Split' : row.category ?? 'No category selected'}</p>
            {row.legacy && <p className="text-amber-800">Legacy label — no category selected.</p>}
            {row.linked && <p className="text-amber-800">Linked to a payment, deposit or bill.</p>}
            {row.locked && <p className="text-amber-800">Locked period — changes are blocked.</p>}
            <div className="flex flex-wrap gap-2">
              <ReviewAssignmentControl reviewId={reviewId} row={row} businessType={businessType}
                onChanged={onChanged} busy={actions.busy} label="Change assignment" />
              <Link className={button} href="/transactions">Open in Transactions</Link>
            </div>
          </li>
        ))}
      </ul>
      {error && <p role="alert" className="text-destructive">{error}</p>}
    </ReviewSheet>
  )
}
