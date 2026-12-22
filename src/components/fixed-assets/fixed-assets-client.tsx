'use client'

import { useCallback, useState } from 'react'
import type { FixedAssetRecord } from '@/lib/fixed-assets/service'
import type { RecommendedDepreciationSchedule } from '@/lib/fixed-assets/depreciation'
import { AssetForm, type AssetFormValues } from './asset-form'
import { ConvertPanel, PromotePanel } from './promote-convert-panels'
import { projectIdOf } from '@/lib/project-display'
import { apiRequest, dollarsToCents, fmtCents } from './api'

type AssetListRow = FixedAssetRecord & { depreciationEntryCount: number }
type AssetDetail = FixedAssetRecord & {
  sources: { id: string; lineKey: string; transactionId: string; splitId: string | null; amountCents: number }[]
  depreciationEntries: { id: string; month: string; amountCents: number; basis: string; postedAt: string }[]
}
type SchedulePreview = {
  asset: FixedAssetRecord
  schedule: RecommendedDepreciationSchedule
  midQuarter: { required: boolean; code: string | null; totalNonRealBasisCents: number; q4BasisCents: number }
}

const inputClass = 'rounded border border-black/15 px-2 py-1.5 text-sm'
const buttonClass = 'rounded border border-black/15 px-2.5 py-1 text-xs'

