'use client'

import { useState } from 'react'
import { ApiError, CloseStatus, CloseStatusPeriod, PeriodDetail, formatCents, taxApi } from './fmt'
import { PeriodEditor } from './period-editor'

const STATUS_LABEL: Record<string, string> = {
  unverified: 'Unverified',
  reconciled: 'Reconciled',
  needs_review: 'Needs review',
  mismatched: 'Mismatched',
}

export function ReconciliationSection({
  closeId, status, accounts, onChanged,
}: {
  closeId: string
  status: CloseStatus
  accounts: { id: string; name: string }[]
  onChanged: () => void
}) {
  const [selected, setSelected] = useState<CloseStatusPeriod | null>(null)
  const [detail, setDetail] = useState<PeriodDetail | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const accountName = new Map(accounts.map(a => [a.id, a.name]))

  async function openPeriod(period: CloseStatusPeriod) {
    if (selected?.periodId === period.periodId) return
    setSelected(period)
    setDetail(null)
    setLoading(true)
    setError(null)
    try {
      setDetail(await taxApi<PeriodDetail>(`/api/finance/tax-close/${closeId}/periods/${period.periodId}`))
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not load the period.')
    } finally {
      setLoading(false)
    }
  }

  async function handleSaved() {
    onChanged()
    if (selected) {
      try {
        setDetail(await taxApi<PeriodDetail>(`/api/finance/tax-close/${closeId}/periods/${selected.periodId}`))
      } catch {
        // Keep showing the saved editor; status refresh already surfaced errors.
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
          {status.counts.reconciled ?? 0} reconciled · {status.counts.needs_review ?? 0} needs review ·{' '}
          {status.counts.mismatched ?? 0} mismatched · {status.counts.unverified ?? 0} unverified
        </p>
      </div>
      <p className="text-xs text-muted-foreground">
        A missing statement stays unverified, even in a zero-activity month. Edit a period to enter its statement
        balances and lines, then Reconcile to verify them against the ledger.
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
                        {selected?.periodId === period.periodId ? 'Editing…' : 'Edit'}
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
        <div className="space-y-2">
          <h3 className="text-xs font-semibold">
            {accountName.get(detail.accountId) ?? detail.accountId} · {detail.period} ·{' '}
            {STATUS_LABEL[detail.status] ?? detail.status}
          </h3>
          <p className="text-xs text-muted-foreground">
            Statement activity: {formatCents(detail.statementActivityCents)} · Currency: {detail.currency}
          </p>
          <PeriodEditor closeId={closeId} detail={detail} onSaved={handleSaved} />
        </div>
      )}
    </section>
  )
}
