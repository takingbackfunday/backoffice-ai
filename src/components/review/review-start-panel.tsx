'use client'

import Link from 'next/link'
import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { ReviewListSchema, ReviewRefSchema, type ReviewList, type ScopeInput } from '@/lib/domain/review-schemas'
import { reviewError, reviewRequest } from '@/lib/domain/review-client'
import { actions, button, card, field, primary, statuses } from './styles'

export function ReviewStartPanel({ current, onSaved }: { current?: ScopeInput & { id: string }; onSaved?: () => void | Promise<void> }) {
  const [list, setList] = useState<ReviewList>()
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    let active = true
    reviewRequest('/api/reviews', ReviewListSchema)
      .then(data => { if (active) setList(data) })
      .catch(e => { if (active) setError(reviewError(e)) })
    return () => { active = false }
  }, [attempt])
  if (error) return <p role="alert">{error} <button className={button} onClick={() => { setError(''); setAttempt(n => n + 1) }}>Retry</button></p>
  if (!list) return <p role="status">Loading accounts…</p>
  return <>
    {!current && <>
      <h1 className="text-2xl font-semibold">Review</h1>
      {list.reviews.length > 0 && <section className={card}>
        <h2 className="text-lg font-semibold">Saved reviews</h2>
        {list.reviews.map(r => <Link key={r.id} className="block min-h-11 border-t pt-2 hover:underline" href={`/review/${r.id}`}>
          <strong>{r.periodLabel}</strong> · {statuses[r.status]}<br />
          {r.periodStart} – {r.periodEnd} · {r.accountIds.length} accounts · Resume
        </Link>)}
      </section>}
    </>}
    <ScopeForm list={list} initial={current ?? list.suggested} reviewId={current?.id} onSaved={onSaved} />
    {!current && <Link className={button} href="/transactions">Transactions</Link>}
  </>
}

function ScopeForm({ list, initial, reviewId, onSaved }: {
  list: ReviewList; initial: ScopeInput; reviewId?: string; onSaved?: () => void | Promise<void>
}) {
  const router = useRouter()
  const [label, setLabel] = useState(initial.periodLabel)
  const [start, setStart] = useState(initial.periodStart)
  const [end, setEnd] = useState(initial.periodEnd)
  const [ids, setIds] = useState(initial.accountIds)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  return <form className={card} onSubmit={async e => {
    e.preventDefault()
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const input: ScopeInput = { periodStart: start, periodEnd: end, periodLabel: label.trim(), accountIds: ids }
      const saved = await reviewRequest(reviewId ? `/api/reviews/${reviewId}` : '/api/reviews', ReviewRefSchema, input, reviewId ? 'PATCH' : 'POST')
      if (onSaved) await onSaved()
      else router.push(`/review/${saved.id}`)
    } catch (e) { setError(reviewError(e)); setBusy(false) }
  }}>
    <h2 className="text-lg font-semibold">{reviewId ? 'Edit dates and accounts' : 'Start a review'}</h2>
    <label className="block">Period name<input required maxLength={60} className={field} value={label} onChange={e => setLabel(e.target.value)} /></label>
    <div className="grid gap-3 md:grid-cols-2">
      <label className="min-w-0">Start date<input type="date" required className={field} value={start} onChange={e => setStart(e.target.value)} /></label>
      <label className="min-w-0">End date<input type="date" required min={start} className={field} value={end} onChange={e => setEnd(e.target.value)} /></label>
    </div>
    <fieldset>
      <legend className="font-medium">Which accounts should we check?</legend>
      <p>One account can cover several activities. Selecting it here won’t change assignments.</p>
      {list.accounts.map(a => <label key={a.id} className={actions + ' min-h-11'}>
        <input type="checkbox" className="size-5" checked={ids.includes(a.id)}
          onChange={e => setIds(e.target.checked ? [...ids, a.id] : ids.filter(id => id !== a.id))} />
        {a.name} · {a.currency}
      </label>)}
      {!list.accounts.length && <Link className={button} href="/accounts/new">Add an account</Link>}
    </fieldset>
    {error && <p role="alert">{error}</p>}
    <button className={primary} disabled={busy || !ids.length || !label.trim()}>{busy ? 'Saving…' : reviewId ? 'Save scope' : 'Start review'}</button>
  </form>
}
