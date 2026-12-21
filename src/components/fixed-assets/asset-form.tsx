'use client'

import { useState } from 'react'
import { DEPRECIATION_CONVENTIONS, DEPRECIATION_METHODS, FIXED_ASSET_CLASSES, FIXED_ASSET_CLASS_DEFAULTS } from '@/lib/fixed-assets/macrs-tables'
import type { FixedAssetRecord } from '@/lib/fixed-assets/service'
import { centsToDollars, dollarsToCents } from './api'

type WorkspaceOption = { id: string; name: string }

const inputClass = 'w-full rounded border border-black/15 px-2 py-1.5 text-sm'
const labelClass = 'block text-xs font-medium text-muted-foreground'

export type AssetFormValues = {
  name: string
  workspaceId: string | null
  assetClass: FixedAssetRecord['assetClass']
  method?: FixedAssetRecord['method']
  convention?: FixedAssetRecord['convention']
  recoveryMonths?: number | null
  currency?: string
  placedInServiceDate: string
  costBasisCents: number
  section179Cents?: number
  bonusPct?: number
  electionSource?: 'FORM_4562' | 'PREPARER' | null
  priorAccumulatedDepreciationCents?: number
  priorAsOfDate?: string | null
  evidence?: string | null
}

export function AssetForm({ initial, workspaces, busy, submitLabel, onSubmit, onCancel }: {
  initial?: FixedAssetRecord
  workspaces: WorkspaceOption[]
  busy: boolean
  submitLabel: string
  onSubmit: (values: AssetFormValues) => Promise<void>
  onCancel: () => void
}) {
  const [name, setName] = useState(initial?.name ?? '')
  const [workspaceId, setWorkspaceId] = useState(initial?.workspaceId ?? '')
  const [assetClass, setAssetClass] = useState<FixedAssetRecord['assetClass']>(initial?.assetClass ?? 'RESIDENTIAL_RENTAL_BUILDING')
  const [method, setMethod] = useState(initial?.method ?? '')
  const [convention, setConvention] = useState(initial?.convention ?? '')
  const [recoveryMonths, setRecoveryMonths] = useState(initial?.recoveryMonths == null ? '' : String(initial.recoveryMonths))
  const [placedInServiceDate, setPlacedInServiceDate] = useState(initial?.placedInServiceDate ?? new Date().toISOString().slice(0, 10))
  const [costBasis, setCostBasis] = useState(initial ? centsToDollars(initial.costBasisCents) : '')
  const [section179, setSection179] = useState(initial?.section179Cents ? centsToDollars(initial.section179Cents) : '')
  const [bonusPct, setBonusPct] = useState(initial?.bonusPct ? String(initial.bonusPct) : '')
  const [electionSource, setElectionSource] = useState(initial?.electionSource ?? '')
  const [priorAccumulated, setPriorAccumulated] = useState(initial?.priorAccumulatedDepreciationCents ? centsToDollars(initial.priorAccumulatedDepreciationCents) : '')
  const [priorAsOfDate, setPriorAsOfDate] = useState(initial?.priorAsOfDate ?? '')
  const [evidence, setEvidence] = useState(initial?.evidence ?? '')
  const defaults = FIXED_ASSET_CLASS_DEFAULTS[assetClass]

  const submit = async (event: React.FormEvent) => {
    event.preventDefault()
    await onSubmit({
      name: name.trim(),
      workspaceId: workspaceId || null,
      assetClass,
      ...(method ? { method: method as FixedAssetRecord['method'] } : {}),
      ...(convention ? { convention: convention as FixedAssetRecord['convention'] } : {}),
      recoveryMonths: recoveryMonths ? Number(recoveryMonths) : (!initial ? undefined : null),
      placedInServiceDate,
      costBasisCents: dollarsToCents(costBasis),
      ...(section179 ? { section179Cents: dollarsToCents(section179) } : {}),
      ...(bonusPct !== '' ? { bonusPct: Number(bonusPct) } : {}),
      electionSource: electionSource ? electionSource as 'FORM_4562' | 'PREPARER' : null,
      ...(priorAccumulated ? { priorAccumulatedDepreciationCents: dollarsToCents(priorAccumulated) } : {}),
      priorAsOfDate: priorAsOfDate || null,
      evidence: evidence.trim() || null,
    })
  }

  return (
    <form onSubmit={submit} className="space-y-3 rounded-md border border-black/10 p-4">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div>
          <label className={labelClass} htmlFor="asset-name">Name</label>
          <input id="asset-name" className={inputClass} value={name} onChange={event => setName(event.target.value)} required maxLength={200} />
        </div>
        <div>
          <label className={labelClass} htmlFor="asset-workspace">Assigned to</label>
          <select id="asset-workspace" className={inputClass} value={workspaceId} onChange={event => setWorkspaceId(event.target.value)}>
            <option value="">Unassigned (portfolio)</option>
            {workspaces.map(workspace => <option key={workspace.id} value={workspace.id}>{workspace.name}</option>)}
          </select>
        </div>
        <div>
          <label className={labelClass} htmlFor="asset-class">Class</label>
          <select id="asset-class" className={inputClass} value={assetClass} onChange={event => setAssetClass(event.target.value as FixedAssetRecord['assetClass'])}>
            {FIXED_ASSET_CLASSES.map(cls => <option key={cls} value={cls}>{cls}</option>)}
          </select>
          <p className="mt-1 text-xs text-muted-foreground">
            Default: {defaults.method} / {defaults.convention} / {defaults.recoveryMonths == null ? 'no recovery period' : `${defaults.recoveryMonths} months`}
          </p>
        </div>
        <div>
          <label className={labelClass} htmlFor="asset-placed">Placed in service</label>
          <input id="asset-placed" type="date" className={inputClass} value={placedInServiceDate} onChange={event => setPlacedInServiceDate(event.target.value)} required />
        </div>
        <div>
          <label className={labelClass} htmlFor="asset-cost">Cost basis ($)</label>
          <input id="asset-cost" className={inputClass} value={costBasis} onChange={event => setCostBasis(event.target.value)} required inputMode="decimal" placeholder="0.00" />
        </div>
        <div>
          <label className={labelClass} htmlFor="asset-recovery">Recovery months (blank = class default)</label>
          <input id="asset-recovery" className={inputClass} value={recoveryMonths} onChange={event => setRecoveryMonths(event.target.value)} inputMode="numeric" />
        </div>
        <div>
          <label className={labelClass} htmlFor="asset-method">Method</label>
          <select id="asset-method" className={inputClass} value={method} onChange={event => setMethod(event.target.value)}>
            <option value="">Class default</option>
            {DEPRECIATION_METHODS.map(value => <option key={value} value={value}>{value}</option>)}
          </select>
        </div>
        <div>
          <label className={labelClass} htmlFor="asset-convention">Convention</label>
          <select id="asset-convention" className={inputClass} value={convention} onChange={event => setConvention(event.target.value)}>
            <option value="">Class default</option>
            {DEPRECIATION_CONVENTIONS.map(value => <option key={value} value={value}>{value}</option>)}
          </select>
        </div>
        <div>
          <label className={labelClass} htmlFor="asset-179">Section 179 ($)</label>
          <input id="asset-179" className={inputClass} value={section179} onChange={event => setSection179(event.target.value)} inputMode="decimal" placeholder="0.00" />
        </div>
        <div>
          <label className={labelClass} htmlFor="asset-bonus">Bonus %</label>
          <input id="asset-bonus" className={inputClass} value={bonusPct} onChange={event => setBonusPct(event.target.value)} inputMode="numeric" placeholder="0" />
        </div>
        <div>
          <label className={labelClass} htmlFor="asset-election">Election source</label>
          <select id="asset-election" className={inputClass} value={electionSource} onChange={event => setElectionSource(event.target.value)}>
            <option value="">None stated</option>
            <option value="FORM_4562">Form 4562</option>
            <option value="PREPARER">Preparer</option>
          </select>
        </div>
        <div>
          <label className={labelClass} htmlFor="asset-prior">Prior accumulated ($)</label>
          <input id="asset-prior" className={inputClass} value={priorAccumulated} onChange={event => setPriorAccumulated(event.target.value)} inputMode="decimal" placeholder="0.00" />
        </div>
        <div>
          <label className={labelClass} htmlFor="asset-prior-asof">Prior as of</label>
          <input id="asset-prior-asof" type="date" className={inputClass} value={priorAsOfDate} onChange={event => setPriorAsOfDate(event.target.value)} />
        </div>
        <div className="sm:col-span-2">
          <label className={labelClass} htmlFor="asset-evidence">Evidence note</label>
          <input id="asset-evidence" className={inputClass} value={evidence} onChange={event => setEvidence(event.target.value)} maxLength={500} placeholder="e.g. 2025 Form 4562, closing statement" />
        </div>
      </div>
      <div className="flex gap-2">
        <button type="submit" disabled={busy} className="rounded bg-black px-3 py-1.5 text-sm text-white disabled:opacity-50">{submitLabel}</button>
        <button type="button" onClick={onCancel} className="rounded border border-black/15 px-3 py-1.5 text-sm">Cancel</button>
      </div>
    </form>
  )
}
