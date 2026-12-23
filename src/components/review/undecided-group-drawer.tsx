'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { AssignmentBatchChoicesSchema, AssignmentBatchPreviewSchema, RuleCheckSchema,
  type AssignmentBatchChoices, type AssignmentBatchPreview, type ReceiptData, type ReviewItem } from '@/lib/domain/review-schemas'
import { reviewError, reviewRequest } from '@/lib/domain/review-client'
import { fmtMoney, sum } from '@/lib/money'
import type { BusinessType } from '@/lib/business-type'
import type { ReviewActions } from './hooks/use-financial-review'
import { ReviewSheet } from './review-sheet'
import { AssignmentDestinationChoices } from './assignment-batch-dialog'
import { moneyText } from './format'
import { BATCH_LIMIT, batchPosition, chunkBatches } from './batches'
import { RuleCheckSummary, ruleCheckCoversSelection, summarizeRuleCheck, type RuleCheckState } from './rule-check-summary'
import { RuleOfferPanel } from './rule-offer-panel'
import { button, primary } from './styles'

/** Panel keyword only from a server-stored pending offer on the saved receipt — never a client expectation. */
export function pendingRuleOfferKeyword(afterState: unknown): string | null {
  if (!afterState || typeof afterState !== 'object') return null
  const offer = (afterState as { ruleOffer?: unknown }).ruleOffer
  if (!offer || typeof offer !== 'object' || Array.isArray(offer)) return null
  const { status, keyword } = offer as { status?: unknown; keyword?: unknown }
  return status === 'pending' && typeof keyword === 'string' && keyword.trim().length > 0 ? keyword : null
}

