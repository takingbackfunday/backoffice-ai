'use client'

import Link from 'next/link'
import { useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import {
  ReviewListSchema, ReviewRefSchema, ScopePreviewSchema,
  type ReviewList, type ScopeInput, type ScopePreview,
} from '@/lib/domain/review-schemas'
import { reviewError, reviewRequest } from '@/lib/domain/review-client'
import { generatedPeriodLabel, isGeneratedPeriodLabel } from '@/lib/domain/period-label'
import { ChevronDown } from 'lucide-react'
import { actions, button, card, disclosureSummary, field, primary, statuses } from './styles'
import { ScopeAccountList } from './scope-account-list'

type ReviewListItem = ReviewList['reviews'][number]

const plural = (n: number, one: string, many: string) => n === 1 ? one : many
const sameIds = (a: string[], b: string[]) => a.length === b.length && a.every(id => b.includes(id))

function monthRange(value: string) {
  const [year, month] = value.split('-').map(Number)
  if (!year || !month || month < 1 || month > 12) return null
  const mm = String(month).padStart(2, '0')
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate()
  return { start: `${year}-${mm}-01`, end: `${year}-${mm}-${String(last).padStart(2, '0')}` }
}

function reviewStatusText(r: ReviewListItem) {
  return r.completedAt ? `Last reviewed ${r.completedAt.slice(0, 10)}` : (statuses[r.status as keyof typeof statuses] ?? r.status)
}

function ReviewLink({ r, resume }: { r: ReviewListItem; resume?: boolean }) {
  return <Link className="block min-h-11 border-t pt-2 hover:underline" href={`/review/${r.id}`}>
    <strong>{r.periodLabel}</strong> · {reviewStatusText(r)}<br />
    {r.periodStart} – {r.periodEnd} · {r.accountIds.length} {plural(r.accountIds.length, 'account', 'accounts')}
    {resume ? ' · Resume' : ''}
  </Link>
}

export function ReviewStartPanel({ current, hasReceipts, onSaved }: { current?: ScopeInput & { id: string }; hasReceipts?: boolean; onSaved?: () => void | Promise<void> }) {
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
  const inProgress = list.reviews.filter(r => r.status === 'IN_PROGRESS')
  const resumeReview = inProgress[0]
  const otherReviews = resumeReview ? list.reviews.filter(r => r.id !== resumeReview.id) : list.reviews
  return <>
    {!current && <>
      <h1 className="text-2xl font-semibold">Review</h1>
      {resumeReview && <section className={card} aria-label="Unfinished review">
        <p className="font-medium">Unfinished review</p>
        <Link id="resume-review" className={primary + ' w-full [overflow-wrap:anywhere]'} href={`/review/${resumeReview.id}`}>
          Resume review — {resumeReview.periodLabel} · {resumeReview.periodStart} – {resumeReview.periodEnd} · {resumeReview.accountIds.length} {plural(resumeReview.accountIds.length, 'account', 'accounts')}
        </Link>
      </section>}
    </>}
    <ScopeForm list={list} initial={current ?? { ...list.suggested, accountIds: [] }} reviewId={current?.id} hasReceipts={hasReceipts} onSaved={onSaved} resumeReviewId={!current ? resumeReview?.id : undefined} />
    {!current && <>
      {otherReviews.length > 0 && <details className={`group ${card}`}>
        <summary className={disclosureSummary}><ChevronDown aria-hidden="true" className="size-4 shrink-0 transition-transform group-open:rotate-180" />Other reviews</summary>
        {otherReviews.map(r => <ReviewLink key={r.id} r={r} resume={r.status === 'IN_PROGRESS'} />)}
      </details>}
      <Link className={button} href="/transactions">Transactions</Link>
    </>}
  </>
}

function ScopeForm({ list, initial, reviewId, hasReceipts, onSaved, resumeReviewId }: {
  list: ReviewList; initial: ScopeInput; reviewId?: string; hasReceipts?: boolean; onSaved?: () => void | Promise<void>; resumeReviewId?: string
}) {
  const router = useRouter()
  const isNew = !reviewId
  const locked = Boolean(reviewId && hasReceipts)
  const [label, setLabel] = useState(initial.periodLabel)
  const [labelFollowsDates, setLabelFollowsDates] = useState(
    () => isGeneratedPeriodLabel(initial.periodLabel, initial.periodStart, initial.periodEnd),
  )
  const [start, setStart] = useState(initial.periodStart)
  const [end, setEnd] = useState(initial.periodEnd)
  const [ids, setIds] = useState<string[]>(isNew ? [] : initial.accountIds)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [previewState, setPreviewState] = useState<{ key: string; data?: ScopePreview; loading: boolean; error: string }>(
    () => ({ key: '', loading: isNew, error: '' }))
  const [previewAttempt, setPreviewAttempt] = useState(0)
  const [changeOpen, setChangeOpen] = useState(false)
  const previewSeq = useRef(0)
  // Period key for which the user manually changed the selection, so a late
  // preview/Retry response for that same period never overwrites it.
  const selectionTouchedKey = useRef('')
  const monthRef = useRef<HTMLInputElement>(null)

  // Preview is read-only: page load never creates a review. Stale responses
  // are ignored via a sequence number; a date change (handled in
  // applyDates, not here) clears the old preview/selection, and the new
  // suggestion replaces the selection when its preview arrives.
  useEffect(() => {
    if (!isNew || !start || !end || end < start) return
    const seq = ++previewSeq.current
    const key = `${start}|${end}`
    reviewRequest(`/api/reviews/preview?periodStart=${encodeURIComponent(start)}&periodEnd=${encodeURIComponent(end)}`, ScopePreviewSchema)
      .then(data => {
        if (seq !== previewSeq.current) return
        setPreviewState({ key, data, loading: false, error: '' })
        if (selectionTouchedKey.current !== key) {
          setIds(data.accounts.filter(a => a.suggested).map(a => a.id))
        }
      })
      .catch(e => {
        if (seq !== previewSeq.current) return
        setPreviewState(prev => ({ ...prev, key, loading: false, error: reviewError(e) }))
      })
  }, [isNew, start, end, previewAttempt])

  function applyDates(nextStart: string, nextEnd: string) {
    const datesChanged = nextStart !== start || nextEnd !== end
    setStart(nextStart)
    setEnd(nextEnd)
    if (labelFollowsDates && nextStart && nextEnd) setLabel(generatedPeriodLabel(nextStart, nextEnd))
    if (isNew && datesChanged) {
      // Bump on every date change — including invalid/empty ranges, for
      // which the effect below returns early — so any in-flight response
      // for a previous period is ignored when it eventually arrives.
      previewSeq.current += 1
      selectionTouchedKey.current = ''
      setIds([])
      const valid = Boolean(nextStart && nextEnd && nextEnd >= nextStart)
      setPreviewState({ key: `${nextStart}|${nextEnd}`, loading: valid, error: '' })
    }
  }
  function changeIds(next: string[]) {
    selectionTouchedKey.current = `${start}|${end}`
    setIds(next)
  }
  function changeStart(value: string) { applyDates(value, end) }
  function changeEnd(value: string) { applyDates(start, value) }
  function changeMonth(value: string) {
    const range = monthRange(value)
    if (range) applyDates(range.start, range.end)
  }

  const currentKey = `${start}|${end}`
  const previewLoading = isNew && previewState.loading
  const previewError = previewState.key === currentKey ? previewState.error : ''
  const preview = previewState.key === currentKey && !previewState.loading && !previewState.error ? previewState.data : undefined

  const accountsById = new Map(list.accounts.map(a => [a.id, a]))
  const previewById = new Map((preview?.accounts ?? []).map(a => [a.id, a]))
  const suggestedIds = preview?.accounts.filter(a => a.suggested).map(a => a.id) ?? []
  const suggestedAccounts = suggestedIds.flatMap(id => { const a = accountsById.get(id); return a ? [a] : [] })
  const totalSuggestedRecords = (preview?.accounts ?? []).filter(a => a.suggested).reduce((sum, a) => sum + a.rowCount, 0)
  const archivedSuggested = suggestedAccounts.filter(a => a.archived).length
  const silentSuggested = (preview?.accounts ?? []).filter(a => a.suggested && a.previous && a.rowCount === 0).length
  const notIncluded = preview ? list.accounts.filter(a => !ids.includes(a.id)) : []
  const selectedRecords = ids.reduce((sum, id) => sum + (previewById.get(id)?.rowCount ?? 0), 0)
  const showEmpty = isNew && !previewLoading && !previewError && Boolean(preview) && selectedRecords === 0
  const exactMatchReview = isNew && ids.length > 0 ? list.reviews.find(r =>
    r.periodStart === start && r.periodEnd === end && sameIds(r.accountIds, ids)) : undefined
  // Same destination as the promoted "Resume review" link above: showing a
  // second Resume/Open control for it in the form would be redundant.
  const duplicateResume = Boolean(exactMatchReview && resumeReviewId && exactMatchReview.id === resumeReviewId)
  const heading = label.trim() || generatedPeriodLabel(start, end)

  const hints = Object.fromEntries(list.accounts.map(a => {
    const entry = previewById.get(a.id)
    if (!entry) return [a.id, '']
    if (entry.rowCount > 0) return [a.id, `${entry.rowCount} ${plural(entry.rowCount, 'bank record', 'bank records')}`]
    return [a.id, entry.previous ? 'In your last review · no records in this period' : 'No records in this period']
  }))

  function chooseAnotherMonth() {
    setChangeOpen(true)
    requestAnimationFrame(() => monthRef.current?.focus())
  }

  const periodField = <label className="block min-w-0">Period name
    <input required maxLength={60} className={field} value={label}
      onChange={e => { setLabel(e.target.value); setLabelFollowsDates(false) }} />
  </label>
  const dateFields = <div className="grid gap-3 md:grid-cols-2">
    <label className="min-w-0">Start date<input type="date" required disabled={locked} className={field} value={start} onChange={e => changeStart(e.target.value)} /></label>
    <label className="min-w-0">End date<input type="date" required disabled={locked} min={start} className={field} value={end} onChange={e => changeEnd(e.target.value)} /></label>
  </div>
  const accountFieldset = (withHints: boolean) => <fieldset disabled={locked} className="min-w-0">
    <legend className="font-medium">Which accounts should we check?</legend>
    <p>One account can cover several activities. Selecting it here won’t change assignments.</p>
    <ScopeAccountList accounts={list.accounts} selectedIds={ids} onChange={changeIds}
      disabled={locked || (isNew && previewLoading)} hints={withHints ? hints : undefined} />
    {!list.accounts.length && <Link className={button} href="/accounts/new">Add an account</Link>}
  </fieldset>

  return <form className={card} onSubmit={async e => {
    e.preventDefault()
    if (busy || previewLoading || duplicateResume) return
    setBusy(true)
    setError('')
    try {
      const input: ScopeInput = locked
        ? { periodStart: initial.periodStart, periodEnd: initial.periodEnd, periodLabel: label.trim(), accountIds: initial.accountIds }
        : { periodStart: start, periodEnd: end, periodLabel: label.trim(), accountIds: ids }
      const saved = await reviewRequest(reviewId ? `/api/reviews/${reviewId}` : '/api/reviews', ReviewRefSchema, input, reviewId ? 'PATCH' : 'POST')
      if (onSaved) await onSaved()
      else router.push(`/review/${saved.id}`)
    } catch (e) { setError(reviewError(e)); setBusy(false) }
  }}>
    {isNew ? <>
      <h2 className="text-2xl font-semibold">{heading}</h2>
      {previewLoading && <p role="status">Checking accounts for this period…</p>}
      {preview && !previewLoading && <>
        <p>{suggestedIds.length} {plural(suggestedIds.length, 'account', 'accounts')} with activity or in your last review · {totalSuggestedRecords} {plural(totalSuggestedRecords, 'bank record', 'bank records')}</p>
        {(archivedSuggested > 0 || silentSuggested > 0) && <p>Includes{archivedSuggested > 0 && <> {archivedSuggested} archived {plural(archivedSuggested, 'account', 'accounts')}</>}{archivedSuggested > 0 && silentSuggested > 0 ? ' and' : ''}{silentSuggested > 0 && <> {silentSuggested} {plural(silentSuggested, 'account', 'accounts')} silent since your last review (no records in this period)</> }.</p>}
        {notIncluded.length > 0 && <details className="group">
          <summary className={disclosureSummary}><ChevronDown aria-hidden="true" className="size-4 shrink-0 transition-transform group-open:rotate-180" />{notIncluded.length} other {plural(notIncluded.length, 'account', 'accounts')} not included</summary>
          <ul className="list-inside list-disc">
            {notIncluded.map(a => <li key={a.id} className="min-h-11 break-words py-2">{a.name}</li>)}
          </ul>
        </details>}
      </>}
      {previewError && <div role="alert" className="space-y-2">
        <p>Couldn’t check accounts for this period. {previewError} You can still choose accounts manually below.</p>
        <button type="button" className={button} onClick={() => { setPreviewState(prev => ({ ...prev, loading: true, error: '' })); setPreviewAttempt(n => n + 1) }}>Retry</button>
      </div>}
      {showEmpty && <div role="status" className="space-y-2">
        <p>No bank records for {label.trim() || generatedPeriodLabel(start, end)}</p>
        <p>A quiet account with statement evidence can still be reviewed.</p>
        <div className={actions}>
          <Link className={button} href="/upload">Import transactions</Link>
          <button type="button" className={button} onClick={chooseAnotherMonth}>Choose another month</button>
        </div>
      </div>}
      <details open={changeOpen} onToggle={e => setChangeOpen(e.currentTarget.open)}>
        <summary className={disclosureSummary}><ChevronDown aria-hidden="true" className={`size-4 shrink-0 transition-transform ${changeOpen ? 'rotate-180' : ''}`} />Change month or accounts</summary>
        <div className="space-y-3 pt-2">
          {periodField}
          <label className="block min-w-0">Month
            <input ref={monthRef} type="month" className={field} value={start.slice(0, 7)} onChange={e => changeMonth(e.target.value)} />
          </label>
          {dateFields}
          {accountFieldset(true)}
        </div>
      </details>
    </> : <>
      <h2 className="text-lg font-semibold">{locked ? 'Rename review' : 'Edit dates and accounts'}</h2>
      {locked && (
        <p>Start a separate review to change dates or accounts. <Link className="underline" href="/review">Start a separate review</Link></p>
      )}
      {periodField}
      {dateFields}
      {accountFieldset(false)}
    </>}
    {error && <p role="alert">{error}</p>}
    {duplicateResume ? (
      <p role="status">This scope matches your <a className="underline" href="#resume-review">unfinished review above</a>.</p>
    ) : showEmpty && !exactMatchReview ? (
      ids.length > 0 && <button className={button} disabled={busy || previewLoading || !label.trim()}>{busy ? 'Saving…' : 'Start anyway'}</button>
    ) : (
      <button className={`${primary} max-w-full [overflow-wrap:anywhere]`} disabled={busy || previewLoading || !ids.length || !label.trim() || !start || !end || end < start}>
        {busy ? 'Saving…' : locked ? 'Save name' : reviewId ? 'Save scope' : exactMatchReview
          ? `${exactMatchReview.status === 'IN_PROGRESS' ? 'Resume' : 'Open'} ${exactMatchReview.periodLabel}`
          : 'Start review'}
      </button>
    )}
  </form>
}
