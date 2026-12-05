'use client'

import { useState, type FormEvent } from 'react'
import Link from 'next/link'
import { Button } from '@/components/ui/button'
import { taxApi } from '@/components/tax-close/fmt'
import type { periodLockStatus } from '@/lib/period-locks/status'

type Status = Awaited<ReturnType<typeof periodLockStatus>>

export function PeriodLockCard() {
  const [status, setStatus] = useState<Status | null>(null)
  const [date, setDate] = useState('')
  const [unlock, setUnlock] = useState(false)
  const [reason, setReason] = useState('')
  const [confirmed, setConfirmed] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const base = '/api/settings/period-lock'

  async function run(task: () => Promise<void>) {
    setSaving(true); setError(null)
    try { await task() } catch (error) { setError(error instanceof Error ? error.message : 'Could not check the period lock.') }
    finally { setSaving(false) }
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!status || !confirmed) return
    await run(async () => {
      const receipt = await taxApi<{ lockedThroughDate: string | null }>(unlock ? `${base}/unlock` : base, { method: 'POST',
        body: { date: date || null, reason, confirmed: true, expectedThrough: status.lockedThroughDate } })
      setStatus({ ...receipt, drift: [], unavailable: [], truncated: false })
      setConfirmed(false); setDate(''); setReason(''); setUnlock(false)
      setStatus(await taxApi<Status>(base))
    })
  }

  return <section id="period-lock" className="mb-6 max-w-xl space-y-3 rounded-lg border p-4 text-sm">
    <h2 className="font-semibold">Bookkeeping period lock</h2>
    <p className="text-muted-foreground">Lock dated bookkeeping changes through an inclusive date. Notes and tags remain editable. Frozen snapshots never change.</p>
    <Button type="button" variant="outline" size="sm" disabled={saving} onClick={() => void run(async () => setStatus(await taxApi<Status>(base)))}>
      {saving ? 'Checking…' : 'Check lock and snapshot drift'}
    </Button>
    {error && <p role="alert" className="text-destructive">{error}</p>}
    {status && <>
      <p role="status">{status.lockedThroughDate ? `Locked through ${status.lockedThroughDate}.` : 'No active lock.'}</p>
      {status.drift.map(item => <p key={item.snapshotId} className="rounded border border-amber-500 p-2" role="status">
        <Link className="underline" href={`${item.kind === 'tax_close' ? '/tax-close' : '/financial-statements'}/${encodeURIComponent(item.id)}`}>
          Closed period changed since snapshot rev {item.revision}
        </Link>: {item.changed.join(', ')}.
      </p>)}
      {status.unavailable.length > 0 && <p>{status.unavailable.length} snapshot(s) could not be compared, including earlier snapshots without a live-input fingerprint.</p>}
      {status.truncated && <p>Only the most recent closes and statement sets were checked.</p>}
      <form onSubmit={save} className="space-y-2">
        {status.lockedThroughDate && <label className="block">Action <select className="rounded border bg-background p-1" disabled={saving}
          value={unlock ? 'unlock' : 'set'} onChange={event => { setUnlock(event.target.value === 'unlock'); setConfirmed(false); setDate('') }}>
          <option value="set">Advance the lock</option><option value="unlock">Move back or clear the lock</option>
        </select></label>}
        <label className="block">{unlock ? 'Earlier date (blank clears the lock)' : 'Lock through'} <input type="date" required={!unlock} disabled={saving}
          value={date} className="rounded border bg-background p-1" onChange={event => { setDate(event.target.value); setConfirmed(false) }} /></label>
        <label className="block">Reason <input required maxLength={500} value={reason} disabled={saving} className="rounded border bg-background p-1"
          onChange={event => { setReason(event.target.value); setConfirmed(false) }} /></label>
        <label className="flex items-start gap-2"><input type="checkbox" checked={confirmed} disabled={saving}
          onChange={event => setConfirmed(event.target.checked)} /> Confirm this change and record the reason.</label>
        <Button type="submit" size="sm" disabled={saving || !confirmed}>{unlock ? 'Change or clear lock' : 'Set period lock'}</Button>
      </form>
    </>}
  </section>
}
