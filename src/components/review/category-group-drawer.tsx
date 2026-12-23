'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { CategoryPreviewSchema, RuleCheckSchema, type CategoryPreview, type ReceiptData, type ReviewItem } from '@/lib/domain/review-schemas'
import { reviewError, reviewRequest } from '@/lib/domain/review-client'
import type { ReviewActions } from './hooks/use-financial-review'
import { ReviewCategoryPicker } from './review-category-picker'
import { ReviewSheet } from './review-sheet'
import { moneyText } from './format'
import { fmtMoney, sum } from '@/lib/money'
import { BATCH_LIMIT, batchPosition, chunkBatches } from './batches'
import { RuleCheckSummary, ruleCheckCoversSelection, summarizeRuleCheck, type RuleCheckState } from './rule-check-summary'
import { RuleOfferPanel } from './rule-offer-panel'
import { button, primary } from './styles'

export function CategoryGroupDrawer({
  reviewId, item, categories, actions, error, onClose, onNext, onViewReceipt,
  rulesEnabled: rulesEnabledProp, features, onOfferResolved,
}: {
  reviewId: string
  item: ReviewItem
  categories: { id: string; name: string }[]
  actions: ReviewActions
  error: string
  onClose: () => void
  onNext?: () => void
  onViewReceipt?: () => void
  /** Release 3 rules integration; off unless the review feature flag is on. */
  rulesEnabled?: boolean
  features?: { rules?: boolean }
  /** Refresh the review after a rule offer is saved or declined. */
  onOfferResolved?: () => void | Promise<void>
}) {
  const rulesEnabled = rulesEnabledProp ?? features?.rules ?? false
  const [initialRowCount] = useState(() => item.rows.length)
  const isBatchedGroup = initialRowCount > BATCH_LIMIT
  // Rows applied in this drawer session stay applied even when a reload keeps
  // serving the stale snapshot; unchecked rows stay excluded across batches.
  const [appliedIds, setAppliedIds] = useState<Set<string>>(new Set())
  const [excludedIds, setExcludedIds] = useState<Set<string>>(new Set())
  const pendingRows = useMemo(
    () => item.rows.filter(row => !appliedIds.has(row.id)),
    [item.rows, appliedIds],
  )
  const batches = useMemo(() => chunkBatches(pendingRows, BATCH_LIMIT), [pendingRows])
  const [batchIndex, setBatchIndex] = useState(0)
  const safeBatchIndex = Math.min(batchIndex, Math.max(0, batches.length - 1))
  const batchRows = useMemo(() => batches[safeBatchIndex] ?? [], [batches, safeBatchIndex])
  // Batch numbering counts original batches that have been fully applied
  // (every row in them applied) plus the chunks the pending rows now form.
  // A partial apply completes no original batch, so the re-chunked remainder
  // is numbered over itself instead of colliding with the completed count.
  const [initialBatches] = useState(() => chunkBatches(item.rows.map(row => row.id)))
  const completedBatchCount = useMemo(
    () => initialBatches.filter(batch => batch.every(id => appliedIds.has(id))).length,
    [initialBatches, appliedIds],
  )
  const { current: displayBatch, total: totalBatchCount } = batchPosition(
    safeBatchIndex, completedBatchCount, batches.length,
  )
  const selectedTotal = useMemo(
    () => fmtMoney(sum(batchRows.filter(row => !excludedIds.has(row.id)).map(row => row.amount))),
    [batchRows, excludedIds],
  )
  const [categoryId, setCategoryId] = useState('')
  const [preview, setPreview] = useState<CategoryPreview | null>(null)
  const [previewError, setPreviewError] = useState('')
  const [loadingPreview, setLoadingPreview] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [idempotencyKey, setIdempotencyKey] = useState<string | null>(null)
  const [receipt, setReceipt] = useState<ReceiptData | null>(null)
  const selectedIds = useMemo(
    () => batchRows.filter(row => !excludedIds.has(row.id)).map(row => row.id),
    [batchRows, excludedIds],
  )
  const selectedKey = selectedIds.join(',')

  // Release 3: existing-rule check for the current selection. Runs before any
  // category is picked and re-runs on every selection/batch change; stale
  // responses are ignored and the previous result is cleared immediately.
  const [ruleCheck, setRuleCheck] = useState<RuleCheckState | null>(null)
  const [ruleCheckAttempt, setRuleCheckAttempt] = useState(0)
  const [offerChecked, setOfferChecked] = useState(false)
  const [submittedOfferKeyword, setSubmittedOfferKeyword] = useState<string | null>(null)
  const [offerResolved, setOfferResolved] = useState(false)
  const ruleCheckSeqRef = useRef(0)
  // A manual pick suppresses auto-preselect only for the exact selection it
  // was made for; a different subset/batch may preselect again.
  const userPickedForKeyRef = useRef<string | null>(null)
  const autoCategoryIdRef = useRef<string | null>(null)
  const categoryIdRef = useRef('')

  function applyCategoryId(id: string) {
    categoryIdRef.current = id
    setCategoryId(id)
  }
  function clearAutoCategory() {
    if (autoCategoryIdRef.current && categoryIdRef.current === autoCategoryIdRef.current) {
      applyCategoryId('')
      autoCategoryIdRef.current = null
    }
  }

  useEffect(() => {
    if (!rulesEnabled || receipt) return
    if (selectedIds.length === 0) {
      setRuleCheck(null)
      setOfferChecked(false)
      return
    }
    let active = true
    const seq = ++ruleCheckSeqRef.current
    setRuleCheck({ status: 'loading' })
    setOfferChecked(false)
    const requestedIds = [...selectedIds]
    reviewRequest(`${actions.base}/category-batch/rule-check`, RuleCheckSchema, { transactionIds: requestedIds })
      .then(data => {
        if (!active || seq !== ruleCheckSeqRef.current) return
        setRuleCheck({ status: 'ready', data, selectedIds: requestedIds })
        const model = summarizeRuleCheck(data, requestedIds)
        if (model.kind === 'unanimous' && model.winner?.categoryId) {
          if (userPickedForKeyRef.current !== requestedIds.join(',')) {
            autoCategoryIdRef.current = model.winner.categoryId
            applyCategoryId(model.winner.categoryId)
          }
        } else if (autoCategoryIdRef.current && categoryIdRef.current === autoCategoryIdRef.current) {
          // No longer unanimous: an auto-preselected category must not linger.
          autoCategoryIdRef.current = null
          applyCategoryId('')
          setPreview(null)
          setIdempotencyKey(null)
          setPreviewError('')
        } else {
          autoCategoryIdRef.current = null
        }
      })
      .catch(() => {
        if (!active || seq !== ruleCheckSeqRef.current) return
        setRuleCheck({ status: 'failed' })
        setOfferChecked(false)
      })
    return () => { active = false }
    // selectedKey tracks selection membership without depending on array identity.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rulesEnabled, actions.base, selectedKey, ruleCheckAttempt, receipt])

  useEffect(() => {
    if (receipt) return
    if (!categoryId || selectedIds.length === 0) {
      setLoadingPreview(false)
      return
    }
    let active = true
    setLoadingPreview(true)
    setPreviewError('')
    reviewRequest(`/api/reviews/${encodeURIComponent(reviewId)}/category-batch/preview`, CategoryPreviewSchema,
      { transactionIds: selectedIds, targetCategoryId: categoryId })
      .then(data => {
        if (!active) return
        setPreview(data)
        setIdempotencyKey(crypto.randomUUID())
      })
      .catch(e => { if (active) { setPreview(null); setIdempotencyKey(null); setPreviewError(reviewError(e)) } })
      .finally(() => { if (active) setLoadingPreview(false) })
    return () => { active = false }
    // selectedKey tracks selection membership without depending on array identity.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reviewId, categoryId, selectedKey, attempt, receipt])

  function resetPreview() {
    setPreview(null)
    setIdempotencyKey(null)
    setPreviewError('')
  }
  function selectionChanged() {
    resetPreview()
    clearAutoCategory()
    setRuleCheck(null)
    setOfferChecked(false)
  }
  function toggle(id: string) {
    selectionChanged()
    setExcludedIds(previous => {
      const next = new Set(previous)
      if (next.has(id)) next.delete(id); else next.add(id)
      return next
    })
  }
  function selectSubset(ids: string[]) {
    selectionChanged()
    const keep = new Set(ids)
    setExcludedIds(previous => {
      const next = new Set(previous)
      for (const row of batchRows) {
        if (keep.has(row.id)) next.delete(row.id); else next.add(row.id)
      }
      return next
    })
  }
  function changeCategory(id: string) {
    // Re-picking the category already in the picker leaves categoryId
    // unchanged, so the preview effect would not re-run and the drawer
    // would be left with no preview at all. Bump the attempt to force a
    // fresh preview fetch in that case.
    const sameCategory = id === categoryIdRef.current
    resetPreview()
    userPickedForKeyRef.current = selectedIds.join(',')
    autoCategoryIdRef.current = null
    applyCategoryId(id)
    if (sameCategory) setAttempt(n => n + 1)
  }
  function showBatch(index: number) {
    selectionChanged()
    setBatchIndex(Math.max(0, Math.min(index, batches.length - 1)))
  }
  async function confirm() {
    if (!preview || !idempotencyKey || loadingPreview || preview.blockedRows.length > 0 || actions.busy) return
    if (selectedIds.length > BATCH_LIMIT) return
    // The offer is only sent when the rule check is for exactly the current
    // selection and evaluated every selected row; a stale/incomplete check
    // never blocks the manual category apply, it just drops the offer.
    const checkMatchesSelection = rulesEnabled && offerChecked && ruleCheck?.status === 'ready'
      && ruleCheck.selectedIds.join(',') === selectedIds.join(',')
      && ruleCheckCoversSelection(ruleCheck.data, selectedIds)
      && summarizeRuleCheck(ruleCheck.data, selectedIds).kind === 'none'
    const offerKeyword = checkMatchesSelection ? ruleCheck.data.suggestedKeyword : null
    const shownExcludedIds = batchRows.filter(row => excludedIds.has(row.id)).map(row => row.id)
    const saved = await actions.approve({
      url: `${actions.base}/category-batch/commit`,
      body: {
        transactionIds: selectedIds, targetCategoryId: categoryId,
        expectedVersions: preview.expectedVersions, previewVersion: preview.previewVersion,
        idempotencyKey,
        ...(offerKeyword ? { offerRule: { keyword: offerKeyword, excludedIds: shownExcludedIds } } : {}),
      },
    })
    if (saved) {
      setAppliedIds(previous => new Set([...previous, ...saved.targetIds, ...selectedIds]))
      setSubmittedOfferKeyword(offerKeyword)
      setOfferResolved(false)
      setReceipt(saved)
    }
  }
  async function skipForNow() {
    if (actions.busy) return
    const nextDisposition = item.disposition === 'DEFERRED' ? 'OPEN' : 'DEFERRED'
    const saved = await actions.patch(
      { itemKey: item.itemKey, itemType: item.itemType, disposition: nextDisposition, version: item.version }, '/items')
    // Reopening stays on the item; only deferring advances.
    if (saved && nextDisposition !== 'OPEN' && onNext) onNext()
  }

  const title = item.itemType === 'OUTLIER_TX' ? 'Choose a category' : 'Choose one category for this group'
  const blocked = new Map((preview?.blockedRows ?? []).map(row => [row.id, row.reason]))
  const recoveryText = 'Nothing was applied and your selection is unchanged. Fix the problem above, then try again.'

  if (receipt) {
    const undecidedAfter = typeof receipt.afterState.undecidedAssignmentCount === 'number'
      ? receipt.afterState.undecidedAssignmentCount : 0
    const appliedNow = new Set([...appliedIds, ...receipt.targetIds])
    const pendingAfter = item.rows.filter(row => !appliedNow.has(row.id))
    const hasNextBatch = isBatchedGroup && pendingAfter.some(row => !excludedIds.has(row.id))
    function nextBatch() {
      setReceipt(null)
      setSubmittedOfferKeyword(null)
      setOfferResolved(false)
      setOfferChecked(false)
      setRuleCheck(null)
      resetPreview()
      setBatchIndex(0)
      // The selection already changed while the receipt was shown (applied
      // rows left the pending batches), and the carried categoryId is
      // unchanged, so without this the preview effect may never re-run for
      // the next batch — leaving a carried category with no preview and no
      // way to apply. Force a fresh preview for the carried category.
      setAttempt(n => n + 1)
    }
    function advanceAfterReceipt() {
      if (hasNextBatch) nextBatch()
      else if (onNext) onNext()
      else onClose()
    }
    const showOfferPanel = rulesEnabled && Boolean(submittedOfferKeyword)
    return (
      <ReviewSheet title="Category receipt" description={item.reason} onClose={onClose}>
        <div role="status" className="space-y-2 rounded-lg border bg-muted/30 p-3">
          <p className="font-medium">{receipt.summary}</p>
          <p>The category was saved and a receipt was recorded. You can correct it from the receipts list.</p>
        </div>
        {undecidedAfter > 0 && (
          <p role="status" className="rounded border border-amber-500 p-2 text-amber-900">
            Assignment is unchanged. {undecidedAfter} {undecidedAfter === 1 ? 'entry is' : 'entries are'} still Unassigned
            and excluded from business measures. Choose an assignment or defer them in Review.
          </p>
        )}
        {showOfferPanel && submittedOfferKeyword && (
          <RuleOfferPanel
            reviewId={reviewId}
            receiptId={receipt.id}
            keyword={submittedOfferKeyword}
            onResolved={async () => { setOfferResolved(true); await onOfferResolved?.() }}
            onLater={advanceAfterReceipt}
          />
        )}
        {(!showOfferPanel || offerResolved) && (
        <div className="flex flex-wrap justify-end gap-2">
          {onViewReceipt && <button type="button" className={button} onClick={onViewReceipt}>View receipt</button>}
          {hasNextBatch ? (
            <>
              <button type="button" className={button} onClick={onClose}>Back to queue</button>
              <button type="button" className={primary} onClick={nextBatch}>Next batch</button>
            </>
          ) : onNext ? (
            <button type="button" className={primary} onClick={onNext}>Next</button>
          ) : (
            <button type="button" className={primary} onClick={onClose}>Done</button>
          )}
        </div>
        )}
      </ReviewSheet>
    )
  }

  return (
    <ReviewSheet title={title} description={item.reason} onClose={onClose}
      footer={<>
        <button type="button" className={button} disabled={actions.busy} onClick={() => void skipForNow()}>
          {item.disposition === 'DEFERRED' ? 'Reopen item' : 'Skip for now'}
        </button>
        <button type="button" className={button} onClick={onClose}>Cancel</button>
        <button type="button" className={primary} disabled={!preview || loadingPreview || !idempotencyKey || preview.blockedRows.length > 0 || preview.eligibleCount === 0 || actions.busy} onClick={confirm}>
          {actions.busy ? 'Saving…' : preview ? `Apply to ${preview.eligibleCount} ${preview.eligibleCount === 1 ? 'entry' : 'entries'}` : 'Apply category'}
        </button>
      </>}>
      <p className="text-muted-foreground">
        {isBatchedGroup
          ? <>Batch {displayBatch} of {totalBatchCount} · showing {batchRows.length} of {pendingRows.length} remaining entries · {selectedIds.length} selected · {moneyText(item.currency, selectedTotal)} selected.</>
          : <>{pendingRows.length} {pendingRows.length === 1 ? 'entry' : 'entries'} · {moneyText(item.currency, item.totalAmount)}.</>}
        {' '}Uncheck any entry that should not receive this category.
      </p>
      {isBatchedGroup && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium">Batch {displayBatch} of {totalBatchCount}</span>
          <button type="button" className={button} disabled={safeBatchIndex === 0 || actions.busy} onClick={() => showBatch(safeBatchIndex - 1)}>
            Previous batch
          </button>
          <button type="button" className={button} disabled={safeBatchIndex >= batches.length - 1 || actions.busy} onClick={() => showBatch(safeBatchIndex + 1)}>
            Next batch
          </button>
        </div>
      )}
      <div className="space-y-2">
        <label className="block text-sm font-medium" htmlFor={`category-${item.itemKey}`}>Category</label>
        <div id={`category-${item.itemKey}`}>
          <ReviewCategoryPicker categories={categories} value={categoryId} onChange={changeCategory} disabled={actions.busy} />
        </div>
      </div>
      {rulesEnabled && (
        <RuleCheckSummary
          state={ruleCheck}
          rows={batchRows}
          categoryId={categoryId}
          reviewId={reviewId}
          offerChecked={offerChecked}
          onOfferCheckedChange={setOfferChecked}
          onRetry={() => setRuleCheckAttempt(n => n + 1)}
          onSelectSubset={selectSubset}
        />
      )}
      <ul className="space-y-2">
        {batchRows.map(row => {
          const reason = blocked.get(row.id)
          return (
            <li key={row.id} className="min-w-0 rounded-lg border p-3">
              <label className="flex min-h-11 cursor-pointer items-start gap-2">
                <input type="checkbox" className="mt-1 size-5 shrink-0" checked={!excludedIds.has(row.id)} onChange={() => toggle(row.id)}
                  aria-label={`Include ${row.description} on ${row.date}`} disabled={actions.busy} />
                <span className="min-w-0 space-y-0.5">
                  <span className="block font-medium">{row.description}</span>
                  <span className="block text-muted-foreground">
                    {row.date} · {row.account} · {moneyText(row.currency, row.amount)} · {row.assignment}
                    {row.category ? ` · ${row.category}` : ' · Uncategorized'}
                  </span>
                  {row.locked && <span className="block text-amber-800">Locked period</span>}
                  {row.linked && <span className="block text-amber-800">Already linked to a payment, deposit or bill</span>}
                  {reason && <span className="block text-destructive">Cannot apply: {reason}</span>}
                </span>
              </label>
            </li>
          )
        })}
      </ul>
      {previewError && <p role="alert" className="text-destructive">{previewError} {recoveryText} <button type="button" className={button} onClick={() => setAttempt(n => n + 1)}>Retry</button></p>}
      {error && <p role="alert" className="text-destructive">{error} {recoveryText}</p>}
      {!categoryId && <p className="text-muted-foreground">Choose a category to preview how many entries and what total will change.</p>}
      {categoryId && selectedIds.length === 0 && <p className="text-muted-foreground">Select at least one entry.</p>}
      {loadingPreview && <p role="status">Checking selected entries…</p>}
      {preview && !loadingPreview && (
        <div role="status" className="space-y-1 rounded-lg border bg-muted/30 p-3">
          <p className="font-medium">
            {preview.eligibleCount} of {isBatchedGroup ? batchRows.length : pendingRows.length} {pendingRows.length === 1 ? 'entry' : 'entries'} · {moneyText(preview.currency, preview.totalAmount)} → {preview.targetCategoryName}
          </p>
          <p className="text-muted-foreground">
            {preview.excludedCount} {preview.excludedCount === 1 ? 'entry' : 'entries'} excluded.
            {preview.blockedRows.length > 0 && ` ${preview.blockedRows.length} selected ${preview.blockedRows.length === 1 ? 'entry is' : 'entries are'} blocked — uncheck ${preview.blockedRows.length === 1 ? 'it' : 'them'} to continue.`}
          </p>
          {preview.undecidedAssignmentCount > 0 && (
            <p className="text-amber-900">
              Category only: assignment stays Unassigned for {preview.undecidedAssignmentCount} selected
              {preview.undecidedAssignmentCount === 1 ? ' entry' : ' entries'}. They remain open in Undecided assignment after this change.
            </p>
          )}
        </div>
      )}
    </ReviewSheet>
  )
}
