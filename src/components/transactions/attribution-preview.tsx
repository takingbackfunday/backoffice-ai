'use client'

import { useState, type FormEvent } from 'react'
import { useRouter } from 'next/navigation'
import { Button } from '@/components/ui/button'
import type { AttributionPreview } from '@/lib/attribution/contracts'
import { groupBy } from '@/lib/group-by'

const exceptionLabels = {
  LINKED_RECORD: 'Linked to a bill, invoice payment or invoice suggestion',
  AMBIGUOUS: 'Evidence points to more than one property',
  NO_SIGNAL: 'No reliable match',
} as const
const PAGE_SIZE = 200

export function AttributionPreviewPanel({ projects, canPropose }: { projects: { id: string; name: string }[]; canPropose: boolean }) {
  const router = useRouter()
  const [year, setYear] = useState(String(new Date().getUTCFullYear() - 1))
  const [result, setResult] = useState<AttributionPreview | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [offset, setOffset] = useState(0)
  const [selected, setSelected] = useState<string[]>([])
  const [requestId, setRequestId] = useState<string | null>(null)
  const [proposing, setProposing] = useState(false)

  function preview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    void loadPreview(Number(year), 0)
  }

  async function loadPreview(previewYear: number, previewOffset: number) {
    setLoading(true)
    setResult(null)
    setError(null)
    setSelected([])
    setRequestId(null)
    try {
      const response = await fetch('/api/finance/attribution/suggest', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ year: previewYear, offset: previewOffset, limit: PAGE_SIZE }),
      })
      const body = await response.json()
      if (!response.ok || !body.data) throw new Error(body.error ?? 'Could not load the attribution preview.')
      setResult(body.data)
      setOffset(previewOffset)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not load the attribution preview.')
    } finally {
      setLoading(false)
    }
  }

  const grouped = groupBy(result?.suggestions ?? [], suggestion => suggestion.targetWorkspaceId)

  function select(transactionId: string, checked: boolean) {
    setSelected(ids => checked ? [...ids, transactionId] : ids.filter(id => id !== transactionId))
    setRequestId(null)
  }

  async function propose() {
    if (!result || !selected.length || proposing) return
    const requestKey = requestId ?? crypto.randomUUID()
    setRequestId(requestKey)
    setProposing(true)
    setError(null)
    try {
      const response = await fetch('/api/finance/attribution/proposals', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ requestId: requestKey, year: result.year, assignments: result.suggestions
          .filter(item => selected.includes(item.transactionId)).map(({ transactionId, targetWorkspaceId }) => ({ transactionId, targetWorkspaceId })) }),
      })
      const body = await response.json()
      if (!response.ok || !/^\/transactions\/change-sets\/[0-9a-f-]{36}$/.test(body.data?.reviewPath ?? '')) {
        throw new Error(body.error ?? 'Could not create the attribution review.')
      }
      router.push(body.data.reviewPath)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not create the attribution review.')
      setProposing(false)
    }
  }

  return (
    <details className="mb-4 space-y-3 rounded-lg border p-4">
      <summary className="cursor-pointer text-sm font-semibold">Preview property attribution</summary>
      <p className="text-sm text-muted-foreground">Find likely properties from transaction descriptions, notes and prior payee activity. This preview does not change your books.</p>
      <form onSubmit={preview} className="flex flex-wrap items-center gap-2">
        <label htmlFor="attribution-year" className="text-sm">Calendar year</label>
        <input id="attribution-year" type="number" min={2000} max={2100} required value={year} disabled={loading}
          onChange={event => setYear(event.target.value)} className="w-24 rounded-md border bg-background px-2 py-1 text-sm" />
        <Button type="submit" size="sm" disabled={loading || proposing}>{loading ? 'Checking…' : 'Find suggestions'}</Button>
      </form>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {result && (
        <div className="space-y-3 text-sm">
          <p role="status">{result.year}: {result.suggestionCount} suggestions · {result.exceptionCount} exceptions</p>
          {result.suggestions.length > 0 && result.suggestionCount > result.suggestions.length && (
            <p>Suggestions {offset + 1}–{offset + result.suggestions.length} of {result.suggestionCount}.</p>
          )}
          {[...grouped].map(([id, suggestions]) => (
            <details key={id} className="rounded-md border p-2">
              <summary className="cursor-pointer font-medium">{projects.find(project => project.id === id)?.name ?? id} ({suggestions.length})</summary>
              <ul className="mt-2 space-y-2">
                {suggestions.map(suggestion => <li key={suggestion.transactionId} className="break-words">
                  <label>
                    {canPropose && <input type="checkbox" className="mr-2" disabled={proposing}
                      checked={selected.includes(suggestion.transactionId)} onChange={event => select(suggestion.transactionId, event.target.checked)} />}
                    <span className="tabular-nums">{suggestion.currency} {suggestion.amount}</span> · {suggestion.confidence === 'HIGH' ? 'High' : 'Medium'} confidence · {suggestion.transactionId}
                  </label>
                  <p className="text-muted-foreground">{suggestion.evidence.join(' ')}</p>
                </li>)}
              </ul>
            </details>
          ))}
          {canPropose && result.suggestions.length > 0 && <div className="flex flex-wrap items-center gap-2">
            <Button type="button" size="sm" disabled={proposing} variant="outline" onClick={() => {
              setSelected(selected.length ? [] : result.suggestions.map(item => item.transactionId))
              setRequestId(null)
            }}>{selected.length ? 'Clear selection' : 'Select page'}</Button>
            <Button type="button" size="sm" disabled={!selected.length || proposing} onClick={() => void propose()}>
              {proposing ? 'Preparing review…' : `Review selected (${selected.length})`}
            </Button>
            <span className="text-muted-foreground">Selection is limited to this page. Nothing changes until you approve the review.</span>
          </div>}
          {result.exceptions.length > 0 && (
            <details className="rounded-md border p-2">
              <summary className="cursor-pointer font-medium">Exceptions ({offset + 1}–{offset + result.exceptions.length} of {result.exceptionCount})</summary>
              <ul className="mt-2 space-y-1">
                {result.exceptions.map(item => <li key={item.transactionId} className="break-words">{item.transactionId} · {exceptionLabels[item.reason]}</li>)}
              </ul>
            </details>
          )}
          {(offset > 0 || result.nextOffset !== null) && <div className="flex gap-2">
            {offset > 0 && <Button type="button" variant="outline" size="sm" disabled={proposing} onClick={() => void loadPreview(result.year, offset - PAGE_SIZE)}>Previous</Button>}
            {result.nextOffset !== null && <Button type="button" variant="outline" size="sm" disabled={proposing} onClick={() => void loadPreview(result.year, offset + PAGE_SIZE)}>Next</Button>}
          </div>}
        </div>
      )}
    </details>
  )
}
