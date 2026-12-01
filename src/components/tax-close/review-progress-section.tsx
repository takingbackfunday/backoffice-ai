'use client'

import { useEffect, useState } from 'react'
import { isPending, nextReviewStage, reviewItemStatus, reviewStages, type ReviewItem, type ReviewProgress } from '@/lib/tax-close/review-progress'
import type { LiveReview } from '@/lib/tax-close/review-live'
import { ApiError, taxApi } from './fmt'

const button = 'rounded border px-3 py-1.5 text-xs font-medium disabled:opacity-50'
const field = 'w-full rounded border bg-background px-2 py-1.5'
const statuses = { open: 'Needs input', later: 'Come back later', answered: 'Answered', preparer: 'Leave for preparer' }

export function ReviewProgressSection({ closeId, reconciled, periods }: {
  closeId: string; reconciled: number; periods: number
}) {
  const path = `/api/finance/tax-close/${closeId}/review`
  const [progress, setProgress] = useState<ReviewProgress | null>(null)
  const [live, setLive] = useState<LiveReview | null>(null)
  const [editing, setEditing] = useState<ReviewItem | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [conflict, setConflict] = useState(false)
  const [busy, setBusy] = useState(false)
  const [reload, setReload] = useState(0)

  useEffect(() => {
    let active = true
    taxApi<ReviewProgress & { live: LiveReview }>(path).then(result => {
      if (!active) return
      const { live: liveReview, ...saved } = result
      setProgress(saved)
      setLive(liveReview)
      setConflict(false)
      setError(null)
    }).catch(() => {
      if (active) setError('Could not load saved review progress.')
    })
    return () => { active = false }
  }, [path, reload])

  async function save(state: ReviewProgress['state']) {
    if (!progress || busy || conflict) return
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      setProgress(await taxApi<ReviewProgress>(path, { method: 'PUT', body: { revision: progress.revision, state } }))
      setEditing(null)
      setConflict(false)
      setNotice('Review progress saved. No transactions changed.')
    } catch (err) {
      // A stale-revision conflict offers a reload; a live-blocker refusal lists
      // the open items and must not be mistaken for one.
      const liveBlocker = err instanceof ApiError && err.code === 'live_blockers'
      setConflict(err instanceof ApiError && err.status === 409 && !liveBlocker)
      setError(err instanceof ApiError ? err.message : 'Could not save review progress.')
    } finally {
      setBusy(false)
    }
  }

  const state = progress?.state
  const next = state && nextReviewStage(state)
  const pending = state?.items.filter(isPending).length ?? 0
  const delegated = state?.items.filter(row => row.status === 'preparer').length ?? 0
  const rows = [...(state?.items ?? [])].sort((a, b) => a.property.localeCompare(b.property))
  const firstPending = rows.find(row => row.stage === next?.id && isPending(row))
  const verification = periods === 0 || reconciled === 0 ? 'Not verified' : `${reconciled} of ${periods} periods reconciled`
  const liveStage = (id: typeof reviewStages[number]['id']) => live?.stages.find(stage => stage.stage === id)

  return (
    <section className="space-y-4 rounded-lg border p-4" aria-labelledby="review-progress-heading">
      <div>
        <h2 id="review-progress-heading" className="text-sm font-semibold">Draft review progress</h2>
        <p className="text-xs text-muted-foreground">Track decisions here. Saving a review note does not change the ledger, tax allocations, or statements.</p>
      </div>
      {error && <p className="text-xs text-red-600" role="alert">{error}</p>}
      {(conflict || (!state && error)) && <button type="button" className={button} onClick={() => { setEditing(null); setReload(n => n + 1) }}>{editing ? 'Discard unsaved edits and reload' : 'Reload saved progress'}</button>}
      {!state && !error && <p className="text-xs" role="status">Loading saved review progress…</p>}
      {state && (
        <>
          <p className="text-sm" role="status">
            <strong>{next ? `Up next: ${next.label}` : 'Draft checklist complete'}</strong>
            {' · '}{pending} pending · {delegated} for preparer
          </p>
          <ol className="space-y-1">
            {reviewStages.map(stage => {
              const done = state.completedStages.includes(stage.id)
              const count = rows.filter(row => row.stage === stage.id && isPending(row)).length
              const blocked = liveStage(stage.id)?.pending ?? 0
              return (
                <li key={stage.id} aria-current={next?.id === stage.id ? 'step' : undefined} className="flex flex-wrap items-center justify-between gap-2 border-b py-1 text-xs">
                  <a className="underline" href={`#review-${stage.id}`}>{stage.label}</a>
                  <span>
                    {done ? 'Reviewed' : next?.id === stage.id ? 'Up next' : 'Not reviewed'}
                    {count > 0 ? ` · ${count} pending` : ''}
                    {!done && blocked > 0 ? ` · ${blocked} live blocker${blocked === 1 ? '' : 's'}` : ''}
                  </span>
                </li>
              )
            })}
          </ol>
          {next && (firstPending
            ? <button type="button" className={button} disabled={busy || !!editing || conflict} onClick={() => {
              setEditing(firstPending)
              document.getElementById('review-item-editor')?.focus()
            }}>Continue review: {firstPending.property}</button>
            : <a className={`${button} inline-block`} href={`#review-${next.id}`}>Continue review</a>)}
          <p className="text-xs text-muted-foreground">Bank verification: {verification}. Tracked separately from this draft checklist. Completing the checklist does not save a snapshot or approve a final handoff.</p>

          <div id="review-item-editor" tabIndex={-1}>
            {editing && <form className="space-y-2 rounded border p-3 text-xs" onSubmit={e => {
              e.preventDefault()
              const items = state.items.some(row => row.id === editing.id)
                ? state.items.map(row => row.id === editing.id ? editing : row)
                : [...state.items, editing]
              void save({ items, completedStages: isPending(editing) ? state.completedStages.filter(stage => stage !== editing.stage) : state.completedStages })
            }}>
              <fieldset disabled={busy} className="space-y-2">
                <legend className="font-semibold">Review item · {reviewStages.find(stage => stage.id === editing.stage)?.label}</legend>
                <label className="block">Property or group<input required maxLength={120} className={field} value={editing.property} onChange={e => setEditing({ ...editing, property: e.target.value })} /></label>
                <label className="block">Review question<input required maxLength={200} className={field} value={editing.title} onChange={e => setEditing({ ...editing, title: e.target.value })} /></label>
                <div className="grid gap-2 sm:grid-cols-2">
                  <label className="block">Current state<textarea maxLength={1000} className={field} value={editing.current} onChange={e => setEditing({ ...editing, current: e.target.value })} /></label>
                  <label className="block">Proposed state<textarea maxLength={1000} className={field} value={editing.proposed} onChange={e => setEditing({ ...editing, proposed: e.target.value })} /></label>
                </div>
                <label className="block">Answer or note for preparer<textarea maxLength={2000} className={field} value={editing.note} onChange={e => setEditing({ ...editing, note: e.target.value })} /></label>
                <label className="block">Status<select className={field} value={editing.status} onChange={e => setEditing({ ...editing, status: reviewItemStatus.parse(e.target.value) })}>
                  {reviewItemStatus.options.map(status => <option key={status} value={status}>{statuses[status]}</option>)}
                </select></label>
                <div className="flex gap-2">
                  <button type="submit" className={button} disabled={conflict}>Save review item</button>
                  <button type="button" className={button} onClick={() => setEditing(null)}>Cancel</button>
                </div>
              </fieldset>
            </form>}
          </div>
          {notice && <p className="text-xs" role="status">{notice}</p>}
          {reviewStages.map(stage => {
            const items = rows.filter(row => row.stage === stage.id)
            const done = state.completedStages.includes(stage.id)
            const stageBlockers = liveStage(stage.id)?.blockers ?? []
            return (
              <section key={stage.id} id={`review-${stage.id}`} className="space-y-2 border-t pt-3" aria-labelledby={`review-heading-${stage.id}`}>
                <h3 id={`review-heading-${stage.id}`} className="text-xs font-semibold">{stage.label}</h3>
                {stage.id === 'handoff' && <p className="text-xs text-muted-foreground">Share items marked for the preparer separately; review notes are not included in the workbook.</p>}
                {items.length === 0 ? <p className="text-xs text-muted-foreground">No review items recorded for this stage.</p> : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead><tr className="border-b"><th scope="col" className="p-2">Property / item</th><th scope="col" className="p-2">Current state</th><th scope="col" className="p-2">Proposed state</th><th scope="col" className="p-2">Review status</th></tr></thead>
                      <tbody>{items.map(row => (
                        <tr className="border-b align-top" key={row.id}>
                          <th scope="row" className="p-2 font-normal"><strong>{row.property}</strong><br />{row.title}</th>
                          <td className="p-2 whitespace-pre-wrap break-words">{row.current || '—'}</td>
                          <td className="p-2 whitespace-pre-wrap break-words">{row.proposed || '—'}</td>
                          <td className="space-y-1 p-2"><p>{statuses[row.status]}</p>{row.note && <p className="whitespace-pre-wrap break-words">{row.note}</p>}<button type="button" className={`${button} whitespace-nowrap`} disabled={busy || !!editing} onClick={() => { setEditing(row); document.getElementById('review-item-editor')?.focus() }}>Edit item</button></td>
                        </tr>
                      ))}</tbody>
                    </table>
                  </div>
                )}
                <div className="flex flex-wrap gap-2">
                  <button type="button" className={button} disabled={busy || conflict || !!editing || rows.length >= 100} onClick={() => {
                    setEditing({ id: crypto.randomUUID(), stage: stage.id, property: '', title: '', current: '', proposed: '', note: '', status: 'open' })
                    document.getElementById('review-item-editor')?.focus()
                  }}>Add review item</button>
                  <button type="button" className={button} disabled={busy || conflict || !!editing || (!done && (items.some(isPending) || stageBlockers.length > 0))} onClick={() => void save({
                    items: state.items,
                    completedStages: done ? state.completedStages.filter(id => id !== stage.id) : [...state.completedStages, stage.id],
                  })}>{done ? 'Reopen stage' : 'Mark stage reviewed'}</button>
                </div>
                {!done && items.some(isPending) && <p className="text-xs text-muted-foreground">Answer pending items or leave them for the preparer before marking this stage reviewed.</p>}
                {!done && stageBlockers.length > 0 && (
                  <div className="text-xs text-muted-foreground">
                    <p>Live books still block this stage:</p>
                    <ul className="list-disc pl-4">
                      {stageBlockers.map(blocker => <li key={blocker}>{blocker}</li>)}
                    </ul>
                  </div>
                )}
                {stage.id === 'handoff' && <a href="#report-heading" className="text-xs underline">Go to the report and snapshots</a>}
              </section>
            )
          })}
        </>
      )}
    </section>
  )
}
