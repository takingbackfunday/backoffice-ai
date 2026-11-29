import { useState } from 'react'
import { ApiError, PeriodDetail, formatCents, parseMoneyToCents, taxApi } from './fmt'

type LineDraft = { date: string; amount: string; reference: string; transactionId: string }
type TimingDraft = { amount: string; reason: string; clearedByTransactionId: string }

function toLines(detail: PeriodDetail): LineDraft[] {
  return detail.lines.map(l => ({
    date: l.date,
    amount: formatCents(l.amountCents),
    reference: l.reference ?? '',
    transactionId: l.transactionId ?? '',
  }))
}

function toTiming(detail: PeriodDetail): TimingDraft[] {
  return detail.timingItems.map(t => ({
    amount: formatCents(t.amountCents),
    reason: t.reason,
    clearedByTransactionId: t.clearedTransactionId ?? '',
  }))
}

/**
 * Statement editor for one period: balances, statement lines, timing items,
 * and the ledger entries in range. Saving resets the period to unverified;
 * reconciling then re-derives its status.
 */
export function PeriodEditor({
  closeId, detail, onSaved,
}: {
  closeId: string
  detail: PeriodDetail
  onSaved: () => void
}) {
  const [opening, setOpening] = useState(formatCents(detail.openingBalanceCents))
  const [closing, setClosing] = useState(formatCents(detail.closingBalanceCents))
  const [sourceEvidence, setSourceEvidence] = useState(detail.sourceEvidence ?? '')
  const [lines, setLines] = useState<LineDraft[]>(() => toLines(detail))
  const [timing, setTiming] = useState<TimingDraft[]>(() => toTiming(detail))
  const [saving, setSaving] = useState(false)
  const [reconciling, setReconciling] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<string | null>(null)

  function patchLine(index: number, field: keyof LineDraft, value: string) {
    setLines(prev => prev.map((l, i) => (i === index ? { ...l, [field]: value } : l)))
  }

  function patchTiming(index: number, field: keyof TimingDraft, value: string) {
    setTiming(prev => prev.map((t, i) => (i === index ? { ...t, [field]: value } : t)))
  }

  async function save() {
    setError(null)
    setResult(null)
    setSaving(true)
    try {
      await taxApi(`/api/finance/tax-close/${closeId}/periods`, {
        method: 'POST',
        body: {
          accountId: detail.accountId,
          period: detail.period,
          openingBalanceCents: parseMoneyToCents(opening),
          closingBalanceCents: parseMoneyToCents(closing),
          sourceEvidence: sourceEvidence.trim() || null,
          lines: lines.map(l => ({
            date: l.date,
            amountCents: parseMoneyToCents(l.amount),
            reference: l.reference.trim() || null,
            transactionId: l.transactionId.trim() || null,
          })),
          timingItems: timing.map(t => ({
            amountCents: parseMoneyToCents(t.amount),
            reason: t.reason.trim(),
            clearedByTransactionId: t.clearedByTransactionId.trim() || null,
          })),
        },
      })
      setResult('Saved — period reset to unverified. Run Reconcile to verify it against the ledger.')
      onSaved()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : err instanceof Error ? err.message : 'Could not save.')
    } finally {
      setSaving(false)
    }
  }

  async function reconcile() {
    setError(null)
    setResult(null)
    setReconciling(true)
    try {
      const res = await taxApi<{ status: string; reasons: string[] }>(
        `/api/finance/tax-close/${closeId}/periods/${detail.periodId}/reconcile`,
        { method: 'POST', body: {} },
      )
      setResult(`Reconciled → ${res.status}${res.reasons.length ? ` (${res.reasons.join(', ')})` : ''}`)
      onSaved()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not reconcile.')
    } finally {
      setReconciling(false)
    }
  }

  return (
    <div className="space-y-4 border rounded p-4">
      <div className="flex flex-wrap items-end gap-3">
        <label className="space-y-1 text-xs">
          <span className="font-medium">Opening balance</span>
          <input className="w-36 border rounded px-2 py-1.5 text-sm" value={opening} onChange={e => setOpening(e.target.value)} />
        </label>
        <label className="space-y-1 text-xs">
          <span className="font-medium">Closing balance</span>
          <input className="w-36 border rounded px-2 py-1.5 text-sm" value={closing} onChange={e => setClosing(e.target.value)} />
        </label>
        <label className="space-y-1 text-xs flex-1 min-w-40">
          <span className="font-medium">Evidence ref (optional)</span>
          <input className="w-full border rounded px-2 py-1.5 text-sm" value={sourceEvidence} onChange={e => setSourceEvidence(e.target.value)} placeholder="Statement file or label" />
        </label>
      </div>

      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <h4 className="text-xs font-semibold">Statement lines ({lines.length})</h4>
          <button type="button" className="text-xs underline" onClick={() => setLines(prev => [...prev, { date: `${detail.period}-01`, amount: '0.00', reference: '', transactionId: '' }])}>
            + Add line
          </button>
        </div>
        {lines.map((line, i) => (
          <div key={i} className="grid grid-cols-[110px_110px_1fr_130px_28px] gap-2 items-center text-xs">
            <input type="date" className="border rounded px-1 py-1" value={line.date} onChange={e => patchLine(i, 'date', e.target.value)} />
            <input className="border rounded px-1 py-1" value={line.amount} onChange={e => patchLine(i, 'amount', e.target.value)} placeholder="Amount" />
            <input className="border rounded px-1 py-1" value={line.reference} onChange={e => patchLine(i, 'reference', e.target.value)} placeholder="Reference" />
            <input className="border rounded px-1 py-1" value={line.transactionId} onChange={e => patchLine(i, 'transactionId', e.target.value)} placeholder="Linked tx (optional)" />
            <button type="button" aria-label={`Remove line ${i + 1}`} className="text-muted-foreground" onClick={() => setLines(prev => prev.filter((_, j) => j !== i))}>×</button>
          </div>
        ))}
        {lines.length === 0 && <p className="text-xs text-muted-foreground">No lines — a period with no statement stays unverified.</p>}
      </div>

      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <h4 className="text-xs font-semibold">Timing items ({timing.length})</h4>
          <button type="button" className="text-xs underline" onClick={() => setTiming(prev => [...prev, { amount: '0.00', reason: '', clearedByTransactionId: '' }])}>
            + Add item
          </button>
        </div>
        {timing.map((item, i) => (
          <div key={i} className="grid grid-cols-[110px_1fr_150px_28px] gap-2 items-center text-xs">
            <input className="border rounded px-1 py-1" value={item.amount} onChange={e => patchTiming(i, 'amount', e.target.value)} placeholder="Amount" />
            <input className="border rounded px-1 py-1" value={item.reason} onChange={e => patchTiming(i, 'reason', e.target.value)} placeholder="Reason" />
            <input className="border rounded px-1 py-1" value={item.clearedByTransactionId} onChange={e => patchTiming(i, 'clearedByTransactionId', e.target.value)} placeholder="Cleared by tx (optional)" />
            <button type="button" aria-label={`Remove timing item ${i + 1}`} className="text-muted-foreground" onClick={() => setTiming(prev => prev.filter((_, j) => j !== i))}>×</button>
          </div>
        ))}
      </div>

      <details className="text-xs">
        <summary className="cursor-pointer font-medium">Ledger entries in this period ({detail.ledgerEntries.length})</summary>
        <table className="w-full mt-2">
          <tbody>
            {detail.ledgerEntries.map(entry => (
              <tr key={entry.id} className="border-b last:border-0">
                <td className="py-1 pr-3 text-muted-foreground">{entry.date}</td>
                <td className="py-1 pr-3 truncate">{entry.description}</td>
                <td className="py-1 text-right tabular-nums">{formatCents(entry.amountCents)}</td>
              </tr>
            ))}
            {detail.ledgerEntries.length === 0 && <tr><td className="py-1 text-muted-foreground">None.</td></tr>}
          </tbody>
        </table>
      </details>

      {error && <p className="text-xs text-red-600" role="alert">{error}</p>}
      {result && <p className="text-xs text-green-700" role="status">{result}</p>}
      <div className="flex gap-2">
        <button type="button" disabled={saving} onClick={save} className="text-xs font-medium border rounded px-3 py-1.5 disabled:opacity-50">
          {saving ? 'Saving…' : 'Save statement'}
        </button>
        <button type="button" disabled={reconciling} onClick={reconcile} className="text-xs font-medium border rounded px-3 py-1.5 disabled:opacity-50">
          {reconciling ? 'Reconciling…' : 'Reconcile'}
        </button>
      </div>
    </div>
  )
}
