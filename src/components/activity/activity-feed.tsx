'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import type { ActivityEntry } from '@/lib/domain/activity'

interface Feed {
  entries: ActivityEntry[]
  note: string
}

/**
 * Stage C C6 · Activity feed (HA-U8).
 *
 * Unified read-only feed over `ReviewReceipt` + `MonitorFinding`
 * (`GET /api/activity`, gated by `GLOBAL_IA_V2_ENABLED`). Receipts link
 * into `/review/[id]`; findings and already-open receipts show their
 * recorded summary only. Dismissed findings stay visible with a badge.
 */
export function ActivityFeed() {
  const [feed, setFeed] = useState<Feed | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let active = true
    fetch('/api/activity?limit=50')
      .then(async (r) => {
        if (!r.ok) throw new Error(r.status === 404 ? 'Activity is not available.' : 'Could not load activity.')
        return r.json()
      })
      .then((json) => { if (active) setFeed(json.data as Feed) })
      .catch((err) => { if (active) setError(err instanceof Error ? err.message : 'Could not load activity.') })
    return () => { active = false }
  }, [])

  if (error) return <p role="alert" className="text-sm text-red-600">{error}</p>
  if (!feed) return <p role="status" className="text-sm text-muted-foreground">Loading activity…</p>

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">{feed.note}</p>
      {feed.entries.length === 0 ? (
        <p role="status" className="text-sm text-muted-foreground">
          Nothing here yet. Finish a review or let a proactive monitor surface a finding.
        </p>
      ) : (
        <ul className="space-y-3" aria-label="Recent activity">
          {feed.entries.map((entry) => (
            <li key={`${entry.kind}:${entry.id}`} className="rounded-lg border bg-white p-3">
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className={`inline-flex min-h-[44px] items-center rounded-full px-2.5 text-sm font-medium ${
                    entry.kind === 'receipt' ? 'bg-[#EEEDFE] text-[#3C3489]' : 'bg-[#FFF4E5] text-[#6B4E00]'
                  }`}
                >
                  {entry.kind === 'receipt' ? 'Review decision' : 'Proactive finding'}
                </span>
                <span className="text-sm text-muted-foreground">{entry.createdAt.slice(0, 10)}</span>
                {entry.kind === 'finding' && entry.dismissedAt && (
                  <span className="text-sm text-muted-foreground">Dismissed {entry.dismissedAt.slice(0, 10)}</span>
                )}
              </div>
              <p className="mt-2 text-sm">{entry.summary}</p>
              <p className="mt-1 text-sm text-muted-foreground">
                {entry.kind === 'receipt' ? entry.actionType.replace(/_/g, ' ').toLowerCase() : entry.monitorType.replace(/_/g, ' ').toLowerCase()}
              </p>
              {entry.kind === 'receipt' && entry.href && (
                <Link
                  href={entry.href}
                  className="mt-2 inline-flex min-h-[44px] items-center rounded-md border px-3 py-2 text-sm font-medium hover:bg-muted"
                >
                  Open in Review
                </Link>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
