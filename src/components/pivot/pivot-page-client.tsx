'use client'

import { useState, useEffect, useMemo, useCallback, useRef } from 'react'
import type { PivotRow, PivotConfig, AggregationType, ViewMode, SortRule } from '@/lib/pivot/types'
import { FIELD_DEFINITIONS } from '@/lib/pivot/field-definitions'
import { computePivot } from '@/lib/pivot/engine'
import { PivotToolbar } from './pivot-toolbar'
import { PivotFieldBar } from './pivot-field-bar'
import { PivotTable } from './pivot-table'
import { useCurrencyStore } from '@/stores/currency-store'
import { CURRENCY_SYMBOLS } from '@/lib/currency'
import Link from 'next/link'

const DEFAULT_CONFIG: PivotConfig = {
  rows: ['categoryGroup'],
  cols: ['quarter'],
  reportFilters: [],
  filterValues: {},
  aggregation: 'sum',
  viewMode: 'outline',
  showSubtotals: true,
  showGrandTotals: true,
}

export function PivotPageClient() {
  const { currency, hydrated, hydrate } = useCurrencyStore()
  const [data, setData] = useState<PivotRow[]>([])
  const [loading, setLoading] = useState(true)
  const [config, setConfig] = useState<PivotConfig>(DEFAULT_CONFIG)
  const [prefsHydrated, setPrefsHydrated] = useState(false)
  const configRef = useRef<PivotConfig>(DEFAULT_CONFIG)
  const userDirtyRef = useRef(false)
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pendingConfigRef = useRef<PivotConfig | null>(null)
  const postInFlightRef = useRef(false)

  const updateConfig = useCallback((updater: (current: PivotConfig) => PivotConfig) => {
    const next = updater(configRef.current)
    configRef.current = next
    userDirtyRef.current = true
    setConfig(next)
  }, [])

  // Send at most one preferences POST at a time, collapsing queued edits to the latest config.
  const drainPreferenceQueue = useCallback(async () => {
    if (postInFlightRef.current) return
    postInFlightRef.current = true
    try {
      while (pendingConfigRef.current) {
        const snapshot = pendingConfigRef.current
        pendingConfigRef.current = null
        try {
          await fetch('/api/preferences', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ pivotConfig: snapshot }),
          })
        } catch {}
      }
    } finally {
      postInFlightRef.current = false
    }
  }, [])

  // Hydrate the currency store on mount (idempotent)
  useEffect(() => {
    hydrate()
  }, [hydrate])

  // Fetch data — retries once after 3s to handle Fly.io cold-start race
  // where the proxy marks the machine reachable before Next.js is fully ready.
  // Waits for the currency store to hydrate so the first fetch includes the
  // correct currency param (avoids a double fetch / flash of unconverted data).
  useEffect(() => {
    if (!hydrated) return
    let cancelled = false

    async function load(attempt = 0) {
      const controller = new AbortController()
      const timeoutId = setTimeout(() => controller.abort(), 15000)
      let retrying = false
      try {
        const r = await fetch(`/api/pivot?currency=${currency}`, { signal: controller.signal })
        const res = await r.json()
        if (!cancelled && res.data) setData(res.data)
      } catch (err: unknown) {
        if (cancelled) return
        if (attempt === 0) {
          retrying = true
          setTimeout(() => { if (!cancelled) load(1) }, 3000)
        } else {
          const isAbort = err instanceof Error && err.name === 'AbortError'
          if (!isAbort) console.error(err)
        }
      } finally {
        clearTimeout(timeoutId)
        if (!cancelled && !retrying) setLoading(false)
      }
    }

    load()
    return () => { cancelled = true }
  }, [hydrated, currency])

  // Restore preferences on mount without overwriting edits made while loading.
  useEffect(() => {
    const controller = new AbortController()

    async function restorePreferences() {
      try {
        const r = await fetch('/api/preferences', { signal: controller.signal })
        const res = await r.json()
        if (controller.signal.aborted) return
        if (!userDirtyRef.current && res.data?.pivotConfig) {
          const restored: PivotConfig = { ...DEFAULT_CONFIG, ...res.data.pivotConfig }
          configRef.current = restored
          setConfig(restored)
        }
      } catch {
        // Hydration still completes on errors so subsequent edits can be saved.
      } finally {
        if (!controller.signal.aborted) setPrefsHydrated(true)
      }
    }

    void restorePreferences()
    return () => controller.abort()
  }, [])

  // Debounced config persistence — only for user edits made after hydration.
  useEffect(() => {
    if (!prefsHydrated || !userDirtyRef.current) return
    if (debounceRef.current) clearTimeout(debounceRef.current)
    debounceRef.current = setTimeout(() => {
      pendingConfigRef.current = config
      void drainPreferenceQueue()
    }, 500)
    return () => { if (debounceRef.current) clearTimeout(debounceRef.current) }
  }, [config, prefsHydrated, drainPreferenceQueue])

  // Unique values per field
  const uniqueValues = useMemo(() => {
    const map: Record<string, Set<string>> = {}
    for (const row of data) {
      for (const fd of FIELD_DEFINITIONS) {
        if (!map[fd.key]) map[fd.key] = new Set()
        const val = (row as unknown as Record<string, unknown>)[fd.key]
        if (Array.isArray(val)) val.forEach(v => map[fd.key].add(String(v)))
        else map[fd.key].add(String(val ?? ''))
      }
    }
    const result: Record<string, string[]> = {}
    for (const [key, set] of Object.entries(map)) {
      result[key] = Array.from(set).sort()
    }
    return result
  }, [data])

  // Compute pivot
  const pivotResult = useMemo(
    () => computePivot(data, config, FIELD_DEFINITIONS),
    [data, config]
  )

  // Config helpers
  const setAggregation = useCallback((agg: AggregationType) => updateConfig(c => ({ ...c, aggregation: agg })), [updateConfig])
  const setViewMode = useCallback((vm: ViewMode) => updateConfig(c => ({ ...c, viewMode: vm })), [updateConfig])
  const setShowSubtotals = useCallback((v: boolean) => updateConfig(c => ({ ...c, showSubtotals: v })), [updateConfig])
  const setShowGrandTotals = useCallback((v: boolean) => updateConfig(c => ({ ...c, showGrandTotals: v })), [updateConfig])
  const setTruncateNumbers = useCallback((v: boolean) => updateConfig(c => ({ ...c, truncateNumbers: v })), [updateConfig])
  const setSortRules = useCallback((rules: SortRule[]) => updateConfig(c => ({ ...c, sortRules: rules })), [updateConfig])

  const setFieldFilter = useCallback((key: string, values: string[]) =>
    updateConfig(c => ({ ...c, filterValues: { ...c.filterValues, [key]: values } })), [updateConfig])

  const clearFieldFilter = useCallback((key: string) =>
    updateConfig(c => {
      const fv = { ...c.filterValues }
      delete fv[key]
      return { ...c, filterValues: fv }
    }), [updateConfig])

  const moveField = useCallback((key: string, from: string, to: string) => {
    updateConfig(c => {
      const n = { ...c }
      if (from === 'rows') n.rows = c.rows.filter(k => k !== key)
      else if (from === 'cols') n.cols = c.cols.filter(k => k !== key)
      else if (from === 'reportFilters') n.reportFilters = c.reportFilters.filter(k => k !== key)
      else if (from === 'available') {} // no-op removal

      if (to === 'rows') n.rows = [...n.rows, key]
      else if (to === 'cols') n.cols = [...n.cols, key]
      else if (to === 'reportFilters') n.reportFilters = [...n.reportFilters, key]
      return n
    })
  }, [updateConfig])

  const removeField = useCallback((key: string, from: string) => {
    updateConfig(c => {
      const fv = { ...c.filterValues }
      delete fv[key]
      const n = { ...c, filterValues: fv }
      if (from === 'rows') n.rows = c.rows.filter(k => k !== key)
      else if (from === 'cols') n.cols = c.cols.filter(k => k !== key)
      else if (from === 'reportFilters') n.reportFilters = c.reportFilters.filter(k => k !== key)
      return n
    })
  }, [updateConfig])

  const applyPreset = useCallback((preset: Partial<PivotConfig>) => {
    updateConfig(c => ({
      ...c,
      ...preset,
      reportFilters: preset.reportFilters ?? [],
      filterValues: preset.filterValues ?? {},
    }))
  }, [updateConfig])

  const handleDrop = useCallback((key: string, from: string, to: string) => {
    if (from === 'available') {
      moveField(key, 'available', to)
    } else {
      moveField(key, from, to)
    }
  }, [moveField])

  const exportCsv = useCallback(() => {
    const { flatRows, colKeys, colTotals, grandTotal } = pivotResult
    const { rows, aggregation, showGrandTotals } = config
    const displayColKeys = colKeys.filter(k => k !== '__total__')

    const rowLabels = rows.map(k => FIELD_DEFINITIONS.find(f => f.key === k)?.label ?? k)
    const headers = [...rowLabels, ...displayColKeys, ...(showGrandTotals ? ['Row Total'] : [])]

    const escape = (v: string | number) => {
      const s = String(v)
      return s.includes(',') || s.includes('"') || s.includes('\n') ? `"${s.replace(/"/g, '""')}"` : s
    }

    const lines: string[] = [headers.map(escape).join(',')]

    for (const fr of flatRows) {
      const cells = displayColKeys.map(ck => {
        const v = fr.cells[ck]
        return v !== undefined ? String(v.toFixed(aggregation === 'count' ? 0 : 2)) : ''
      })
      const rowTotal = showGrandTotals ? [String(fr.rowTotal.toFixed(aggregation === 'count' ? 0 : 2))] : []
      lines.push([...fr.rowValues, ...cells, ...rowTotal].map(escape).join(','))
    }

    if (showGrandTotals && displayColKeys.length > 0) {
      const totals = displayColKeys.map(ck => String((colTotals[ck] ?? 0).toFixed(aggregation === 'count' ? 0 : 2)))
      lines.push([...Array(rows.length - 1).fill(''), 'Grand Total', ...totals, String(grandTotal.toFixed(aggregation === 'count' ? 0 : 2))].map(escape).join(','))
    }

    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `pivot-${currency}-${new Date().toISOString().slice(0, 10)}.csv`
    a.click()
    URL.revokeObjectURL(url)
  }, [pivotResult, config, currency])

  if (loading) {
    return (
      <div className="flex items-center justify-center py-20">
        <div className="w-6 h-6 border-2 border-indigo-600 border-t-transparent rounded-full animate-spin" />
        <span className="ml-3 text-sm text-muted-foreground">Loading transactions…</span>
      </div>
    )
  }

  if (data.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center py-20 text-center">
        <p className="text-lg font-medium text-foreground mb-2">No transactions found</p>
        <p className="text-sm text-muted-foreground mb-4">Import some data first to use the pivot table.</p>
        <Link href="/upload" className="px-4 py-2 bg-indigo-600 text-white text-sm rounded-md hover:bg-indigo-700 transition-colors">
          Import CSV
        </Link>
      </div>
    )
  }

  return (
    <div className="flex flex-col rounded-lg border overflow-hidden bg-background">
      <PivotToolbar
        viewMode={config.viewMode}
        showSubtotals={config.showSubtotals}
        showGrandTotals={config.showGrandTotals}
        truncateNumbers={config.truncateNumbers ?? false}
        rowCount={config.rows.length}
        filteredCount={pivotResult.filteredCount}
        totalCount={pivotResult.totalCount}
        onViewMode={setViewMode}
        onShowSubtotals={setShowSubtotals}
        onShowGrandTotals={setShowGrandTotals}
        onTruncateNumbers={setTruncateNumbers}
        onApplyPreset={applyPreset}
        onExport={exportCsv}
      />
      <PivotFieldBar
        rows={config.rows}
        cols={config.cols}
        reportFilters={config.reportFilters}
        filterValues={config.filterValues}
        onDrop={handleDrop}
        onRemove={removeField}
        onSetFilter={setFieldFilter}
        onClearFilter={clearFieldFilter}
        uniqueValues={uniqueValues}
        sortRules={config.sortRules ?? []}
        onSortRulesChange={setSortRules}
        aggregation={config.aggregation}
        onAggregation={setAggregation}
      />
      <PivotTable
        result={pivotResult}
        config={config}
        symbol={CURRENCY_SYMBOLS[currency]}
      />
    </div>
  )
}
