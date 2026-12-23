'use client'

import { useRef, useState } from 'react'
import { RentPreviewSchema, type ReceiptData, type RentPreview, type ReviewItem } from '@/lib/domain/review-schemas'
import { reviewError, reviewRequest } from '@/lib/domain/review-client'
import type { BusinessType } from '@/lib/business-type'
import type { ReviewActions } from './hooks/use-financial-review'
import { ReviewAssignmentControl } from './review-assignment-control'
import { ReviewSheet } from './review-sheet'
import { conflictList, conflictText, dispositionLabels, moneyText } from './format'
import { chargeStatusLabels, emptyRentSelection, optionKey, rentCommitBody, rentPreviewBody, rentSelectionIssue, selectRentOption, selectRentPurpose, type RentPurpose, type RentSelection } from './rent-decision'
import { button, primary, actions as actionRow } from './styles'

export function RentDecisionDrawer({
  reviewId, item, businessType, actions, error, onChanged, onClose, onNext, onViewReceipt,
}: {
  reviewId: string
  item: ReviewItem
  businessType: BusinessType
  actions: ReviewActions
  error: string
  onChanged: () => void | Promise<void>
  onClose: () => void
  onNext?: () => void
  onViewReceipt?: () => void
}) {
  const candidate = item.candidate
  const options = candidate?.options ?? []
  const [selection, setSelection] = useState<RentSelection>(emptyRentSelection)
  const [preview, setPreview] = useState<RentPreview | null>(null)
  const [previewError, setPreviewError] = useState('')
  const [loadingPreview, setLoadingPreview] = useState(false)
  const [idempotencyKey, setIdempotencyKey] = useState<string | null>(null)
  const [confirmedRefundable, setConfirmedRefundable] = useState(false)
  const [receipt, setReceipt] = useState<ReceiptData | null>(null)
  const previewSeqRef = useRef(0)
  const row = item.rows[0]
  const selectedOption = options.find(option => optionKey(option) === selection.optionKey)
  const issue = selectedOption ? rentSelectionIssue(selectedOption, selection) : 'Choose a property and unit.'
  const needsAssignment = candidate?.status === 'NEEDS_ASSIGNMENT'

  function resetPreview() {
    previewSeqRef.current += 1
    setLoadingPreview(false)
    setPreview(null)
    setIdempotencyKey(null)
    setPreviewError('')
    setConfirmedRefundable(false)
  }
  function chooseOption(key: string) {
    if (needsAssignment) return
    resetPreview()
    setSelection(previous => selectRentOption(previous, key))
  }
  function choosePurpose(purpose: RentPurpose, invoiceId: string | null = null) {
    resetPreview()
    setSelection(previous => selectRentPurpose(previous, purpose, invoiceId))
  }
  async function loadPreview() {
    if (!candidate || !selectedOption || !selection.purpose || issue || loadingPreview || actions.busy) return
    const seq = ++previewSeqRef.current
    setLoadingPreview(true)
    setPreviewError('')
    try {
      const data = await reviewRequest(`/api/reviews/${encodeURIComponent(reviewId)}/rent-decision/preview`, RentPreviewSchema,
        rentPreviewBody(candidate.transactionId, selectedOption, selection.purpose, selection.invoiceId))
      if (seq !== previewSeqRef.current) return
      setPreview(data)
      setIdempotencyKey(crypto.randomUUID())
      setConfirmedRefundable(false)
    } catch (e) {
      if (seq !== previewSeqRef.current) return
      setPreview(null)
      setIdempotencyKey(null)
      setPreviewError(reviewError(e))
    } finally {
      if (seq === previewSeqRef.current) setLoadingPreview(false)
    }
  }
  async function confirm() {
    if (!preview || !idempotencyKey || !selection.purpose || actions.busy) return
    if (selection.purpose === 'REFUNDABLE_DEPOSIT' && !confirmedRefundable) return
    const saved = await actions.approve({
      url: `${actions.base}/rent-decision/commit`,
      body: rentCommitBody(preview, selection.purpose, item.itemKey, idempotencyKey),
    })
    if (saved) setReceipt(saved)
  }
  async function setDisposition(disposition: 'OPEN' | 'DEFERRED' | 'DISMISSED') {
    if (actions.busy) return
    const saved = await actions.patch({ itemKey: item.itemKey, itemType: item.itemType, disposition, version: item.version }, '/items')
    // Reopening stays on the item; only defer/dismiss advance.
    if (saved && disposition !== 'OPEN' && onNext) onNext()
  }
  const possibleRepeat = item.reason.includes('Possible repeat')

  if (receipt) {
    return (
      <ReviewSheet title="Decision receipt" description={item.reason} onClose={onClose}>
        <div role="status" className="space-y-2 rounded-lg border bg-muted/30 p-3">
          <p className="font-medium">{receipt.summary}</p>
          <p>No one was contacted. The bank record is unchanged, and you can correct this from the receipts list.</p>
        </div>
        <div className="flex flex-wrap justify-end gap-2">
          {onViewReceipt && <button type="button" className={button} onClick={onViewReceipt}>View receipt</button>}
          {onNext ? (
            <button type="button" className={primary} onClick={onNext}>Next</button>
          ) : (
            <button type="button" className={primary} onClick={onClose}>Done</button>
          )}
        </div>
      </ReviewSheet>
    )
  }

  return (
    <ReviewSheet title="Rent or refundable deposit?" description={item.reason} onClose={onClose}
      footer={<>
        <button type="button" className={button} disabled={actions.busy} onClick={onClose}>Back</button>
        <button type="button" className={button} disabled={actions.busy} onClick={() => setDisposition(item.disposition === 'DEFERRED' ? 'OPEN' : 'DEFERRED')}>
          {item.disposition === 'DEFERRED' ? 'Reopen item' : 'Skip for now'}
        </button>
        {item.disposition !== 'DISMISSED' && <button type="button" className={button} disabled={actions.busy} onClick={() => setDisposition('DISMISSED')}>Dismiss</button>}
      </>}>
      <p className="text-muted-foreground">
        {row.date} · {row.account} · {moneyText(row.currency, row.amount)} · {row.description} · Assigned to {row.assignment}
      </p>
      {possibleRepeat && (
        <p role="alert" className="rounded border border-amber-500 p-2 text-amber-900">
          Possible repeat: this credit may repeat an earlier bank entry. Check carefully before recording a payment or deposit.
        </p>
      )}
      {item.disposition !== 'OPEN' && (
        <p role="status" className="rounded border p-2">This item is {dispositionLabels[item.disposition]?.toLowerCase() ?? item.disposition.toLowerCase()}.</p>
      )}
      {needsAssignment && (
        <div className="space-y-2 rounded-lg border border-amber-500/60 bg-amber-50/50 p-3">
          <p>Assign this credit to an active property first. Recording a payment or deposit is not available until then.</p>
          <ReviewAssignmentControl reviewId={reviewId} row={row} businessType={businessType} onChanged={onChanged} busy={actions.busy} />
        </div>
      )}
      {!candidate || !options.length ? (
        <p role="status">This credit no longer has rent candidates. Refresh and review the bank record.</p>
      ) : (
        <fieldset className="space-y-2">
          <legend className="font-medium">1. Compare records</legend>
          {options.map(option => {
            const key = optionKey(option)
            const selected = key === selection.optionKey
            return (
              <div key={key} className="min-w-0 rounded-lg border p-3">
                <label className="flex min-h-11 cursor-pointer items-start gap-2">
                  <input type="radio" name="rent-unit" className="mt-1 size-5 shrink-0" checked={selected}
                    disabled={needsAssignment || actions.busy} onChange={() => chooseOption(key)} />
                  <span className="min-w-0">
                    <span className="block font-medium">{option.propertyName} · {option.unitLabel}</span>
                    <span className="block text-muted-foreground">Lease currency: {option.currency}{option.conflicts.length > 0 ? ` · ${conflictList(option.conflicts)}` : ''}</span>
                  </span>
                </label>
                {selected && (
                  <div className="mt-2 space-y-3 border-t pt-2">
                    {option.charges.length === 0 && <p>No open rent charge recorded for this lease.</p>}
                    {option.charges.map(charge => (
                      <div key={charge.invoiceId} className="min-w-0 space-y-1 rounded border p-2">
                        <p className="font-medium">{charge.period} rent · {charge.invoiceNumber}</p>
                        <p>
                          Charged {moneyText(charge.currency, charge.charged)} · Paid {moneyText(charge.currency, charge.paid)} · Outstanding {moneyText(charge.currency, charge.outstanding)}
                        </p>
                        <p className="text-muted-foreground">
                          {chargeStatusLabels[charge.status] ?? charge.status} · Due {charge.dueDate}
                          {charge.overdue ? ' · Overdue' : ''}{charge.manualPayment ? ' · Includes a manual payment' : ''}
                        </p>
                        {charge.eligibleForRent ? (
                          <label className="flex min-h-11 cursor-pointer items-center gap-2">
                            <input type="radio" name="rent-purpose" className="size-5 shrink-0"
                              checked={selection.purpose === 'RENT' && selection.invoiceId === charge.invoiceId}
                              disabled={actions.busy} onChange={() => choosePurpose('RENT', charge.invoiceId)} />
                            <span>Record rent payment · {moneyText(charge.currency, charge.outstanding)}</span>
                          </label>
                        ) : (
                          <p className="text-amber-800">Cannot record as rent: {conflictList(charge.conflicts) || 'The amount must match the exact outstanding rent.'}</p>
                        )}
                      </div>
                    ))}
                    {option.eligibleForDeposit ? (
                      <label className="flex min-h-11 cursor-pointer items-center gap-2">
                        <input type="radio" name="rent-purpose" className="size-5 shrink-0" checked={selection.purpose === 'REFUNDABLE_DEPOSIT'}
                          disabled={actions.busy} onChange={() => choosePurpose('REFUNDABLE_DEPOSIT')} />
                        <span>Record refundable deposit · rent unchanged</span>
                      </label>
                    ) : (
                      <p className="text-amber-800">Cannot record as deposit: {conflictList(option.conflicts) || 'This credit is not eligible.'}</p>
                    )}
                  </div>
                )}
              </div>
            )
          })}
        </fieldset>
      )}
      {selectedOption && !needsAssignment && (
        <div className="space-y-2">
          <h3 className="font-medium">2. Preview the decision</h3>
          <p className="text-muted-foreground">
            {selection.purpose ? (issue ?? 'Ready to preview. Nothing is recorded until you confirm.') : 'Choose what this credit paid above.'}
          </p>
          {previewError && <p role="alert" className="text-destructive">{previewError}</p>}
          <button type="button" className={button} disabled={!selection.purpose || !!issue || loadingPreview || actions.busy} onClick={loadPreview}>
            {loadingPreview ? 'Checking…' : preview ? 'Preview again' : 'Preview'}
          </button>
        </div>
      )}
      {preview && selectedOption && selection.purpose && (
        <div role="status" className="space-y-2 rounded-lg border bg-muted/30 p-3">
          <h3 className="font-medium">3. Confirm</h3>
          <p>{preview.propertyName} · {preview.unitLabel} · {preview.account} · {preview.date}</p>
          <p>{preview.description} · {moneyText(preview.currency, preview.amount)}</p>
          <p className="font-medium">{preview.effect}</p>
          {selection.purpose === 'RENT' ? (
            <p>
              Rent outstanding: {moneyText(preview.currency, preview.rentBefore ?? '0.00')} → {moneyText(preview.currency, preview.rentAfter ?? '0.00')}.
              Deposits held: {moneyText(preview.currency, preview.beforeBalance)} → {moneyText(preview.currency, preview.afterBalance)}.
            </p>
          ) : (
            <p>
              Refundable deposits held: {moneyText(preview.currency, preview.beforeBalance)} → {moneyText(preview.currency, preview.afterBalance)}.
              Rent unchanged{preview.rentBefore ? ` (${moneyText(preview.currency, preview.rentBefore)} still outstanding)` : ''}.
            </p>
          )}
          {preview.warnings.map(code => <p key={code} className="text-amber-800">{conflictText(code)}</p>)}
          {possibleRepeat && <p className="text-amber-800">Possible repeat — check this credit again before confirming.</p>}
          {selection.purpose === 'REFUNDABLE_DEPOSIT' && (
            <label className="flex min-h-11 cursor-pointer items-center gap-2">
              <input type="checkbox" className="size-5 shrink-0" checked={confirmedRefundable}
                onChange={event => setConfirmedRefundable(event.target.checked)} disabled={actions.busy} />
              <span>I confirm this is a refundable deposit, not rent.</span>
            </label>
          )}
          {preview.conflicts.length > 0 && <p className="text-amber-800">{conflictList(preview.conflicts)}</p>}
          <button type="button" className={primary} disabled={!idempotencyKey || actions.busy || (selection.purpose === 'REFUNDABLE_DEPOSIT' && !confirmedRefundable)} onClick={confirm}>
            {actions.busy ? 'Recording…' : selection.purpose === 'RENT' ? 'Confirm rent payment' : 'Confirm refundable deposit'}
          </button>
        </div>
      )}
      {error && <p role="alert" className="text-destructive">{error} Nothing was recorded and your selection is unchanged. Fix the problem above, then try again.</p>}
      <div className={actionRow}>
        <span className="text-muted-foreground">Nothing is posted until confirmation. A credit never records a payment or deposit on its own.</span>
      </div>
    </ReviewSheet>
  )
}
