'use client'

import { useState } from 'react'
import type { StatementSetHandle } from './hooks/use-statement-set'
import { ApiError, statementsApi } from './fmt'

type IssueReview = {
  previewHash: string | null
  blockers: { code: string; subjectKey: string; message: string; waivable: boolean }[]
  ready: boolean
  periodLockAvailable?: boolean
}

/**
 * Issue is app-only: it binds to a preview hash under Serializable isolation
 * and needs the owner's attestation. The agent can never issue.
 */
export function IssuePanel({ handle, onIssued }: {
  handle: StatementSetHandle
  onIssued: () => Promise<void>
}) {
  const { set } = handle
  const [review, setReview] = useState<IssueReview | null>(null)
  const [name, setName] = useState('')
  const [title, setTitle] = useState('')
  const [issued, setIssued] = useState<{ id: string; contentHash: string; downloadPath: string } | null>(null)
  const [loading, setLoading] = useState(false)
  const [lockThrough, setLockThrough] = useState(false)

  async function check() {
    setLoading(true)
    setLockThrough(false)
    try {
      setReview(await statementsApi<IssueReview>(`/api/finance/statements/${set.id}/issue-preview`))
    } catch (err) {
      handle.setError(err instanceof ApiError ? err.message : 'Could not check issue readiness.')
    } finally {
      setLoading(false)
    }
  }

  async function issue() {
    if (!review?.previewHash) return
    try {
      const result = await handle.run('issue', () => statementsApi<{ id: string; contentHash: string; downloadPath: string }>(
        `/api/finance/statements/${set.id}/issue`,
        { method: 'POST', body: { previewHash: review.previewHash, attestation: { name: name.trim(), title: title.trim() }, ...(lockThrough && { lockThrough: true }) } },
      ))
      setIssued(result)
      setReview(null)
      await onIssued()
    } catch (err) {
      handle.setError(err instanceof ApiError ? err.message : 'Could not issue the statements.')
      await check()
    }
  }

  return (
    <div className="space-y-2 rounded-md border p-3">
      <h3 className="text-sm font-semibold">Issue</h3>
      <p className="text-xs text-muted-foreground">
        Issue is owner-only and app-only. Every remaining blocker must be resolved or waived with a written explanation,
        which is printed in the notes. The issued snapshot becomes immutable.
      </p>

      {handle.error && <p className="text-xs text-red-600" role="alert">{handle.error}</p>}

      <button type="button" onClick={() => void check()} disabled={loading}
        className="rounded-md border px-3 py-1.5 text-xs font-medium hover:bg-muted disabled:opacity-50">
        {loading ? 'Checking…' : 'Check issue readiness'}
      </button>

      {review && !review.ready && (
        <ul className="space-y-1 text-xs text-red-700">
          {review.blockers.map(blocker => (
            <li key={`${blocker.code}:${blocker.subjectKey}`}>{blocker.message}</li>
          ))}
        </ul>
      )}

      {review?.ready && review.previewHash && (
        <div className="space-y-2">
          <p className="text-xs text-green-700">
            Ready. Preview hash {review.previewHash.slice(0, 12)}… — issuing binds to exactly these figures.
          </p>
          <div className="grid grid-cols-2 gap-3">
            <label className="text-xs space-y-1">
              <span className="font-medium">Owner name</span>
              <input value={name} onChange={event => setName(event.target.value)} className="w-full rounded-md border px-3 py-1.5 text-sm" />
            </label>
            <label className="text-xs space-y-1">
              <span className="font-medium">Title</span>
              <input value={title} onChange={event => setTitle(event.target.value)} placeholder="Owner" className="w-full rounded-md border px-3 py-1.5 text-sm" />
            </label>
          </div>
          <p className="text-xs text-muted-foreground">
            &ldquo;I certify that these statements are true and complete to the best of my knowledge.&rdquo;
          </p>
          {review.periodLockAvailable && <label className="flex items-center gap-2 text-xs">
            <input type="checkbox" checked={lockThrough} disabled={Boolean(handle.busy)} onChange={event => setLockThrough(event.target.checked)} />
            Also lock all bookkeeping through {set.asOfDate}.
          </label>}
          <button type="button" onClick={() => void issue()} disabled={handle.busy === 'issue' || !name.trim() || !title.trim()}
            className="rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground disabled:opacity-50">
            {handle.busy === 'issue' ? 'Issuing…' : 'Issue statements'}
          </button>
        </div>
      )}

      {issued && (
        <p className="text-xs text-green-700">
          Issued (hash {issued.contentHash.slice(0, 12)}…). <a className="underline underline-offset-2" href={issued.downloadPath}>Download the PDF</a> and
          hand it to the lender yourself.
        </p>
      )}
    </div>
  )
}
