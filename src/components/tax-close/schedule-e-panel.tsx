'use client'

import { useCallback, useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import type { PropertyScheduleE, ScheduleEWorkpaper } from '@/lib/tax-close/schedule-e'
import type { ProrationResult } from '@/lib/tax-close/proration'
import type { OverheadProrationPolicyRecord } from '@/lib/tax-close/proration-service'
import { projectIdOf } from '@/lib/project-display'
import { targetProjectIdsOf } from './fmt'

const METHODS = ['EQUAL', 'UNIT_COUNT', 'SQUARE_FOOTAGE', 'GROSS_RENT_SHARE', 'CUSTOM_WEIGHTS'] as const
type Method = (typeof METHODS)[number]

const fmt = (cents: number) => (cents / 100).toFixed(2)

type ScheduleEResponse = { scheduleE: ScheduleEWorkpaper }
type ProrationResponse = {
  policy: OverheadProrationPolicyRecord | null
  preview: { result: ProrationResult | null; error: string | null } | null
}

function PropertyTable({ property, title }: { property: PropertyScheduleE; title: string }) {
  const expense = property.lines.filter(line => line.lineNumber >= 5)
  const expenseSums = expense.reduce((sums, line) => ({
    directCashCents: sums.directCashCents + line.directCashCents,
    directNonCashCents: sums.directNonCashCents + line.directNonCashCents,
    proratedOverheadCents: sums.proratedOverheadCents + line.proratedOverheadCents,
  }), { directCashCents: 0, directNonCashCents: 0, proratedOverheadCents: 0 })
  return (
    <div className="space-y-2">
      <h3 className="font-medium">{title}</h3>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b text-left">
              <th className="py-1 pr-2">Line</th><th className="py-1 pr-2">Description</th>
              <th className="py-1 pr-2 text-right">Direct cash</th><th className="py-1 pr-2 text-right">Non-cash</th>
              <th className="py-1 pr-2 text-right">Prorated overhead</th><th className="py-1 text-right">Total</th>
            </tr>
          </thead>
          <tbody>
            {property.lines.map(line => (
              <tr key={line.lineCode} className="border-b last:border-0">
                <td className="py-1 pr-2">{line.lineNumber}</td>
                <td className="py-1 pr-2">{line.label}</td>
                <td className="py-1 pr-2 text-right">{fmt(line.directCashCents)}</td>
                <td className="py-1 pr-2 text-right">{fmt(line.directNonCashCents)}</td>
                <td className="py-1 pr-2 text-right">{fmt(line.proratedOverheadCents)}</td>
                <td className="py-1 text-right">{fmt(line.totalCents)}</td>
              </tr>
            ))}
            <tr className="border-t font-medium">
              <td className="py-1 pr-2">20</td><td className="py-1 pr-2">Total expenses</td>
              <td className="py-1 pr-2 text-right">{fmt(expenseSums.directCashCents)}</td>
              <td className="py-1 pr-2 text-right">{fmt(expenseSums.directNonCashCents)}</td>
              <td className="py-1 pr-2 text-right">{fmt(expenseSums.proratedOverheadCents)}</td>
              <td className="py-1 text-right">{fmt(property.line20TotalExpensesCents)}</td>
            </tr>
            <tr className="font-medium">
              <td className="py-1 pr-2">21</td><td className="py-1 pr-2">Candidate net rental income/(loss)</td>
              <td colSpan={3} />
              <td className="py-1 text-right">{fmt(property.line21CandidateNetCents)}</td>
            </tr>
          </tbody>
        </table>
      </div>
      {property.line19Detail.length > 0 && (
        <div className="overflow-x-auto">
          <p className="text-xs text-muted-foreground">Line 19 detail — itemized “Other” expenses</p>
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-left">
                <th className="py-1 pr-2">Description</th><th className="py-1 pr-2 text-right">Direct cash</th>
                <th className="py-1 pr-2 text-right">Non-cash</th><th className="py-1 pr-2 text-right">Prorated</th>
                <th className="py-1 text-right">Total</th>
              </tr>
            </thead>
            <tbody>
              {property.line19Detail.map(row => (
                <tr key={row.description} className="border-b last:border-0">
                  <td className="py-1 pr-2">{row.description}</td>
                  <td className="py-1 pr-2 text-right">{fmt(row.directCashCents)}</td>
                  <td className="py-1 pr-2 text-right">{fmt(row.directNonCashCents)}</td>
                  <td className="py-1 pr-2 text-right">{fmt(row.proratedOverheadCents)}</td>
                  <td className="py-1 text-right">{fmt(row.totalCents)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}

/**
 * Schedule E workpaper + shared-overhead proration editor for one close.
 * Reads via the authed endpoints; writes go through attended routes
 * (same-origin cookie fetch, no Authorization header).
 */
export function ScheduleEPanel({ closeId }: { closeId: string }) {
  const [scheduleE, setScheduleE] = useState<ScheduleEWorkpaper | null>(null)
  const [policy, setPolicy] = useState<OverheadProrationPolicyRecord | null>(null)
  const [prorationAvailable, setProrationAvailable] = useState(false)
  const [preview, setPreview] = useState<ProrationResult | null>(null)
  const [previewError, setPreviewError] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState(false)
  const [savedNote, setSavedNote] = useState<string | null>(null)

  const [method, setMethod] = useState<Method>('EQUAL')
  const [targets, setTargets] = useState<string[]>([])
  const [weights, setWeights] = useState<Record<string, string>>({})
  const [timeWeighted, setTimeWeighted] = useState(true)
  const [includeLand, setIncludeLand] = useState(false)

  const load = useCallback(async () => {
    setError(null)
    try {
      const eRes = await fetch(`/api/finance/tax-close/${encodeURIComponent(closeId)}/schedule-e`)
      const eJson = await eRes.json()
      if (!eRes.ok || !eJson.data) throw new Error(eJson.error ?? 'Could not load the Schedule E workpaper.')
      const data = eJson.data as ScheduleEResponse
      setScheduleE(data.scheduleE)

      const pRes = await fetch(`/api/finance/tax-close/${encodeURIComponent(closeId)}/proration`)
      if (pRes.ok) {
        const pJson = await pRes.json() as { data?: ProrationResponse }
        if (pJson.data) {
          setProrationAvailable(true)
          setPolicy(pJson.data.policy)
          setPreview(pJson.data.preview?.result ?? null)
          setPreviewError(pJson.data.preview?.error ?? null)
          const saved = pJson.data.policy
          if (saved) {
            setMethod(saved.method as Method)
            setTargets(targetProjectIdsOf(saved))
            setWeights(Object.fromEntries(Object.entries(saved.customWeights ?? {}).map(([k, v]) => [k, String(v)])))
            setTimeWeighted(saved.timeWeighted)
            setIncludeLand(saved.includeLand)
          } else if (!targets.length) {
            setTargets(data.scheduleE.properties.map(property => projectIdOf(property)).filter((id): id is string => id !== null))
          }
        }
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not load the Schedule E workpaper.')
    }
  }, [closeId]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { void load() }, [load])

  async function save() {
    setPending(true); setError(null); setSavedNote(null)
    try {
      const customWeights = method === 'CUSTOM_WEIGHTS'
        ? Object.fromEntries(targets.map(id => [id, Number(weights[id])]))
        : undefined
      const response = await fetch(`/api/finance/tax-close/${encodeURIComponent(closeId)}/proration`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          method, targetProjectIds: targets, customWeights, timeWeighted, includeLand,
          expectedRevision: policy?.revision ?? 0,
        }),
      })
      const json = await response.json()
      if (!response.ok || !json.data) throw new Error(json.error ?? 'Could not save the proration policy.')
      setSavedNote(`Policy saved (revision ${json.data.policy.revision}). The Schedule E above is now combined — reload to refresh if needed.`)
      await load()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not save the proration policy.')
    } finally { setPending(false) }
  }

  async function remove() {
    setPending(true); setError(null); setSavedNote(null)
    try {
      const response = await fetch(`/api/finance/tax-close/${encodeURIComponent(closeId)}/proration`, { method: 'DELETE' })
      const json = await response.json()
      if (!response.ok || !json.data) throw new Error(json.error ?? 'Could not remove the proration policy.')
      setPolicy(null)
      setSavedNote('Proration policy removed; shared overhead is shown unprorated again.')
      await load()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not remove the proration policy.')
    } finally { setPending(false) }
  }

  const propertyIds = scheduleE?.properties.map(property => projectIdOf(property)).filter((id): id is string => id !== null) ?? []

  return (
    <section className="mt-4 space-y-6 rounded-lg border p-4 text-sm" aria-label="Schedule E workpaper">
      <div>
        <h2 className="text-base font-semibold">Schedule E workpaper</h2>
        <p className="text-xs text-muted-foreground">
          {scheduleE?.disclaimer ?? 'Candidate Schedule E workpaper — before Form 8582 / PAL limitations; preparer verifies.'}
        </p>
      </div>
      {error && <p role="alert" className="text-destructive">{error}</p>}
      {!scheduleE && !error && <p>Loading Schedule E…</p>}
      {scheduleE && scheduleE.properties.length === 0 && !scheduleE.sharedOverhead && (
        <p>No allocated rent or expenses yet — Schedule E lines appear once candidate lines are assigned to properties.</p>
      )}
      {scheduleE?.properties.map(property => (
        <PropertyTable key={projectIdOf(property) ?? ''} property={property} title={`Property ${projectIdOf(property) ?? ''}`} />
      ))}
      {scheduleE?.sharedOverhead && (
        <PropertyTable property={scheduleE.sharedOverhead} title="Shared overhead — preparer allocates" />
      )}

      {prorationAvailable && (
        <div className="space-y-3 border-t pt-4">
          <div>
            <h3 className="font-semibold">Shared-overhead proration</h3>
            <p className="text-xs text-muted-foreground">
              Optionally distribute the shared-overhead pool across properties. Saving is app-only and never changes source transactions.
              {policy ? ` Current policy: revision ${policy.revision}, ${policy.method}.` : ' No policy saved.'}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-4">
            <label className="flex items-center gap-2">
              <span>Method</span>
              <select aria-label="Proration method" className="rounded border bg-transparent px-2 py-1" value={method}
                onChange={event => setMethod(event.target.value as Method)}>
                {METHODS.map(option => <option key={option} value={option}>{option.replaceAll('_', ' ')}</option>)}
              </select>
            </label>
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={timeWeighted} onChange={event => setTimeWeighted(event.target.checked)} />
              Time-weighted (days owned)
            </label>
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={includeLand} onChange={event => setIncludeLand(event.target.checked)} />
              Include LAND
            </label>
          </div>
          <div className="space-y-1">
            <p className="font-medium">Target properties</p>
            {propertyIds.length === 0 && <p className="text-xs text-muted-foreground">No properties with allocated lines in this close yet.</p>}
            {propertyIds.map(id => (
              <div key={id} className="flex items-center gap-3">
                <label className="flex items-center gap-2">
                  <input type="checkbox" checked={targets.includes(id)}
                    onChange={event => setTargets(t => event.target.checked ? [...t, id] : t.filter(x => x !== id))} />
                  {id}
                </label>
                {method === 'CUSTOM_WEIGHTS' && (
                  <input aria-label={`Weight for ${id}`} type="number" min={1} className="w-24 rounded border bg-transparent px-2 py-1"
                    placeholder="Weight" value={weights[id] ?? ''}
                    onChange={event => setWeights(w => ({ ...w, [id]: event.target.value }))} />
                )}
              </div>
            ))}
          </div>
          <div className="flex gap-2">
            <Button type="button" disabled={pending || targets.length === 0} onClick={() => void save()}>Save proration policy</Button>
            {policy && <Button type="button" variant="outline" disabled={pending} onClick={() => void remove()}>Remove policy</Button>}
          </div>
          {savedNote && <p className="text-xs">{savedNote}</p>}
          {previewError && <p role="alert" className="text-destructive">Preview: {previewError}</p>}
          {preview && (
            <div className="text-xs">
              <p className="font-medium">Current preview allocations</p>
              <ul className="mt-1 space-y-0.5">
                {preview.allocations.filter(a => a.amountCents !== 0).slice(0, 20).map((a, i) => (
                  <li key={`${projectIdOf(a) ?? ''}-${a.lineCode}-${a.description ?? ''}-${i}`}>
                    {projectIdOf(a) ?? ''} · {a.lineCode}{a.description ? ` · ${a.description}` : ''}: {fmt(a.amountCents)}
                  </li>
                ))}
              </ul>
              {preview.warnings.length > 0 && <p className="mt-1">Warnings: {preview.warnings.join(', ')}</p>}
            </div>
          )}
        </div>
      )}
    </section>
  )
}
