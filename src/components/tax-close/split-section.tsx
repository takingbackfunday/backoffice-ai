'use client'

import { useEffect, useState } from 'react'
import { projectIdOf } from '@/lib/project-display'
import {
  AllocationLineDto, ApiError, CloseTransaction, formatCents, parseMoneyToCents, taxApi,
} from './fmt'

type LineDraft = {
  amount: string
  treatment: string
  projectId: string
  depositRef: string
  filingOwner: string
}

const TREATMENTS = ['rent_income', 'refundable_deposit', 'expense', 'excluded', 'unresolved']

type Effects = {
  rentIncomeCents: number; expenseCents: number; refundableDepositCents: number
  excludedCents: number; unresolvedCents: number
}
const effectRows = [
  ['Rent income', 'rentIncomeCents'], ['Refundable deposit', 'refundableDepositCents'],
  ['Expense', 'expenseCents'], ['Excluded', 'excludedCents'], ['Unresolved', 'unresolvedCents'],
] as const satisfies ReadonlyArray<readonly [string, keyof Effects]>
type Preview = {
  revision: number
  validation: { ok: boolean; differenceCents: number; errors: string[] }
  proposed: Effects
  delta: Effects
}

/** Incoming lines may be canonical, dualized, or stored legacy JSON — read canonical-first. */
export function toDrafts(line: AllocationLineDto): LineDraft {
  return {
    amount: formatCents(line.amountCents),
    treatment: line.treatment,
    projectId: projectIdOf(line) ?? '',
    depositRef: line.depositRef ?? '',
    filingOwner: line.filingOwner ?? '',
  }
}

/** Outgoing lines always use canonical `projectId`, explicit `null` when cleared. */
export function toPayload(line: LineDraft): AllocationLineDto {
  return {
    amountCents: parseMoneyToCents(line.amount),
    treatment: line.treatment,
    projectId: line.projectId || null,
    depositRef: line.treatment === 'refundable_deposit' ? line.depositRef.trim() || null : null,
    filingOwner: line.filingOwner.trim() || null,
  }
}

