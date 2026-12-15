'use client'

import { useEffect, useState } from 'react'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { CorrectionPreviewSchema, type CorrectionPreview, type ReceiptData } from '@/lib/domain/review-schemas'
import { reviewError, reviewRequest } from '@/lib/domain/review-client'
import type { ReviewActions } from './hooks/use-financial-review'
import { button, field, primary } from './styles'

export function ReviewCorrectionDialog({ receipt, actions, error, onClose }: {
  receipt: ReceiptData
  actions: ReviewActions
  error: string
  onClose: () => void
}) {
  const url = `/api/reviews/receipts/${encodeURIComponent(receipt.id)}/reverse`
  const [preview, setPreview] = useState<CorrectionPreview | null>(null)
  const [loadError, setLoadError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [reason, setReason] = useState('')
  const [idempotencyKey, setIdempotencyKey] = useState<string | null>(null)
  const [saved, setSaved] = useState<ReceiptData | null>(null)

  useEffect(() => {
    let active = true
    reviewRequest(url, CorrectionPreviewSchema)
      .then(data => {
        if (!active) return
        setPreview(data)
        setIdempotencyKey(crypto.randomUUID())
      })
      .catch(e => { if (active) setLoadError(reviewError(e)) })
    return () => { active = false }
  }, [url, attempt])

  async function confirm() {
    if (!preview || !idempotencyKey || !reason.trim() || actions.busy) return
    const result = await actions.approve({
      url,
      body: { previewVersion: preview.previewVersion, idempotencyKey, reason: reason.trim() },
    })
    if (result) setSaved(result)
  }

  return (
    <Dialog open onOpenChange={open => { if (!open && !actions.busy) onClose() }}>
      <DialogContent className="max-h-[90dvh] w-[calc(100%-2rem)] space-y-4 overflow-auto text-sm [overflow-wrap:anywhere]">
        <DialogTitle>{saved ? 'Correction recorded' : 'Correct this receipt'}</DialogTitle>
        <DialogDescription>{receipt.summary}</DialogDescription>
        {saved ? (
          <>
            <p role="status" className="rounded-lg border bg-muted/30 p-3">{saved.summary}</p>
            <div className="flex justify-end"><button type="button" className={primary} onClick={onClose}>Done</button></div>
          </>
        ) : (
          <>
            {loadError && <p role="alert" className="text-destructive">{loadError} <button type="button" className={button} onClick={() => { setLoadError(''); setAttempt(n => n + 1) }}>Retry</button></p>}
            {!preview && !loadError && <p role="status">Checking what can be corrected…</p>}
            {preview && (
              <>
                <p>{preview.original}</p>
                <p className="font-medium">{preview.effect}</p>
                <label className="block space-y-1">
                  <span>Reason for correction</span>
                  <input className={field} maxLength={300} value={reason} placeholder="Reason for correction"
                    aria-label="Reason for correction" onChange={event => setReason(event.target.value)} />
                </label>
              </>
            )}
            {error && <p role="alert" className="text-destructive">{error}</p>}
            <div className="flex flex-wrap justify-end gap-2">
              <button type="button" className={button} disabled={actions.busy} onClick={onClose}>Cancel</button>
              <button type="button" className={primary} disabled={!preview || !idempotencyKey || !reason.trim() || actions.busy} onClick={confirm}>
                {actions.busy ? 'Correcting…' : 'Confirm correction'}
              </button>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}
