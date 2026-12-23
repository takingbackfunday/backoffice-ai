'use client'

import { useEffect, useMemo, useState } from 'react'
import { CategoryPreviewSchema, type CategoryPreview, type ReceiptData, type ReviewItem } from '@/lib/domain/review-schemas'
import { reviewError, reviewRequest } from '@/lib/domain/review-client'
import type { ReviewActions } from './hooks/use-financial-review'
import { ReviewCategoryPicker } from './review-category-picker'
import { ReviewSheet } from './review-sheet'
import { moneyText } from './format'
import { BATCH_LIMIT, chunkBatches } from './batches'
import { button, primary } from './styles'

export function CategoryGroupDrawer({
  reviewId, item, categories, actions, error, onClose, onNext, onViewReceipt,
}: {
  reviewId: string
  item: ReviewItem
  categories: { id: string; name: string }[]
  actions: ReviewActions
  error: string
  onClose: () => void
  onNext?: () => void
  onViewReceipt?: () => void
}) {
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
  function toggle(id: string) {
    resetPreview()
    setExcludedIds(previous => {
      const next = new Set(previous)
      if (next.has(id)) next.delete(id); else next.add(id)
      return next
    })
  }
  function changeCategory(id: string) {
    resetPreview()
    setCategoryId(id)
  }
  function showBatch(index: number) {
    resetPreview()
    setBatchIndex(Math.max(0, Math.min(index, batches.length - 1)))
  }
  async function confirm() {
    if (!preview || !idempotencyKey || loadingPreview || preview.blockedRows.length > 0 || actions.busy) return
    if (selectedIds.length > BATCH_LIMIT) return
    const saved = await actions.approve({
      url: `${actions.base}/category-batch/commit`,
      body: {
        transactionIds: selectedIds, targetCategoryId: categoryId,
        expectedVersions: preview.expectedVersions, previewVersion: preview.previewVersion,
        idempotencyKey,
      },
    })
    if (saved) {
      setAppliedIds(previous => new Set([...previous, ...saved.targetIds, ...selectedIds]))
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
      resetPreview()
      setBatchIndex(0)
    }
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
          ? <>Batch {safeBatchIndex + 1} of {batches.length} · {batchRows.length} of {pendingRows.length} entries in this batch · {moneyText(item.currency, item.totalAmount)}.</>
          : <>{pendingRows.length} {pendingRows.length === 1 ? 'entry' : 'entries'} · {moneyText(item.currency, item.totalAmount)}.</>}
        {' '}Uncheck any entry that should not receive this category.
      </p>
      {isBatchedGroup && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium">Batch {safeBatchIndex + 1} of {batches.length}</span>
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
