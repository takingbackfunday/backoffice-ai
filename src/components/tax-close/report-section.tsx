'use client'

import { useState } from 'react'
import { ScopedTaxWarnings } from '@/components/transactions/scoped-tax-warnings'
import { projectIdOf } from '@/lib/project-display'
import {
  ApiError, MovementProposal, SnapshotSummary, TaxCloseReportDto, formatCents, taxApi,
} from './fmt'
import { kindLabel, MovementProposalReview, type ReviewedMovement } from './movement-proposal-review'
import { MovementMatchRecovery } from './movement-match-recovery'

// Mirror of TAX_CLOSE_EXPORT_PATH in `@/lib/tax-close/report` (a server-only
// module — do not import it into this client component).
const TAX_CLOSE_EXPORT_PATH = '/api/finance/tax-close-export'

export function ReportSection({ closeId, onChanged }: { closeId: string; onChanged: () => void }) {
  const [report, setReport] = useState<TaxCloseReportDto | null>(null)
  const [proposal, setProposal] = useState<MovementProposal | null>(null)
  const [savedVersion, setSavedVersion] = useState(0)
  const [snapshots, setSnapshots] = useState<SnapshotSummary[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [confirmed, setConfirmed] = useState(false)
  const [acknowledgedAttested, setAcknowledgedAttested] = useState(false)
  const [lockThrough, setLockThrough] = useState(false)

  async function loadReport() {
    setBusy(true)
    setError(null)
    setNotice(null)
    setConfirmed(false)
    setAcknowledgedAttested(false)
    setLockThrough(false)
    setReport(null)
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
    setNotice(null)
    setProposal(null)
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

  function invalidateReview() {
    setProposal(null)
    setReport(null)
    setConfirmed(false)
    setAcknowledgedAttested(false)
    setLockThrough(false)
    onChanged()
  }

  async function confirmPair(pair: ReviewedMovement) {
    if (busy || proposal?.closeId !== closeId || !proposal.closeUpdatedAt) return
    const { fromLeg, toLeg, kind, fromTransactionId, toTransactionId, matchedCents, reviewHash } = pair
    const label = kindLabel(kind).toLowerCase()
    const account = (leg: typeof fromLeg) => `${leg.accountName} (${leg.accountReference}) on ${leg.date}`
    const warning = pair.refundLabelConflict ? 'The credit is labeled as a refund. Confirm only if you verified it is not a merchant refund.\n\n' : ''
    if (!window.confirm(`${warning}Confirm this ${label} of ${formatCents(matchedCents)} ${fromLeg.currency} from ${account(fromLeg)} to ${account(toLeg)}?\n\n` +
      'Both entries stay in your books. This close will exclude the matched amounts from income and expenses. You can unmatch while the close and both periods are editable.\n\n' +
      `Outflow: ${fromLeg.description || 'No description'}\nInflow: ${toLeg.description || 'No description'}`)) return
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const saved = await taxApi<{ matchId: string; closeId: string }>(
        `/api/finance/tax-close/${encodeURIComponent(closeId)}/movements/confirm`,
        { method: 'POST', body: {
          confirmed: true, expectedUpdatedAt: proposal.closeUpdatedAt, reviewHash,
          kind, fromTransactionId, toTransactionId, matchedCents,
        } },
      )
      if (!saved?.matchId || saved.closeId !== closeId) throw new Error('Unexpected match response')
      setNotice(`${kindLabel(kind)} saved. See Saved matches below. Scan again to review another pair.`)
    } catch (err) {
      if (err instanceof ApiError && err.status >= 400 && err.status < 500) {
        const reason = err.code === 'STALE_CLOSE' ? 'This close changed since your scan.'
          : err.status === 400 ? 'The entries no longer match the reviewed pair.' : err.message
        setError(`${reason} Check saved matches and scan again before retrying.`)
      } else {
        setError('Could not verify whether the match was saved. Check saved matches before trying again.')
      }
    } finally {
      // A lost response may still mean a successful write. Never reuse that scan or approval preview.
      setSavedVersion(version => version + 1)
      setBusy(false)
      invalidateReview()
    }
  }

  async function freeze(final = false) {
    const previewHash = report?.finalReview.previewHash
    const attestedCount = report?.finalReview.ownerAttestedCount ?? 0
    if (final && (!confirmed || !previewHash)) return
    if (final && attestedCount > 0 && !acknowledgedAttested) return
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const frozen = await taxApi<{ revision: number; isDraft: boolean; downloadPath: string }>(
        `/api/finance/tax-close/${closeId}/${final ? 'approve' : 'freeze'}`,
        { method: 'POST', body: final ? {
          previewHash, confirmed: true, ...(lockThrough && { lockThrough: true }),
          ...(attestedCount > 0 && acknowledgedAttested && { acknowledgeOwnerAttestedPeriods: true }),
        } : {} },
      )
      setNotice(`${frozen.isDraft ? 'Draft' : 'Final handoff'} saved as revision ${frozen.revision}.`)
      setConfirmed(false)
      setAcknowledgedAttested(false)
      if (final) {
        setReport(null)
        setProposal(null)
        setSavedVersion(version => version + 1)
      }
      onChanged()
      setSnapshots(await taxApi<SnapshotSummary[]>(`/api/finance/tax-close/${closeId}/snapshots`))
    } catch (err) {
      if (final && err instanceof ApiError && err.status === 409) {
        setSavedVersion(version => version + 1)
        invalidateReview()
      }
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
        <button type="button" disabled={busy} onClick={() => freeze()} className="text-xs font-medium border rounded px-3 py-1.5 disabled:opacity-50">
          Save draft snapshot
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
          {([
            ['Property allocations', report.propertyTotals],
            ['Shared overhead — preparer allocates', report.sharedOverheadTotals ?? []],
          ] as const).filter(([, rows]) => rows.length).map(([label, rows]) => (
            <table key={label} className="w-full">
              <caption className="text-left font-medium">{label}</caption>
              <thead>
                <tr className="text-left text-muted-foreground border-b">
                  <th className="py-1 pr-3 font-medium">Project</th>
                  <th className="py-1 pr-3 font-medium">Rent income</th>
                  <th className="py-1 pr-3 font-medium">Expense</th>
                  <th className="py-1 font-medium">Refundable deposit</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(row => (
                  <tr key={projectIdOf(row) ?? ''} className="border-b last:border-0">
                    <td className="py-1 pr-3">{projectIdOf(row)}</td>
                    <td className="py-1 pr-3 tabular-nums">{formatCents(row.rentIncomeCents)}</td>
                    <td className="py-1 pr-3 tabular-nums">{formatCents(row.expenseCents)}</td>
                    <td className="py-1 tabular-nums">{formatCents(row.refundableDepositCents)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ))}
          {report.depositBalances.length > 0 && (
            <p className="tabular-nums">
              Deposits: {report.depositBalances.map(d => `${d.depositRef} ${formatCents(d.deltaCents)}`).join(' · ')}
            </p>
          )}
          {report.nonCashAdjustments?.length ? <details><summary className="cursor-pointer font-medium">Non-cash adjustments (not bank activity)</summary>
            <ul>{report.nonCashAdjustments.map(item => <li key={item.id}>{item.date} · {projectIdOf(item)} · {item.label} · {item.currency} {formatCents(item.amountCents)}</li>)}</ul>
          </details> : null}
          {report.taxWarnings && <ScopedTaxWarnings result={report.taxWarnings} />}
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
          <div className="space-y-2 border-t pt-3">
            <h3 className="font-semibold">{report.taxYear} final handoff · Schedule E · Cash basis</h3>
            <p>{projectIdOf(report) ? `Property ${projectIdOf(report)}` : 'Owner-level close'} · {new Set(report.reconciliation.periods.map(period => period.accountId)).size} accounts with statement periods</p>
            <p>{report.reconciliation.periods.length} statement periods recorded · {report.finalReview.reconciledCount} bank-checked · {report.finalReview.ownerAttestedCount} owner-stamped · {report.finalReview.unreadyPeriods} not ready</p>
            {report.finalReview.blockers.length > 0 && (
              <ul className="list-disc pl-4 text-muted-foreground">
                {report.finalReview.blockers.map(blocker => <li key={blocker}>{blocker}</li>)}
              </ul>
            )}
            {report.finalReview.previewHash && (
              <>
                {report.finalReview.ownerAttestedCount > 0 && (
                  <div className="space-y-2 border border-amber-300 bg-amber-50 rounded p-3" role="note">
                    <p className="font-medium">
                      {report.finalReview.ownerAttestedCount} month{report.finalReview.ownerAttestedCount === 1 ? '' : 's'} rely on your word instead of a bank statement — your CPA will see which.
                    </p>
                    <details>
                      <summary className="cursor-pointer font-medium">List owner-stamped months</summary>
                      <div className="mt-1 space-y-2">
                        {[...report.finalReview.ownerAttestedPeriods.reduce((groups, item) => {
                          const rows = groups.get(item.accountName) ?? []
                          rows.push(item)
                          return groups.set(item.accountName, rows)
                        }, new Map<string, typeof report.finalReview.ownerAttestedPeriods>)].map(([accountName, items]) => (
                          <div key={accountName}>
                            <p className="font-medium">{accountName}</p>
                            <ul className="list-disc pl-4 tabular-nums">
                              {items.map(item => (
                                <li key={`${item.accountId}:${item.period}`}>
                                  {item.period} · {item.kind === 'ZERO_ACTIVITY' ? 'No activity' : item.kind === 'CLOSED_ACCOUNT' ? 'Account closed' : item.kind === 'BALANCE_DECLARED' ? 'Balances from statement' : 'Owner-stamped'} · {item.note}
                                </li>
                              ))}
                            </ul>
                          </div>
                        ))}
                      </div>
                    </details>
                    <label className="flex items-center gap-2">
                      <input type="checkbox" checked={acknowledgedAttested} disabled={busy} onChange={e => setAcknowledgedAttested(e.target.checked)} />
                      I confirm these owner-stamped months are accurate for my preparer.
                    </label>
                  </div>
                )}
                <label className="flex items-center gap-2">
                  <input type="checkbox" checked={confirmed} disabled={busy} onChange={e => setConfirmed(e.target.checked)} />
                  I reviewed this preview and approve it as the final handoff to my preparer.
                </label>
                {report.periodLockAvailable && <label className="flex items-center gap-2">
                  <input type="checkbox" checked={lockThrough} disabled={busy} onChange={event => setLockThrough(event.target.checked)} />
                  Also lock all bookkeeping through {report.taxYear}-12-31.
                </label>}
                <button type="button" disabled={busy || !confirmed || (report.finalReview.ownerAttestedCount > 0 && !acknowledgedAttested)} onClick={() => freeze(true)} className="font-medium border rounded px-3 py-1.5 disabled:opacity-50">
                  Approve and freeze final handoff
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {proposal && <MovementProposalReview proposal={proposal} closeId={closeId} busy={busy} onConfirm={confirmPair} />}

      <MovementMatchRecovery
        key={`${closeId}:${savedVersion}`}
        closeId={closeId}
        disabled={busy}
        onUnmatching={setBusy}
        onChanged={() => {
          setNotice(null)
          invalidateReview()
        }}
      />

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