export function FixedAssetsClient({ initialAssets, projects, capitalCategories }: {
  initialAssets: AssetListRow[]
  projects: { id: string; name: string }[]
  capitalCategories: { id: string; name: string }[]
}) {
  const [assets, setAssets] = useState(initialAssets)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [detail, setDetail] = useState<AssetDetail | null>(null)
  const [schedule, setSchedule] = useState<SchedulePreview | null>(null)
  const [showCreate, setShowCreate] = useState(false)
  const [editing, setEditing] = useState(false)
  const [showPromote, setShowPromote] = useState(false)
  const [showConvert, setShowConvert] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [postYear, setPostYear] = useState(String(new Date().getUTCFullYear()))
  const [postBasis, setPostBasis] = useState<'RECOMMENDED' | 'PREPARER'>('RECOMMENDED')
  const [postAmount, setPostAmount] = useState('')
  const [disposeDate, setDisposeDate] = useState('')
  const [disposeProceeds, setDisposeProceeds] = useState('')
  const [disposeFinal, setDisposeFinal] = useState('')

  const projectName = useCallback((id: string | null) =>
    id ? projects.find(project => project.id === id)?.name ?? id : 'Unassigned', [projects])

  const refreshList = useCallback(async () => {
    setAssets(await apiRequest<AssetListRow[]>('/api/finance/fixed-assets'))
  }, [])

  const selectAsset = useCallback(async (id: string) => {
    setSelectedId(id)
    setEditing(false)
    setError(null)
    try {
      const [nextDetail, nextSchedule] = await Promise.all([
        apiRequest<AssetDetail>(`/api/finance/fixed-assets/${id}`),
        apiRequest<SchedulePreview>(`/api/finance/fixed-assets/${id}/schedule`).catch(() => null),
      ])
      setDetail(nextDetail)
      setSchedule(nextSchedule)
      setPostYear(String(Number(nextDetail.placedInServiceDate.slice(0, 4)) + 0))
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'Could not load the asset.')
    }
  }, [])

  const run = async (action: () => Promise<void>) => {
    setBusy(true)
    setError(null)
    try {
      await action()
    } catch (actionError) {
      setError(actionError instanceof Error ? actionError.message : 'Request failed.')
    } finally {
      setBusy(false)
    }
  }

  const submitCreate = (values: AssetFormValues) => run(async () => {
    const created = await apiRequest<AssetListRow>('/api/finance/fixed-assets', { method: 'POST', body: JSON.stringify(values) })
    setShowCreate(false)
    await refreshList()
    await selectAsset(created.id)
  })

  const submitEdit = (values: AssetFormValues) => run(async () => {
    if (!detail) return
    await apiRequest(`/api/finance/fixed-assets/${detail.id}`, { method: 'PATCH', body: JSON.stringify(values) })
    setEditing(false)
    await refreshList()
    await selectAsset(detail.id)
  })

  const postDepreciation = () => run(async () => {
    if (!detail) return
    await apiRequest(`/api/finance/fixed-assets/${detail.id}/depreciation`, {
      method: 'POST',
      body: JSON.stringify({
        year: Number(postYear),
        basis: postBasis,
        ...(postBasis === 'PREPARER' ? { annualAmountCents: dollarsToCents(postAmount) } : {}),
      }),
    })
    await refreshList()
    await selectAsset(detail.id)
  })

  const dispose = () => run(async () => {
    if (!detail) return
    await apiRequest(`/api/finance/fixed-assets/${detail.id}/dispose`, {
      method: 'POST',
      body: JSON.stringify({
        disposedDate: disposeDate,
        saleProceedsCents: dollarsToCents(disposeProceeds),
        ...(disposeFinal ? { finalDepreciationCents: dollarsToCents(disposeFinal) } : {}),
      }),
    })
    await refreshList()
    await selectAsset(detail.id)
  })

  const remove = () => run(async () => {
    if (!detail || !window.confirm(`Delete "${detail.name}" and its depreciation entries?`)) return
    await apiRequest(`/api/finance/fixed-assets/${detail.id}`, { method: 'DELETE' })
    setDetail(null)
    setSchedule(null)
    setSelectedId(null)
    await refreshList()
  })

  const postedTotal = detail?.depreciationEntries.reduce((sum, entry) => sum + entry.amountCents, 0) ?? 0
  const nbv = detail ? detail.costBasisCents - detail.section179Cents - detail.priorAccumulatedDepreciationCents - postedTotal : 0

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold">Fixed assets</h1>
          <p className="max-w-2xl text-sm text-muted-foreground">
            Depreciation register per property. Recommended schedule — preparer&apos;s Form 4562 governs.
            Posting, promotion, disposal and conversion are app-only.
          </p>
        </div>
        <div className="flex gap-2">
          <button type="button" className={buttonClass} onClick={() => { setShowCreate(v => !v); setShowPromote(false); setShowConvert(false) }}>New asset</button>
          <button type="button" className={buttonClass} onClick={() => { setShowPromote(v => !v); setShowCreate(false); setShowConvert(false) }}>Promote lines</button>
          <button type="button" className={buttonClass} onClick={() => { setShowConvert(v => !v); setShowCreate(false); setShowPromote(false) }}>Convert legacy</button>
        </div>
      </div>

      {error && <p className="rounded-md border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800">{error}</p>}
      {showCreate && <AssetForm projects={projects} busy={busy} submitLabel="Create asset" onSubmit={submitCreate} onCancel={() => setShowCreate(false)} />}
      {showPromote && (
        <PromotePanel
          projects={projects} capitalCategories={capitalCategories} busy={busy} setBusy={setBusy}
          onError={setError}
          onDone={id => { setShowPromote(false); void refreshList().then(() => selectAsset(id)) }}
        />
      )}
      {showConvert && (
        <ConvertPanel
          projects={projects} busy={busy} setBusy={setBusy} onError={setError}
          onDone={() => { setShowConvert(false); void refreshList() }}
        />
      )}

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <div className="overflow-x-auto rounded-md border border-black/10">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-black/10 text-left text-xs text-muted-foreground">
                <th className="px-3 py-2">Asset</th><th className="px-3 py-2">Assigned to</th><th className="px-3 py-2">Class</th>
                <th className="px-3 py-2">Placed</th><th className="px-3 py-2 text-right">Cost</th><th className="px-3 py-2 text-right">Entries</th>
              </tr>
            </thead>
            <tbody>
              {assets.map(asset => (
                <tr key={asset.id} className={`cursor-pointer border-b border-black/5 ${asset.id === selectedId ? 'bg-stone-100' : ''}`} onClick={() => void selectAsset(asset.id)}>
                  <td className="px-3 py-2">{asset.name}{asset.disposedDate ? ' (disposed)' : ''}</td>
                  <td className="px-3 py-2">{projectName(projectIdOf(asset))}</td>
                  <td className="px-3 py-2">{asset.assetClass}</td>
                  <td className="px-3 py-2">{asset.placedInServiceDate}</td>
                  <td className="px-3 py-2 text-right">{fmtCents(asset.costBasisCents)}</td>
                  <td className="px-3 py-2 text-right">{asset.depreciationEntryCount}</td>
                </tr>
              ))}
              {assets.length === 0 && <tr><td colSpan={6} className="px-3 py-4 text-muted-foreground">No fixed assets yet.</td></tr>}
            </tbody>
          </table>
        </div>

        <div className="space-y-4">
          {!detail && <p className="text-sm text-muted-foreground">Select an asset to see its sources, posted entries and recommended schedule.</p>}
          {detail && editing && (
            <AssetForm initial={detail} projects={projects} busy={busy} submitLabel="Save changes" onSubmit={submitEdit} onCancel={() => setEditing(false)} />
          )}
          {detail && !editing && (
            <>
              <div className="rounded-md border border-black/10 p-4">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <h2 className="font-semibold">{detail.name}</h2>
                    <p className="text-xs text-muted-foreground">
                      {detail.assetClass} · {detail.method}/{detail.convention} · {detail.recoveryMonths == null ? 'no recovery' : `${detail.recoveryMonths} mo`} · {projectName(projectIdOf(detail))}
                    </p>
                  </div>
                  <div className="flex gap-2">
                    <button type="button" className={buttonClass} onClick={() => setEditing(true)}>Edit</button>
                    <button type="button" className={buttonClass} onClick={() => void remove()}>Delete</button>
                  </div>
                </div>
                <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-1 text-sm sm:grid-cols-3">
                  <div>Cost basis<strong className="block">{fmtCents(detail.costBasisCents)}</strong></div>
                  <div>§179<strong className="block">{fmtCents(detail.section179Cents)}</strong></div>
                  <div>Bonus<strong className="block">{detail.bonusPct}%</strong></div>
                  <div>Prior accumulated<strong className="block">{fmtCents(detail.priorAccumulatedDepreciationCents)}</strong></div>
                  <div>Posted<strong className="block">{fmtCents(postedTotal)}</strong></div>
                  <div>Net book value<strong className="block">{fmtCents(nbv)}</strong></div>
                  <div>Placed<strong className="block">{detail.placedInServiceDate}</strong></div>
                  <div>Disposed<strong className="block">{detail.disposedDate ?? '—'}</strong></div>
                  <div>Sale proceeds<strong className="block">{fmtCents(detail.saleProceedsCents)}</strong></div>
                </dl>
                {detail.evidence && <p className="mt-2 text-xs text-muted-foreground">Evidence: {detail.evidence}</p>}
                {detail.sources.length > 0 && (
                  <p className="mt-2 text-xs text-muted-foreground">
                    Funded by: {detail.sources.map(source => `${source.lineKey} (${fmtCents(source.amountCents)})`).join(', ')}
                  </p>
                )}
              </div>

              {schedule && (
                <div className="rounded-md border border-black/10 p-4">
                  <h3 className="text-sm font-semibold">Recommended schedule</h3>
                  <p className="text-xs text-muted-foreground">{schedule.schedule.disclaimer}</p>
                  {schedule.midQuarter.required && (
                    <p className="mt-2 rounded border border-amber-300 bg-amber-50 px-2 py-1 text-xs text-amber-900">
                      MID_QUARTER_REQUIRED — Q4 basis {fmtCents(schedule.midQuarter.q4BasisCents)} of {fmtCents(schedule.midQuarter.totalNonRealBasisCents)} non-real basis placed in the placed year.
                    </p>
                  )}
                  <table className="mt-2 w-full text-sm">
                    <tbody>
                      {schedule.schedule.rows.slice(0, 12).map(row => (
                        <tr key={row.year} className="border-b border-black/5">
                          <td className="py-1">{row.year}</td><td className="py-1 text-right">{fmtCents(row.amountCents)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {schedule.schedule.rows.length > 12 && <p className="mt-1 text-xs text-muted-foreground">…and {schedule.schedule.rows.length - 12} more years (total {fmtCents(schedule.schedule.totalScheduledCents)}).</p>}
                </div>
              )}

              {!!detail.depreciationEntries.length && (
                <div className="rounded-md border border-black/10 p-4">
                  <h3 className="text-sm font-semibold">Posted entries</h3>
                  <table className="mt-2 w-full text-sm">
                    <tbody>
                      {detail.depreciationEntries.map(entry => (
                        <tr key={entry.id} className="border-b border-black/5">
                          <td className="py-1">{entry.month}</td><td className="py-1">{entry.basis}</td>
                          <td className="py-1 text-right">{fmtCents(entry.amountCents)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {!detail.disposedDate && (
                <>
                  <div className="flex flex-wrap items-end gap-2 rounded-md border border-black/10 p-4">
                    <div>
                      <label className="block text-xs text-muted-foreground" htmlFor="post-year">Post year</label>
                      <input id="post-year" type="number" className={inputClass} value={postYear} onChange={event => setPostYear(event.target.value)} />
                    </div>
                    <select aria-label="Basis" className={inputClass} value={postBasis} onChange={event => setPostBasis(event.target.value as 'RECOMMENDED' | 'PREPARER')}>
                      <option value="RECOMMENDED">Recommended</option>
                      <option value="PREPARER">Preparer amount</option>
                    </select>
                    {postBasis === 'PREPARER' && (
                      <input aria-label="Annual amount dollars" className={inputClass} value={postAmount} onChange={event => setPostAmount(event.target.value)} placeholder="Annual $" inputMode="decimal" />
                    )}
                    <button type="button" className="rounded bg-black px-3 py-1.5 text-sm text-white disabled:opacity-50" disabled={busy} onClick={() => void postDepreciation()}>Post depreciation</button>
                  </div>
                  <div className="flex flex-wrap items-end gap-2 rounded-md border border-black/10 p-4">
                    <div>
                      <label className="block text-xs text-muted-foreground" htmlFor="dispose-date">Disposed date</label>
                      <input id="dispose-date" type="date" className={inputClass} value={disposeDate} onChange={event => setDisposeDate(event.target.value)} />
                    </div>
                    <input aria-label="Sale proceeds dollars" className={inputClass} value={disposeProceeds} onChange={event => setDisposeProceeds(event.target.value)} placeholder="Proceeds $" inputMode="decimal" />
                    <input aria-label="Final depreciation dollars" className={inputClass} value={disposeFinal} onChange={event => setDisposeFinal(event.target.value)} placeholder="Final-year depr. $ (optional)" inputMode="decimal" />
                    <button type="button" className={buttonClass} disabled={busy || !disposeDate} onClick={() => void dispose()}>Record disposal</button>
                  </div>
                </>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  )
}
