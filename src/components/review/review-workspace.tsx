'use client'

import Link from 'next/link'
import { useEffect, useRef, useState } from 'react'
import type { ReviewDetail, ReviewItem } from '@/lib/domain/review-schemas'
import { AssignmentBatchDialog } from './assignment-batch-dialog'
import { BATCH_LIMIT } from './batches'
import { CategoryGroupDrawer } from './category-group-drawer'
import { transactionsLeft, statementSummary } from './format'
import { useFinancialReview } from './hooks/use-financial-review'
import { FinishReviewDialog } from './review-finish-dialog'
import { InvoiceFollowupDrawer } from './invoice-followup-drawer'
import { nextOpenAfterPosition, orderedQueueItems, queueCounts, queueItemDescription } from './queue-order'
import { RentDecisionDrawer } from './rent-decision-drawer'
import { ReviewConfirmationCard } from './review-confirmation-card'
import { ReviewCoverageCard } from './review-coverage-card'
import { ReviewExceptionDrawer } from './review-exception-drawer'
import { ReviewQueueList } from './review-queue-list'
import { ReviewSheet } from './review-sheet'
import { ReviewStartPanel } from './review-start-panel'
import { ReviewSummaryPanel } from './review-summary-panel'
import { ReviewTotals } from './review-totals'
import { RuleOfferPanel } from './rule-offer-panel'
import { SpendingFxPanel } from './spending-fx-panel'
import { UndecidedGroupDrawer } from './undecided-group-drawer'

import { getTerminology } from '@/lib/terminology'

type RuleOfferSummary = NonNullable<ReviewDetail['ruleOffers']>[number]
import { actions as actionRow, button, card, primary, statuses } from './styles'

