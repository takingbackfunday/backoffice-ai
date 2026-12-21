'use client'

import { useCallback, useEffect, useState } from 'react'
import { ApiError, formatCents, parseMoneyToCents, statementsApi } from './fmt'

type EscrowEntry = {
  id: string
  debtId: string
  projectId?: string | null
  workspaceId?: string | null
  date: string
  kind: string
  amountCents: number
  currency: string
  sourceSplitId: string | null
  evidence: string | null
  provenance: string
}

type EscrowAnchor = {
  id: string
  debtId: string
  date: string
  balanceCents: number
  evidence: string | null
}

const KIND_LABELS: Record<string, string> = {
  OPENING_BALANCE: 'Opening balance',
  INITIAL_FUNDING: 'Initial funding',
  CONTRIBUTION: 'Escrow contribution',
  TAX_DISBURSEMENT: 'Tax disbursement',
  INSURANCE_DISBURSEMENT: 'Insurance disbursement',
  PMI_DISBURSEMENT: 'PMI disbursement',
  HOA_DISBURSEMENT: 'HOA disbursement',
  OTHER_DISBURSEMENT: 'Other disbursement',
  REFUND: 'Surplus refund',
  ADJUSTMENT: 'Adjustment',
}
const INCREASE_KINDS = new Set(['OPENING_BALANCE', 'INITIAL_FUNDING', 'CONTRIBUTION'])

/** Signed reserve contribution of one entry (ADJUSTMENT amounts are already signed). */
function signedCents(entry: EscrowEntry): number {
  if (entry.kind === 'ADJUSTMENT') return entry.amountCents
  return INCREASE_KINDS.has(entry.kind) ? entry.amountCents : -entry.amountCents
}

const escrowPath = (debtId: string) => `/api/finance/debts/${debtId}/escrow`

/**
 * Escrow reserve panel (R3): the per-debt reserve ledger. Contributions from
 * applied PITI payment splits appear as split-linked rows (delete follows the
 * split); servicer disbursements, opening balances, refunds and adjustments
 * are recorded here and feed the balance sheet, P&L and Schedule E.
 */
