'use client'

import { useState } from 'react'
import { Button } from '@/components/ui/button'

export function ReviewActions({ id, reviewVersion, canApply }: { id: string; reviewVersion: string; canApply: boolean }) {
  const [submitting, setSubmitting] = useState(false)
  const [message, setMessage] = useState('')

  async function submit(action: 'apply' | 'discard') {
    setSubmitting(true)
    const checkStatus = 'Reload this review to check its status before trying again. Do not create a replacement until you know the result.'
    try {
      const response = await fetch(`/api/finance/property-changes/${id}/${action}`, {
        method: 'POST', credentials: 'same-origin', cache: 'no-store', redirect: 'error',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ reviewVersion }),
        signal: AbortSignal.timeout(20_000),
      })
      if (response.ok) window.location.reload()
      else setMessage(response.status === 401 ? 'Sign in to Backoffice again, then reload this review.' :
        response.status === 409 || response.status === 410 ? 'The transaction changed or this change expired. Reload to see its current state.' : checkStatus)
    } catch {
      setMessage(checkStatus)
    }
  }

  return <div className="space-y-2">
    <div className="flex flex-wrap gap-2">
      {canApply && <Button type="button" disabled={submitting} onClick={() => void submit('apply')}>Approve and apply</Button>}
      <Button type="button" variant="outline" disabled={submitting} onClick={() => void submit('discard')}>Discard</Button>
      {message && <Button type="button" variant="outline" onClick={() => window.location.reload()}>Reload review</Button>}
    </div>
    <p role="status">{message || (submitting ? 'Checking the property change…' : '')}</p>
  </div>
}
