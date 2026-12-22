'use client'

import { useState } from 'react'
import type { MileageTripRecord } from '@/lib/mileage/service'
import { projectIdOf } from '@/lib/project-display'
import type { ProjectOption } from './project-id'

const inputClass = 'w-full rounded border border-black/15 px-2 py-1.5 text-sm'
const labelClass = 'block text-xs font-medium text-muted-foreground'

export type MileageFormValues = {
  projectId: string | null
  date: string
  origin: string
  destination: string
  purpose: string
  miles: string
  roundTrip?: boolean
  vehicleLabel: string
  notes?: string | null
}

export function MileageForm({ initial, projects, busy, onSubmit, onCancel }: {
  initial?: MileageTripRecord
  projects: ProjectOption[]
  busy: boolean
  onSubmit: (values: MileageFormValues) => Promise<void>
  onCancel: () => void
}) {
  const [projectId, setProjectId] = useState(projectIdOf(initial) ?? '')
  const [date, setDate] = useState(initial?.date ?? new Date().toISOString().slice(0, 10))
  const [origin, setOrigin] = useState(initial?.origin ?? '')
  const [destination, setDestination] = useState(initial?.destination ?? '')
  const [purpose, setPurpose] = useState(initial?.purpose ?? '')
  const [miles, setMiles] = useState(initial?.miles ?? '')
  const [roundTrip, setRoundTrip] = useState(initial?.roundTrip ?? false)
  const [vehicleLabel, setVehicleLabel] = useState(initial?.vehicleLabel ?? '')
  const [notes, setNotes] = useState(initial?.notes ?? '')

  const submit = async (event: React.FormEvent) => {
    event.preventDefault()
    await onSubmit({
      projectId: projectId || null,
      date,
      origin: origin.trim(),
      destination: destination.trim(),
      purpose: purpose.trim(),
      miles: miles.trim(),
      roundTrip,
      vehicleLabel: vehicleLabel.trim(),
      notes: notes.trim() || null,
    })
  }

  return (
    <form onSubmit={submit} className="space-y-3 rounded-md border border-black/10 p-4">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div>
          <label className={labelClass} htmlFor="trip-date">Date</label>
          <input id="trip-date" type="date" className={inputClass} value={date} onChange={event => setDate(event.target.value)} required />
        </div>
        <div>
          <label className={labelClass} htmlFor="trip-project">Assigned to</label>
          <select id="trip-project" className={inputClass} value={projectId} onChange={event => setProjectId(event.target.value)}>
            <option value="">Unassigned</option>
            {projects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
          </select>
        </div>
        <div>
          <label className={labelClass} htmlFor="trip-origin">Origin</label>
          <input id="trip-origin" className={inputClass} value={origin} onChange={event => setOrigin(event.target.value)} required maxLength={500} />
        </div>
        <div>
          <label className={labelClass} htmlFor="trip-destination">Destination</label>
          <input id="trip-destination" className={inputClass} value={destination} onChange={event => setDestination(event.target.value)} required maxLength={500} />
        </div>
        <div>
          <label className={labelClass} htmlFor="trip-purpose">Business purpose</label>
          <input id="trip-purpose" className={inputClass} value={purpose} onChange={event => setPurpose(event.target.value)} required maxLength={500} />
        </div>
        <div>
          <label className={labelClass} htmlFor="trip-vehicle">Vehicle label</label>
          <input id="trip-vehicle" className={inputClass} value={vehicleLabel} onChange={event => setVehicleLabel(event.target.value)} required maxLength={100} placeholder="e.g. F-150" />
        </div>
        <div>
          <label className={labelClass} htmlFor="trip-miles">Miles (one-way)</label>
          <input id="trip-miles" className={inputClass} value={miles} onChange={event => setMiles(event.target.value)} required inputMode="decimal" placeholder="0.00" />
        </div>
        <div className="flex items-end gap-4 pb-1">
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={roundTrip} onChange={event => setRoundTrip(event.target.checked)} /> Round trip
          </label>
          <div className="flex-1">
            <label className={labelClass} htmlFor="trip-notes">Notes</label>
            <input id="trip-notes" className={inputClass} value={notes} onChange={event => setNotes(event.target.value)} maxLength={500} />
          </div>
        </div>
      </div>
      <div className="flex gap-2">
        <button type="submit" disabled={busy} className="rounded bg-black px-3 py-1.5 text-sm text-white disabled:opacity-50">{initial ? 'Save trip' : 'Log trip'}</button>
        <button type="button" onClick={onCancel} className="rounded border border-black/15 px-3 py-1.5 text-sm">Cancel</button>
      </div>
    </form>
  )
}
