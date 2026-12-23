'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import type { z } from 'zod'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { AssignmentPreviewSchema, CorrectionPreviewSchema, ReceiptSchema, type ReceiptData } from '@/lib/domain/review-schemas'
import { reviewError, reviewRequest } from '@/lib/domain/review-client'

type Preview = z.infer<typeof AssignmentPreviewSchema>
type Pending = { preview: Preview; choice: Preview['choices'][number]; idempotencyKey: string; resolve: (accepted: boolean) => void }
const button = 'min-h-11 rounded-lg border px-4 text-sm font-medium disabled:opacity-50'

/** Both existing callers await an individual decision. A lost response keeps
 * the same idempotency key and a correction is a second, attended operation.
 * Review passes its reviewId so receipts stay linked and corrections use the
 * review-scoped reversal route. */
export function useAssignmentConfirmation(opts: {
  reviewId?: string
  // Receives the saved receipt (including a reversal) when the server changed.
  onChanged?: (receipt?: ReceiptData) => void | Promise<void>
} = {}) {
  const { reviewId, onChanged } = opts
  const changed = useRef(onChanged)
  useEffect(() => { changed.current = onChanged })
  const [pending, setPending] = useState<Pending>()
  const [receipt, setReceipt] = useState<ReceiptData>()
  const [correction, setCorrection] = useState<z.infer<typeof CorrectionPreviewSchema> & { idempotencyKey: string }>()
  const [reason, setReason] = useState('')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const busy = useRef(false)

  const confirmAssignment = useCallback(async (id: string, projectId: string | null) => {
    if (busy.current) throw new Error('Finish the current assignment first.')
    busy.current = true
    try {
      const query = reviewId ? `?reviewId=${encodeURIComponent(reviewId)}` : ''
      const preview = await reviewRequest(`/api/transactions/${id}${query}`, AssignmentPreviewSchema)
      if (preview.blocked) throw new Error(preview.blocked)
      if (preview.current.projectId === projectId) return preview.current
      const choice = preview.choices.find(c => c.projectId === projectId)
      if (!choice) throw new Error('This destination is no longer available.')
      setReceipt(undefined)
      setCorrection(undefined)
      setReason('')
      setError('')
      const saved = await new Promise<boolean>(resolve => setPending({ preview, choice, idempotencyKey: crypto.randomUUID(), resolve }))
      return saved ? choice : null
    } finally { busy.current = false }
  }, [reviewId])

  function close() {
    if (saving || !pending) return
    const changedOnServer = !!receipt
    pending.resolve(!!receipt && !receipt.reversesReceiptId)
    setPending(undefined)
    if (changedOnServer) void changed.current?.(receipt)
  }
  async function submit() {
    if (!pending || saving) return
    setSaving(true)
    setError('')
    try {
      if (!receipt) {
        const { preview, choice, idempotencyKey } = pending
        setReceipt(await reviewRequest(`/api/transactions/${preview.transactionId}`, ReceiptSchema,
          { ...(reviewId && { reviewId }), projectId: choice.projectId, previewVersion: choice.previewVersion, idempotencyKey }, 'PATCH'))
      } else {
        const base = reviewId ? '/api/reviews/receipts' : '/api/transactions/receipts'
        const url = `${base}/${receipt.id}/reverse`
        if (!correction) setCorrection({ ...await reviewRequest(url, CorrectionPreviewSchema), idempotencyKey: crypto.randomUUID() })
        else {
          setReceipt(await reviewRequest(url, ReceiptSchema, {
            previewVersion: correction.previewVersion, idempotencyKey: correction.idempotencyKey, reason: reason.trim(),
          }))
          setCorrection(undefined)
        }
      }
    } catch (e) { setError(reviewError(e)) }
    finally { setSaving(false) }
  }

  const preview = pending?.preview
  const assignmentDialog = pending && preview && (
    <Dialog open onOpenChange={open => { if (!open) close() }}>
      <DialogContent className="max-h-[90dvh] w-[calc(100%-2rem)] space-y-4 overflow-auto text-sm break-words">
        <DialogTitle>{correction ? 'Confirm correction' : receipt ? 'Assignment receipt' : 'Confirm assignment'}</DialogTitle>
        <DialogDescription>{preview.account} · {preview.date} · {preview.currency} {preview.amount}</DialogDescription>
        <p>{preview.description} · {preview.category || 'No category'}</p>
        {receipt ? <p role="status">{receipt.summary}</p> : <>
          <p className="font-medium">{preview.current.name} → {pending.choice.name}</p>
          <p>{pending.choice.effect.replace(/\.$/, '')}. The amount and category stay the same. No payment or deposit will be recorded.</p>
          {preview.impact.map(c => <p key={c.closeId}>Affected draft close: {c.taxYear}</p>)}
          {!!preview.pendingSuggestions && <p>Pending payment suggestions: {preview.pendingSuggestions}. Check them again after assigning.</p>}
        </>}
        {correction && <label className="block">{correction.effect}
          <input className="mt-2 min-h-11 w-full rounded border px-3" aria-label="Reason for correction" placeholder="Reason for correction"
            maxLength={300} value={reason} onChange={e => setReason(e.target.value)} />
        </label>}
        {error && <p role="alert" className="text-destructive">{error}</p>}
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className={button} disabled={saving} onClick={close}>{receipt ? 'Done' : 'Cancel'}</button>
          {!receipt?.reversesReceiptId && <button type="button" className={`${button} bg-primary text-primary-foreground`}
            disabled={saving || (!!correction && !reason.trim())} onClick={submit}>
            {saving ? 'Checking…' : correction ? 'Confirm correction' : receipt ? 'Correct this' : 'Confirm assignment'}
          </button>}
        </div>
      </DialogContent>
    </Dialog>
  )
  return { confirmAssignment, assignmentDialog }
}
