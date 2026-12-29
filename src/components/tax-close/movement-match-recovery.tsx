'use client'

import { useCallback, useEffect, useState } from 'react'
import {
  ApiError, formatCents, taxApi, type CloseMovementMatches, type SavedMovementMatch,
} from './fmt'
import { kindLabel, ProposalLeg } from './movement-proposal-review'

/** Why an owner cannot remove this match now. The service rechecks all of these in its write transaction. */
export function unmatchBlockReason(view: CloseMovementMatches, match: SavedMovementMatch): string | null {
  if (!match.fromLeg || !match.toLeg) {
    return 'Match details are unavailable. Refresh the page before changing this match.'
  }
  if (!view.editable) return 'This close is finalized. Saved matches cannot be removed.'
  if (view.lockedThroughDate) {
    const firstLocked = [match.fromLeg.date, match.toLeg.date]
      .filter(date => date <= view.lockedThroughDate!)
      .sort()[0]
    if (firstLocked) {
      return `The bookkeeping period for ${firstLocked} is locked. Review the lock in Tax Hub (/tax#period-lock) before removing this match.`
    }
  }
  return null
}

export function SavedMovementMatchesView({
  view, loading, busy, error, notice, onUnmatch, onRefresh,
}: {
  view: CloseMovementMatches | null
  loading: boolean
  busy: boolean
  error: string | null
  notice: string | null
  onUnmatch: (match: SavedMovementMatch) => void
  onRefresh: () => void
}) {
  const hasRemovable = view?.matches.some(match => unmatchBlockReason(view, match) === null) ?? false
  return (
    <section aria-labelledby="saved-movements-heading" className="border rounded p-4 text-xs space-y-2">
      <div className="flex items-center justify-between gap-2">
        <h3 id="saved-movements-heading" className="font-semibold">Saved matches</h3>
        <button type="button" disabled={loading || busy} onClick={onRefresh} className="underline disabled:opacity-50">
          Refresh saved matches
        </button>
      </div>
      {error && <p role="alert" className="text-red-600">{error}</p>}
      {notice && <p role="status" className="text-green-700">{notice}</p>}
      {loading && !view && <p className="text-muted-foreground">Loading saved matches…</p>}
      {view && view.matches.length === 0 && (
        <p className="text-muted-foreground">No saved transfer or card-settlement matches in this close.</p>
      )}
      {view && view.matches.length > 0 && (
        <ul className="space-y-2">
          {view.matches.map(match => {
            const blocked = unmatchBlockReason(view, match)
            const title = `${kindLabel(match.kind)} · matched ${formatCents(match.matchedCents)} ${match.fromLeg?.currency ?? match.toLeg?.currency ?? ''}`.trim()
            return (
              <li key={match.id} className="border-t pt-2 first:border-t-0 first:pt-0">
                <p className="font-medium">
                  {title}
                  {match.remainderCents !== 0 && ` · remainder on larger leg ${formatCents(match.remainderCents)} ${match.fromLeg?.currency ?? match.toLeg?.currency ?? ''}`.trimEnd()}
                </p>
                {match.fromLeg && match.toLeg ? (
                  <div className="mt-1 grid gap-2 sm:grid-cols-2">
                    <ProposalLeg label="From (outflow)" leg={match.fromLeg} />
                    <ProposalLeg label="To (inflow)" leg={match.toLeg} />
                  </div>
                ) : (
                  <p className="text-muted-foreground">Match details are unavailable. Refresh the page before changing this match.</p>
                )}
                {blocked && match.fromLeg && match.toLeg && <p className="text-muted-foreground">{blocked}</p>}
                {!blocked && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => onUnmatch(match)}
                    className="mt-1 font-medium border rounded px-2 py-1 disabled:opacity-50"
                  >
                    Unmatch
                  </button>
                )}
              </li>
            )
          })}
        </ul>
      )}
      {hasRemovable && (
        <p className="text-muted-foreground">
          Removing a match leaves both bank entries in your books. You can then edit them or scan again.
        </p>
      )}
    </section>
  )
}

export function MovementMatchRecovery({ closeId, onChanged, disabled = false, onUnmatching }: {
  closeId: string; onChanged: () => void; disabled?: boolean; onUnmatching?: (busy: boolean) => void
}) {
  const [view, setView] = useState<CloseMovementMatches | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const refresh = useCallback(async (signal?: AbortSignal) => {
    try {
      const next = await taxApi<CloseMovementMatches>(
        `/api/finance/tax-close/${encodeURIComponent(closeId)}/movements`, { signal },
      )
      setView(next)
      return next
    } catch (err) {
      if (!signal?.aborted) setError(err instanceof ApiError ? err.message : 'Could not load saved matches.')
      return null
    } finally {
      if (!signal?.aborted) setLoading(false)
    }
  }, [closeId])

  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    void refresh(controller.signal)
    return () => controller.abort()
  }, [refresh])

  async function reload() {
    setError(null)
    setLoading(true)
    await refresh()
  }

  async function unmatch(match: SavedMovementMatch) {
    if (!view || disabled || busy || !match.fromLeg || !match.toLeg) return
    const summary = `${formatCents(match.matchedCents)} ${match.fromLeg.currency} between ${match.fromLeg.accountName} and ${match.toLeg.accountName}`
    if (!window.confirm(`Remove this saved ${kindLabel(match.kind).toLowerCase()} match of ${summary}? Both entries stay in your books; you can edit them again and scan later.`)) return
    setBusy(true)
    onUnmatching?.(true)
    setError(null)
    setNotice(null)
    try {
      const removed = await taxApi<{ closeUpdatedAt: string }>(
        `/api/finance/tax-close/${encodeURIComponent(closeId)}/movements/${encodeURIComponent(match.id)}`,
        { method: 'DELETE', body: { expectedUpdatedAt: view.closeUpdatedAt } },
      )
      setView(current => current && current.closeUpdatedAt === view.closeUpdatedAt ? {
        ...current,
        closeUpdatedAt: removed.closeUpdatedAt,
        matches: current.matches.filter(item => item.id !== match.id),
      } : current)
      setNotice('Match removed. Both entries can be edited again.')
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not remove the match.')
    } finally {
      await refresh()
      setBusy(false)
      onUnmatching?.(false)
      onChanged()
    }
  }

  return (
    <SavedMovementMatchesView
      view={view}
      loading={loading}
      busy={busy || disabled || loading}
      error={error}
      notice={notice}
      onUnmatch={match => void unmatch(match)}
      onRefresh={() => void reload()}
    />
  )
}
