'use client'

import { useEffect, useRef, useState } from 'react'
import { ApiError, CloseStatus, CloseStatusPeriod, PeriodDetail, formatCents, taxApi } from './fmt'
import { PeriodDetailRequestTracker } from './period-detail-request'
import { PeriodEditor } from './period-editor'
import { PeriodReconciliationSummary } from './period-reconciliation-summary'

const STATUS_LABEL: Record<string, string> = {
  unverified: 'Unverified',
  reconciled: 'Reconciled',
  owner_attested: 'Owner-attested',
  needs_review: 'Needs review',
  mismatched: 'Mismatched',
}

/**
 * One loaded period: read-only summary first, mutating editor only after an
 * explicit "Edit statement" (URL preselection therefore never opens the
 * editor). The editor is keyed by period so drafts can never carry across
 * periods.
 */
export function PeriodDetailPanel({
  closeId, detail, accountName, editing, onToggleEditing, onSaved,
}: {
  closeId: string
  detail: PeriodDetail
  accountName?: string
  editing: boolean
  onToggleEditing: (editing: boolean) => void
  onSaved: () => void
}) {
  return (
    <div className="space-y-2">
      <h3 className="text-xs font-semibold">
        {accountName ?? detail.accountId} · {detail.period} ·{' '}
        {STATUS_LABEL[detail.status] ?? detail.status}
      </h3>
      <p className="text-xs text-muted-foreground">
        Statement activity: {formatCents(detail.statementActivityCents)} · Currency: {detail.currency}
      </p>
      <PeriodReconciliationSummary detail={detail} />
      {editing ? (
        <>
          <p>
            <button type="button" className="text-xs underline" onClick={() => onToggleEditing(false)}>
              Close editor
            </button>
          </p>
          <PeriodEditor key={detail.periodId} closeId={closeId} detail={detail} onSaved={onSaved} />
        </>
      ) : (
        <p>
          <button type="button" className="text-xs font-medium border rounded px-3 py-1.5" onClick={() => onToggleEditing(true)}>
            Edit statement
          </button>
        </p>
      )}
    </div>
  )
}

