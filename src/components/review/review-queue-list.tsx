'use client'

import { useState, type ReactNode } from 'react'
import Link from 'next/link'
import type { ReviewDetail, ReviewItem, ReviewRow } from '@/lib/domain/review-schemas'
import { ReviewAssignmentControl } from './review-assignment-control'
import { dispositionLabels, moneyText } from './format'
import { button, card, primary } from './styles'

const PAGE_SIZE = 20

function PagedSlice<T>({ items, children }: { items: T[]; children: (slice: T[]) => ReactNode }) {
  const [limit, setLimit] = useState(PAGE_SIZE)
  return (
    <>
      {children(items.slice(0, limit))}
      {items.length > limit && (
        <button type="button" className={button} onClick={() => setLimit(n => n + PAGE_SIZE)}>
          Show more ({items.length - limit} remaining)
        </button>
      )}
    </>
  )
}

function itemTitle(item: ReviewItem) {
  const row = item.rows[0]
  if (item.itemType === 'CATEGORY_GROUP') return `Category group · ${row.description}`
  if (item.itemType === 'RENT_CREDIT_EXCEPTION') return `Rent credit · ${row.description}`
  if (item.itemType === 'OVERLAP_AMBIGUOUS') return `Possible repeat · ${row.description}`
  if (item.itemType === 'UNDECIDED_ASSIGNMENT') return `Undecided assignment · ${row.description}`
  return row.description
}

function itemActionLabel(item: ReviewItem) {
  if (item.itemType === 'RENT_CREDIT_EXCEPTION') return 'Compare rent'
  if (item.itemType === 'CATEGORY_GROUP' || item.itemType === 'OUTLIER_TX') return 'Choose category'
  if (item.itemType === 'UNDECIDED_ASSIGNMENT') return 'Choose assignment'
  return 'Review entry'
}

