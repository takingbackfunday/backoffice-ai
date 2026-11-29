'use client'

import { useState } from 'react'
import {
  ApiError, MovementProposal, SnapshotSummary, TaxCloseReportDto, formatCents, taxApi,
} from './fmt'

// Mirror of TAX_CLOSE_EXPORT_PATH in `@/lib/tax-close/report` (a server-only
// module — do not import it into this client component).
const TAX_CLOSE_EXPORT_PATH = '/api/finance/tax-close-export'

export function ReportSection({ closeId, onChanged }: { closeId: string; onChanged: () => void }) {
  const [report, setReport] = useState<TaxCloseReportDto | null>(null)
  const [proposal, setProposal] = useState<MovementProposal | null>(null)
  const [snapshots, setSnapshots] = useState<SnapshotSummary[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  async function loadReport() {
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      setReport(await taxApi<TaxCloseReportDto>(`/api/finance/tax-close/${closeId}/report`))
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not load the report.')
    } finally {
      setBusy(false)
    }
  }

  async function propose() {
    setBusy(true)
    setError(null)
    try {
      setProposal(await taxApi<MovementProposal>(`/api/finance/tax-close/${closeId}/movements/propose`, {
        method: 'POST',
        body: {},
      }))
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not scan movements.')
    } finally {
      setBusy(false)
    }
  }

  async function freeze() {
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const frozen = await taxApi<{ revision: number; isDraft: boolean; downloadPath: string }>(
        `/api/finance/tax-close/${closeId}/freeze`,
        { method: 'POST', body: {} },
      )
      setNotice(`Frozen revision ${frozen.revision}${frozen.isDraft ? ' (draft — unresolved items remain)' : ''}.`)
      onChanged()
      setSnapshots(await taxApi<SnapshotSummary[]>(`/api/finance/tax-close/${closeId}/snapshots`))
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not freeze the close.')
    } finally {
      setBusy(false)
    }
  }

  async function loadSnapshots() {
    setBusy(true)
    setError(null)
    try {
      setSnapshots(await taxApi<SnapshotSummary[]>(`/api/finance/tax-close/${closeId}/snapshots`))
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not load snapshots.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="space-y-3" aria-labelledby="report-heading">
      <h2 id="report-heading" className="text-sm font-semibold">Bank-to-tax report</h2>
      <p className="text-xs text-muted-foreground">
        Every dollar appears once in the bridge. Unresolved amounts stay visible but out of the candidate tax lines;
        a card settlement never creates a second deduction for the purchase.
      </p>
      <div className="flex flex-wrap gap-2">
        <button type="button" disabled={busy} onClick={loadReport} className="text-xs font-medium border rounded px-3 py-1.5 disabled:opacity-50">
          {busy ? 'Working…' : 'Load report'}
        </button>
        <button type="button" disabled={busy} onClick={propose} className="text-xs font-medium border rounded px-3 py-1.5 disabled:opacity-50">
          Scan movement matches
        </button>
        <button type="button" disabled={busy} onClick={freeze} className="text-xs font-medium border rounded px-3 py-1.5 disabled:opacity-50">
          Freeze handoff
        </button>
        <button type="button" disabled={busy} onClick={loadSnapshots} className="text-xs font-medium border rounded px-3 py-1.5 disabled:opacity-50">
          Snapshots
        </button>
      </div>
      {error && <p className="text-xs text-red-600" role="alert">{error}</p>}
      {notice && <p className="text-xs text-green-700" role="status">{notice}</p>}

      {report && (
        <div className="space-y-3 border rounded p-4 text-xs">
          <p className="tabular-nums">
            Candidate rent {formatCents(report.candidateTaxLines.rentIncomeCents)} · Candidate expense{' '}
            {formatCents(report.candidateTaxLines.expenseCents)} · Unresolved {report.unresolvedCount} items
          </p>
          <table className="w-full">
            <thead>
              <tr className="text-left text-muted-foreground border-b">
                <th className="py-1 pr-3 font-medium">Bridge bucket</th>
                <th className="py-1 pr-3 font-medium">Inflow</th>
                <th className="py-1 pr-3 font-medium">Outflow</th>
                <th className="py-1 pr-3 font-medium">Net</th>
                <th className="py-1 font-medium">Count</th>
              </tr>
            </thead>
            <tbody>
              {['candidate', 'excluded', 'unresolved'].map(bucket => {
                const b = report.bridge.buckets[bucket]
                if (!b) return null
                return (
                  <tr key={bucket} className="border-b last:border-0">
                    <td className="py-1 pr-3">{bucket}</td>
                    <td className="py-1 pr-3 tabular-nums">{formatCents(b.inflowCents)}</td>
                    <td className="py-1 pr-3 tabular-nums">{formatCents(b.outflowCents)}</td>
                    <td className="py-1 pr-3 tabular-nums">{formatCents(b.netCents)}</td>
                    <td className="py-1 tabular-nums">{b.count}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
          {report.propertyTotals.length > 0 && (
            <table className="w-full">
              <thead>
                <tr className="text-left text-muted-foreground border-b">
                  <th className="py-1 pr-3 font-medium">Property</th>
                  <th className="py-1 pr-3 font-medium">Rent income</th>
                  <th className="py-1 pr-3 font-medium">Expense</th>
                  <th className="py-1 font-medium">Refundable deposit</th>
                </tr>
              </thead>
              <tbody>
                {report.propertyTotals.map(row => (
                  <tr key={row.workspaceId} className="border-b last:border-0">
                    <td className="py-1 pr-3">{row.workspaceId}</td>
                    <td className="py-1 pr-3 tabular-nums">{formatCents(row.rentIncomeCents)}</td>
                    <td className="py-1 pr-3 tabular-nums">{formatCents(row.expenseCents)}</td>
                    <td className="py-1 tabular-nums">{formatCents(row.refundableDepositCents)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {report.depositBalances.length > 0 && (
            <p className="tabular-nums">
              Deposits: {report.depositBalances.map(d => `${d.depositRef} ${formatCents(d.deltaCents)}`).join(' · ')}
            </p>
          )}
          {report.unresolvedItems.length > 0 && (
            <details>
              <summary className="cursor-pointer font-medium">Unresolved items ({report.unresolvedCount})</summary>
              <ul className="mt-1 space-y-0.5 tabular-nums">
                {report.unresolvedItems.map(item => (
                  <li key={item.transactionId}>
                    {item.transactionId} · {formatCents(item.amountCents)} · {item.reason}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>
      )}

      {proposal && (
        <div className="border rounded p-4 text-xs space-y-1">
          <p className="font-medium">Proposed matches (not yet saved)</p>
          <p className="text-muted-foreground">
            {proposal.matches.length} match{proposal.matches.length === 1 ? '' : 'es'} ·{' '}
            {proposal.unmatchedTransactionIds.length} unmatched. Saving matches is a separate, gated step.
          </p>
          <ul className="tabular-nums space-y-0.5">
            {proposal.matches.slice(0, 50).map(match => (
              <li key={`${match.fromTransactionId}-${match.toTransactionId}`}>
                {match.kind} · {formatCents(match.matchedCents)} · {match.fromTransactionId} ↔ {match.toTransactionId}
                {match.remainderCents !== 0 ? ` · remainder ${formatCents(match.remainderCents)}` : ''}
              </li>
            ))}
          </ul>
          {proposal.matches.length > 50 && <p className="text-muted-foreground">Showing first 50.</p>}
        </div>
      )}

      {snapshots.length > 0 && (
        <table className="w-full text-xs">
          <thead>
            <tr className="text-left text-muted-foreground border-b">
              <th className="py-1 pr-3 font-medium">Revision</th>
              <th className="py-1 pr-3 font-medium">Draft</th>
              <th className="py-1 pr-3 font-medium">Created</th>
              <th className="py-1 font-medium">Workbook</th>
            </tr>
          </thead>
          <tbody>
            {snapshots.map(s => (
              <tr key={s.id} className="border-b last:border-0">
                <td className="py-1 pr-3 tabular-nums">{s.revision}</td>
                <td className="py-1 pr-3">{s.isDraft ? 'yes' : 'no'}</td>
                <td className="py-1 pr-3">{new Date(s.createdAt).toLocaleString()}</td>
                <td className="py-1">
                  <a className="underline" href={`${TAX_CLOSE_EXPORT_PATH}?snapshotId=${encodeURIComponent(s.id)}`}>Download .xlsx</a>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  )
}
