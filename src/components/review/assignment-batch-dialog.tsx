'use client'

import { useEffect, useState } from 'react'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import {
  AssignmentBatchChoicesSchema, AssignmentBatchPreviewSchema,
  type AssignmentBatchChoices, type AssignmentBatchPreview, type ReceiptData,
} from '@/lib/domain/review-schemas'
import { reviewError, reviewRequest } from '@/lib/domain/review-client'
import { getTerminology } from '@/lib/terminology'
import type { BusinessType } from '@/lib/business-type'
import type { ReviewActions } from './hooks/use-financial-review'
import { moneyText } from './format'
import { BATCH_LIMIT } from './batches'
import { actions as actionRow, button, primary } from './styles'

type BatchChoice = AssignmentBatchChoices['choices'][number]

export function choiceLabel(choice: { projectId: string | null; name: string; role: string | null }, businessType: BusinessType) {
  if (choice.projectId === null) return businessType === 'personal' ? 'No project' : 'Unassigned'
  if (choice.role === 'PERSONAL') {
    return choice.name.toLowerCase() === 'personal' ? 'Mark as personal' : `Mark as personal · ${choice.name}`
  }
  return choice.name
}

export function AssignmentDestinationChoices({ choices, businessType, value, onChange, disabled, name, onRefreshChoices }: {
  choices: BatchChoice[]
  businessType: BusinessType
  value: string | null | undefined
  onChange: (projectId: string | null) => void
  disabled?: boolean
  name: string
  onRefreshChoices?: () => void
}) {
  const terms = getTerminology(businessType)
  const standard = choices.filter(choice => choice.role === 'STANDARD')
  const other = choices.filter(choice => choice.projectId !== null && choice.role !== 'STANDARD')
  const none = choices.filter(choice => choice.projectId === null)
  const radioGroup = (legend: string, list: BatchChoice[]) => list.length > 0 && (
    <fieldset className="space-y-1.5">
      {legend && <legend className="text-sm font-medium">{legend}</legend>}
      {list.map(choice => (
        <label key={choice.projectId ?? 'none'} className="flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border px-3 py-2">
          <input type="radio" name={name} className="size-5 shrink-0"
            checked={value === choice.projectId} onChange={() => onChange(choice.projectId)} disabled={disabled} />
          <span className="min-w-0">{choiceLabel(choice, businessType)}</span>
        </label>
      ))}
    </fieldset>
  )
  return (
    <>
      {radioGroup(terms?.sidebarSectionLabel ?? 'Assignments', standard)}
      {radioGroup('Other assignments', other)}
      {radioGroup('', none)}
      {terms && (
        <p>
          <a className="inline-flex min-h-11 items-center underline" href={terms.addHref} target="_blank" rel="noreferrer">
            + Add {terms.entitySingular}
          </a>
          {onRefreshChoices && (
            <>
              {' · '}
              <button type="button" className="min-h-11 underline" onClick={onRefreshChoices}>Refresh choices</button>
            </>
          )}
        </p>
      )}
    </>
  )
}

