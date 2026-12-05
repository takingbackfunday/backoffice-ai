'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { Button } from '@/components/ui/button'
import type { allocationBatches } from '@/lib/tax-close/allocation-batch-server'

type Status = Awaited<ReturnType<typeof allocationBatches.review>>['summary']['status']
type Action = 'apply' | 'discard' | 'revert'

export function BatchActions({ closeId, batchId, reviewVersion, status, isStale }: {
  closeId: string; batchId: string; reviewVersion: string; status: Status; isStale: boolean
}) {
  const router = useRouter()
  const [confirmation, setConfirmation] = useState<Action | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [receipt, setReceipt] = useState<Status | null>(null)
  const current = receipt ?? status

  async function resolve(action: Action) {
    setBusy(true)
    setError(null)
    try {
      const response = await fetch(`/api/finance/tax-close/${encodeURIComponent(closeId)}/allocation-batches/${encodeURIComponent(batchId)}/${action}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ reviewVersion }),
      })
      const result = await response.json()
      if (!response.ok || !result.data) throw new Error(result.error ?? 'Could not resolve the batch.')
      setReceipt(result.data.status)
      setConfirmation(null)
      router.refresh()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not resolve the batch.')
      setConfirmation(null)
      router.refresh()
    } finally { setBusy(false) }
  }

  return <div className="space-y-2">
    {error && <p role="alert" className="text-destructive">{error}</p>}
    {confirmation ? <div className="space-y-2 rounded border p-3">
      <p>{confirmation === 'apply' ? 'Apply all reviewed allocations now?' : confirmation === 'discard' ? 'Discard this proposal without applying it?' : 'Revert the allocations from this batch that are still active?'}</p>
      <div className="flex gap-2">
        <Button disabled={busy} onClick={() => void resolve(confirmation)}>{busy ? 'Saving…' : `Confirm ${confirmation}`}</Button>
        <Button disabled={busy} variant="outline" onClick={() => setConfirmation(null)}>Cancel</Button>
      </div>
    </div> : <div className="flex gap-2">
      {current === 'pending' && !isStale && <Button onClick={() => setConfirmation('apply')}>Apply batch</Button>}
      {current === 'pending' && <Button variant="outline" onClick={() => setConfirmation('discard')}>Discard proposal</Button>}
      {current === 'applied' && <Button variant="outline" onClick={() => setConfirmation('revert')}>Revert batch</Button>}
    </div>}
  </div>
}
