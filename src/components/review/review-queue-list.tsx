'use client'

import { useState, type ReactNode } from 'react'
import Link from 'next/link'
import type { ReviewDetail, ReviewItem, ReviewRow } from '@/lib/domain/review-schemas'
import { ReviewAssignmentControl } from './review-assignment-control'
import { dispositionLabels, moneyText } from './format'
import { BATCH_LIMIT } from './batches'
import { orderedQueueItems, queueItemDescription } from './queue-order'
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
  return queueItemDescription(item)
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
  onSelect: (item: ReviewItem, opener?: HTMLElement) => void
  onDisposition: (item: ReviewItem, disposition: 'OPEN' | 'DEFERRED' | 'DISMISSED') => void | Promise<void>
}) {
  const title = itemTitle(item)
  const groupedAssignment = item.itemType === 'UNDECIDED_ASSIGNMENT' && item.rowCount > 1
  const units = item.candidate?.options.map(option => `${option.propertyName} · ${option.unitLabel}`) ?? []
  return (
    <article className="min-w-0 space-y-1.5 rounded-lg border p-2.5 sm:p-3">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1 space-y-0.5">
          <h4 className="font-medium break-words">{title}</h4>
          <p className="text-sm break-words text-muted-foreground">
            {groupedAssignment ? (
              <>
                <span className="hidden sm:inline">{item.rowCount} entries{' · '}</span>
                {moneyText(item.currency, item.totalAmount)}
                <span className="hidden sm:inline">{' · '}{item.reason}</span>
              </>
            ) : (
              <>
                {item.rowCount} {item.rowCount === 1 ? 'entry' : 'entries'} · {moneyText(item.currency, item.totalAmount)} · {item.reason}
              </>
            )}
          </p>
          {item.candidate && (
            <p className="text-sm break-words text-muted-foreground">
              {item.candidate.status === 'NEEDS_ASSIGNMENT'
                ? 'Assign this credit to a property first.'
                : timesText(units)}
            </p>
          )}
        </div>
        <span className="shrink-0 rounded-full border px-2 py-0.5 text-sm whitespace-nowrap">{dispositionLabels[item.disposition] ?? item.disposition}</span>
      </div>
      {item.rowCount > 1 && (
        <p className="hidden text-sm break-words text-muted-foreground sm:block">
          Includes: {item.rows.slice(0, 3).map(row => `${row.date} ${moneyText(row.currency, row.amount)}`).join(' · ')}
          {item.rowCount > 3 ? ` · and ${item.rowCount - 3} more` : ''}
        </p>
      )}
      <div className="flex flex-wrap gap-1 sm:gap-1.5">
        <button type="button" className={`${primary} max-sm:px-1.5`} disabled={busy} onClick={event => onSelect(item, event.currentTarget)}>{itemActionLabel(item)}</button>
        {item.disposition === 'OPEN' && (
          <>
            <button type="button" className={`${button} max-sm:px-1.5`} disabled={busy} onClick={() => onDisposition(item, 'DEFERRED')}
              aria-label={`Defer item: ${title}`}>Defer</button>
            <button type="button" className={`${button} max-sm:px-1.5`} disabled={busy} onClick={() => onDisposition(item, 'DISMISSED')}
              aria-label={`Dismiss item: ${title}`}>Dismiss</button>
          </>
        )}
        {item.disposition === 'DEFERRED' && (
          <>
            <button type="button" className={`${button} max-sm:px-1.5`} disabled={busy} onClick={() => onDisposition(item, 'OPEN')}
              aria-label={`Reopen item: ${title}`}>Reopen</button>
            <button type="button" className={`${button} max-sm:px-1.5`} disabled={busy} onClick={() => onDisposition(item, 'DISMISSED')}
              aria-label={`Dismiss item: ${title}`}>Dismiss</button>
          </>
        )}
        {item.disposition === 'DISMISSED' && (
          <button type="button" className={`${button} max-sm:px-1.5`} disabled={busy} onClick={() => onDisposition(item, 'OPEN')}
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
    <li className="min-w-0 space-y-1.5 rounded-lg border p-2.5 sm:p-3">
      <div className="min-w-0 space-y-0.5">
        <p className="font-medium break-words">{row.description}</p>
        <p className="text-sm break-words text-muted-foreground">
          {row.date} · {row.account} · {moneyText(row.currency, row.amount)} · {row.assignment}
        </p>
      </div>
      <p className="text-sm break-words text-muted-foreground">
        Category: {row.split ? `Split (${row.personalLines > 0 ? `${row.personalLines} personal lines` : 'multiple lines'})` : row.category ?? (row.legacy ? 'Legacy label' : 'No category selected')}
      </p>
      {row.legacy && <p role="status" className="text-sm break-words text-amber-800">Legacy label — no category selected.</p>}
      {row.split && row.personalLines > 0 && (
        <p className="text-sm break-words text-muted-foreground">{row.personalLines} personal {row.personalLines === 1 ? 'line' : 'lines'} excluded from business results.</p>
      )}
      {row.linked && <p className="text-sm break-words text-amber-800">Linked to a payment, deposit or bill.</p>}
      {row.locked && <p className="text-sm break-words text-amber-800">Locked period — changes are blocked.</p>}
      <div className="flex flex-wrap gap-1.5">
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
  review, busy, onSelect, onDisposition, onChanged, selectedIds, onToggleSelect, onToggleSelectMany, onNarrowScope,
}: {
  review: ReviewDetail
  busy: boolean
  onSelect: (item: ReviewItem, opener?: HTMLElement) => void
  onDisposition: (item: ReviewItem, disposition: 'OPEN' | 'DEFERRED' | 'DISMISSED') => void | Promise<void>
  onChanged: () => void | Promise<void>
  selectedIds?: Set<string>
  onToggleSelect?: (transactionId: string) => void
  /** Select/deselect every row of a grouped item at once; false = limit refused. */
  onToggleSelectMany?: (transactionIds: string[], select: boolean) => boolean
  /** Opens the scope editor; shown as the narrow-scope CTA on a truncated, empty queue. */
  onNarrowScope?: () => void
}) {
  const { queue } = review
  const ordered = orderedQueueItems([...queue.exceptions, ...queue.groups, ...(queue.undecided ?? [])])
  const activeItems = ordered.filter(item => item.disposition !== 'DISMISSED')
  const dismissedItems = ordered.filter(item => item.disposition === 'DISMISSED')
  const openCount = ordered.filter(item => item.disposition === 'OPEN').length
  const hasUndecided = ordered.some(item => item.itemType === 'UNDECIDED_ASSIGNMENT' && item.disposition !== 'DISMISSED')
  const handledCount = queue.personal.length + queue.alreadyCategorized.length
  return (
    <section aria-labelledby="queue-heading" className={`${card} max-sm:space-y-2 max-sm:p-3`}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="queue-heading" tabIndex={-1} className="text-lg font-semibold outline-none">Review queue</h2>
        <span className="text-muted-foreground">{queue.total} {queue.total === 1 ? 'bank record' : 'bank records'} {queue.truncated ? 'checked — partial (first 10,000 only)' : 'accounted for'}</span>
      </div>
      {queue.warning && <p role="alert" className="rounded border border-amber-500 p-2 text-amber-900">{queue.warning}</p>}

      {activeItems.length === 0 ? (
        queue.truncated ? (
          <p role="status" className="flex flex-wrap items-center gap-2 text-muted-foreground">
            <span>No open groups or exceptions in the first 10,000 records checked — the rest is unchecked.</span>
            {onNarrowScope && <button type="button" className={button} disabled={busy} onClick={onNarrowScope}>Narrow dates or accounts</button>}
          </p>
        ) : (
          <p className="text-muted-foreground">No open groups or exceptions in this period.</p>
        )
      ) : (
        <div className="space-y-2 sm:space-y-3">
          <h3 className="font-medium">Needs a decision ({openCount})</h3>
          {hasUndecided && (
            <p className="text-muted-foreground">
              Entries that need a project assignment have no destination yet (Unassigned or Unattributed). They stay in bank
              history but are excluded from business measures until you choose an assignment or defer/dismiss them.
              {selectedIds && onToggleSelect && ' Select entries with a checkbox to assign several to one destination at once. The preview shows exactly what changes.'}
            </p>
          )}
          <PagedSlice items={activeItems}>
            {slice => slice.map(item => {
              const row = item.rows[0]
              const card = <ItemCard item={item} busy={busy} onSelect={onSelect} onDisposition={onDisposition} />
              if (item.itemType !== 'UNDECIDED_ASSIGNMENT' || !selectedIds || !onToggleSelect || !row) {
                return <div key={`${item.itemType}:${item.itemKey}`}>{card}</div>
              }
              if (item.rowCount > 1 && onToggleSelectMany) {
                if (item.rowCount > BATCH_LIMIT) {
                  return (
                    <div key={`${item.itemType}:${item.itemKey}`} className="space-y-1.5">
                      {card}
                      <p className="text-sm text-muted-foreground">
                        Use “Choose assignment” to assign this group in batches of {BATCH_LIMIT}.
                      </p>
                    </div>
                  )
                }
                const rowIds = item.rows.map(entry => entry.id)
                const selectedCount = rowIds.filter(id => selectedIds.has(id)).length
                const allSelected = selectedCount === rowIds.length && rowIds.length > 0
                const partiallySelected = selectedCount > 0 && !allSelected
                return (
                  <div key={`${item.itemType}:${item.itemKey}`} className="flex min-w-0 items-start gap-2">
                    <input type="checkbox" className="mt-4 size-5 shrink-0" checked={allSelected}
                      ref={element => { if (element) element.indeterminate = partiallySelected }}
                      onChange={() => onToggleSelectMany(rowIds, !allSelected)} disabled={busy}
                      aria-label={`Select all ${item.rowCount} ${row.description} entries for batch assignment`} />
                    <div className="min-w-0 flex-1">{card}</div>
                  </div>
                )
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

      {dismissedItems.length > 0 && (
        <details className="space-y-2">
          <summary className="min-h-11 cursor-pointer font-medium">
            Dismissed ({dismissedItems.length})
          </summary>
          <p className="text-muted-foreground">Dismissed items do not count as decisions left. Reopen any item to handle it.</p>
          <div className="space-y-2 sm:space-y-3">
            {dismissedItems.map(item => (
              <ItemCard key={`${item.itemType}:${item.itemKey}`} item={item} busy={busy} onSelect={onSelect} onDisposition={onDisposition} />
            ))}
          </div>
        </details>
      )}

      {queue.personal.length > 0 && (
        <details className="space-y-2">
          <summary className="min-h-11 cursor-pointer font-medium">
            Personal · excluded from business results ({queue.personal.length})
          </summary>
          <p className="text-muted-foreground">Purchases and refunds stay in bank history and cash totals, but not in business measures or matching.</p>
          <ul className="space-y-2">
            <PagedSlice items={queue.personal}>
              {slice => slice.map(row => (
                <RowCard key={row.id} row={row} reviewId={review.id} businessType={review.businessType}
                  onChanged={onChanged} busy={busy} />
              ))}
            </PagedSlice>
          </ul>
        </details>
      )}

      {queue.alreadyCategorized.length > 0 && (
        <details className="space-y-2">
          <summary className="min-h-11 cursor-pointer font-medium">
            Already categorized ({queue.alreadyCategorized.length})
          </summary>
          <ul className="space-y-2">
            <PagedSlice items={queue.alreadyCategorized}>
              {slice => slice.map(row => (
                <RowCard key={row.id} row={row} reviewId={review.id} businessType={review.businessType}
                  onChanged={onChanged} busy={busy} showLegacyLink={row.legacy && !row.split} />
              ))}
            </PagedSlice>
          </ul>
        </details>
      )}

      {handledCount === 0 && activeItems.length > 0 && (
        <p className="text-muted-foreground">No personal or already categorized entries yet.</p>
      )}
    </section>
  )
}
