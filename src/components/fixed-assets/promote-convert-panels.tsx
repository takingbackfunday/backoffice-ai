'use client'

import { useState } from 'react'
import { FIXED_ASSET_CLASSES } from '@/lib/fixed-assets/macrs-tables'
import type { FixedAssetClass } from '@/lib/fixed-assets/macrs-tables'
import { apiRequest, dollarsToCents, type ProjectOption } from './api'

const inputClass = 'w-full rounded border border-black/15 px-2 py-1.5 text-sm'
const labelClass = 'block text-xs font-medium text-muted-foreground'

type CategoryOption = { id: string; name: string }

export function PromotePanel({ projects, capitalCategories, busy, setBusy, onDone, onError }: {
  projects: ProjectOption[]
  capitalCategories: CategoryOption[]
  busy: boolean
  setBusy: (busy: boolean) => void
  onDone: (assetId: string) => void
  onError: (message: string) => void
}) {
  const [linesText, setLinesText] = useState('')
  const [categoryId, setCategoryId] = useState(capitalCategories[0]?.id ?? '')
  const [name, setName] = useState('')
  const [assetClass, setAssetClass] = useState<FixedAssetClass>('RENTAL_PERSONAL_PROPERTY')
  const [projectId, setProjectId] = useState('')
  const [placedDate, setPlacedDate] = useState('')
  const [costBasis, setCostBasis] = useState('')

  const submit = async (event: React.FormEvent) => {
    event.preventDefault()
    setBusy(true)
    try {
      const lines = linesText.split('\n').map(line => line.trim()).filter(Boolean).map(line => {
        const [transactionId, splitId] = line.split(':')
        return { transactionId: transactionId.trim(), ...(splitId ? { splitId: splitId.trim() } : {}) }
      })
      if (!lines.length) throw new Error('Enter at least one transaction ID (optionally transactionId:splitId per line).')
      const created = await apiRequest<{ id: string }>('/api/finance/fixed-assets/promote', {
        method: 'POST',
        body: JSON.stringify({
          lines,
          capitalPurchaseCategoryId: categoryId,
          asset: {
            name: name.trim(),
            assetClass,
            ...(projectId ? { projectId } : {}),
            ...(placedDate ? { placedInServiceDate: placedDate } : {}),
            ...(costBasis ? { costBasisCents: dollarsToCents(costBasis) } : {}),
          },
        }),
      })
      onDone(created.id)
    } catch (error) {
      onError(error instanceof Error ? error.message : 'Promotion failed.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <form onSubmit={submit} className="space-y-3 rounded-md border border-black/10 p-4">
      <h2 className="text-sm font-semibold">Promote ledger lines to a new asset</h2>
      <p className="text-xs text-muted-foreground">
        Each line is one transaction ID, or <code>transactionId:splitId</code> for a split line.
        The lines are reclassified to the capital-purchase category in the same transaction; a line already funding an asset is refused.
      </p>
      <div>
        <label className={labelClass} htmlFor="promote-lines">Ledger lines (one per line)</label>
        <textarea id="promote-lines" className={inputClass} rows={3} value={linesText} onChange={event => setLinesText(event.target.value)} required />
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div>
          <label className={labelClass} htmlFor="promote-category">Capital purchase category</label>
          <select id="promote-category" className={inputClass} value={categoryId} onChange={event => setCategoryId(event.target.value)} required>
            {capitalCategories.map(category => <option key={category.id} value={category.id}>{category.name}</option>)}
          </select>
          {capitalCategories.length === 0 && <p className="mt-1 text-xs text-red-700">No CAPITAL_PURCHASE category exists yet — create one under Categories first.</p>}
        </div>
        <div>
          <label className={labelClass} htmlFor="promote-name">Asset name</label>
          <input id="promote-name" className={inputClass} value={name} onChange={event => setName(event.target.value)} required maxLength={200} />
        </div>
        <div>
          <label className={labelClass} htmlFor="promote-class">Class</label>
          <select id="promote-class" className={inputClass} value={assetClass} onChange={event => setAssetClass(event.target.value as FixedAssetClass)}>
            {FIXED_ASSET_CLASSES.map(cls => <option key={cls} value={cls}>{cls}</option>)}
          </select>
        </div>
        <div>
          <label className={labelClass} htmlFor="promote-project">Assigned to (blank = unanimous line assignment)</label>
          <select id="promote-project" className={inputClass} value={projectId} onChange={event => setProjectId(event.target.value)}>
            <option value="">Infer from lines</option>
            {projects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
          </select>
        </div>
        <div>
          <label className={labelClass} htmlFor="promote-placed">Placed in service (blank = earliest line)</label>
          <input id="promote-placed" type="date" className={inputClass} value={placedDate} onChange={event => setPlacedDate(event.target.value)} />
        </div>
        <div>
          <label className={labelClass} htmlFor="promote-cost">Cost basis $ (blank = Σ line amounts)</label>
          <input id="promote-cost" className={inputClass} value={costBasis} onChange={event => setCostBasis(event.target.value)} inputMode="decimal" />
        </div>
      </div>
      <button type="submit" disabled={busy} className="rounded bg-black px-3 py-1.5 text-sm text-white disabled:opacity-50">Promote lines</button>
    </form>
  )
}

export function ConvertPanel({ projects, busy, setBusy, onDone, onError }: {
  projects: ProjectOption[]
  busy: boolean
  setBusy: (busy: boolean) => void
  onDone: () => void
  onError: (message: string) => void
}) {
  const today = new Date().toISOString().slice(0, 10)
  const [projectId, setProjectId] = useState(projects[0]?.id ?? '')
  const [asOfDate, setAsOfDate] = useState(today)
  const [land, setLand] = useState('')
  const [accumulated, setAccumulated] = useState('')
  const [explanation, setExplanation] = useState('')

  const submit = async (event: React.FormEvent) => {
    event.preventDefault()
    setBusy(true)
    try {
      await apiRequest('/api/finance/fixed-assets/convert', {
        method: 'POST',
        body: JSON.stringify({
          projectId: projectId || null,
          asOfDate,
          landCents: dollarsToCents(land),
          ...(accumulated ? { accumulatedDepreciationCents: dollarsToCents(accumulated) } : {}),
          ...(explanation.trim() ? { explanation: explanation.trim() } : {}),
        }),
      })
      onDone()
    } catch (error) {
      onError(error instanceof Error ? error.message : 'Conversion failed.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <form onSubmit={submit} className="space-y-3 rounded-md border border-black/10 p-4">
      <h2 className="text-sm font-semibold">Convert legacy balance items</h2>
      <p className="text-xs text-muted-foreground">
        One-time migration: the property&apos;s legacy cost/improvements split into a LAND asset plus a residential-rental building.
        Runs once per property and verifies net book value against the legacy items.
      </p>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div>
          <label className={labelClass} htmlFor="convert-project">Assigned to</label>
          <select id="convert-project" className={inputClass} value={projectId} onChange={event => setProjectId(event.target.value)} required>
            {projects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
          </select>
        </div>
        <div>
          <label className={labelClass} htmlFor="convert-asof">Conversion date</label>
          <input id="convert-asof" type="date" className={inputClass} value={asOfDate} onChange={event => setAsOfDate(event.target.value)} required />
        </div>
        <div>
          <label className={labelClass} htmlFor="convert-land">Land allocation ($ of legacy cost + improvements)</label>
          <input id="convert-land" className={inputClass} value={land} onChange={event => setLand(event.target.value)} required inputMode="decimal" />
        </div>
        <div>
          <label className={labelClass} htmlFor="convert-accum">Accumulated depreciation override ($, optional)</label>
          <input id="convert-accum" className={inputClass} value={accumulated} onChange={event => setAccumulated(event.target.value)} inputMode="decimal" placeholder="Uses legacy item" />
        </div>
        <div className="sm:col-span-2">
          <label className={labelClass} htmlFor="convert-explanation">Explanation (required when converted NBV differs from legacy NBV)</label>
          <input id="convert-explanation" className={inputClass} value={explanation} onChange={event => setExplanation(event.target.value)} maxLength={500} />
        </div>
      </div>
      <button type="submit" disabled={busy} className="rounded bg-black px-3 py-1.5 text-sm text-white disabled:opacity-50">Convert legacy items</button>
    </form>
  )
}