export function ReconciliationSection({
  closeId, status, accounts, onChanged, initialPeriodId,
}: {
  closeId: string
  status: CloseStatus
  accounts: { id: string; name: string }[]
  onChanged: () => void
  /** URL-preselected period (validated server-side against `status.periods`). */
  initialPeriodId?: string | null
}) {
  const [selected, setSelected] = useState<CloseStatusPeriod | null>(null)
  const [detail, setDetail] = useState<PeriodDetail | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [editing, setEditing] = useState(false)
  const autoOpenedRef = useRef(false)
  const [requests] = useState(() => new PeriodDetailRequestTracker())

  const accountName = new Map(accounts.map(a => [a.id, a.name]))

  // Drop any in-flight detail fetch on unmount so it cannot set state afterwards.
  useEffect(() => () => {
    requests.invalidate()
    autoOpenedRef.current = false
  }, [requests])

  async function openPeriod(period: CloseStatusPeriod) {
    if (selected?.periodId === period.periodId && detail) return
    const { sequence, signal } = requests.begin()
    setSelected(period)
    setDetail(null)
    setEditing(false)
    setLoading(true)
    setError(null)
    try {
      const next = await taxApi<PeriodDetail>(
        `/api/finance/tax-close/${closeId}/periods/${period.periodId}`, { signal },
      )
      // A newer selection superseded this fetch (or returned another period):
      // never apply the stale payload over the current panel.
      if (!requests.isCurrent(sequence)) return
      if (next.periodId !== period.periodId) throw new Error('Unexpected period')
      setDetail(next)
    } catch (err) {
      if (!requests.isCurrent(sequence) || (err instanceof Error && err.name === 'AbortError')) return
      setError(err instanceof ApiError ? err.message : 'Could not load the period.')
    } finally {
      if (requests.isCurrent(sequence)) setLoading(false)
    }
  }

  // URL preselection (`?periodId=`): load that period's read-only preview
  // once on mount — NOT the mutating editor, which opens only via the
  // explicit "Edit statement" button. The server page only forwards ids
  // present in `status.periods`, so a foreign id never selects a period here.
  useEffect(() => {
    if (!initialPeriodId || autoOpenedRef.current) return
    const period = status.periods.find(p => p.periodId === initialPeriodId)
    if (!period) return
    autoOpenedRef.current = true
    void openPeriod(period)
    // openPeriod reads current selection state; rerun only for a new preselection.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialPeriodId, status.periods])

  async function handleSaved() {
    onChanged()
    if (!selected) return
    const period = selected
    const { sequence, signal } = requests.begin()
    try {
      const next = await taxApi<PeriodDetail>(
        `/api/finance/tax-close/${closeId}/periods/${period.periodId}`, { signal },
      )
      if (!requests.isCurrent(sequence)) return
      if (next.periodId !== period.periodId) throw new Error('Unexpected period')
      setError(null)
      setDetail(next)
    } catch {
      if (requests.isCurrent(sequence)) {
        setDetail(null)
        setError('Statement saved. Could not refresh the comparison. Select View to try again.')
      }
    }
  }

  const grouped = new Map<string, CloseStatusPeriod[]>()
  for (const period of status.periods) {
    const list = grouped.get(period.accountId) ?? []
    list.push(period)
    grouped.set(period.accountId, list)
  }

  return (
    <section className="space-y-3" aria-labelledby="recon-heading">
      <div className="flex items-baseline justify-between gap-3 flex-wrap">
        <h2 id="recon-heading" className="text-sm font-semibold">Reconciliation</h2>
        <p className="text-xs text-muted-foreground">
          {status.counts.reconciled ?? 0} reconciled · {status.counts.owner_attested ?? 0} owner-attested · {status.counts.needs_review ?? 0} needs review ·{' '}
          {status.counts.mismatched ?? 0} mismatched · {status.counts.unverified ?? 0} unverified
        </p>
      </div>
      <p className="text-xs text-muted-foreground">
        A missing statement stays unverified, even in a zero-activity month. View a period to preview its
        reconciliation read-only; choose Edit statement to enter balances and lines, then Reconcile to verify
        them against the ledger.
      </p>

      {error && <p className="text-xs text-red-600" role="alert">{error}</p>}

      <div className="space-y-4">
        {[...grouped.entries()].map(([accountId, periods]) => (
          <div key={accountId}>
            <h3 className="text-xs font-medium mb-1">{accountName.get(accountId) ?? accountId}</h3>
            <table className="w-full text-xs">
              <thead>
                <tr className="text-left text-muted-foreground border-b">
                  <th className="py-1 pr-3 font-medium">Period</th>
                  <th className="py-1 pr-3 font-medium">Currency</th>
                  <th className="py-1 pr-3 font-medium">Status</th>
                  <th className="py-1 font-medium" />
                </tr>
              </thead>
              <tbody>
                {periods.map(period => (
                  <tr key={period.periodId} className="border-b last:border-0">
                    <td className="py-1 pr-3 tabular-nums">{period.period}</td>
                    <td className="py-1 pr-3">{period.currency}</td>
                    <td className="py-1 pr-3">{STATUS_LABEL[period.status] ?? period.status}</td>
                    <td className="py-1 text-right">
                      <button type="button" className="underline" onClick={() => openPeriod(period)}>
                        {detail?.periodId === period.periodId ? 'Viewing' : 'View'}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ))}
        {grouped.size === 0 && <p className="text-xs text-muted-foreground">No periods yet.</p>}
      </div>

      {loading && <p className="text-xs text-muted-foreground">Loading period…</p>}
      {detail && selected && (
        <PeriodDetailPanel
          closeId={closeId}
          detail={detail}
          accountName={accountName.get(detail.accountId)}
          editing={editing}
          onToggleEditing={setEditing}
          onSaved={handleSaved}
        />
      )}
    </section>
  )
}