export function SplitSection({
  closeId, projects, onChanged,
}: {
  closeId: string
  projects: { id: string; name: string }[]
  onChanged: () => void
}) {
  const [transactions, setTransactions] = useState<CloseTransaction[]>([])
  const [loading, setLoading] = useState(true)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [lines, setLines] = useState<LineDraft[]>([])
  const [preview, setPreview] = useState<Preview | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const selected = transactions.find(t => t.id === selectedId) ?? null
  const revision = preview?.revision ?? selected?.allocation?.revision ?? 0

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    taxApi<CloseTransaction[]>(`/api/finance/tax-close/${closeId}/transactions`)
      .then(rows => {
        if (!cancelled) setTransactions(rows)
      })
      .catch(err => {
        if (!cancelled) setError(err instanceof ApiError ? err.message : 'Could not load transactions.')
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [closeId])

  function select(tx: CloseTransaction) {
    setSelectedId(tx.id)
    setPreview(null)
    setNotice(null)
    setError(null)
    setLines(tx.allocation
      ? tx.allocation.lines.map(toDrafts)
      : [{ amount: formatCents(tx.amountCents), treatment: 'unresolved', projectId: '', depositRef: '', filingOwner: '' }])
  }

  function patchLine(index: number, field: keyof LineDraft, value: string) {
    setLines(prev => prev.map((l, i) => (i === index ? { ...l, [field]: value } : l)))
    setPreview(null)
  }

  /** Current remainder in cents, or null while any row is unparsable. */
  function draftRemainder(): number | null {
    if (!selected) return null
    let sum = 0
    for (const line of lines) {
      try {
        sum += parseMoneyToCents(line.amount)
      } catch {
        return null
      }
    }
    return selected.amountCents - sum
  }

  function addUnresolvedRemainder() {
    const remainder = draftRemainder()
    if (remainder === null || remainder === 0) return
    setLines(prev => [...prev, {
      amount: formatCents(remainder), treatment: 'unresolved', projectId: '', depositRef: '', filingOwner: '',
    }])
    setPreview(null)
  }

  async function runPreview() {
    if (!selected) return
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const result = await taxApi<Preview>(`/api/finance/tax-close/${closeId}/allocations/preview`, {
        method: 'POST',
        body: { transactionId: selected.id, lines: lines.map(toPayload) },
      })
      setPreview(result)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : err instanceof Error ? err.message : 'Preview failed.')
    } finally {
      setBusy(false)
    }
  }

  async function apply() {
    if (!selected) return
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const result = await taxApi<{ version: number }>(`/api/finance/tax-close/${closeId}/allocations`, {
        method: 'POST',
        body: {
          transactionId: selected.id,
          lines: lines.map(toPayload),
          expectedRevision: revision,
          idempotencyKey: crypto.randomUUID(),
        },
      })
      setNotice(`Applied as version ${result.version}.`)
      onChanged()
      const rows = await taxApi<CloseTransaction[]>(`/api/finance/tax-close/${closeId}/transactions`)
      setTransactions(rows)
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        setError('Stale revision — someone else saved this split first. Nothing was written; review and retry.')
      } else {
        setError(err instanceof ApiError ? err.message : err instanceof Error ? err.message : 'Apply failed.')
      }
    } finally {
      setBusy(false)
    }
  }

  const remainder = draftRemainder()

  return (
    <section className="space-y-3" aria-labelledby="split-heading">
      <h2 id="split-heading" className="text-sm font-semibold">Splits</h2>
      <p className="text-xs text-muted-foreground">
        Divide a bank entry among rent, refundable deposits, or expenses. The split must equal the signed source amount
        to the cent; any remainder stays an explicit unresolved line.
      </p>

      <label className="block space-y-1 text-xs">
        <span className="font-medium">Transaction {loading ? '(loading…)' : ''}</span>
        <select
          className="w-full border rounded px-2 py-1.5 text-sm"
          value={selectedId ?? ''}
          onChange={e => {
            const tx = transactions.find(t => t.id === e.target.value)
            if (tx) select(tx)
          }}
        >
          <option value="">Choose a transaction…</option>
          {transactions.map(tx => (
            <option key={tx.id} value={tx.id}>
              {tx.date} · {formatCents(tx.amountCents)} · {tx.description}{tx.allocation ? ` · v${tx.allocation.version}` : ' · unsplit'}
            </option>
          ))}
        </select>
      </label>

      {selected && (
        <div className="space-y-3 border rounded p-4">
          <p className="text-xs">
            Source: <span className="font-medium tabular-nums">{formatCents(selected.amountCents)} {selected.currency}</span> ·{' '}
            {selected.accountName} · {selected.description}
          </p>
          <table className="w-full text-xs">
            <thead>
              <tr className="text-left text-muted-foreground border-b">
                <th className="py-1 pr-2 font-medium">Amount</th>
                <th className="py-1 pr-2 font-medium">Treatment</th>
                <th className="py-1 pr-2 font-medium">Property</th>
                <th className="py-1 pr-2 font-medium">Deposit ref</th>
                <th className="py-1 font-medium" />
              </tr>
            </thead>
            <tbody>
              {lines.map((line, i) => (
                <tr key={i} className="border-b last:border-0">
                  <td className="py-1 pr-2">
                    <input className="w-28 border rounded px-1 py-1" value={line.amount} onChange={e => patchLine(i, 'amount', e.target.value)} />
                  </td>
                  <td className="py-1 pr-2">
                    <select className="border rounded px-1 py-1" value={line.treatment} onChange={e => patchLine(i, 'treatment', e.target.value)}>
                      {TREATMENTS.map(t => <option key={t} value={t}>{t.replaceAll('_', ' ')}</option>)}
                    </select>
                  </td>
                  <td className="py-1 pr-2">
                    <select className="border rounded px-1 py-1 max-w-36" value={line.projectId} onChange={e => patchLine(i, 'projectId', e.target.value)}>
                      <option value="">—</option>
                      {projects.map(w => <option key={w.id} value={w.id}>{w.name}</option>)}
                    </select>
                  </td>
                  <td className="py-1 pr-2">
                    <input className="w-28 border rounded px-1 py-1" value={line.depositRef} disabled={line.treatment !== 'refundable_deposit'} onChange={e => patchLine(i, 'depositRef', e.target.value)} placeholder={line.treatment === 'refundable_deposit' ? 'dep-…' : '—'} />
                  </td>
                  <td className="py-1 text-right">
                    <button type="button" aria-label={`Remove split line ${i + 1}`} className="text-muted-foreground" onClick={() => setLines(prev => prev.filter((_, j) => j !== i))}>×</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="flex flex-wrap items-center gap-3 text-xs">
            <span>
              Remainder:{' '}
              <span className={`tabular-nums ${remainder === 0 ? 'text-green-700' : 'text-amber-700'}`}>
                {remainder === null ? '—' : `${formatCents(remainder)}`}
              </span>
            </span>
            <button type="button" className="underline" disabled={remainder === null || remainder === 0} onClick={addUnresolvedRemainder}>
              Add remainder as unresolved
            </button>
            <button type="button" className="underline" onClick={() => setLines(prev => [...prev, { amount: '0.00', treatment: 'unresolved', projectId: '', depositRef: '', filingOwner: '' }])}>
              + Add line
            </button>
          </div>

          {preview && (
            <div className="text-xs border rounded p-3 space-y-1" role="status">
              <p>
                Revision {preview.revision} · {preview.validation.ok ? 'Valid — sums to the source row.' : preview.validation.errors.join('; ')}
              </p>
              <div className="overflow-x-auto">
                <table className="w-full text-left tabular-nums">
                  <caption className="text-left text-muted-foreground">Close-only allocation ({selected.currency}). Source transaction is unchanged.</caption>
                  <thead><tr className="border-b"><th scope="col" className="p-1">Treatment</th><th scope="col" className="p-1">Current</th><th scope="col" className="p-1">Proposed</th><th scope="col" className="p-1">Change</th></tr></thead>
                  <tbody>{effectRows.map(([label, key]) => (
                    <tr className="border-b last:border-0" key={key}>
                      <th scope="row" className="p-1 font-medium">{label}</th>
                      <td className="p-1">{formatCents(preview.proposed[key] - preview.delta[key])}</td>
                      <td className="p-1">{formatCents(preview.proposed[key])}</td>
                      <td className="p-1">{formatCents(preview.delta[key])}</td>
                    </tr>
                  ))}</tbody>
                </table>
              </div>
            </div>
          )}
          {error && <p className="text-xs text-red-600" role="alert">{error}</p>}
          {notice && <p className="text-xs text-green-700" role="status">{notice}</p>}
          <div className="flex gap-2">
            <button type="button" disabled={busy} onClick={runPreview} className="text-xs font-medium border rounded px-3 py-1.5 disabled:opacity-50">
              {busy ? 'Working…' : 'Preview'}
            </button>
            <button type="button" disabled={busy || (preview !== null && !preview.validation.ok)} onClick={apply} className="text-xs font-medium border rounded px-3 py-1.5 disabled:opacity-50">
              Apply split
            </button>
          </div>
        </div>
      )}
    </section>
  )
}
