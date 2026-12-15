'use client'

import { useEffect, useMemo, useState } from 'react'
import { CategoryPreviewSchema, type CategoryPreview, type ReceiptData, type ReviewItem } from '@/lib/domain/review-schemas'
import { reviewError, reviewRequest } from '@/lib/domain/review-client'
import type { ReviewActions } from './hooks/use-financial-review'
import { ReviewCategoryPicker } from './review-category-picker'
import { ReviewSheet } from './review-sheet'
import { moneyText } from './format'
import { button, primary } from './styles'

export function CategoryGroupDrawer({
  reviewId, item, categories, actions, error, onClose,
}: {
  reviewId: string
  item: ReviewItem
  categories: { id: string; name: string }[]
  actions: ReviewActions
  error: string
  onClose: () => void
}) {
  const [selected, setSelected] = useState<Set<string>>(() => new Set(item.rows.map(row => row.id)))
  const [categoryId, setCategoryId] = useState('')
  const [preview, setPreview] = useState<CategoryPreview | null>(null)
  const [previewError, setPreviewError] = useState('')
  const [loadingPreview, setLoadingPreview] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [idempotencyKey, setIdempotencyKey] = useState<string | null>(null)
  const [receipt, setReceipt] = useState<ReceiptData | null>(null)
  const selectedIds = useMemo(() => item.rows.filter(row => selected.has(row.id)).map(row => row.id), [item.rows, selected])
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
    setSelected(previous => {
      const next = new Set(previous)
      if (next.has(id)) next.delete(id); else next.add(id)
      return next
    })
  }
  function changeCategory(id: string) {
    resetPreview()
    setCategoryId(id)
  }
  async function confirm() {
    if (!preview || !idempotencyKey || loadingPreview || preview.blockedRows.length > 0 || actions.busy) return
    const saved = await actions.approve({
      url: `${actions.base}/category-batch/commit`,
      body: {
        transactionIds: selectedIds, targetCategoryId: categoryId,
        expectedVersions: preview.expectedVersions, previewVersion: preview.previewVersion,
        idempotencyKey,
      },
    })
    if (saved) setReceipt(saved)
  }

  const title = item.itemType === 'OUTLIER_TX' ? 'Choose a category' : 'Choose one category for this group'
  const blocked = new Map((preview?.blockedRows ?? []).map(row => [row.id, row.reason]))

  if (receipt) {
    const undecidedAfter = typeof receipt.afterState.undecidedAssignmentCount === 'number'
      ? receipt.afterState.undecidedAssignmentCount : 0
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
        <div className="flex justify-end"><button type="button" className={primary} onClick={onClose}>Done</button></div>
      </ReviewSheet>
    )
  }

  return (
    <ReviewSheet title={title} description={item.reason} onClose={onClose}
      footer={<>
        <button type="button" className={button} onClick={onClose}>Cancel</button>
        <button type="button" className={primary} disabled={!preview || loadingPreview || !idempotencyKey || preview.blockedRows.length > 0 || preview.eligibleCount === 0 || actions.busy} onClick={confirm}>
          {actions.busy ? 'Saving…' : preview ? `Apply to ${preview.eligibleCount} ${preview.eligibleCount === 1 ? 'entry' : 'entries'}` : 'Apply category'}
        </button>
      </>}>
      <p className="text-muted-foreground">
        {item.rows.length} {item.rows.length === 1 ? 'entry' : 'entries'} · {moneyText(item.currency, item.totalAmount)}.
        Uncheck any entry that should not receive this category.
      </p>
      <div className="space-y-2">
        <label className="block text-sm font-medium" htmlFor={`category-${item.itemKey}`}>Category</label>
        <div id={`category-${item.itemKey}`}>
          <ReviewCategoryPicker categories={categories} value={categoryId} onChange={changeCategory} disabled={actions.busy} />
        </div>
      </div>
      <ul className="space-y-2">
        {item.rows.map(row => {
          const reason = blocked.get(row.id)
          return (
            <li key={row.id} className="min-w-0 rounded-lg border p-3">
              <label className="flex min-h-11 cursor-pointer items-start gap-2">
                <input type="checkbox" className="mt-1 size-5 shrink-0" checked={selected.has(row.id)} onChange={() => toggle(row.id)}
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
      {previewError && <p role="alert" className="text-destructive">{previewError} <button type="button" className={button} onClick={() => setAttempt(n => n + 1)}>Retry</button></p>}
      {error && <p role="alert" className="text-destructive">{error}</p>}
      {!categoryId && <p className="text-muted-foreground">Choose a category to preview how many entries and what total will change.</p>}
      {categoryId && selectedIds.length === 0 && <p className="text-muted-foreground">Select at least one entry.</p>}
      {loadingPreview && <p role="status">Checking selected entries…</p>}
      {preview && !loadingPreview && (
        <div role="status" className="space-y-1 rounded-lg border bg-muted/30 p-3">
          <p className="font-medium">
            {preview.eligibleCount} of {item.rows.length} {item.rows.length === 1 ? 'entry' : 'entries'} · {moneyText(preview.currency, preview.totalAmount)} → {preview.targetCategoryName}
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
