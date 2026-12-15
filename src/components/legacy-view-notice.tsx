'use client'

import Link from 'next/link'
import { useState } from 'react'
import { useRouter } from 'next/navigation'
import type { LegacyViewState } from '@/lib/domain/legacy-view'
import { button, primary } from '@/components/review/styles'

function aggregate(totals: LegacyViewState['totals']): LegacyViewState['totals'][number] | null {
  if (!totals.length) return null
  return totals[0]
}

function UndecidedNotice({ totals, truncated }: { totals: LegacyViewState['totals']; truncated: boolean }) {
  return (
    <section aria-labelledby="undecided-view-heading"
      className="rounded-lg border border-amber-300 bg-amber-50 p-3 space-y-2 text-sm text-amber-950">
      <div>
        <h3 id="undecided-view-heading" className="font-semibold">Undecided entries are excluded from business measures</h3>
        <p>
          These entries have no business destination yet (Unassigned or Unattributed). They stay in bank history and cash
          totals, but are left out of revenue, expenses, matching and reports until you assign them.
        </p>
      </div>
      <ul className="space-y-1 text-xs">
        {totals.map(total => (
          <li key={total.currency}>
            <strong>{total.currency}</strong>: Undecided in {total.undecidedInflow} · out {total.undecidedOutflow}
            {' '}· {total.undecidedLines} {total.undecidedLines === 1 ? 'line' : 'lines'}
          </li>
        ))}
      </ul>
      {truncated && <p role="alert" className="text-xs text-amber-900">Only the first 10,000 bank records were included in this overview.</p>}
      <div className="flex flex-wrap items-center gap-2">
        <Link className={button} href="/review">Review undecided</Link>
        <Link className={button} href="/transactions">Open Transactions</Link>
      </div>
    </section>
  )
}

/** Deterministic in-app "What changed" card for pre-Stage-B business owners.
 * Display-only: the Bank view never feeds P&L, tax, matching or exports. */
export function LegacyViewNotice({ snapshot, compact = false }: { snapshot: LegacyViewState; compact?: boolean }) {
  const router = useRouter()
  const [acknowledged, setAcknowledged] = useState(Boolean(snapshot.acknowledgedAt) || !snapshot.active)
  const [confirming, setConfirming] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const active = snapshot.active && !acknowledged
  const first = aggregate(snapshot.totals)

  async function acknowledge() {
    if (saving) return
    setSaving(true)
    setError('')
    try {
      const res = await fetch('/api/legacy-view', { method: 'POST' })
      const json = await res.json()
      if (!res.ok || json.error) throw new Error(json.error || 'Could not save acknowledgement')
      setAcknowledged(true)
      setConfirming(false)
      router.refresh()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save acknowledgement')
    } finally {
      setSaving(false)
    }
  }

  if (!snapshot.legacy) return <UndecidedNotice totals={snapshot.totals} truncated={snapshot.truncated} />
  if (!active && !compact) return null

  return (
    <section aria-labelledby="legacy-view-heading"
      className={`rounded-lg border border-amber-300 bg-amber-50 text-amber-950 ${compact ? 'p-4' : 'p-3'} space-y-2 text-sm`}>
      <div>
        <h3 id="legacy-view-heading" className="font-semibold">Bank view vs Business view</h3>
        <p>
          {active ? (
            <>Your business measures include only entries assigned to a business destination (or Business overhead).
            Personal and undecided entries stay in bank history and cash totals, but are excluded from business measures.</>
          ) : (
            <>Your Bank view / Business view notice has retired. Undecided entries remain excluded from business measures
            until you assign them in Review or Transactions.</>
          )}
        </p>
      </div>
      {first && (
        <div className="overflow-x-auto">
          <table className="w-full text-xs" aria-label="Bank view, Business view and Undecided totals">
            <thead>
              <tr className="border-b border-amber-300 text-left">
                <th className="py-1 pr-3 font-medium">Currency</th>
                <th className="py-1 pr-3 font-medium">Bank view (all cash)</th>
                <th className="py-1 pr-3 font-medium">Business view (assigned only)</th>
                <th className="py-1 font-medium">Undecided (excluded)</th>
              </tr>
            </thead>
            <tbody>
              {snapshot.totals.map(total => (
                <tr key={total.currency} className="border-b border-amber-200/70 last:border-b-0">
                  <td className="py-1 pr-3 font-medium">{total.currency}</td>
                  <td className="py-1 pr-3">in {total.inflow} · out {total.outflow}</td>
                  <td className="py-1 pr-3">in {total.assignedInflow} · out {total.assignedOutflow}</td>
                  <td className="py-1">in {total.undecidedInflow} · out {total.undecidedOutflow} · {total.undecidedLines} {total.undecidedLines === 1 ? 'line' : 'lines'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {snapshot.truncated && (
        <p role="alert" className="text-xs text-amber-900">Only the first 10,000 bank records were included in this overview.</p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Link className={button} href="/review">Review undecided</Link>
        <Link className={button} href="/transactions">Open Transactions</Link>
        {active && !confirming && (
          <button type="button" className={button} disabled={saving} onClick={() => setConfirming(true)}>
            Acknowledge remaining undecided are excluded
          </button>
        )}
      </div>
      {active && confirming && (
        <div role="alert" className="space-y-2 rounded border border-amber-400 bg-white/60 p-3">
          <p>
            This retires the Bank view / Business view notice. Any remaining undecided entries stay excluded from business
            measures until you assign them. You can still review them at any time.
          </p>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={primary} disabled={saving} onClick={() => void acknowledge()}>
              {saving ? 'Saving…' : 'Yes, exclude remaining undecided'}
            </button>
            <button type="button" className={button} disabled={saving} onClick={() => setConfirming(false)}>Cancel</button>
          </div>
        </div>
      )}
      {error && <p role="alert" className="text-destructive">{error}</p>}
    </section>
  )
}
