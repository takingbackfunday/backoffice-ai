'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { Button } from '@/components/ui/button'
import type { previewBulkAllocation } from '@/lib/tax-close/bulk-allocation-preview'
import { projectIdOf } from '@/lib/project-display'

const LIMIT = 25
const readable = (value: string) => value.replaceAll('_', ' ').toLowerCase()
type PreviewResult = Awaited<ReturnType<typeof previewBulkAllocation>> & {
  labels?: { transactions: Record<string, string>; categories: Record<string, string> }
}

export function BulkAllocationPreview({ closeId, projects }: { closeId: string; projects: { id: string; name: string }[] }) {
  const router = useRouter()
  const [result, setResult] = useState<PreviewResult | null>(null)
  const [offset, setOffset] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState(false)
  const [selection, setSelection] = useState<Record<string, string>>({})
  const [owners, setOwners] = useState<Record<string, string>>({})
  const [requestId, setRequestId] = useState<string | null>(null)
  const [staging, setStaging] = useState(false)
  const base = `/api/finance/tax-close/${encodeURIComponent(closeId)}/allocation-batches`
  const ownerMap = Object.fromEntries(Object.entries(owners).flatMap(([id, owner]) => owner.trim() ? [[id, owner.trim()]] : []))
  const selectedCount = Object.keys(selection).length

  async function load(nextOffset: number) {
    setPending(true)
    setError(null)
    setResult(null)
    try {
      const response = await fetch(`${base}/preview`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ offset: nextOffset, limit: LIMIT, ownerMap }) })
      const json = await response.json()
      if (!response.ok || !json.data) throw new Error(json.error ?? 'Could not preview allocations.')
      setResult(json.data)
      setOffset(nextOffset)
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not preview allocations.') }
    finally { setPending(false) }
  }

  async function stage() {
    setStaging(true)
    setError(null)
    const key = requestId ?? crypto.randomUUID()
    setRequestId(key)
    try {
      const response = await fetch(base, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
        selection: Object.keys(selection), previewVersions: selection, ownerMap, requestId: key,
      }) })
      const json = await response.json()
      if (!response.ok || !json.data) throw new Error(json.error ?? 'Could not save the review.')
      router.push(`/tax-close/${encodeURIComponent(closeId)}/batches/${encodeURIComponent(json.data.id)}`)
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not save the review.') }
    finally { setStaging(false) }
  }

  function toggle(transactionId: string, previewVersion: string) {
    setRequestId(null)
    setSelection(current => {
      const next = { ...current }
      if (Object.hasOwn(next, transactionId)) delete next[transactionId]
      else if (Object.keys(next).length < 200) next[transactionId] = previewVersion
      return next
    })
  }

  return <details className="mt-4 space-y-3 rounded-lg border p-4 text-sm">
    <summary className="cursor-pointer font-semibold">Preview routine allocations</summary>
    <p className="text-muted-foreground">See which ledger rows have enough category, project and filing-owner information to suggest a treatment. This preview does not save a batch or change the close.</p>
    {projects.length > 0 && <details><summary>Optional filing owners by project</summary>
      <p className="text-muted-foreground">Leave blank to use the close’s filing owner. Only enter ownership you have confirmed.</p>
      {projects.map(project => <label key={project.id} className="my-2 block">{project.name}
        <input className="ml-2 rounded border bg-background p-1" maxLength={200} disabled={pending || staging} value={owners[project.id] ?? ''}
          onChange={event => { setOwners({ ...owners, [project.id]: event.target.value }); setResult(null); setSelection({}); setRequestId(null) }} />
      </label>)}
    </details>}
    <Button type="button" size="sm" disabled={pending || staging} onClick={() => { setSelection({}); setRequestId(null); void load(0) }}>{pending ? 'Checking…' : 'Preview candidate allocations'}</Button>
    {error && <p role="alert" className="text-destructive">{error}</p>}
    {result && <div className="space-y-3">
      <p role="status">{result.selectedCount} candidates across {result.groupCount} groups · {result.exceptionCount} exceptions.</p>
      {result.candidates.length > 0 && <fieldset className="space-y-1" disabled={staging}>
        <legend>Select rows for review (up to 200)</legend>
        <Button size="sm" type="button" variant="outline" disabled={selectedCount >= 200} onClick={() => {
          setRequestId(null)
          setSelection(current => {
            const next = { ...current }
            for (const row of result.candidates) {
              if (Object.keys(next).length >= 200) break
              if (!Object.hasOwn(next, row.transactionId)) next[row.transactionId] = row.previewVersion
            }
            return next
          })
        }}>Select this page</Button>
        {result.candidates.map(row => <label key={row.transactionId} className="block break-words" title={row.transactionId}>
          <input className="mr-2" type="checkbox" checked={Object.hasOwn(selection, row.transactionId)}
            disabled={!Object.hasOwn(selection, row.transactionId) && selectedCount >= 200}
            onChange={() => toggle(row.transactionId, row.previewVersion)} />
          {row.date} · {result.labels?.transactions[row.transactionId] ?? '—'} · {row.currency} {row.amount} · {readable(row.treatment)}{row.offset ? ' (offset)' : ''}
        </label>)}
      </fieldset>}
      <Button size="sm" disabled={!selectedCount || staging} onClick={() => void stage()}>{staging ? 'Saving…' : `Save ${selectedCount} selected rows for review`}</Button>
      {result.groups.length > 0 && <ul className="space-y-1" aria-label="Candidate groups">{result.groups.map((group, index) => <li key={offset + index} className="break-words">
        {readable(group.treatment)}{group.offset ? ' (offset)' : ''} · {projectIdOf(group) ? projects.find(project => project.id === projectIdOf(group))?.name ?? '—' : 'Unassigned'} · {group.currency} {group.signedAmount} · {group.count} rows
        <p className="text-xs text-muted-foreground">Category: <span title={group.categoryId}>{result.labels?.categories[group.categoryId] ?? '—'}</span> · Examples: {group.exampleIds.map(id => result.labels?.transactions[id] ?? '—').join(', ')}</p>
      </li>)}</ul>}
      {result.exceptions.length > 0 && <details><summary>Exceptions on this page ({result.exceptions.length})</summary>
        <ul className="mt-2 space-y-1">{result.exceptions.map(item => <li key={item.transactionId} className="break-words">
          <span title={item.transactionId}>{result.labels?.transactions[item.transactionId] ?? '—'}</span> · {item.currency} {item.amount} · {readable(item.reason)}{item.warningCodes?.length ? `: ${item.warningCodes.map(readable).join(', ')}` : ''}
        </li>)}</ul>
      </details>}
      <div className="flex gap-2">
        {offset > 0 && <Button size="sm" variant="outline" disabled={staging} onClick={() => void load(offset - LIMIT)}>Previous</Button>}
        {result.nextOffset !== null && <Button size="sm" variant="outline" disabled={staging} onClick={() => void load(result.nextOffset!)}>Next</Button>}
      </div>
    </div>}
  </details>
}
