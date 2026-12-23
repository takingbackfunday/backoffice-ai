'use client'

import Link from 'next/link'
import { useState } from 'react'
import type { ReviewItem } from '@/lib/domain/review-schemas'
import { AssignmentBatchDialog } from './assignment-batch-dialog'
import { CategoryGroupDrawer } from './category-group-drawer'
import { useFinancialReview } from './hooks/use-financial-review'
import { FinishReviewDialog } from './review-finish-dialog'
import { InvoiceFollowupDrawer } from './invoice-followup-drawer'
import { RentDecisionDrawer } from './rent-decision-drawer'
import { ReviewCoverageCard } from './review-coverage-card'
import { ReviewExceptionDrawer } from './review-exception-drawer'
import { ReviewQueueList } from './review-queue-list'
import { ReviewStartPanel } from './review-start-panel'
import { ReviewSummaryPanel } from './review-summary-panel'
import { ReviewTotals } from './review-totals'
import { SpendingFxPanel } from './spending-fx-panel'
import { actions as actionRow, button, primary, statuses } from './styles'

export function ReviewWorkspace({ id, itemKey }: { id: string; itemKey?: string }) {
  const { review, refresh, error, clearError, actions } = useFinancialReview(id)
  const [selected, setSelected] = useState<ReviewItem | null>(null)
  const [deepLinkOpen, setDeepLinkOpen] = useState(true)
  const [editingScope, setEditingScope] = useState(false)
  const [finishing, setFinishing] = useState(false)
  const [batchIds, setBatchIds] = useState<Set<string>>(new Set())
  const [batchOpen, setBatchOpen] = useState(false)
  const [followupOpen, setFollowupOpen] = useState(false)

  if (!review) {
    return error
      ? <p role="alert">{error} <button type="button" className={button} onClick={() => void refresh()}>Retry</button></p>
      : <p role="status">Loading review…</p>
  }

  const allItems = [...review.queue.exceptions, ...review.queue.groups, ...(review.queue.undecided ?? [])]
  const liveSelected = selected
    ? allItems.find(item => item.itemKey === selected.itemKey && item.itemType === selected.itemType)
    : undefined
  const deepLinked = deepLinkOpen && itemKey ? allItems.find(item => item.itemKey === itemKey) : undefined
  // Keep the selected drawer mounted through a receipt even if its item leaves the
  // queue after the action. Exception drawers close explicitly after assignment.
  const drawerItem = selected ? (liveSelected ?? selected) : (deepLinked ?? null)

  async function disposition(item: ReviewItem, next: 'OPEN' | 'DEFERRED' | 'DISMISSED') {
    await actions.patch({ itemKey: item.itemKey, itemType: item.itemType, disposition: next, version: item.version }, '/items')
  }
  function openItem(item: ReviewItem) {
    clearError()
    setSelected(item)
  }
  const broadBatch = review.features.broadBatch
  const undecidedRowIds = new Set((review.queue.undecided ?? []).flatMap(item => item.rows.map(row => row.id)))
  const activeBatchIds = [...batchIds].filter(id => undecidedRowIds.has(id))
  const selectedBatchIds = new Set(activeBatchIds)
  function toggleBatch(id: string) {
    setBatchIds(previous => {
      const next = new Set(previous)
      if (next.has(id)) next.delete(id); else next.add(id)
      return next
    })
  }
  function deselectBatch(ids: string[]) {
    setBatchIds(previous => {
      const next = new Set(previous)
      for (const id of ids) next.delete(id)
      return next
    })
  }
  function closeDrawer() {
    clearError()
    setSelected(null)
    setDeepLinkOpen(false)
  }
  async function finish() {
    const saved = await actions.patch({ status: 'COMPLETED', preparedVersion: review!.preparedVersion })
    if (saved) setFinishing(false)
  }

  return (
    <div className="min-w-0 space-y-5">
      <header className="flex min-w-0 flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0 space-y-1">
          <p className="text-muted-foreground">Financial review</p>
          <h1 className="text-2xl font-semibold">{review.periodLabel}</h1>
          <p>{review.periodStart} – {review.periodEnd} · Selected accounts: {review.accountIds.length} · {statuses[review.status]}</p>
          <p className="text-muted-foreground">Progress is saved automatically. You can resume from Review on any device.</p>
        </div>
        <div className={actionRow}>
          <Link className={button} href="/review">All reviews</Link>
          {review.businessType === 'freelance' && review.features.freelancer && (
            <button type="button" className={button} onClick={() => { clearError(); setFollowupOpen(true) }}>
              Follow up on an invoice…
            </button>
          )}
          <button type="button" className={button} onClick={() => setEditingScope(open => !open)}>
            {editingScope ? 'Close scope editor' : 'Edit dates and accounts'}
          </button>
          {review.status === 'IN_PROGRESS' ? (
            <button type="button" className={primary} onClick={() => setFinishing(true)}>Finish review</button>
          ) : (
            <button type="button" className={button} disabled={actions.busy}
              onClick={() => void actions.patch({ status: 'IN_PROGRESS' })}>Reopen review</button>
          )}
        </div>
      </header>

      {error && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-destructive/50 bg-destructive/5 p-3 text-destructive">
          <span>{error}</span>
          <button type="button" className={button} onClick={clearError}>Dismiss</button>
        </div>
      )}

      {editingScope ? (
        <ReviewStartPanel current={{
          id: review.id, periodStart: review.periodStart, periodEnd: review.periodEnd,
          periodLabel: review.periodLabel, accountIds: review.accountIds,
        }} hasReceipts={review.receipts.length > 0} onSaved={async () => { setEditingScope(false); await refresh() }} />
      ) : (
        <>
          <ReviewCoverageCard coverage={review.coverage} reviewId={review.id} />
          <ReviewTotals totals={review.totals} />
          {review.features.spendingFx && <SpendingFxPanel reviewId={review.id} />}
          {broadBatch && activeBatchIds.length > 0 && (
            <div role="region" aria-label="Batch assignment selection"
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-muted/30 p-3">
              <span>{activeBatchIds.length} {activeBatchIds.length === 1 ? 'entry' : 'entries'} selected</span>
              <div className={actionRow}>
                <button type="button" className={button} disabled={actions.busy} onClick={() => setBatchIds(new Set())}>Clear selection</button>
                <button type="button" className={primary} disabled={actions.busy} onClick={() => { clearError(); setBatchOpen(true) }}>
                  Assign selected…
                </button>
              </div>
            </div>
          )}
          <ReviewQueueList review={review} busy={actions.busy} onSelect={openItem}
            onDisposition={disposition} onChanged={refresh}
            selectedIds={broadBatch ? selectedBatchIds : undefined}
            onToggleSelect={broadBatch ? toggleBatch : undefined} />
          <ReviewSummaryPanel review={review} actions={actions} error={error}
            onSelectNext={openItem} onEditScope={() => setEditingScope(true)} onFinish={() => setFinishing(true)} />
        </>
      )}

      {drawerItem?.itemType === 'RENT_CREDIT_EXCEPTION' && (
        <RentDecisionDrawer key={`${drawerItem.itemType}:${drawerItem.itemKey}`} reviewId={review.id} item={drawerItem}
          businessType={review.businessType} actions={actions} error={error} onChanged={refresh} onClose={closeDrawer} />
      )}
      {drawerItem && (drawerItem.itemType === 'CATEGORY_GROUP' || drawerItem.itemType === 'OUTLIER_TX') && (
        <CategoryGroupDrawer key={`${drawerItem.itemType}:${drawerItem.itemKey}`} reviewId={review.id} item={drawerItem}
          categories={review.categories} actions={actions} error={error} onClose={closeDrawer} />
      )}
      {drawerItem && (drawerItem.itemType === 'OVERLAP_AMBIGUOUS' || drawerItem.itemType === 'UNDECIDED_ASSIGNMENT') && (
        <ReviewExceptionDrawer key={`${drawerItem.itemType}:${drawerItem.itemKey}`} reviewId={review.id} item={drawerItem}
          businessType={review.businessType} actions={actions} error={error}
          onChanged={async () => { await refresh(); closeDrawer() }} onClose={closeDrawer} />
      )}

      {finishing && (
        <FinishReviewDialog review={review} busy={actions.busy} error={error}
          onCancel={() => { clearError(); setFinishing(false) }} onConfirm={finish} />
      )}

      {batchOpen && broadBatch && (
        <AssignmentBatchDialog reviewId={review.id} businessType={review.businessType} selectedIds={activeBatchIds}
          actions={actions} onDeselect={deselectBatch}
          onDone={() => { setBatchOpen(false); setBatchIds(new Set()); clearError() }}
          onClose={() => { setBatchOpen(false); clearError() }} />
      )}

      {followupOpen && review.businessType === 'freelance' && review.features.freelancer && (
        <InvoiceFollowupDrawer reviewId={review.id} onClose={() => { setFollowupOpen(false); clearError() }} />
      )}
    </div>
  )
}
