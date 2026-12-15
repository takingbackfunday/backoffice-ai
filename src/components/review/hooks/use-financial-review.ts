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

export function useFinancialReview(id: string) {
  const base = `/api/reviews/${encodeURIComponent(id)}`
  const [review, setReview] = useState<ReviewDetail>()
  const [receipt, setReceipt] = useState<ReceiptData>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const locked = useRef(false)
  const unresolved = useRef<string | null>(null)

  const reload = useCallback(async (expectedKey = unresolved.current) => {
    const data = await reviewRequest(base, ReviewDetailSchema)
    setReview(data)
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

  const refresh = useCallback(async () => { await run(async () => { await reload() }) }, [run, reload])
  useEffect(() => { void refresh() }, [refresh])

  const approve: ReviewActions['approve'] = approval => run(async () => {
    // A disconnected confirmation is never resubmitted until we can inspect receipts.
    if (unresolved.current) {
      const existing = await reload()
      if (existing) { unresolved.current = null; return existing }
      unresolved.current = null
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
        setError('Receipt saved, but the review could not reload. Refresh before continuing.')
        return saved
      }
      setError('Could not reload receipts. Reconnect and refresh before retrying.')
      return undefined
    }
  })

  const patch: ReviewActions['patch'] = async (body, path = '') => {
    const result = await run(async () => {
      await reviewRequest(base + path, ReviewRefSchema, body, 'PATCH')
      await reload()
      return true
    })
    return result === true
  }

  return {
    review, receipt, clearReceipt: () => setReceipt(undefined),
    clearError: () => setError(''), refresh, error,
    actions: { base, busy, approve, patch },
  }
}