function ItemCard({ item, busy, onSelect, onDisposition }: {
  item: ReviewItem
  busy: boolean
  onSelect: (item: ReviewItem) => void
  onDisposition: (item: ReviewItem, disposition: 'OPEN' | 'DEFERRED' | 'DISMISSED') => void | Promise<void>
}) {
  const title = itemTitle(item)
  const units = item.candidate?.options.map(option => `${option.propertyName} · ${option.unitLabel}`) ?? []
  return (
    <article className="min-w-0 space-y-2 rounded-lg border p-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 space-y-1">
          <h4 className="font-medium">{title}</h4>
          <p className="text-muted-foreground">
            {item.rowCount} {item.rowCount === 1 ? 'entry' : 'entries'} · {moneyText(item.currency, item.totalAmount)} · {item.reason}
          </p>
          {item.candidate && (
            <p className="text-muted-foreground">
              {item.candidate.status === 'NEEDS_ASSIGNMENT'
                ? 'Assign this credit to a property first.'
                : timesText(units)}
            </p>
          )}
        </div>
        <span className="rounded-full border px-2 py-0.5 text-sm">{dispositionLabels[item.disposition] ?? item.disposition}</span>
      </div>
      {item.rowCount > 1 && (
        <p className="text-muted-foreground">
          Includes: {item.rows.slice(0, 3).map(row => `${row.date} ${moneyText(row.currency, row.amount)}`).join(' · ')}
          {item.rowCount > 3 ? ` · and ${item.rowCount - 3} more` : ''}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <button type="button" className={primary} disabled={busy} onClick={() => onSelect(item)}>{itemActionLabel(item)}</button>
        {item.disposition === 'OPEN' && (
          <>
            <button type="button" className={button} disabled={busy} onClick={() => onDisposition(item, 'DEFERRED')}
              aria-label={`Defer item: ${title}`}>Defer</button>
            <button type="button" className={button} disabled={busy} onClick={() => onDisposition(item, 'DISMISSED')}
              aria-label={`Dismiss item: ${title}`}>Dismiss</button>
          </>
        )}
        {item.disposition === 'DEFERRED' && (
          <>
            <button type="button" className={button} disabled={busy} onClick={() => onDisposition(item, 'OPEN')}
              aria-label={`Reopen item: ${title}`}>Reopen</button>
            <button type="button" className={button} disabled={busy} onClick={() => onDisposition(item, 'DISMISSED')}
              aria-label={`Dismiss item: ${title}`}>Dismiss</button>
          </>
        )}
        {item.disposition === 'DISMISSED' && (
          <button type="button" className={button} disabled={busy} onClick={() => onDisposition(item, 'OPEN')}
            aria-label={`Reopen item: ${title}`}>Reopen</button>
        )}
      </div>
    </article>
  )
}

function timesText(units: string[]) {
  if (!units.length) return 'Compare the recorded charges.'
  return `Possible: ${units.join(' · ')}`
}

function RowCard({ row, reviewId, businessType, onChanged, busy, showLegacyLink = false }: {
  row: ReviewRow
  reviewId: string
  businessType: ReviewDetail['businessType']
  onChanged: () => void | Promise<void>
  busy: boolean
  showLegacyLink?: boolean
}) {
  return (
    <li className="min-w-0 space-y-2 rounded-lg border p-3">
      <div className="min-w-0 space-y-1">
        <p className="font-medium">{row.description}</p>
        <p className="text-muted-foreground">
          {row.date} · {row.account} · {moneyText(row.currency, row.amount)} · {row.assignment}
        </p>
      </div>
      <p className="text-muted-foreground">
        Category: {row.split ? `Split (${row.personalLines > 0 ? `${row.personalLines} personal lines` : 'multiple lines'})` : row.category ?? (row.legacy ? 'Legacy label' : 'No category selected')}
      </p>
      {row.legacy && <p role="status" className="text-amber-800">Legacy label — no category selected.</p>}
      {row.split && row.personalLines > 0 && (
        <p className="text-muted-foreground">{row.personalLines} personal {row.personalLines === 1 ? 'line' : 'lines'} excluded from business results.</p>
      )}
      {row.linked && <p className="text-amber-800">Linked to a payment, deposit or bill.</p>}
      {row.locked && <p className="text-amber-800">Locked period — changes are blocked.</p>}
      <div className="flex flex-wrap gap-2">
        <ReviewAssignmentControl reviewId={reviewId} row={row} businessType={businessType}
          onChanged={onChanged} busy={busy} label="Change assignment" />
        {showLegacyLink && (
          <Link className={button} href="/transactions">Choose a category in Transactions</Link>
        )}
      </div>
    </li>
  )
}

export function ReviewQueueList({
  review, busy, onSelect, onDisposition, onChanged, selectedIds, onToggleSelect,
}: {
  review: ReviewDetail
  busy: boolean
  onSelect: (item: ReviewItem) => void
  onDisposition: (item: ReviewItem, disposition: 'OPEN' | 'DEFERRED' | 'DISMISSED') => void | Promise<void>
  onChanged: () => void | Promise<void>
  selectedIds?: Set<string>
  onToggleSelect?: (transactionId: string) => void
}) {
  const { queue } = review
  const undecided = queue.undecided ?? []
  const openItems = [...queue.exceptions, ...queue.groups]
  const handledCount = queue.personal.length + queue.alreadyCategorized.length + undecided.length
  return (
    <section aria-labelledby="queue-heading" className={card}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="queue-heading" className="text-lg font-semibold">1. Check assignments and categories</h2>
        <span className="text-muted-foreground">{queue.total} bank records accounted for</span>
      </div>
      {queue.warning && <p role="alert" className="rounded border border-amber-500 p-2 text-amber-900">{queue.warning}</p>}

      {openItems.length === 0 ? (
        <p className="text-muted-foreground">No open groups or exceptions in this period.</p>
      ) : (
        <div className="space-y-3">
          <h3 className="font-medium">Needs a decision ({openItems.length})</h3>
          <PagedSlice items={openItems}>
            {slice => slice.map(item => (
              <ItemCard key={`${item.itemType}:${item.itemKey}`} item={item} busy={busy} onSelect={onSelect} onDisposition={onDisposition} />
            ))}
          </PagedSlice>
        </div>
      )}

      {undecided.length > 0 && (
        <div className="space-y-3">
          <h3 className="font-medium">Undecided assignment ({undecided.length})</h3>
          <p className="text-muted-foreground">
            These business entries have no destination yet (Unassigned or Unattributed). They stay in bank history but are excluded
            from business measures until you choose an assignment or defer/dismiss them.
          </p>
          {selectedIds && onToggleSelect && (
            <p className="text-muted-foreground">
              Select entries with a checkbox to assign several to one destination at once. The preview shows exactly what changes.
            </p>
          )}
          <PagedSlice items={undecided}>
            {slice => slice.map(item => {
              const row = item.rows[0]
              const card = <ItemCard item={item} busy={busy} onSelect={onSelect} onDisposition={onDisposition} />
              if (!selectedIds || !onToggleSelect || !row) {
                return <div key={`${item.itemType}:${item.itemKey}`}>{card}</div>
              }
              return (
                <div key={`${item.itemType}:${item.itemKey}`} className="flex min-w-0 items-start gap-2">
                  <input type="checkbox" className="mt-4 size-5 shrink-0" checked={selectedIds.has(row.id)}
                    onChange={() => onToggleSelect(row.id)} disabled={busy}
                    aria-label={`Select ${row.description} on ${row.date} for batch assignment`} />
                  <div className="min-w-0 flex-1">{card}</div>
                </div>
              )
            })}
          </PagedSlice>
        </div>
      )}

      {queue.personal.length > 0 && (
        <div className="space-y-2">
          <h3 className="font-medium">Personal · excluded from business results ({queue.personal.length})</h3>
          <p className="text-muted-foreground">Purchases and refunds stay in bank history and cash totals, but not in business measures or matching.</p>
          <ul className="space-y-2">
            <PagedSlice items={queue.personal}>
              {slice => slice.map(row => (
                <RowCard key={row.id} row={row} reviewId={review.id} businessType={review.businessType}
                  onChanged={onChanged} busy={busy} />
              ))}
            </PagedSlice>
          </ul>
        </div>
      )}

      {queue.alreadyCategorized.length > 0 && (
        <div className="space-y-2">
          <h3 className="font-medium">Already categorized ({queue.alreadyCategorized.length})</h3>
          <ul className="space-y-2">
            <PagedSlice items={queue.alreadyCategorized}>
              {slice => slice.map(row => (
                <RowCard key={row.id} row={row} reviewId={review.id} businessType={review.businessType}
                  onChanged={onChanged} busy={busy} showLegacyLink={row.legacy && !row.split} />
              ))}
            </PagedSlice>
          </ul>
        </div>
      )}

      {handledCount === 0 && openItems.length > 0 && (
        <p className="text-muted-foreground">No personal, undecided or already categorized entries yet.</p>
      )}
    </section>
  )
}
