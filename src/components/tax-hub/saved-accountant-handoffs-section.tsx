'use client'

import { useEffect, useState, type ReactNode } from 'react'
import { SaveAccountantHandoffForm } from './save-accountant-handoff-form'

/**
 * Metadata for one saved accountant handoff, as returned newest-first in
 * `{ data: [...] }` by `GET /api/finance/accountant-export/saved` (H2b SDD
 * §4). Saved versions are immutable and download-only (erasure-only): this
 * list intentionally offers no delete, edit, or diff affordance.
 */
export type SavedAccountantHandoff = {
  id: string
  revision: number
  /** Server-derived `<dateFrom> → <dateTo> · v<n>`; preferred when present. */
  autoLabel?: string | null
  /** Server-derived `v<n>`. */
  versionLabel?: string | null
  /** Optional owner free text; `null` when the owner saved without one. */
  label?: string | null
  scope?: {
    dateFrom?: string
    dateTo?: string
    businessOnly?: boolean
  } | null
  /** Flat scope fields, accepted as a fallback if the API flattens `scope`. */
  dateFrom?: string
  dateTo?: string
  businessOnly?: boolean
  rowCount: number
  builderVersion: string
  createdAt: string
}

/** Explicit non-statement warning (H2b-3, SDD §5); always shown on this card. */
export const SAVED_HANDOFF_NON_STATEMENT_WARNING =
  'Unclassified workbook totals — not classified financial-statement figures, bank reconciliation, or statement tie-out (v2).'

const LOAD_ERROR = 'Could not load saved accountant handoffs.'

export function savedHandoffAutoLabel(item: SavedAccountantHandoff): string {
  if (item.autoLabel) return item.autoLabel
  const dateFrom = item.scope?.dateFrom ?? item.dateFrom
  const dateTo = item.scope?.dateTo ?? item.dateTo
  if (dateFrom && dateTo) return `${dateFrom} → ${dateTo} · v${item.revision}`
  return item.versionLabel ?? `v${item.revision}`
}

function savedHandoffBusinessOnly(item: SavedAccountantHandoff): boolean {
  return item.businessOnly ?? item.scope?.businessOnly ?? false
}

export function SavedAccountantHandoffsView({
  items,
  loading,
  error,
  children,
}: {
  items: SavedAccountantHandoff[] | null
  loading: boolean
  error: string | null
  children?: ReactNode
}) {
  return (
    <div className="rounded-lg border bg-card p-4">
      <h3 className="mb-2 text-sm font-semibold">Saved accountant handoffs</h3>
      <p className="mb-3 text-sm text-muted-foreground">{SAVED_HANDOFF_NON_STATEMENT_WARNING}</p>
      {children}
      {error ? (
        <p role="alert" className="text-sm text-red-600">{error}</p>
      ) : loading && items === null ? (
        <p className="text-sm text-muted-foreground">Loading saved accountant handoffs…</p>
      ) : !items || items.length === 0 ? (
        <p className="text-sm text-muted-foreground">No saved accountant handoffs yet.</p>
      ) : (
        <ul className="space-y-2 text-sm">
          {items.map((item) => (
            <li key={item.id} className="flex flex-wrap items-center gap-x-3 gap-y-0.5">
              <span className="font-medium">{savedHandoffAutoLabel(item)}</span>
              {item.label && <span>{item.label}</span>}
              <span className="text-muted-foreground">{item.rowCount} rows</span>
              {savedHandoffBusinessOnly(item) && (
                <span className="inline-block rounded-full bg-stone-100 px-2 py-0.5 text-[11px] font-medium text-stone-700">
                  Business only
                </span>
              )}
              <span className="text-muted-foreground">Builder {item.builderVersion}</span>
              <span className="text-muted-foreground">{item.createdAt.slice(0, 10)}</span>
              <a
                className="underline"
                href={`/api/finance/accountant-export/saved/${encodeURIComponent(item.id)}`}
              >
                Download .xlsx
              </a>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

export function SavedAccountantHandoffsSection({
  taxYear,
  accounts,
}: {
  taxYear?: number
  accounts?: Array<{ id: string; name: string }>
} = {}) {
  const [items, setItems] = useState<SavedAccountantHandoff[] | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [refreshKey, setRefreshKey] = useState(0)

  function handleSaved(saved: SavedAccountantHandoff) {
    // Prepend immediately, then refetch the authoritative newest-first list.
    setItems((current) =>
      current ? [saved, ...current.filter((item) => item.id !== saved.id)] : [saved],
    )
    setError(null)
    setRefreshKey((key) => key + 1)
  }

  useEffect(() => {
    const controller = new AbortController()

    async function load() {
      try {
        const res = await fetch('/api/finance/accountant-export/saved', { signal: controller.signal })
        const json = await res.json().catch(() => null)
        if (controller.signal.aborted) return
        if (!res.ok || !Array.isArray(json?.data)) {
          // Explicit error state — never fall back to the empty state or stale data.
          setError(typeof json?.error === 'string' && json.error ? json.error : LOAD_ERROR)
          return
        }
        setError(null)
        setItems(json.data as SavedAccountantHandoff[])
      } catch {
        if (!controller.signal.aborted) setError(LOAD_ERROR)
      } finally {
        if (!controller.signal.aborted) setLoading(false)
      }
    }

    void load()
    return () => controller.abort()
  }, [refreshKey])

  return (
    <SavedAccountantHandoffsView items={items} loading={loading} error={error}>
      {taxYear !== undefined && accounts !== undefined && (
        <SaveAccountantHandoffForm taxYear={taxYear} accounts={accounts} onSaved={handleSaved} />
      )}
    </SavedAccountantHandoffsView>
  )
}
