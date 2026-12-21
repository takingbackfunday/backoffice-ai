'use client'

import { useCallback, useState } from 'react'
import type { MileageTripRecord } from '@/lib/mileage/service'
import type { MileageSummary } from '@/lib/mileage/calc'
import { MileageForm, type MileageFormValues } from './mileage-form'

type SummaryWithCount = MileageSummary & { tripCount: number }

const inputClass = 'rounded border border-black/15 px-2 py-1.5 text-sm'
const labelClass = 'block text-xs font-medium text-muted-foreground'
const fmtCents = (cents: number) => `$${(cents / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

async function apiRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, { ...init, headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) } })
  const body = await response.json().catch(() => null) as { data?: T; error?: string | null } | null
  if (!response.ok) throw new Error(body?.error || `Request failed (${response.status}).`)
  return body?.data as T
}

export function MileageClient({ initialTrips, initialSummary, workspaces, initialYear }: {
  initialTrips: MileageTripRecord[]
  initialSummary: SummaryWithCount
  workspaces: { id: string; name: string }[]
  initialYear: number
}) {
  const [year, setYear] = useState(String(initialYear))
  const [workspaceId, setWorkspaceId] = useState('')
  const [trips, setTrips] = useState(initialTrips)
  const [summary, setSummary] = useState<SummaryWithCount>(initialSummary)
  const [showCreate, setShowCreate] = useState(false)
  const [editing, setEditing] = useState<MileageTripRecord | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const workspaceName = useCallback((id: string | null) =>
    id ? workspaces.find(workspace => workspace.id === id)?.name ?? id : 'Unassigned', [workspaces])

  const reload = useCallback(async (nextYear: string, nextWorkspace: string) => {
    const query = new URLSearchParams()
    if (nextYear) query.set('year', nextYear)
    if (nextWorkspace) query.set('workspaceId', nextWorkspace)
    const [nextTrips, nextSummary] = await Promise.all([
      apiRequest<MileageTripRecord[]>(`/api/finance/mileage?${query}`),
      apiRequest<SummaryWithCount>(`/api/finance/mileage/summary?${query}`).catch(() => ({ totalCents: 0, periods: [], tripCount: 0 })),
    ])
    setTrips(nextTrips)
    setSummary(nextSummary)
  }, [])

  const run = async (action: () => Promise<void>) => {
    setBusy(true)
    setError(null)
    try {
      await action()
      await reload(year, workspaceId)
    } catch (actionError) {
      setError(actionError instanceof Error ? actionError.message : 'Request failed.')
    } finally {
      setBusy(false)
    }
  }

  const submitCreate = (values: MileageFormValues) => run(async () => {
    await apiRequest('/api/finance/mileage', { method: 'POST', body: JSON.stringify(values) })
    setShowCreate(false)
  })

  const submitEdit = (values: MileageFormValues) => run(async () => {
    if (!editing) return
    await apiRequest(`/api/finance/mileage/${editing.id}`, { method: 'PATCH', body: JSON.stringify(values) })
    setEditing(null)
  })

  const remove = (trip: MileageTripRecord) => run(async () => {
    if (!window.confirm(`Delete the ${trip.date} trip to ${trip.destination}?`)) return
    await apiRequest(`/api/finance/mileage/${trip.id}`, { method: 'DELETE' })
  })

  const exportQuery = new URLSearchParams()
  if (year) exportQuery.set('year', year)
  if (workspaceId) exportQuery.set('workspaceId', workspaceId)

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold">Mileage log</h1>
          <p className="max-w-2xl text-sm text-muted-foreground">
            Business trips at the IRS standard rate. Logged mileage feeds Schedule E Line 6 in the tax close only — never book P&amp;L.
          </p>
        </div>
        <div className="flex gap-2">
          <a className="rounded border border-black/15 px-2.5 py-1 text-xs" href={`/api/finance/mileage/export?${exportQuery}`}>Export CSV</a>
          <button type="button" className="rounded border border-black/15 px-2.5 py-1 text-xs" onClick={() => { setShowCreate(v => !v); setEditing(null) }}>Log trip</button>
        </div>
      </div>

      <div className="flex flex-wrap items-end gap-3">
        <div>
          <label className={labelClass} htmlFor="mileage-year">Year</label>
          <input id="mileage-year" type="number" className={inputClass} value={year} onChange={event => setYear(event.target.value)} />
        </div>
        <div>
          <label className={labelClass} htmlFor="mileage-workspace">Assigned to</label>
          <select id="mileage-workspace" className={inputClass} value={workspaceId} onChange={event => setWorkspaceId(event.target.value)}>
            <option value="">All assignments</option>
            {workspaces.map(workspace => <option key={workspace.id} value={workspace.id}>{workspace.name}</option>)}
          </select>
        </div>
        <button type="button" className="rounded border border-black/15 px-3 py-1.5 text-sm" onClick={() => void run(async () => {})}>Apply</button>
      </div>

      {error && <p className="rounded-md border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800">{error}</p>}
      {showCreate && <MileageForm workspaces={workspaces} busy={busy} onSubmit={submitCreate} onCancel={() => setShowCreate(false)} />}
      {editing && <MileageForm initial={editing} workspaces={workspaces} busy={busy} onSubmit={submitEdit} onCancel={() => setEditing(null)} />}

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div className="rounded-md border border-black/10 p-4">
          <p className="text-xs text-muted-foreground">Standard mileage deduction</p>
          <p className="text-xl font-semibold">{fmtCents(summary.totalCents)}</p>
        </div>
        <div className="rounded-md border border-black/10 p-4">
          <p className="text-xs text-muted-foreground">Trips in view</p>
          <p className="text-xl font-semibold">{summary.tripCount}</p>
        </div>
        <div className="rounded-md border border-black/10 p-4">
          <p className="text-xs text-muted-foreground">Vehicles</p>
          <p className="text-xl font-semibold">{[...new Set(trips.map(trip => trip.vehicleLabel))].join(', ') || '—'}</p>
        </div>
      </div>

      {summary.periods.length > 0 && (
        <div className="overflow-x-auto rounded-md border border-black/10">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-black/10 text-left text-xs text-muted-foreground">
                <th className="px-3 py-2">Assigned to</th><th className="px-3 py-2">Rate period</th><th className="px-3 py-2">Rate</th>
                <th className="px-3 py-2 text-right">Effective miles</th><th className="px-3 py-2 text-right">Trips</th><th className="px-3 py-2 text-right">Deduction</th>
              </tr>
            </thead>
            <tbody>
              {summary.periods.map(period => (
                <tr key={`${period.workspaceId ?? ''}:${period.rateFrom}`} className="border-b border-black/5">
                  <td className="px-3 py-2">{workspaceName(period.workspaceId)}</td>
                  <td className="px-3 py-2">{period.rateFrom} – {period.rateTo}</td>
                  <td className="px-3 py-2">{(period.rateTenthCents / 10).toFixed(1)}¢/mi</td>
                  <td className="px-3 py-2 text-right">{(period.effectiveMilesHundredths / 100).toFixed(2)}</td>
                  <td className="px-3 py-2 text-right">{period.tripCount}</td>
                  <td className="px-3 py-2 text-right">{fmtCents(period.deductionCents)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="overflow-x-auto rounded-md border border-black/10">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-black/10 text-left text-xs text-muted-foreground">
              <th className="px-3 py-2">Date</th><th className="px-3 py-2">Route</th><th className="px-3 py-2">Purpose</th>
              <th className="px-3 py-2">Vehicle</th><th className="px-3 py-2">Assigned to</th><th className="px-3 py-2 text-right">Miles</th>
              <th className="px-3 py-2">Recorded as</th><th className="px-3 py-2" />
            </tr>
          </thead>
          <tbody>
            {trips.map(trip => (
              <tr key={trip.id} className="border-b border-black/5">
                <td className="px-3 py-2">{trip.date}</td>
                <td className="px-3 py-2">{trip.origin} → {trip.destination}{trip.roundTrip ? ' (round trip)' : ''}</td>
                <td className="px-3 py-2">{trip.purpose}</td>
                <td className="px-3 py-2">{trip.vehicleLabel}</td>
                <td className="px-3 py-2">{workspaceName(trip.workspaceId)}</td>
                <td className="px-3 py-2 text-right">{trip.miles}</td>
                <td className="px-3 py-2">{trip.recordedAs === 'RECONSTRUCTED' ? 'Reconstructed' : 'Contemporaneous'}</td>
                <td className="px-3 py-2">
                  <div className="flex gap-1">
                    <button type="button" className="rounded border border-black/15 px-2 py-0.5 text-xs" onClick={() => { setEditing(trip); setShowCreate(false) }}>Edit</button>
                    <button type="button" className="rounded border border-black/15 px-2 py-0.5 text-xs" onClick={() => void remove(trip)}>Delete</button>
                  </div>
                </td>
              </tr>
            ))}
            {trips.length === 0 && <tr><td colSpan={8} className="px-3 py-4 text-muted-foreground">No trips logged for this filter.</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  )
}