export function DebtEscrowPanel({ debts }: {
  debts: { debtId: string; label: string }[]
}) {
  const [debtId, setDebtId] = useState(debts[0]?.debtId ?? '')
  const [entries, setEntries] = useState<EscrowEntry[]>([])
  const [anchors, setAnchors] = useState<EscrowAnchor[]>([])
  const [anchorDate, setAnchorDate] = useState('')
  const [anchorBalance, setAnchorBalance] = useState('')
  const [anchorEvidence, setAnchorEvidence] = useState('')
  const [disabled, setDisabled] = useState(false)
  const [date, setDate] = useState('')
  const [kind, setKind] = useState('TAX_DISBURSEMENT')
  const [amount, setAmount] = useState('')
  const [evidence, setEvidence] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const load = useCallback(async (id: string) => {
    if (!id) return
    try {
      const result = await statementsApi<{ entries: EscrowEntry[] }>(escrowPath(id))
      setEntries(result.entries)
      setDisabled(false)
      try {
        const anchorResult = await statementsApi<{ anchors: EscrowAnchor[] }>(`${escrowPath(id)}/anchors`)
        setAnchors(anchorResult.anchors)
      } catch {
        setAnchors([]) // Anchors are additive (ES-R4); the entry ledger above still stands.
      }
    } catch (err) {
      if (err instanceof ApiError && /record not found/i.test(err.message)) {
        setDisabled(true)
        setEntries([])
        setAnchors([])
        return
      }
      setError(err instanceof ApiError ? err.message : 'Could not load escrow entries.')
    }
  }, [])

  useEffect(() => {
    setError(null); setNotice(null)
    void load(debtId)
  }, [debtId, load])

  async function run(action: () => Promise<void>) {
    setBusy(true); setError(null)
    try { await action(); await load(debtId) }
    catch (err) { setError(err instanceof ApiError ? err.message : err instanceof Error ? err.message : 'Something went wrong.') }
    finally { setBusy(false) }
  }

  async function addEntry() {
    if (!debtId || !date) { setError('Choose a date.'); return }
    const amountCents = parseMoneyToCents(amount)
    if (kind === 'ADJUSTMENT' ? amountCents === 0 : amountCents <= 0) {
      setError(kind === 'ADJUSTMENT' ? 'Adjustment amount must be non-zero (negative decreases the reserve).' : 'Amount must be positive.')
      return
    }
    await run(async () => {
      await statementsApi(escrowPath(debtId), {
        method: 'POST',
        body: { date, kind, amountCents, evidence: evidence.trim() || null },
      })
      setAmount(''); setEvidence('')
      setNotice('Escrow entry recorded.')
    })
  }

  async function deleteEntry(entryId: string) {
    await run(async () => {
      await statementsApi(`${escrowPath(debtId)}/${entryId}`, { method: 'DELETE' })
      setNotice('Escrow entry deleted.')
    })
  }

  async function addAnchor() {
    if (!debtId || !anchorDate) { setError('Choose the servicer statement date.'); return }
    if (!anchorBalance.trim()) { setError('Enter the servicer-stated balance.'); return }
    const balanceCents = parseMoneyToCents(anchorBalance)
    await run(async () => {
      await statementsApi(`${escrowPath(debtId)}/anchors`, {
        method: 'POST',
        body: { date: anchorDate, balanceCents, evidence: anchorEvidence.trim() || null },
      })
      setAnchorBalance(''); setAnchorEvidence('')
      setNotice('Servicer balance recorded.')
    })
  }

  async function deleteAnchor(anchorId: string) {
    await run(async () => {
      await statementsApi(`${escrowPath(debtId)}/anchors/${anchorId}`, { method: 'DELETE' })
      setNotice('Servicer balance deleted.')
    })
  }

  if (debts.length === 0) return null
  const balanceCents = entries.reduce((sum, entry) => sum + signedCents(entry), 0)

  return (
    <div className="space-y-3">
      <div className="flex items-baseline justify-between gap-2">
        <h3 className="text-sm font-semibold">Mortgage escrow reserve</h3>
        <select value={debtId} onChange={event => setDebtId(event.target.value)} className="rounded-md border px-2 py-1 text-xs" aria-label="Debt">
          {debts.map(debt => <option key={debt.debtId} value={debt.debtId}>{debt.label}</option>)}
        </select>
      </div>
      <p className="text-xs text-muted-foreground">
        Servicer escrow for this debt. Contributions from applied PITI splits arrive automatically;
        record disbursements (taxes, insurance), opening balances, refunds and adjustments here.
        Disbursements are non-cash expenses in the year paid; contributions build the reserve asset.
      </p>
      {error && <p className="text-xs text-red-600" role="alert">{error}</p>}
      {notice && <p className="text-xs text-green-700" role="status">{notice}</p>}

      {disabled ? (
        <p className="text-xs text-muted-foreground">Escrow is not enabled on this deployment (DEBT_ESCROW_ENABLED).</p>
      ) : (
        <>
          <div className="overflow-auto rounded-md border">
            <table className="w-full text-xs">
              <thead className="bg-muted/40"><tr>
                <th className="px-3 py-1.5 text-left font-medium">Date</th>
                <th className="px-3 py-1.5 text-left font-medium">Event</th>
                <th className="px-3 py-1.5 text-right font-medium">Amount</th>
                <th className="px-3 py-1.5 text-left font-medium">Source</th>
                <th className="px-3 py-1.5 text-left font-medium">Evidence</th>
                <th className="px-3 py-1.5" />
              </tr></thead>
              <tbody>
                {entries.length === 0 && (
                  <tr className="border-t"><td colSpan={6} className="px-3 py-1.5 text-muted-foreground">No escrow entries yet.</td></tr>
                )}
                {entries.map(entry => (
                  <tr key={entry.id} className="border-t">
                    <td className="px-3 py-1.5">{entry.date}</td>
                    <td className="px-3 py-1.5">{KIND_LABELS[entry.kind] ?? entry.kind}</td>
                    <td className="px-3 py-1.5 text-right tabular-nums">{formatCents(signedCents(entry))}</td>
                    <td className="px-3 py-1.5 text-muted-foreground">{entry.sourceSplitId ? 'Payment split' : 'Manual'}</td>
                    <td className="px-3 py-1.5 text-muted-foreground">{entry.evidence ?? '—'}</td>
                    <td className="px-3 py-1.5 text-right">
                      {!entry.sourceSplitId && (
                        <button type="button" onClick={() => void deleteEntry(entry.id)} disabled={busy}
                          className="text-xs text-red-600 underline underline-offset-2 disabled:opacity-50">Delete</button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-xs text-muted-foreground">
            Reserve balance: <span className="font-medium text-foreground">{formatCents(balanceCents)}</span>
            {balanceCents < 0 && ' — negative: disbursements exceed recorded escrow.'}
          </p>

          <div className="space-y-2">
            <p className="text-xs font-medium">Servicer balances (escrow analysis statements)</p>
            {anchors.length === 0 ? (
              <p className="text-xs text-muted-foreground">No servicer balance recorded yet — the ledger is not tied to a statement.</p>
            ) : (
              <ul className="space-y-1 text-xs">
                {anchors.map(anchor => {
                  const computedCents = entries
                    .filter(entry => entry.date <= anchor.date)
                    .reduce((sum, entry) => sum + signedCents(entry), 0)
                  const mismatchCents = computedCents - anchor.balanceCents
                  return (
                    <li key={anchor.id} className="flex flex-wrap items-baseline gap-x-3">
                      <span className="tabular-nums">{anchor.date}</span>
                      <span>Servicer <span className="font-medium">{formatCents(anchor.balanceCents)}</span></span>
                      <span>Ledger <span className="font-medium">{formatCents(computedCents)}</span></span>
                      {mismatchCents === 0 ? (
                        <span className="text-green-700">Ties</span>
                      ) : (
                        <span className="text-red-600">Difference {formatCents(mismatchCents)}</span>
                      )}
                      <button type="button" onClick={() => void deleteAnchor(anchor.id)} disabled={busy}
                        className="text-red-600 underline underline-offset-2 disabled:opacity-50">Delete</button>
                    </li>
                  )
                })}
              </ul>
            )}
            <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
              <label className="text-xs space-y-1">
                <span className="font-medium">Statement date</span>
                <input type="date" value={anchorDate} onChange={event => setAnchorDate(event.target.value)} className="w-full rounded-md border px-2 py-1.5 text-sm" />
              </label>
              <label className="text-xs space-y-1">
                <span className="font-medium">Servicer balance ($)</span>
                <input value={anchorBalance} onChange={event => setAnchorBalance(event.target.value)} placeholder="0.00" className="w-full rounded-md border px-2 py-1.5 text-sm" />
              </label>
              <label className="text-xs space-y-1">
                <span className="font-medium">Evidence (optional)</span>
                <input value={anchorEvidence} onChange={event => setAnchorEvidence(event.target.value)} placeholder="Escrow analysis" className="w-full rounded-md border px-2 py-1.5 text-sm" />
              </label>
            </div>
            <button type="button" onClick={() => void addAnchor()} disabled={busy || !debtId}
              className="rounded-md border px-3 py-1.5 text-xs font-medium disabled:opacity-50">
              {busy ? 'Working…' : 'Record servicer balance'}
            </button>
          </div>

          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <label className="text-xs space-y-1">
              <span className="font-medium">Date</span>
              <input type="date" value={date} onChange={event => setDate(event.target.value)} className="w-full rounded-md border px-2 py-1.5 text-sm" />
            </label>
            <label className="text-xs space-y-1">
              <span className="font-medium">Event</span>
              <select value={kind} onChange={event => setKind(event.target.value)} className="w-full rounded-md border px-2 py-1.5 text-sm">
                {Object.entries(KIND_LABELS).filter(([value]) => value !== 'CONTRIBUTION').map(([value, label]) => (
                  <option key={value} value={value}>{label}</option>
                ))}
              </select>
            </label>
            <label className="text-xs space-y-1">
              <span className="font-medium">Amount ($)</span>
              <input value={amount} onChange={event => setAmount(event.target.value)} placeholder="0.00" className="w-full rounded-md border px-2 py-1.5 text-sm" />
            </label>
            <label className="text-xs space-y-1">
              <span className="font-medium">Evidence (optional)</span>
              <input value={evidence} onChange={event => setEvidence(event.target.value)} placeholder="Servicer statement" className="w-full rounded-md border px-2 py-1.5 text-sm" />
            </label>
          </div>
          <button type="button" onClick={() => void addEntry()} disabled={busy || !debtId}
            className="rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground disabled:opacity-50">
            {busy ? 'Working…' : 'Record escrow entry'}
          </button>
          {kind === 'ADJUSTMENT' && (
            <p className="text-xs text-muted-foreground">Adjustments are signed: a negative amount decreases the reserve.</p>
          )}
        </>
      )}
    </div>
  )
}