export function UndecidedGroupDrawer({
  reviewId, item, businessType, actions, error, onClose, onNext, onViewReceipt,
  rulesEnabled: rulesEnabledProp, features, onOfferResolved, projectChoices,
}: {
  reviewId: string
  item: ReviewItem
  businessType: BusinessType
  actions: ReviewActions
  error: string
  onClose: () => void
  onNext?: () => void
  onViewReceipt?: () => void
  rulesEnabled?: boolean
  features?: { rules?: boolean }
  onOfferResolved?: () => void | Promise<void>
  projectChoices?: { projectId: string; name: string; role: string }[]
}) {
  const rulesEnabled = rulesEnabledProp ?? features?.rules ?? false
  const base = `/api/reviews/${encodeURIComponent(reviewId)}/assignment-batch`
  const [initialRowCount] = useState(() => item.rows.length)
  const isBatchedGroup = initialRowCount > BATCH_LIMIT
  // Applied rows stay applied across stale reloads; unchecked rows stay excluded across batches.
  const [appliedIds, setAppliedIds] = useState<Set<string>>(new Set())
  const [excludedIds, setExcludedIds] = useState<Set<string>>(new Set())
  const pendingRows = useMemo(() => item.rows.filter(row => !appliedIds.has(row.id)), [item.rows, appliedIds])
  const batches = useMemo(() => chunkBatches(pendingRows, BATCH_LIMIT), [pendingRows])
  const [batchIndex, setBatchIndex] = useState(0)
  const safeBatchIndex = Math.min(batchIndex, Math.max(0, batches.length - 1))
  const batchRows = useMemo(() => batches[safeBatchIndex] ?? [], [batches, safeBatchIndex])
  const [initialBatches] = useState(() => chunkBatches(item.rows.map(row => row.id)))
  const completedBatchCount = useMemo(() => initialBatches.filter(batch => batch.every(id => appliedIds.has(id))).length, [initialBatches, appliedIds])
  const { current: displayBatch, total: totalBatchCount } = batchPosition(safeBatchIndex, completedBatchCount, batches.length)
  const selectedRows = useMemo(() => batchRows.filter(row => !excludedIds.has(row.id)), [batchRows, excludedIds])
  const selectedIds = useMemo(() => selectedRows.map(row => row.id), [selectedRows])
  const selectedKey = selectedIds.join(',')
  const selectedTotal = useMemo(() => fmtMoney(sum(selectedRows.map(row => row.amount))), [selectedRows])

  const [choices, setChoices] = useState<AssignmentBatchChoices | null>(null)
  const [choicesError, setChoicesError] = useState('')
  const [choicesAttempt, setChoicesAttempt] = useState(0)
  const [choiceId, setChoiceId] = useState<string | null | undefined>(undefined)
  const [preview, setPreview] = useState<AssignmentBatchPreview | null>(null)
  const [previewError, setPreviewError] = useState('')
  const [loadingPreview, setLoadingPreview] = useState(false)
  const [previewAttempt, setPreviewAttempt] = useState(0)
  const [idempotencyKey, setIdempotencyKey] = useState<string | null>(null)
  const [receipt, setReceipt] = useState<ReceiptData | null>(null)
  const [receiptProjectName, setReceiptProjectName] = useState<string | null>(null)
  const [offerResolved, setOfferResolved] = useState(false)
  const [offerRequested, setOfferRequested] = useState(false)

  // Rule offers need a STANDARD destination + one shared category; built-ins/Unassigned assign manually only.
  const selectedChoice = choiceId === undefined ? undefined : (choices?.choices ?? []).find(choice => choice.projectId === choiceId)
  const realDestination = Boolean(choiceId) && selectedChoice?.role === 'STANDARD'
  const selectedCategory = selectedRows[0]?.category ?? null
  const categoryEligible = selectedRows.length > 0 && selectedCategory !== null && selectedRows.every(row => row.category === selectedCategory && !row.legacy)
  const ruleCheckEligible = rulesEnabled && realDestination && categoryEligible

  const [ruleCheck, setRuleCheck] = useState<RuleCheckState | null>(null)
  const [ruleCheckAttempt, setRuleCheckAttempt] = useState(0)
  const [offerChecked, setOfferChecked] = useState(false)
  const ruleCheckSeqRef = useRef(0)

  useEffect(() => {
    let active = true
    setChoicesError('')
    reviewRequest(`${base}/preview`, AssignmentBatchChoicesSchema)
      .then(data => { if (active) setChoices(data) })
      .catch(e => { if (active) setChoicesError(reviewError(e)) })
    return () => { active = false }
  }, [base, choicesAttempt])

  useEffect(() => {
    if (receipt) return
    if (!ruleCheckEligible || selectedIds.length === 0) {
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
      })
      .catch(() => {
        if (!active || seq !== ruleCheckSeqRef.current) return
        setRuleCheck({ status: 'failed' })
        setOfferChecked(false)
      })
    return () => { active = false }
    // selectedKey tracks membership, not array identity. choiceId: switching STANDARD destinations keeps the boolean eligibility true, so without it the cleared check would never refetch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ruleCheckEligible, choiceId, actions.base, selectedKey, ruleCheckAttempt, receipt])

  useEffect(() => {
    if (receipt) return
    if (choiceId === undefined || selectedIds.length === 0) {
      setLoadingPreview(false)
      setPreview(null)
      return
    }
    let active = true
    setLoadingPreview(true)
    setPreviewError('')
    reviewRequest(`${base}/preview`, AssignmentBatchPreviewSchema, { transactionIds: selectedIds, projectId: choiceId })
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
  }, [base, choiceId, selectedKey, previewAttempt, receipt])

  function resetPreview() {
    setPreview(null)
    setIdempotencyKey(null)
    setPreviewError('')
  }
  function selectionChanged() {
    resetPreview()
    setRuleCheck(null)
    setOfferChecked(false)
    // Bumps guarantee a refetch even when no dep changes (unchanged subset, same destination); otherwise the cleared preview/check would never return. Changed deps batch into the same run.
    setPreviewAttempt(n => n + 1)
    setRuleCheckAttempt(n => n + 1)
  }
  function toggle(id: string) {
    selectionChanged()
    setExcludedIds(previous => {
      const next = new Set(previous)
      if (next.has(id)) next.delete(id); else next.add(id)
      return next
    })
  }
  function uncheckIds(ids: string[]) {
    selectionChanged()
    setExcludedIds(previous => new Set([...previous, ...ids]))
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
  function changeChoice(id: string | null) {
    selectionChanged()
    setChoiceId(id)
  }
  function showBatch(index: number) {
    selectionChanged()
    setBatchIndex(Math.max(0, Math.min(index, batches.length - 1)))
  }
  async function confirm() {
    if (!preview || !idempotencyKey || loadingPreview || preview.blockedRows.length > 0 || actions.busy) return
    if (choiceId === undefined || selectedIds.length > BATCH_LIMIT) return
    if (preview.totalSelected !== selectedIds.length) return
    if (preview.targetProjectId !== choiceId) return
    // Send the offer only for an exact-selection, no-winner check; a stale/failed check drops it without blocking assignment. Display later depends solely on the saved pending offer.
    const checkMatchesSelection = ruleCheckEligible && offerChecked && ruleCheck?.status === 'ready'
      && ruleCheck.selectedIds.join(',') === selectedIds.join(',')
      && ruleCheckCoversSelection(ruleCheck.data, selectedIds)
      && summarizeRuleCheck(ruleCheck.data, selectedIds).kind === 'none'
    const offerKeyword = checkMatchesSelection ? ruleCheck.data.suggestedKeyword : null
    const excludedForOffer = pendingRows.filter(row => excludedIds.has(row.id)).map(row => row.id)
    const saved = await actions.approve({
      url: `${base}/commit`,
      body: {
        transactionIds: selectedIds, projectId: preview.targetProjectId,
        expectedVersions: preview.expectedVersions, previewVersion: preview.previewVersion,
        idempotencyKey,
        ...(offerKeyword ? { offerRule: { keyword: offerKeyword, excludedIds: excludedForOffer } } : {}),
      },
    })
    if (saved) {
      setReceiptProjectName(preview.targetName)
      setAppliedIds(previous => new Set([...previous, ...saved.targetIds, ...selectedIds]))
      setOfferResolved(false)
      setOfferRequested(Boolean(offerKeyword))
      setReceipt(saved)
    }
  }
  async function setDisposition(disposition: 'OPEN' | 'DEFERRED' | 'DISMISSED') {
    if (actions.busy) return
    const saved = await actions.patch({ itemKey: item.itemKey, itemType: item.itemType, disposition, version: item.version }, '/items')
    // Reopening stays on the item; only defer/dismiss advance.
    if (saved && disposition !== 'OPEN' && onNext) onNext()
  }

  const recoveryText = 'Nothing was applied and your selection is unchanged. Fix the problem above, then try again.'
  const blocked = new Map((preview?.blockedRows ?? []).map(row => [row.id, row.reason]))
  const blockedIds = preview?.blockedRows.map(row => row.id) ?? []
  const canConfirm = choiceId !== undefined && !!preview && !loadingPreview && !!idempotencyKey && preview.blockedRows.length === 0
    && preview.eligibleCount > 0 && preview.totalSelected === selectedIds.length && preview.targetProjectId === choiceId && !actions.busy

  if (receipt) {
    const appliedNow = new Set([...appliedIds, ...receipt.targetIds])
    const pendingAfter = item.rows.filter(row => !appliedNow.has(row.id))
    const hasNextBatch = isBatchedGroup && pendingAfter.some(row => !excludedIds.has(row.id))
    function nextBatch() {
      setReceipt(null)
      setReceiptProjectName(null)
      setOfferRequested(false)
      setOfferResolved(false)
      setOfferChecked(false)
      setRuleCheck(null)
      resetPreview()
      setBatchIndex(0)
      // Force a fresh preview for the carried destination on the next batch.
      setPreviewAttempt(n => n + 1)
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
      <ReviewSheet title="Assignment receipt" description={item.reason} onClose={onClose}>
        <div role="status" className="space-y-2 rounded-lg border bg-muted/30 p-3">
          <p className="font-medium">{receipt.summary}</p>
          <p>The assignment was saved and a receipt was recorded. You can correct it from the receipts list.</p>
        </div>
        {rulesEnabled && offerRequested && !savedOfferKeyword && <p role="status" className="rounded-lg border bg-muted/30 p-3 text-muted-foreground">No future-import rule was offered. The entries may no longer qualify. Your assignment is saved.</p>}
        {showOfferPanel && savedOfferKeyword && (
          <RuleOfferPanel
            reviewId={reviewId}
            receiptId={receipt.id}
            businessType={businessType}
            projectName={receiptProjectName}
            projectChoices={projectChoices}
            keyword={savedOfferKeyword}
            hideIncludeProjectOptOut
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
    <ReviewSheet title="Choose one assignment for this group" description={item.reason} onClose={onClose}
      footer={<>
        <button type="button" className={button} disabled={actions.busy} onClick={onClose}>Back</button>
        <button type="button" className={button} disabled={actions.busy} onClick={() => void setDisposition(item.disposition === 'DEFERRED' ? 'OPEN' : 'DEFERRED')}>
          {item.disposition === 'DEFERRED' ? 'Reopen item' : 'Skip for now'}
        </button>
        {item.disposition !== 'DISMISSED' && <button type="button" className={button} disabled={actions.busy} onClick={() => void setDisposition('DISMISSED')}>Dismiss</button>}
        <button type="button" className={primary} disabled={!canConfirm} onClick={confirm}>
          {actions.busy ? 'Saving…' : preview ? `Apply to ${preview.eligibleCount} ${preview.eligibleCount === 1 ? 'entry' : 'entries'}` : 'Apply assignment'}
        </button>
      </>}>
      <p className="text-muted-foreground">
        {isBatchedGroup
          ? <>Batch {displayBatch} of {totalBatchCount} · showing {batchRows.length} of {pendingRows.length} remaining entries.</>
          : <>{pendingRows.length} {pendingRows.length === 1 ? 'entry' : 'entries'} · {moneyText(item.currency, item.totalAmount)}.</>}
        {' '}{selectedIds.length} selected · {moneyText(item.currency, selectedTotal)} selected. Uncheck any entry that should not receive this assignment.
      </p>
      {isBatchedGroup && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium">Batch {displayBatch} of {totalBatchCount}</span>
          <button type="button" className={button} disabled={safeBatchIndex === 0 || actions.busy} onClick={() => showBatch(safeBatchIndex - 1)}>Previous batch</button>
          <button type="button" className={button} disabled={safeBatchIndex >= batches.length - 1 || actions.busy} onClick={() => showBatch(safeBatchIndex + 1)}>Next batch</button>
        </div>
      )}
      {choicesError && <p role="alert" className="text-destructive">{choicesError} <button type="button" className={button} onClick={() => setChoicesAttempt(n => n + 1)}>Retry</button></p>}
      {!choices && !choicesError && <p role="status">Loading destinations…</p>}
      {choices && (
        <AssignmentDestinationChoices choices={choices.choices} businessType={businessType}
          value={choiceId} onChange={changeChoice} disabled={actions.busy}
          name="undecided-group-destination" onRefreshChoices={() => setChoicesAttempt(n => n + 1)} />
      )}
      {ruleCheckEligible && (
        <RuleCheckSummary
          state={ruleCheck}
          rows={batchRows}
          categoryId=""
          projectId={choiceId ?? undefined}
          projectChoices={projectChoices}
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
                    {row.category ? ` · ${row.category}` : ' · No category selected'}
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
      {previewError && <p role="alert" className="text-destructive">{previewError} {recoveryText} <button type="button" className={button} onClick={() => setPreviewAttempt(n => n + 1)}>Retry</button></p>}
      {error && <p role="alert" className="text-destructive">{error} {recoveryText}</p>}
      {choiceId === undefined && <p className="text-muted-foreground">Choose a destination to preview how many entries and what total will change.</p>}
      {choiceId !== undefined && selectedIds.length === 0 && <p className="text-muted-foreground">Select at least one entry.</p>}
      {loadingPreview && <p role="status">Checking selected entries…</p>}
      {preview && !loadingPreview && (
        <div role="status" className="space-y-2 rounded-lg border bg-muted/30 p-3">
          <p className="font-medium">{preview.eligibleCount} of {preview.totalSelected} {preview.totalSelected === 1 ? 'entry' : 'entries'} → {preview.targetName}</p>
          {preview.currencyTotals.map(total => (
            <p key={total.currency}>{total.count} {total.count === 1 ? 'entry' : 'entries'} · {moneyText(total.currency, total.totalAmount)}</p>
          ))}
          {preview.blockedRows.length > 0 && (
            <div className="space-y-1">
              <p className="text-destructive">{preview.blockedRows.length} selected {preview.blockedRows.length === 1 ? 'entry is' : 'entries are'} blocked — uncheck {preview.blockedRows.length === 1 ? 'it' : 'them'} to continue:</p>
              <ul className="space-y-1">
                {preview.blockedRows.map(row => <li key={row.id} className="min-w-0">{row.description}: {row.reason}</li>)}
              </ul>
              <button type="button" className={button} disabled={actions.busy} onClick={() => uncheckIds(blockedIds)}>
                Uncheck {blockedIds.length} blocked {blockedIds.length === 1 ? 'entry' : 'entries'}
              </button>
            </div>
          )}
          {preview.impact.map(c => <p key={c.closeId}>Affected draft close: tax year {c.taxYear}</p>)}
          {preview.pendingSuggestionCount > 0 && <p>Pending payment suggestions: {preview.pendingSuggestionCount}. Check them again after assigning.</p>}
        </div>
      )}
    </ReviewSheet>
  )
}