export function ReviewWorkspace({ id, itemKey, confirmationId }: { id: string; itemKey?: string; confirmationId?: string }) {
  const { review, refresh, error, clearError, actions, savedStale } = useFinancialReview(id)
  // While a saved PATCH has not reloaded, local state is stale: every decision
  // surface stays disabled until a manual refresh succeeds (GET only, no replay).
  const blocked = savedStale
  const blockedActions = blocked ? { ...actions, busy: true } : actions
  const [selected, setSelected] = useState<ReviewItem | null>(null)
  const [deepLinkSnapshot, setDeepLinkSnapshot] = useState<ReviewItem | null>(null)
  const [deepLinkOpen, setDeepLinkOpen] = useState(true)
  const [confirmOpen, setConfirmOpen] = useState(Boolean(confirmationId))
  const [editingScope, setEditingScope] = useState(false)
  const [finishing, setFinishing] = useState(false)
  const [batchIds, setBatchIds] = useState<Set<string>>(new Set())
  const [batchOpen, setBatchOpen] = useState(false)
  const [batchLimitMessage, setBatchLimitMessage] = useState('')
  const [followupOpen, setFollowupOpen] = useState(false)
  const [receiptsOpen, setReceiptsOpen] = useState(false)
  const [openRuleOfferId, setOpenRuleOfferId] = useState<string | null>(null)
  const previousDrawerKeyRef = useRef<string | null>(null)
  const suppressFocusRestoreRef = useRef(false)
  const orderSnapshotRef = useRef<ReviewItem[]>([])
  const openerRef = useRef<HTMLElement | null>(null)

  useEffect(() => {
    const drawerKey = confirmOpen && confirmationId
      ? `confirm:${confirmationId}`
      : selected
        ? `${selected.itemType}:${selected.itemKey}`
        : deepLinkOpen && itemKey
          ? `deep:${itemKey}`
          : null
    const key = drawerKey
    const previous = previousDrawerKeyRef.current
    if (key === previous) return
    previousDrawerKeyRef.current = key
    const frame = requestAnimationFrame(() => {
      if (key) {
        suppressFocusRestoreRef.current = false
        const title = document.querySelector<HTMLElement>('[data-review-sheet-title]')
        title?.focus({ preventScroll: true })
        title?.scrollIntoView({ block: 'start' })
      } else if (previous) {
        if (suppressFocusRestoreRef.current) {
          suppressFocusRestoreRef.current = false
          return
        }
        const opener = openerRef.current
        const target = opener?.isConnected
          ? opener
          : document.getElementById('review-next-action') ?? document.getElementById('queue-heading')
        target?.focus()
      }
    })
    return () => cancelAnimationFrame(frame)
  }, [confirmOpen, confirmationId, selected, deepLinkOpen, itemKey])

  useEffect(() => {
    if (deepLinkOpen && itemKey && review && !selected) {
      orderSnapshotRef.current = orderedQueueItems([
        ...review.queue.exceptions, ...review.queue.groups, ...(review.queue.undecided ?? []),
      ])
    }
  }, [deepLinkOpen, itemKey, review, selected])

  // A saved PATCH whose reload failed: move focus to the Refresh control in
  // the saved banner. The decision surfaces themselves are closed during
  // render below (and unmounted), so their stale buttons/picks cannot be
  // reused and nothing unconfirmed is persisted or replayed after refresh.
  useEffect(() => {
    if (!savedStale) return
    suppressFocusRestoreRef.current = true
    const frame = requestAnimationFrame(() => requestAnimationFrame(() => {
      document.getElementById('review-refresh-stale')?.focus()
    }))
    return () => cancelAnimationFrame(frame)
  }, [savedStale])

  if (!review) {
    return error
      ? <p role="alert">{error} <button type="button" className={button} onClick={() => void refresh()}>Retry</button></p>
      : <p role="status">Loading review…</p>
  }

  // Render-phase clearing (same pattern as the deep-link snapshot below):
  // while saved-but-stale, close every decision surface and drop unconfirmed
  // batch picks before commit, so no stale drawer/dialog is ever shown.
  if (blocked) {
    if (editingScope) setEditingScope(false)
    if (selected) setSelected(null)
    if (deepLinkOpen) setDeepLinkOpen(false)
    if (confirmOpen) setConfirmOpen(false)
    if (finishing) setFinishing(false)
    if (batchOpen) setBatchOpen(false)
    if (openRuleOfferId) setOpenRuleOfferId(null)
    if (batchIds.size > 0) setBatchIds(new Set())
    if (batchLimitMessage) setBatchLimitMessage('')
  }

  const allItems = [...review.queue.exceptions, ...review.queue.groups, ...(review.queue.undecided ?? [])]
  const ordered = orderedQueueItems(allItems)
  const counts = queueCounts(ordered, {
    open: transactionsLeft(review),
    deferred: review.deferred,
    dismissed: review.dismissed ?? 0,
  })
  const nextOpen = ordered.find(item => item.disposition === 'OPEN')
  const firstDeferred = ordered.find(item => item.disposition === 'DEFERRED')
  const truncated = review.queue.truncated
  const statements = statementSummary(review)
  const accountsNeedingChecking = statements.unverified + statements.mismatched
  const liveSelected = selected
    ? allItems.find(item => item.itemKey === selected.itemKey && item.itemType === selected.itemType)
    : undefined
  const deepLinked = deepLinkOpen && itemKey ? allItems.find(item => item.itemKey === itemKey) : undefined
  // Pin the first live version of the deep-linked item, mirroring the selected
  // snapshot the click path captures in openItem. Without it, a refresh that
  // shrinks the item to one row (or removes it from the queue) unmounts the
  // grouped drawer and loses its receipt and Next batch. Setting state during
  // render re-renders before commit; the key guard pins it only once.
  if (!selected && deepLinkOpen && deepLinked
    && (deepLinkSnapshot?.itemKey !== deepLinked.itemKey || deepLinkSnapshot?.itemType !== deepLinked.itemType)) {
    setDeepLinkSnapshot(deepLinked)
  }
  const deepSnapshot = deepLinkOpen ? deepLinkSnapshot : null
  // Keep the selected drawer mounted through a receipt even if its item leaves the
  // queue after the action. Exception drawers close explicitly after assignment.
  const drawerItem = selected ? (liveSelected ?? selected) : (deepLinked ?? deepSnapshot ?? null)
  // Grouped undecided items keep their drawer (and receipt) even when a
  // partial apply shrinks the live item to one row.
  const drawerSource = selected ?? deepSnapshot ?? deepLinked ?? null
  const isGroupedUndecided = drawerSource?.itemType === 'UNDECIDED_ASSIGNMENT' && drawerSource.rowCount > 1
  // The confirmation sheet takes precedence over the item drawer so two
  // ReviewSheet dialogs are never mounted at the same time; closing it
  // (setConfirmOpen(false)) naturally reveals any underlying item drawer.
  const showConfirmation = !blocked && confirmOpen && Boolean(confirmationId)

  async function disposition(item: ReviewItem, next: 'OPEN' | 'DEFERRED' | 'DISMISSED') {
    if (blocked) return
    await actions.patch({ itemKey: item.itemKey, itemType: item.itemType, disposition: next, version: item.version }, '/items')
  }
  function openItem(item: ReviewItem, opener?: HTMLElement) {
    if (blocked) return
    clearError()
    orderSnapshotRef.current = ordered
    openerRef.current = opener ?? null
    setConfirmOpen(false)
    setSelected(item)
  }
  function closeDrawer() {
    clearError()
    setSelected(null)
    setDeepLinkOpen(false)
    setConfirmOpen(false)
  }
  function advanceFrom(item: ReviewItem) {
    if (blocked) return
    const next = nextOpenAfterPosition(orderSnapshotRef.current, item, ordered)
    if (next) {
      clearError()
      openerRef.current = null
      setSelected(next)
    } else {
      closeDrawer()
    }
  }
  function viewReceipt() {
    openerRef.current = null
    suppressFocusRestoreRef.current = true
    setSelected(null)
    setDeepLinkOpen(false)
    setReceiptsOpen(true)
    requestAnimationFrame(() => {
      const heading = document.getElementById('receipts-heading')
      heading?.scrollIntoView({ block: 'start' })
      heading?.focus()
    })
  }
  function openCoverage() {
    const details = document.getElementById('coverage') as HTMLDetailsElement | null
    if (details) details.open = true
    requestAnimationFrame(() => {
      const heading = document.getElementById('coverage-heading')
      heading?.scrollIntoView({ block: 'start' })
      heading?.focus()
    })
  }
  const rulesEnabled = review.features.rules === true
  const pendingRuleOffers: RuleOfferSummary[] = rulesEnabled ? (review.ruleOffers ?? []) : []
  const offerTermSingular = getTerminology(review.businessType)?.entitySingular ?? 'project'
  const offerTermLabel = offerTermSingular[0].toUpperCase() + offerTermSingular.slice(1)
  // Built-in destinations (Personal / overhead) are assignments, never a property/client.
  const reviewProjectChoices = review.projectChoices ?? []
  function pendingOfferLabel(projectName: string) {
    const role = reviewProjectChoices.find(choice => choice.name === projectName)?.role
    return role === 'PERSONAL' || role === 'SHARED_OVERHEAD' ? 'Assignment' : offerTermLabel
  }
  const broadBatch = review.features.broadBatch
  const undecidedRowIds = new Set((review.queue.undecided ?? []).flatMap(item => item.rows.map(row => row.id)))
  const activeBatchIds = [...batchIds].filter(id => undecidedRowIds.has(id))
  const selectedBatchIds = new Set(activeBatchIds)
  function toggleBatch(id: string) {
    if (blocked) return
    if (!batchIds.has(id) && activeBatchIds.length >= BATCH_LIMIT) {
      setBatchLimitMessage(`At most ${BATCH_LIMIT} entries can be assigned at once. Deselect an entry before selecting another.`)
      return
    }
    setBatchLimitMessage('')
    setBatchIds(previous => {
      const next = new Set(previous)
      if (next.has(id)) next.delete(id); else next.add(id)
      return next
    })
  }
  function toggleBatchMany(ids: string[], select: boolean) {
    if (blocked) return false
    if (select) {
      const additions = ids.filter(id => !batchIds.has(id)).length
      if (activeBatchIds.length + additions > BATCH_LIMIT) {
        setBatchLimitMessage(`At most ${BATCH_LIMIT} entries can be assigned at once. Deselect an entry before selecting another.`)
        return false
      }
    }
    setBatchLimitMessage('')
    setBatchIds(previous => {
      const next = new Set(previous)
      for (const id of ids) {
        if (select) next.add(id); else next.delete(id)
      }
      return next
    })
    return true
  }
  function deselectBatch(ids: string[]) {
    setBatchIds(previous => {
      const next = new Set(previous)
      for (const id of ids) next.delete(id)
      return next
    })
  }
  function openFinishing() {
    // Already-finished reviews (COMPLETED / COMPLETED_WITH_OPEN_ITEMS) never prompt to finish again.
    if (blocked || review?.status !== 'IN_PROGRESS') return
    setFinishing(true)
  }
  function openScopeEditor() {
    if (blocked) return
    setEditingScope(true)
  }
  async function finish() {
    if (blocked) return
    const saved = await actions.patch({ status: 'COMPLETED', preparedVersion: review!.preparedVersion })
    if (saved) setFinishing(false)
  }

  return (
    <div className="min-w-0 space-y-5">
      <header className="flex min-w-0 flex-col gap-3 2xl:flex-row 2xl:items-start 2xl:justify-between">
        <div className="min-w-0 space-y-1">
          <p className="text-muted-foreground">Financial review</p>
          <h1 className="text-2xl font-semibold">{review.periodLabel}</h1>
          <p>{review.periodStart} – {review.periodEnd} · Selected accounts: {review.accountIds.length} · {statuses[review.status]}</p>
          <p className="text-muted-foreground">Progress is saved automatically. You can resume from Review on any device.</p>
        </div>
        <div className={actionRow}>
          <Link className={button} href="/review">All reviews</Link>
          <button type="button" className={button} disabled={blocked} onClick={() => setEditingScope(open => !open)}>
            {editingScope ? 'Close scope editor' : 'Edit dates and accounts'}
          </button>
          {review.status === 'IN_PROGRESS' ? (
            <button type="button" className={button} disabled={blocked} onClick={openFinishing}>Finish review</button>
          ) : (
            <button type="button" className={button} disabled={blockedActions.busy}
              onClick={() => void actions.patch({ status: 'IN_PROGRESS' })}>Reopen review</button>
          )}
        </div>
      </header>

      {error && (savedStale ? (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-destructive/50 bg-destructive/5 p-3 text-destructive">
          <span>{error}</span>
          <button id="review-refresh-stale" type="button" className={button} disabled={actions.busy} onClick={() => void refresh()}>Refresh review</button>
        </div>
      ) : (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-destructive/50 bg-destructive/5 p-3 text-destructive">
          <span>{error}</span>
          <button type="button" className={button} onClick={clearError}>Dismiss</button>
        </div>
      ))}

      {editingScope ? (
        <ReviewStartPanel current={{
          id: review.id, periodStart: review.periodStart, periodEnd: review.periodEnd,
          periodLabel: review.periodLabel, accountIds: review.accountIds,
        }} hasReceipts={review.receipts.length > 0} onSaved={async () => { setEditingScope(false); await refresh() }} />
      ) : (
        <>
          <section aria-label="Review progress" className={card}>
            <p role="status" aria-live="polite" className="text-lg font-semibold">
              {counts.open > 0
                ? `${counts.open} ${counts.open === 1 ? 'decision' : 'decisions'} left${truncated ? ' in the first 10,000 records' : ''}`
                : truncated
                  ? 'Partial check: no open decisions in the first 10,000 records'
                  : 'No decisions left'}
              {counts.deferred > 0 && <> · {counts.deferred} Later</>}
              {counts.dismissed > 0 && <> · {counts.dismissed} dismissed</>}
            </p>
            <p className="text-muted-foreground">
              {review.periodLabel} · {review.accountIds.length} {review.accountIds.length === 1 ? 'account' : 'accounts'} · {review.periodStart} – {review.periodEnd}
            </p>
            {accountsNeedingChecking > 0 && (
              <p role="status" className="flex flex-wrap items-center gap-2 text-amber-800">
                <span>Statements: {accountsNeedingChecking} {accountsNeedingChecking === 1 ? 'account needs' : 'accounts need'} checking</span>
                <button type="button" className={button} onClick={openCoverage}>View</button>
              </p>
            )}
            {nextOpen ? (
              <button id="review-next-action" type="button" className={primary} disabled={blockedActions.busy} onClick={event => openItem(nextOpen, event.currentTarget)}>
                Review next: {queueItemDescription(nextOpen)}
              </button>
            ) : firstDeferred ? (
              <div className={actionRow}>
                <button id="review-next-action" type="button" className={primary} disabled={blockedActions.busy} onClick={event => openItem(firstDeferred, event.currentTarget)}>
                  Review later items
                </button>
                {truncated ? (
                  <button type="button" className={button} disabled={blocked} onClick={openScopeEditor}>Narrow dates or accounts</button>
                ) : review.status === 'IN_PROGRESS' ? (
                  <button type="button" className={button} disabled={blocked} onClick={openFinishing}>Finish with open items</button>
                ) : null}
              </div>
            ) : truncated ? (
              <p role="status" className="flex flex-wrap items-center gap-2 text-amber-800">
                <span>Partial check: only the first 10,000 records were checked, so the rest is unchecked. Narrow the scope to check it.</span>
                <button type="button" className={button} disabled={blocked} onClick={openScopeEditor}>Narrow dates or accounts</button>
              </p>
            ) : review.status !== 'IN_PROGRESS' ? (
              <p className="text-muted-foreground">Review finished. Reopen it to make more changes.</p>
            ) : (
              <p className="text-muted-foreground">All imported entries handled. You can finish the review when you are ready.</p>
            )}
            {batchLimitMessage && <p role="alert" className="text-destructive">{batchLimitMessage}</p>}
          </section>

          {pendingRuleOffers.length > 0 && (
            <section aria-labelledby="pending-rule-offers-heading" className={card}>
              <h2 id="pending-rule-offers-heading" className="text-lg font-semibold">Save for future imports?</h2>
              <p className="text-muted-foreground">
                {pendingRuleOffers.length} {pendingRuleOffers.length === 1 ? 'pending rule offer' : 'pending rule offers'} from a
                change you already applied. Saving a rule is separate and optional.
              </p>
              <div className="space-y-2">
                {pendingRuleOffers.map(offer => (
                  <div key={offer.receiptId} className="min-w-0 space-y-2 rounded-lg border p-3">
                    <p className="font-medium">{offer.summary || `When description contains “${offer.keyword}”`}</p>
                    {offer.projectName && (
                      <p className="break-words text-muted-foreground">
                        {pendingOfferLabel(offer.projectName)} on this change: {offer.projectName}
                      </p>
                    )}
                    <button type="button" className={button} disabled={blocked} aria-expanded={openRuleOfferId === offer.receiptId}
                      onClick={() => setOpenRuleOfferId(current => current === offer.receiptId ? null : offer.receiptId)}>
                      {openRuleOfferId === offer.receiptId ? 'Hide offer' : `Review offer: ${offer.keyword}`}
                    </button>
                    {openRuleOfferId === offer.receiptId && !blocked && (
                      <RuleOfferPanel
                        reviewId={review.id}
                        receiptId={offer.receiptId}
                        businessType={review.businessType}
                        projectName={offer.projectName ?? null}
                        projectChoices={review.projectChoices}
                        hideIncludeProjectOptOut={offer.requiresProject}
                        keyword={offer.keyword}
                        onResolved={async () => { setOpenRuleOfferId(null); await refresh() }}
                        onLater={() => setOpenRuleOfferId(null)}
                      />
                    )}
                  </div>
                ))}
              </div>
            </section>
          )}

          {broadBatch && activeBatchIds.length > 0 && (
            <div role="region" aria-label="Batch assignment selection"
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-muted/30 p-3">
              <span>
                {activeBatchIds.length} {activeBatchIds.length === 1 ? 'entry' : 'entries'} selected
                {activeBatchIds.length >= BATCH_LIMIT && ` (the maximum of ${BATCH_LIMIT} for one batch)`}
              </span>
              <div className={actionRow}>
                <button type="button" className={button} disabled={blockedActions.busy} onClick={() => { setBatchIds(new Set()); setBatchLimitMessage('') }}>Clear selection</button>
                <button type="button" className={primary} disabled={blockedActions.busy} onClick={() => { if (!blocked) { clearError(); setBatchOpen(true) } }}>
                  Assign selected…
                </button>
              </div>
            </div>
          )}
          <ReviewQueueList review={review} busy={blockedActions.busy} onSelect={openItem}
            onDisposition={disposition} onChanged={refresh} onNarrowScope={openScopeEditor}
            selectedIds={broadBatch ? selectedBatchIds : undefined}
            onToggleSelect={broadBatch ? toggleBatch : undefined}
            onToggleSelectMany={broadBatch ? toggleBatchMany : undefined} />
          <ReviewSummaryPanel review={review} actions={blockedActions} error={error}
            onSelectNext={openItem} onEditScope={openScopeEditor} onFinish={openFinishing}
            receiptsOpen={receiptsOpen} onReceiptsOpenChange={setReceiptsOpen} />
          <ReviewCoverageCard coverage={review.coverage} reviewId={review.id}
            periodStart={review.periodStart} periodEnd={review.periodEnd}
            sourceChecks={review.sourceChecks} />
          <ReviewTotals totals={review.totals} />
          {review.features.spendingFx && (
            <details className="space-y-3">
              <summary className="min-h-11 cursor-pointer">
                <h2 className="inline text-lg font-semibold">Spending and FX</h2>
              </summary>
              <SpendingFxPanel reviewId={review.id} />
            </details>
          )}
          {review.businessType === 'freelance' && review.features.freelancer && (
            <div className="space-y-1">
              <p className="text-muted-foreground">After your decisions, follow up on an unpaid invoice if you need to.</p>
              <button type="button" className={button} onClick={() => { clearError(); setFollowupOpen(true) }}>
                Follow up on an invoice…
              </button>
            </div>
          )}
        </>
      )}

      {!blocked && confirmOpen && confirmationId && (
        <ReviewSheet title="Approve assistant request" description="Review the exact change requested before approving."
          onClose={() => setConfirmOpen(false)}>
          <ReviewConfirmationCard reviewId={id} confirmationId={confirmationId} onClose={() => setConfirmOpen(false)} />
        </ReviewSheet>
      )}
      {!blocked && !showConfirmation && drawerItem?.itemType === 'RENT_CREDIT_EXCEPTION' && (
        <RentDecisionDrawer key={`${drawerItem.itemType}:${drawerItem.itemKey}`} reviewId={review.id} item={drawerItem}
          businessType={review.businessType} actions={blockedActions} error={error} onChanged={refresh} onClose={closeDrawer}
          onNext={() => advanceFrom(drawerItem)} onViewReceipt={viewReceipt} />
      )}
      {!blocked && !showConfirmation && drawerItem && (drawerItem.itemType === 'CATEGORY_GROUP' || drawerItem.itemType === 'OUTLIER_TX') && (
        <CategoryGroupDrawer key={`${drawerItem.itemType}:${drawerItem.itemKey}`} reviewId={review.id} item={drawerItem}
          categories={review.categories} businessType={review.businessType} projectChoices={review.projectChoices}
          actions={blockedActions} error={error} onClose={closeDrawer}
          rulesEnabled={rulesEnabled} onOfferResolved={refresh}
          onNext={() => advanceFrom(drawerItem)} onViewReceipt={viewReceipt} />
      )}
      {!blocked && !showConfirmation && drawerItem && isGroupedUndecided && (
        <UndecidedGroupDrawer key={`${drawerItem.itemType}:${drawerItem.itemKey}`} reviewId={review.id} item={drawerItem}
          businessType={review.businessType} projectChoices={review.projectChoices}
          actions={blockedActions} error={error} onClose={closeDrawer}
          rulesEnabled={rulesEnabled} onOfferResolved={refresh}
          onNext={() => advanceFrom(drawerItem)} onViewReceipt={viewReceipt} />
      )}
      {!blocked && !showConfirmation && drawerItem && !isGroupedUndecided && (drawerItem.itemType === 'OVERLAP_AMBIGUOUS' || drawerItem.itemType === 'UNDECIDED_ASSIGNMENT') && (
        <ReviewExceptionDrawer key={`${drawerItem.itemType}:${drawerItem.itemKey}`} reviewId={review.id} item={drawerItem}
          businessType={review.businessType} actions={blockedActions} error={error}
          onChanged={refresh} onClose={closeDrawer}
          onNext={() => advanceFrom(drawerItem)} onViewReceipt={viewReceipt} />
      )}

      {finishing && !blocked && (
        <FinishReviewDialog review={review} busy={actions.busy} error={error}
          onCancel={() => { clearError(); setFinishing(false) }} onConfirm={finish} />
      )}

      {batchOpen && broadBatch && !blocked && (
        <AssignmentBatchDialog reviewId={review.id} businessType={review.businessType} selectedIds={activeBatchIds}
          actions={blockedActions} onDeselect={deselectBatch}
          onDone={() => { setBatchOpen(false); setBatchIds(new Set()); clearError() }}
          onClose={() => { setBatchOpen(false); clearError() }}
          onViewReceipt={() => { setBatchOpen(false); setBatchIds(new Set()); viewReceipt() }} />
      )}

      {followupOpen && review.businessType === 'freelance' && review.features.freelancer && (
        <InvoiceFollowupDrawer reviewId={review.id} onClose={() => { setFollowupOpen(false); clearError() }} />
      )}
    </div>
  )
}
