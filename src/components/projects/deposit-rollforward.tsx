'use client'

import { useState, type FormEvent } from 'react'
import { Button } from '@/components/ui/button'
import { taxApi } from '@/components/tax-close/fmt'
import type { deposits } from '@/lib/deposits/server'

type Report = Awaited<ReturnType<typeof deposits.rollforward>>
const kinds = ['OPENING_BALANCE', 'HELD', 'RETURNED', 'RETAINED_AS_INCOME', 'APPLIED_TO_RENT', 'TRANSFERRED_OUT'] as const
const label = (value: string) => value.replaceAll('_', ' ').toLowerCase()

export function DepositRollforward({ leases }: { leases: { id: string; label: string; replacesLeaseId: string | null }[] }) {
  const [leaseId, setLeaseId] = useState(leases[0]?.id ?? '')
  const [year, setYear] = useState(new Date().getUTCFullYear())
  const [report, setReport] = useState<Report | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [kind, setKind] = useState<typeof kinds[number]>('OPENING_BALANCE')
  const [removeId, setRemoveId] = useState<string | null>(null)
  const cash = kind === 'HELD' || kind === 'RETURNED'
  const successors = leases.filter(lease => lease.replacesLeaseId === leaseId)
  const endpoint = '/api/finance/deposits'

  async function refresh() {
    setReport(await taxApi<Report>(`${endpoint}/rollforward?${new URLSearchParams({ leaseId, year: String(year) })}`))
  }
  async function run(operation: () => Promise<void>) {
    setBusy(true); setError(null); setNotice(null)
    try { await operation() } catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not update the deposit view.') }
    finally { setBusy(false) }
  }
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const data = new FormData(form)
    await run(async () => {
      const result = await taxApi<{ warnings: string[] }>(`${endpoint}/events`, { method: 'POST', body: {
        leaseId, kind, date: data.get('date'), amount: data.get('amount'), evidence: String(data.get('evidence') ?? '').trim() || undefined,
        ...(cash && { transactionId: data.get('transactionId'), confirmedRefundable: data.get('refund') === 'on' }),
        ...(kind === 'TRANSFERRED_OUT' && { successorLeaseId: data.get('successorLeaseId') }),
      } })
      setNotice(result.warnings.length ? 'Event saved. Review whether this receipt includes advance rent; advance rent is income, not a refundable deposit.' : 'Deposit event saved.')
      form.reset()
      await refresh()
    })
  }

  if (!leases.length) return null
  return <details className="mb-4 space-y-3 rounded-lg border p-4 text-sm">
    <summary className="cursor-pointer font-semibold">Security deposit roll-forward</summary>
    <div className="flex flex-wrap items-end gap-3">
      <label>Lease <select className="rounded border bg-background p-1" disabled={busy} value={leaseId}
        onChange={event => { setLeaseId(event.target.value); setReport(null); setRemoveId(null) }}>
        {leases.map(lease => <option value={lease.id} key={lease.id}>{lease.label}</option>)}
      </select></label>
      <label>Year <input className="w-24 rounded border bg-background p-1" type="number" min={2000} max={2100} disabled={busy}
        value={year} onChange={event => { setYear(Number(event.target.value)); setReport(null); setRemoveId(null) }} /></label>
      <Button type="button" size="sm" disabled={busy || year < 2000 || year > 2100} onClick={() => void run(refresh)}>Load roll-forward</Button>
    </div>
    {error && <p role="alert" className="text-destructive">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {report && <div className="space-y-3">
      <p>Opening {report.currency} {report.openingBalance} · Closing {report.currency} {report.closingBalance}</p>
      <p className="text-muted-foreground">{report.source === 'lease' ? 'Lease amount only; no deposit events substantiate this balance yet.' : 'Calculated from recorded events, not the lease’s deposit amount.'}</p>
      {report.warnings.map(warning => <p key={warning} className="text-amber-800">{warning}</p>)}
      <ul className="space-y-1">{report.events?.map(event => <li key={event.id}>
        {event.date} · {label(event.kind)} · {event.currency} {(event.amountCents / 100).toFixed(2)}{event.transactionId && ` · ledger row ${event.transactionId}`}
        {' '}{removeId === event.id ? <>
          <Button type="button" variant="destructive" size="sm" disabled={busy} onClick={() => void run(async () => {
            await taxApi(`${endpoint}/events?${new URLSearchParams({ eventId: event.id })}`, { method: 'DELETE' })
            setRemoveId(null); setNotice('Deposit event removed.'); await refresh()
          })}>Confirm removal{event.pairedEventId && ' of both transfer legs'}</Button>
          <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => setRemoveId(null)}>Cancel</Button>
        </> : <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => setRemoveId(event.id)}>Remove</Button>}
      </li>)}</ul>
      <form onSubmit={save} className="space-y-2 rounded border p-3">
        <h3 className="font-semibold">Record a deposit event</h3>
        <div className="flex flex-wrap gap-2">
          <label>Type <select className="rounded border bg-background p-1" value={kind} onChange={event => setKind(event.target.value as typeof kind)} disabled={busy}>
            {kinds.map(option => <option key={option} value={option}>{label(option)}</option>)}
          </select></label>
          <label>Date <input className="rounded border bg-background p-1" type="date" name="date" min={`${year}-01-01`} max={`${year}-12-31`} required disabled={busy} /></label>
          <label>Amount ({report.currency}) <input className="rounded border bg-background p-1" name="amount" placeholder="0.00" inputMode="decimal" pattern="[0-9]+\.[0-9]{2}" required disabled={busy} /></label>
        </div>
        {cash && <div className="space-y-1">
          <label className="block">Ledger transaction ID <input className="rounded border bg-background p-1" name="transactionId" maxLength={128} required disabled={busy} /></label>
          <label className="block"><input type="checkbox" name="refund" required disabled={busy} /> I confirmed this is a refundable deposit, not rent or advance rent.</label>
        </div>}
        {kind === 'TRANSFERRED_OUT' && <label className="block">Renewal lease <select className="rounded border bg-background p-1" name="successorLeaseId" required disabled={busy}>
          <option value="">Select renewal</option>{successors.map(lease => <option key={lease.id} value={lease.id}>{lease.label}</option>)}
        </select></label>}
        <label className="block">Evidence note <input className="rounded border bg-background p-1" name="evidence" maxLength={500} required={kind === 'OPENING_BALANCE'} disabled={busy} /></label>
        <Button type="submit" size="sm" disabled={busy}>Record event</Button>
      </form>
    </div>}
  </details>
}