export function AssignmentBatchDialog({
  reviewId, businessType, selectedIds, actions, onDeselect, onDone, onClose, onViewReceipt,
}: {
  reviewId: string
  businessType: BusinessType
  selectedIds: string[]
  actions: ReviewActions
  onDeselect: (ids: string[]) => void
  onDone: () => void
  onClose: () => void
  onViewReceipt?: () => void
}) {
  const overLimit = selectedIds.length > BATCH_LIMIT
  const base = `/api/reviews/${encodeURIComponent(reviewId)}/assignment-batch`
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
  const selectedKey = selectedIds.join(',')
  // Clear the previous preview synchronously when the selection changes, so
  // confirm can never pair new ids with the old previewVersion/key.
  const [previousSelectedKey, setPreviousSelectedKey] = useState(selectedKey)
  if (previousSelectedKey !== selectedKey) {
    setPreviousSelectedKey(selectedKey)
    if (preview) setPreview(null)
    if (idempotencyKey) setIdempotencyKey(null)
    if (previewError) setPreviewError('')
  }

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
    if (overLimit) {
      setLoadingPreview(false)
      setPreview(null)
      return
    }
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
  }, [base, choiceId, selectedKey, previewAttempt, receipt, overLimit])

  function changeChoice(id: string | null) {
    setPreview(null)
    setIdempotencyKey(null)
    setPreviewError('')
    setChoiceId(id)
  }

  async function confirm() {
    if (overLimit) return
    if (!preview || preview.totalSelected !== selectedIds.length) return
    if (!idempotencyKey || loadingPreview || preview.blockedRows.length > 0 || preview.eligibleCount === 0 || actions.busy) return
    const saved = await actions.approve({
      url: `${base}/commit`,
      body: {
        transactionIds: selectedIds, projectId: preview.targetProjectId,
        expectedVersions: preview.expectedVersions, previewVersion: preview.previewVersion,
        idempotencyKey,
      },
    })
    if (saved) setReceipt(saved)
  }

  const blockedIds = preview?.blockedRows.map(row => row.id) ?? []
  const canConfirm = !overLimit && !!preview && !loadingPreview && !!idempotencyKey && preview.blockedRows.length === 0
    && preview.eligibleCount > 0 && !actions.busy

  return (
    <Dialog open onOpenChange={next => {
      if (next || actions.busy) return
      if (receipt) onDone(); else onClose()
    }}>
      <DialogContent className="max-h-[90dvh] w-[calc(100%-2rem)] space-y-4 overflow-auto text-sm [overflow-wrap:anywhere]">
        {receipt ? (
          <>
            <DialogTitle>Assignment receipt</DialogTitle>
            <DialogDescription>One destination was applied to the selected entries.</DialogDescription>
            <div role="status" className="space-y-2 rounded-lg border bg-muted/30 p-3">
              <p className="font-medium">{receipt.summary}</p>
              <p>The assignment was saved and a receipt was recorded. You can correct it from the receipts list.</p>
            </div>
            <div className={actionRow}>
              {onViewReceipt && <button type="button" className={button} onClick={onViewReceipt}>View receipt</button>}
              <button type="button" className={primary} onClick={onDone}>Done</button>
            </div>
          </>
        ) : (
          <>
            <DialogTitle>Assign selected entries</DialogTitle>
            <DialogDescription>
              {selectedIds.length} {selectedIds.length === 1 ? 'entry' : 'entries'} selected. Choose one destination; nothing
              changes until you confirm the preview.
            </DialogDescription>
            {overLimit && (
              <p role="alert" className="text-destructive">
                At most {BATCH_LIMIT} entries can be assigned at once. {selectedIds.length} entries are selected — deselect some entries in the queue, then try again.
              </p>
            )}
            {choicesError && (
              <p role="alert" className="text-destructive">{choicesError}{' '}
                <button type="button" className={button} onClick={() => setChoicesAttempt(n => n + 1)}>Retry</button>
              </p>
            )}
            {!choices && !choicesError && <p role="status">Loading destinations…</p>}
            {choices && selectedIds.length === 0 && (
              <p role="status" className="text-muted-foreground">No entries are selected. Close this dialog to pick entries in Undecided assignment.</p>
            )}
            {choices && selectedIds.length > 0 && (
              <AssignmentDestinationChoices choices={choices.choices} businessType={businessType}
                value={choiceId} onChange={changeChoice} disabled={actions.busy}
                name="assignment-batch-destination" onRefreshChoices={() => setChoicesAttempt(n => n + 1)} />
            )}
            {previewError && (
              <p role="alert" className="text-destructive">{previewError}{' '}
                <button type="button" className={button} onClick={() => setPreviewAttempt(n => n + 1)}>Retry</button>
              </p>
            )}
            {loadingPreview && <p role="status">Checking selected entries…</p>}
            {preview && !loadingPreview && (
              <div role="status" className="space-y-2 rounded-lg border bg-muted/30 p-3">
                <p className="font-medium">
                  {preview.eligibleCount} of {preview.totalSelected} {preview.totalSelected === 1 ? 'entry' : 'entries'} → {preview.targetName}
                </p>
                {preview.currencyTotals.map(total => (
                  <p key={total.currency}>{total.count} {total.count === 1 ? 'entry' : 'entries'} · {moneyText(total.currency, total.totalAmount)}</p>
                ))}
                {preview.blockedRows.length > 0 && (
                  <div className="space-y-1">
                    <p className="text-destructive">
                      {preview.blockedRows.length} selected {preview.blockedRows.length === 1 ? 'entry is' : 'entries are'} blocked — uncheck
                      {preview.blockedRows.length === 1 ? ' it' : ' them'} to continue:
                    </p>
                    <ul className="space-y-1">
                      {preview.blockedRows.map(row => (
                        <li key={row.id} className="min-w-0">{row.description}: {row.reason}</li>
                      ))}
                    </ul>
                    <button type="button" className={button} disabled={actions.busy} onClick={() => onDeselect(blockedIds)}>
                      Uncheck {blockedIds.length} blocked {blockedIds.length === 1 ? 'entry' : 'entries'}
                    </button>
                  </div>
                )}
                {preview.impact.length > 0 && preview.impact.map(c => (
                  <p key={c.closeId}>Affected draft close: tax year {c.taxYear}</p>
                ))}
                {preview.pendingSuggestionCount > 0 && (
                  <p>Pending payment suggestions: {preview.pendingSuggestionCount}. Check them again after assigning.</p>
                )}
              </div>
            )}
            <div className={actionRow}>
              <button type="button" className={button} disabled={actions.busy} onClick={onClose}>Cancel</button>
              <button type="button" className={primary} disabled={!canConfirm} onClick={confirm}>
                {actions.busy ? 'Saving…' : preview ? `Apply to ${preview.eligibleCount} ${preview.eligibleCount === 1 ? 'entry' : 'entries'}` : 'Apply assignment'}
              </button>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}
