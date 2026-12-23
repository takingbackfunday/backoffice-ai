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
import { pendingRuleOfferKeyword } from './pending-rule-offer'
import { choiceLabel } from './assignment-batch-dialog'
import { button, field, primary } from './styles'
import { getTerminology, type BusinessType } from '@/lib/terminology'

export type ProjectChoice = { projectId: string; name: string; role: string }

export function CategoryGroupDrawer({
  reviewId, item, categories, actions, error, onClose, onNext, onViewReceipt,
  rulesEnabled: rulesEnabledProp, features, onOfferResolved, businessType, projectChoices,
}: {
  reviewId: string
  item: ReviewItem
  categories: { id: string; name: string }[]
  /** Business users only: assignable projects; undefined renders no picker. */
  businessType?: BusinessType
  projectChoices?: ProjectChoice[]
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
  const showProjectPicker = projectChoices !== undefined && businessType !== 'personal'
  const terms = showProjectPicker ? getTerminology(businessType) : null
  const termSingular = terms?.entitySingular ?? 'project'
  const termLabel = termSingular[0].toUpperCase() + termSingular.slice(1)
  const [categoryId, setCategoryId] = useState('')
  const [projectId, setProjectId] = useState('')
  const [receiptProjectName, setReceiptProjectName] = useState<string | null>(null)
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
  const [offerRequested, setOfferRequested] = useState(false)
  const [offerResolved, setOfferResolved] = useState(false)
  const ruleCheckSeqRef = useRef(0)
  // A manual pick suppresses auto-preselect only for the exact selection it
  // was made for; a different subset/batch may preselect again.
  const userPickedForKeyRef = useRef<string | null>(null)
  const userPickedProjectForKeyRef = useRef<string | null>(null)
  const autoCategoryIdRef = useRef<string | null>(null)
  const autoProjectIdRef = useRef<string | null>(null)
  const categoryIdRef = useRef('')
  const projectIdRef = useRef('')

  function applyCategoryId(id: string) {
    categoryIdRef.current = id
    setCategoryId(id)
  }
  function applyProjectId(id: string) {
    projectIdRef.current = id
    setProjectId(id)
  }
  function clearAutoCategory() {
    if (autoCategoryIdRef.current && categoryIdRef.current === autoCategoryIdRef.current) {
      applyCategoryId('')
      autoCategoryIdRef.current = null
    }
  }
  function clearAutoProject() {
    if (autoProjectIdRef.current && projectIdRef.current === autoProjectIdRef.current) {
      applyProjectId('')
      autoProjectIdRef.current = null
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
        const requestedKey = requestedIds.join(',')
        const winner = model.kind === 'unanimous' ? model.winner : null
        const preselectCategory = winner?.categoryId && userPickedForKeyRef.current !== requestedKey
          ? winner.categoryId : null
        const winnerProjectId = winner?.setsProject && winner.projectId
          && (projectChoices ?? []).some(choice => choice.projectId === winner.projectId)
          ? winner.projectId : null
        const preselectProject = winnerProjectId && userPickedProjectForKeyRef.current !== requestedKey
          ? winnerProjectId : null
        let clearedAuto = false
        if (preselectCategory) {
          autoCategoryIdRef.current = preselectCategory
        } else if (autoCategoryIdRef.current && categoryIdRef.current === autoCategoryIdRef.current) {
          // No longer unanimous with a category: an auto-preselected category must not linger.
          autoCategoryIdRef.current = null
          applyCategoryId('')
          clearedAuto = true
        } else {
          autoCategoryIdRef.current = null
        }
        if (preselectProject) {
          autoProjectIdRef.current = preselectProject
        } else if (autoProjectIdRef.current && projectIdRef.current === autoProjectIdRef.current) {
          autoProjectIdRef.current = null
          applyProjectId('')
          clearedAuto = true
        } else {
          autoProjectIdRef.current = null
        }
        // Set both in the same tick so the preview never fires with a half-updated pair.
        if (preselectCategory) applyCategoryId(preselectCategory)
        if (preselectProject) applyProjectId(preselectProject)
        if (clearedAuto) {
          setPreview(null)
          setIdempotencyKey(null)
          setPreviewError('')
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
      { transactionIds: selectedIds, targetCategoryId: categoryId, ...(showProjectPicker && projectId ? { projectId } : {}) })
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
  }, [reviewId, categoryId, projectId, showProjectPicker, selectedKey, attempt, receipt])

  function resetPreview() {
    setPreview(null)
    setIdempotencyKey(null)
    setPreviewError('')
  }
  function selectionChanged() {
    resetPreview()
    clearAutoCategory()
    clearAutoProject()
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
  function changeProject(id: string) {
    // Mirror changeCategory: re-picking the same value must invalidate the
    // preview and force a fresh fetch instead of leaving a stale pair.
    const sameProject = id === projectIdRef.current
    resetPreview()
    userPickedProjectForKeyRef.current = selectedIds.join(',')
    autoProjectIdRef.current = null
    applyProjectId(id)
    if (sameProject) setAttempt(n => n + 1)
  }
  function showBatch(index: number) {
    selectionChanged()
    setBatchIndex(Math.max(0, Math.min(index, batches.length - 1)))
  }
  async function confirm() {
    if (!preview || !idempotencyKey || loadingPreview || preview.blockedRows.length > 0 || actions.busy) return
    if (selectedIds.length > BATCH_LIMIT) return
    // Never pair a stale preview with a new category/project pair.
    if (preview.targetCategoryId !== categoryId) return
    const previewProjectId = preview.targetProjectId ?? null
    if (showProjectPicker && projectId && previewProjectId !== projectId) return
    if (showProjectPicker && !projectId && previewProjectId) return
    const commitProjectId = previewProjectId ?? (showProjectPicker && projectId ? projectId : null)
    const appliedProjectName = commitProjectId
      ? (preview.targetProjectName ?? (projectChoices ?? []).find(choice => choice.projectId === commitProjectId)?.name ?? null)
      : null
    // The offer is only sent when the rule check is for exactly the current
    // selection and evaluated every selected row; a stale/incomplete check
    // never blocks the manual category apply, it just drops the offer.
    const checkMatchesSelection = rulesEnabled && offerChecked && ruleCheck?.status === 'ready'
      && ruleCheck.selectedIds.join(',') === selectedIds.join(',')
      && ruleCheckCoversSelection(ruleCheck.data, selectedIds)
      && summarizeRuleCheck(ruleCheck.data, selectedIds).kind === 'none'
    const offerKeyword = checkMatchesSelection ? ruleCheck.data.suggestedKeyword : null
    // All outstanding unselected group rows across batches, not just this
    // page (the server independently derives/verifies the same set).
    const excludedForOffer = pendingRows.filter(row => excludedIds.has(row.id)).map(row => row.id)
    const saved = await actions.approve({
      url: `${actions.base}/category-batch/commit`,
      body: {
        transactionIds: selectedIds, targetCategoryId: categoryId,
        ...(commitProjectId ? { projectId: commitProjectId } : {}),
        expectedVersions: preview.expectedVersions, previewVersion: preview.previewVersion,
        idempotencyKey,
        ...(offerKeyword ? { offerRule: { keyword: offerKeyword, excludedIds: excludedForOffer } } : {}),
      },
    })
    if (saved) {
      setReceiptProjectName(appliedProjectName)
      setAppliedIds(previous => new Set([...previous, ...saved.targetIds, ...selectedIds]))
      setOfferRequested(Boolean(offerKeyword))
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
  const allProjectChoices = projectChoices ?? []
  const standardChoices = allProjectChoices.filter(choice => choice.role === 'STANDARD')
  const builtinChoices = allProjectChoices.filter(choice => choice.role === 'SHARED_OVERHEAD' || choice.role === 'PERSONAL')
  const otherChoices = allProjectChoices.filter(choice => choice.role !== 'STANDARD' && choice.role !== 'SHARED_OVERHEAD' && choice.role !== 'PERSONAL')
  const selectedProjectName = projectId
    ? (preview?.targetProjectName ?? allProjectChoices.find(choice => choice.projectId === projectId)?.name ?? null)
    : null
  // Built-in destinations (Personal / overhead) are assignments, never a property/client.
  const selectedProjectRole = projectId
    ? allProjectChoices.find(choice => choice.projectId === projectId)?.role ?? null
    : null
  const selectedIsBuiltin = selectedProjectRole === 'PERSONAL' || selectedProjectRole === 'SHARED_OVERHEAD'
  const applyTerm = selectedIsBuiltin ? 'assignment' : termSingular

  if (receipt) {
    const undecidedAfter = typeof receipt.afterState.undecidedAssignmentCount === 'number'
      ? receipt.afterState.undecidedAssignmentCount : 0
    const appliedNow = new Set([...appliedIds, ...receipt.targetIds])
    const pendingAfter = item.rows.filter(row => !appliedNow.has(row.id))
    const hasNextBatch = isBatchedGroup && pendingAfter.some(row => !excludedIds.has(row.id))
    function nextBatch() {
      // Auto-preselected picks belong to the chunk just applied; they must not
      // carry into the next chunk before its own rule check returns. Genuine
      // manual picks (auto refs already null) are kept.
      clearAutoCategory()
      clearAutoProject()
      setReceipt(null)
      setReceiptProjectName(null)
      setOfferRequested(false)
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
    // Only a pending offer stored on the saved receipt earns the panel.
    const savedOfferKeyword = pendingRuleOfferKeyword(receipt.afterState)
    const showOfferPanel = rulesEnabled && Boolean(savedOfferKeyword)
    return (
      <ReviewSheet title="Category receipt" description={item.reason} onClose={onClose}>
        <div role="status" className="space-y-2 rounded-lg border bg-muted/30 p-3">
          <p className="font-medium">{receipt.summary}</p>
          <p>{receiptProjectName
            ? 'The category and assignment were saved and a receipt was recorded. You can correct them from the receipts list.'
            : 'The category was saved and a receipt was recorded. You can correct it from the receipts list.'}</p>
        </div>
        {!receiptProjectName && undecidedAfter > 0 && (
          <p role="status" className="rounded border border-amber-500 p-2 text-amber-900">
            Assignment is unchanged. {undecidedAfter} {undecidedAfter === 1 ? 'entry is' : 'entries are'} still Unassigned
            and excluded from business measures. Choose an assignment or defer them in Review.
          </p>
        )}
        {rulesEnabled && offerRequested && !savedOfferKeyword && <p role="status" className="rounded-lg border bg-muted/30 p-3 text-muted-foreground">No future-import rule was offered. The entries may no longer qualify. Your category is saved.</p>}
        {showOfferPanel && savedOfferKeyword && (
          <RuleOfferPanel
            reviewId={reviewId}
            receiptId={receipt.id}
            businessType={businessType}
            projectName={receiptProjectName}
            projectChoices={showProjectPicker ? projectChoices : undefined}
            keyword={savedOfferKeyword}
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
          {actions.busy ? 'Saving…' : preview ? (showProjectPicker && projectId
            ? `Apply category and ${applyTerm} to ${preview.eligibleCount} ${preview.eligibleCount === 1 ? 'entry' : 'entries'}`
            : `Apply to ${preview.eligibleCount} ${preview.eligibleCount === 1 ? 'entry' : 'entries'}`) : 'Apply category'}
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
      {showProjectPicker && (
        <div className="min-w-0 space-y-2">
          <label className="block text-sm font-medium" htmlFor={`project-${item.itemKey}`}>
            {termLabel} <span className="font-normal text-muted-foreground">(optional)</span>
          </label>
          <select id={`project-${item.itemKey}`} className={`${field} max-w-full`} value={projectId}
            disabled={actions.busy} onChange={event => changeProject(event.target.value)}
            aria-label={`${termLabel} (optional)`}>
            <option value="">Leave for later</option>
            {standardChoices.length > 0 && (
              <optgroup label={terms?.sidebarSectionLabel ?? termLabel}>
                {standardChoices.map(choice => (
                  <option key={choice.projectId} value={choice.projectId}>
                    {businessType ? choiceLabel(choice, businessType) : choice.name}
                  </option>
                ))}
              </optgroup>
            )}
            {(builtinChoices.length > 0 || otherChoices.length > 0) && (
              <optgroup label="Other assignments">
                {[...builtinChoices, ...otherChoices].map(choice => (
                  <option key={choice.projectId} value={choice.projectId}>
                    {businessType ? choiceLabel(choice, businessType) : choice.name}
                  </option>
                ))}
              </optgroup>
            )}
          </select>
          {terms && standardChoices.length === 0 && (
            <p>
              <a className="inline-flex min-h-11 items-center underline" href={terms.addHref} target="_blank" rel="noreferrer">
                + Add {terms.entitySingular}
              </a>
            </p>
          )}
        </div>
      )}
      {rulesEnabled && (
        <RuleCheckSummary
          state={ruleCheck}
          rows={batchRows}
          categoryId={categoryId}
          projectId={showProjectPicker ? projectId : undefined}
          autoPreselectedProject={showProjectPicker && Boolean(projectId) && autoProjectIdRef.current === projectId}
          projectChoices={showProjectPicker ? projectChoices : undefined}
          businessType={businessType}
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
            {showProjectPicker && (preview.targetProjectName ?? selectedProjectName) ? ` · ${preview.targetProjectName ?? selectedProjectName}` : ''}
          </p>
          {showProjectPicker && (preview.reassignCount ?? 0) > 0 && (
            <p className="text-muted-foreground">
              {preview.reassignCount} already-assigned {(preview.reassignCount ?? 0) === 1 ? 'entry' : 'entries'} will move
              {preview.targetProjectName ?? selectedProjectName ? ` to ${preview.targetProjectName ?? selectedProjectName}` : ''}.
            </p>
          )}
          {preview.impact?.map(c => (
            <p key={c.closeId} className="text-muted-foreground">Affected draft close: tax year {c.taxYear}</p>
          ))}
          {(preview.pendingSuggestionCount ?? 0) > 0 && (
            <p className="text-muted-foreground">
              Pending payment suggestions: {preview.pendingSuggestionCount}. Check them again after assigning.
            </p>
          )}
          <p className="text-muted-foreground">
            {preview.excludedCount} {preview.excludedCount === 1 ? 'entry' : 'entries'} excluded.
            {preview.blockedRows.length > 0 && ` ${preview.blockedRows.length} selected ${preview.blockedRows.length === 1 ? 'entry is' : 'entries are'} blocked — uncheck ${preview.blockedRows.length === 1 ? 'it' : 'them'} to continue.`}
          </p>
          {preview.undecidedAssignmentCount > 0 && !projectId && (
            <p className="text-amber-900">
              {showProjectPicker ? (
                <>Category only: assignment stays Unassigned for {preview.undecidedAssignmentCount} selected
                  {preview.undecidedAssignmentCount === 1 ? ' entry' : ' entries'}. You can pick a {termSingular} above
                  or leave it for later — they remain open in Undecided assignment after this change.</>
              ) : (
                <>Category only: assignment stays Unassigned for {preview.undecidedAssignmentCount} selected
                  {preview.undecidedAssignmentCount === 1 ? ' entry' : ' entries'}. They remain open in Undecided assignment after this change.</>
              )}
            </p>
          )}
        </div>
      )}
    </ReviewSheet>
  )
}
