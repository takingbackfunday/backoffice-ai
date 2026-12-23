'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { reviewError, reviewRequest } from '@/lib/domain/review-client'
import { ReceiptSchema, ReviewDetailSchema, ReviewRefSchema, type ReceiptData, type ReviewDetail } from '@/lib/domain/review-schemas'

export type Approval = { url: string; method?: 'PATCH'; body: Record<string, unknown> & { idempotencyKey: string } }
export type ReviewActions = {
  base: string
  busy: boolean
  approve: (approval: Approval) => Promise<ReceiptData | undefined>
  patch: (body: object, path?: string) => Promise<boolean>
}
export const approvalKey = () => crypto.randomUUID()

const SAVED_STALE_MESSAGE = 'Saved, but the review could not be reloaded. Refresh before continuing — do not retry this change or make another decision yet.'

export function useFinancialReview(id: string) {
  const base = `/api/reviews/${encodeURIComponent(id)}`
  const [review, setReview] = useState<ReviewDetail>()
  const [receipt, setReceipt] = useState<ReceiptData>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  // True only between a write that succeeded server-side and a later successful
  // reload. While true the local review is stale: no PATCH/approve may replay.
  const [savedStale, setSavedStale] = useState(false)
  const savedStaleRef = useRef(false)
  const locked = useRef(false)
  const unresolved = useRef<string | null>(null)

  const markSavedStale = useCallback(() => {
    savedStaleRef.current = true
    setSavedStale(true)
    setError(SAVED_STALE_MESSAGE)
  }, [])

  const reload = useCallback(async (expectedKey = unresolved.current) => {
    const data = await reviewRequest(base, ReviewDetailSchema)
    setReview(data)
    // A successful reload is fresh authoritative state again.
    savedStaleRef.current = false
    setSavedStale(false)
    const saved = expectedKey ? data.receipts.find(r => r.idempotencyKey === expectedKey) : undefined
    if (saved) setReceipt(saved)
    return saved
  }, [base])

  const run = useCallback(async <T,>(action: () => Promise<T>): Promise<T | undefined> => {
    if (locked.current) return undefined
    locked.current = true
    setBusy(true)
    setError('')
    try { return await action() }
    catch (e) { setError(reviewError(e)); return undefined }
    finally { locked.current = false; setBusy(false) }
  }, [])

  const refresh = useCallback(async () => {
    await run(async () => { await reload() })
    // A failed manual refresh while stale must not replace the saved message
    // with a generic error (the change did save; only the reload failed).
    // Refresh only ever GETs — it never replays the saved PATCH.
    if (savedStaleRef.current) setError(SAVED_STALE_MESSAGE)
  }, [run, reload])
  useEffect(() => { void refresh() }, [refresh])

  const approve: ReviewActions['approve'] = approval => run(async () => {
    if (savedStaleRef.current) { setError(SAVED_STALE_MESSAGE); return undefined }
    // A disconnected confirmation is never resubmitted until we can inspect receipts.
    if (unresolved.current) {
      const existing = await reload()
      unresolved.current = null
      if (existing) {
        if (existing.idempotencyKey === approval.body.idempotencyKey) return existing
        setError('Your previous change was saved. Check its receipt before confirming this new change.')
        return undefined
      }
    }
    unresolved.current = approval.body.idempotencyKey
    let saved: ReceiptData | undefined
    let failure: unknown
    try {
      saved = await reviewRequest(approval.url, ReceiptSchema, approval.body, approval.method)
      setReceipt(saved)
    } catch (e) { failure = e }
    try {
      const found = await reload()
      if (found) { unresolved.current = null; return found }
      unresolved.current = null
      if (saved) return saved
      setError(reviewError(failure))
      return undefined
    } catch {
      if (saved) {
        unresolved.current = null
        markSavedStale()
        return saved
      }
      setError('Could not reload receipts. Reconnect and refresh before retrying.')
      return undefined
    }
  })

  const patch: ReviewActions['patch'] = async (body, path = '') => {
    // Never replay a PATCH that already saved while its reload is outstanding:
    // the caller still holds the pre-save version, so resubmitting it can only
    // conflict or loop. The saved message (and a manual refresh) stay put.
    if (savedStaleRef.current) { setError(SAVED_STALE_MESSAGE); return false }
    const result = await run(async () => {
      await reviewRequest(base + path, ReviewRefSchema, body, 'PATCH')
      try {
        await reload()
      } catch {
        // The PATCH saved; only the reload failed. Report "saved" (not the
        // generic PATCH-failure error), block further decisions until a
        // manual refresh succeeds, and return false so callers do not
        // advance/close as if they were showing fresh state.
        markSavedStale()
        return false
      }
      return true
    })
    return result === true
  }

  return {
    review, receipt, savedStale, clearReceipt: () => setReceipt(undefined),
    // Dismissing an error must not clear the saved-but-stale state: it stays
    // until a reload succeeds, otherwise stale buttons reopen decisions.
    clearError: () => { if (!savedStaleRef.current) setError('') }, refresh, error,
    actions: { base, busy, approve, patch },
  }
}
