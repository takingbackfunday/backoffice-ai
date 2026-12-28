'use client'

import { useState, useEffect, useCallback, useRef, type Dispatch, type SetStateAction } from 'react'
import type { TransactionWithRelations } from '@/types'
import {
  resolveDatePreset,
  resolveTransactionViewDates,
  type DatePreset,
  type TransactionView,
} from '@/lib/transactions/saved-views'
import { normalizeTransactionRows, resolveFilterProjectId } from '../transaction-project'

export type { DatePreset }

type SortField = 'date' | 'amount' | 'description' | 'category'
type SortDir = 'asc' | 'desc'

export interface ColumnFilters {
  description?: string
  accountName?: string
  accountId?: string
  amountMin?: string
  amountMax?: string
  payeeName?: string
  notes?: string
  categoryId?: string
  categoryGroupId?: string
  projectId?: string
  /** Legacy link/NL spelling; resolved onto `projectId` at ingest (canonical null wins). */
  workspaceId?: string | null
}

/** Canonical `projectId` wins when present (explicit null = no filter); legacy only fills an absent canonical key. */
function normalizeInitialFilters(filters?: ColumnFilters): ColumnFilters {
  if (!filters) return {}
  const projectId = resolveFilterProjectId(filters)
  const rest = { ...filters }
  delete rest.workspaceId
  // An accountId (deep link / column filter) is canonical: drop any legacy
  // accountName so the API cannot intersect the two into an empty subset.
  if (rest.accountId) delete rest.accountName
  return { ...rest, ...(projectId ? { projectId } : {}) }
}

/** One currency bucket of the full-filtered-set totals (SDD §5 D2, R1a line-basis). */
export interface TotalsByCurrencyEntry {
  currency: string
  /** Signed net activity, fixed-2 decimal string (e.g. `"150.00"`, `"-12.50"`). */
  netActivity: string
  /** Distinct bank entries behind the total. */
  entryCount: number
  /** Matching ledger lines; present only on line-basis totals (R1a). */
  lineCount?: number
}

/** Drop malformed totals entries instead of rendering a guessed figure; `undefined` = unavailable. */
function normalizeTotalsByCurrency(value: unknown): TotalsByCurrencyEntry[] | undefined {
  if (!Array.isArray(value)) return undefined
  const entries: TotalsByCurrencyEntry[] = []
  for (const entry of value) {
    if (!entry || typeof entry !== 'object') continue
    const { currency, netActivity, entryCount, lineCount } = entry as Record<string, unknown>
    if (typeof currency !== 'string' || !/^[A-Za-z]{3}$/.test(currency)) continue
    if (typeof netActivity !== 'string' || !/^-?\d+(?:\.\d{1,2})?$/.test(netActivity.trim())) continue
    if (typeof entryCount !== 'number' || !Number.isInteger(entryCount) || entryCount < 0) continue
    // Line-basis totals carry a matching-line count; a malformed one is
    // dropped (the entry falls back to entry-basis labelling) rather than
    // discarding an otherwise valid total.
    const validLineCount = typeof lineCount === 'number' && Number.isInteger(lineCount) && lineCount >= 0
      ? lineCount
      : undefined
    entries.push({
      currency: currency.toUpperCase(),
      netActivity: netActivity.trim(),
      entryCount,
      ...(validLineCount !== undefined ? { lineCount: validLineCount } : {}),
    })
  }
  return entries
}

/** Totals cover the whole filtered set, so page/sort are deliberately excluded from the key. */
function totalsKeyFor(filters: ColumnFilters, search: string, dateFrom: string, dateTo: string): string {
  return JSON.stringify([
    search, dateFrom, dateTo,
    filters.description ?? '', filters.accountId ?? '', filters.accountName ?? '',
    filters.payeeName ?? '', filters.notes ?? '', filters.categoryId ?? '',
    filters.categoryGroupId ?? '', filters.projectId ?? '', filters.amountMin ?? '', filters.amountMax ?? '',
  ])
}

const todayISO = new Date().toISOString().slice(0, 10)

export function useTransactionData(initialProps: {
  initialRows?: TransactionWithRelations[]
  initialTotal?: number
  initialPage?: number
  initialSearch?: string
  /** Prefilter deep-link support (e.g. from a statement blocker). */
  initialFilters?: ColumnFilters
  initialDateFrom?: string
  initialDateTo?: string
  /** Full-filtered-set totals seeded by the server page (line-basis under a line-level filter). */
  initialTotalsByCurrency?: TotalsByCurrencyEntry[]
  /** Validated return destination from the server page; preserved across URL syncs. */
  returnTo?: string | null
}) {
  const { initialRows, initialTotal, initialSearch, initialFilters, initialDateFrom, initialDateTo, initialTotalsByCurrency, returnTo } = initialProps

  const [localRows, setLocalRowsState] = useState<TransactionWithRelations[]>(() =>
    initialRows ? normalizeTransactionRows(initialRows) : [],
  )
  const [total, setTotal] = useState(initialTotal ?? 0)
  const [page, setPage] = useState(initialProps.initialPage ?? 1)
  const [loading, setLoading] = useState(!initialRows)
  const [error, setError] = useState<string | null>(null)
  const [refreshKey, setRefreshKey] = useState(0)

  // Totals are only displayed while they still describe the applied filter
  // set (`totalsKey`); any external row mutation, refetch, or failed refresh
  // invalidates the key so stale figures are never shown.
  const normalizedInitialTotals = normalizeTotalsByCurrency(initialTotalsByCurrency)
  const [totalsByCurrencyState, setTotalsByCurrencyState] = useState<TotalsByCurrencyEntry[] | undefined>(normalizedInitialTotals)
  const [totalsKey, setTotalsKey] = useState<string | null>(() =>
    normalizedInitialTotals
      ? totalsKeyFor(normalizeInitialFilters(initialFilters), initialSearch ?? '', initialDateFrom ?? '', initialDateTo ?? '')
      : null,
  )

  const setLocalRows = useCallback<Dispatch<SetStateAction<TransactionWithRelations[]>>>((update) => {
    setLocalRowsState(update)
    setTotalsKey(null)
  }, [])

  const [search, setSearch] = useState(initialSearch ?? '')
  const [debouncedSearch, setDebouncedSearch] = useState(initialSearch ?? '')
  const [filters, setFilters] = useState<ColumnFilters>(() => normalizeInitialFilters(initialFilters))
  const [debouncedFilters, setDebouncedFilters] = useState<ColumnFilters>(filters)
  const [openFilterCol, setOpenFilterCol] = useState<string | null>(null)

  const [sortBy, setSortBy] = useState<SortField>('date')
  const [sortDir, setSortDir] = useState<SortDir>('desc')

  const [dateFrom, setDateFromState] = useState(initialDateFrom ?? '')
  const [dateTo, setDateToState] = useState(initialDateTo ?? '')
  const [customFrom, setCustomFrom] = useState(initialDateFrom ?? '')
  const [customTo, setCustomTo] = useState(initialDateTo ?? '')
  // The rolling preset behind the current dates, when one was picked (R1b).
  // SSRed/deep-linked dates are fixed, so this starts null. External date
  // setters (e.g. NL search) clear it, so a view can never capture a stale
  // preset alongside dates that no longer match it.
  const [datePreset, setDatePreset] = useState<DatePreset | null>(null)
  const setDateFrom = useCallback<Dispatch<SetStateAction<string>>>((update) => {
    setDatePreset(null)
    setDateFromState(update)
  }, [])
  const setDateTo = useCallback<Dispatch<SetStateAction<string>>>((update) => {
    setDatePreset(null)
    setDateToState(update)
  }, [])

  const pageSize = 200
  const isFirstRender = useRef(true)

  // Reset pagination only on a changed filter, including under Strict Mode replay.
  useEffect(() => {
    if (search === debouncedSearch) return
    const t = setTimeout(() => {
      setDebouncedSearch(search)
      setPage(1)
    }, 400)
    return () => clearTimeout(t)
  }, [search, debouncedSearch])

  useEffect(() => {
    if (filters === debouncedFilters) return
    const t = setTimeout(() => {
      setDebouncedFilters(filters)
      setPage(1)
    }, 600)
    return () => clearTimeout(t)
  }, [filters, debouncedFilters])

  const hasRowsRef = useRef(localRows.length > 0)
  useEffect(() => { hasRowsRef.current = localRows.length > 0 }, [localRows])

  // Sync the allowlisted filter params (accountId, categoryId,
  // categoryGroupId, projectId, dateFrom, dateTo, page) plus the validated
  // returnTo to the URL so the
  // view survives navigation/refresh. `history.replaceState` is used instead
  // of `router.replace`: Next patches it so `useSearchParams` stays current,
  // but no RSC fetch/remount occurs — client-only state (search text,
  // non-URL column filters, sort, page) is preserved and no fetch loop can
  // start. The server seeds both the filters and the requested page.
  useEffect(() => {
    if (typeof window === 'undefined') return
    const params = new URLSearchParams()
    if (debouncedFilters.accountId) params.set('accountId', debouncedFilters.accountId)
    if (debouncedFilters.categoryId) params.set('categoryId', debouncedFilters.categoryId)
    if (debouncedFilters.categoryGroupId) params.set('categoryGroupId', debouncedFilters.categoryGroupId)
    if (debouncedFilters.projectId) params.set('projectId', debouncedFilters.projectId)
    if (dateFrom) params.set('dateFrom', dateFrom)
    if (dateTo) params.set('dateTo', dateTo)
    if (page > 1) params.set('page', String(page))
    if (returnTo) params.set('returnTo', returnTo)
    const query = params.toString()
    const target = `${window.location.pathname}${query ? `?${query}` : ''}`
    const current = `${window.location.pathname}${window.location.search}`
    if (current !== target) window.history.replaceState(null, '', target)
  }, [debouncedFilters, dateFrom, dateTo, page, returnTo])

  function applyPreset(preset: DatePreset) {
    const { dateFrom: from, dateTo: to } = resolveDatePreset(preset)
    setDatePreset(preset)
    setDateFromState(from)
    setDateToState(to)
    setCustomFrom(from)
    setCustomTo(to)
    setPage(1)
  }

  function applyCustomDates() {
    if (!customFrom && !customTo) return
    setDatePreset(null)
    setDateFromState(customFrom)
    setDateToState(customTo)
    setPage(1)
  }

  function clearDateFilter() {
    setDatePreset(null)
    setDateFromState('')
    setDateToState('')
    setCustomFrom('')
    setCustomTo('')
    setPage(1)
  }

  /**
   * Apply a saved view (R1b): replaces the whole filter set with the view's
   * URL-backed conditions — non-URL filters (search text, description,
   * amounts, notes, payee) are cleared, never merged — and rolls a date
   * preset forward to today while fixed dates stay verbatim. Scope validity
   * is the caller's fail-closed check (`use-saved-views`); this runs only
   * for views whose referenced ids all still belong to the owner.
   */
  function applyTransactionView(view: TransactionView) {
    const f = view.filters
    const nextFilters: ColumnFilters = {
      ...(f.accountId ? { accountId: f.accountId } : {}),
      ...(f.categoryId ? { categoryId: f.categoryId } : {}),
      ...(f.categoryGroupId ? { categoryGroupId: f.categoryGroupId } : {}),
      ...(f.projectId ? { projectId: f.projectId } : {}),
    }
    setFilters(nextFilters)
    setDebouncedFilters(nextFilters)
    setSearch('')
    setDebouncedSearch('')
    const dates = resolveTransactionViewDates(f)
    setDatePreset(f.datePreset ?? null)
    setDateFromState(dates.dateFrom)
    setDateToState(dates.dateTo)
    setCustomFrom(dates.dateFrom)
    setCustomTo(dates.dateTo)
    setPage(1)
  }

  // Fetch transactions
  const fetchTransactions = useCallback(() => {
    const hasFilters = Object.values(debouncedFilters).some(Boolean) || debouncedSearch || dateFrom || dateTo
    if (isFirstRender.current && initialRows && page === 1 && !hasFilters && sortBy === 'date' && sortDir === 'desc') {
      isFirstRender.current = false
      return () => {}
    }
    isFirstRender.current = false

    const controller = new AbortController()
    setLoading(true)
    setError(null)

    const params = new URLSearchParams({
      page: String(page),
      pageSize: String(pageSize),
      sortBy,
      sortDir,
      ...(debouncedSearch ? { search: debouncedSearch } : {}),
      ...(debouncedFilters.description ? { description: debouncedFilters.description } : {}),
      // accountId is canonical — never send a legacy accountName alongside it.
      ...(debouncedFilters.accountId
        ? { accountId: debouncedFilters.accountId }
        : debouncedFilters.accountName ? { accountName: debouncedFilters.accountName } : {}),
      ...(debouncedFilters.payeeName ? { payeeName: debouncedFilters.payeeName } : {}),
      ...(debouncedFilters.notes ? { notes: debouncedFilters.notes } : {}),
      ...(debouncedFilters.categoryId ? { categoryId: debouncedFilters.categoryId } : {}),
      ...(debouncedFilters.categoryGroupId ? { categoryGroupId: debouncedFilters.categoryGroupId } : {}),
      ...(debouncedFilters.projectId ? { projectId: debouncedFilters.projectId } : {}),
      ...(debouncedFilters.amountMin ? { amountMin: debouncedFilters.amountMin } : {}),
      ...(debouncedFilters.amountMax ? { amountMax: debouncedFilters.amountMax } : {}),
      ...(dateFrom ? { dateFrom } : {}),
      ...(dateTo ? { dateTo } : {}),
    })

    const fetchTotalsKey = totalsKeyFor(debouncedFilters, debouncedSearch, dateFrom, dateTo)

    fetch(`/api/transactions?${params}`, { signal: controller.signal })
      .then((r) => r.json())
      .then((json) => {
        if (controller.signal.aborted) return
        if (json.error) {
          setError(json.error)
          setTotalsByCurrencyState(undefined)
          setTotalsKey(null)
          return
        }
        // A deletion can remove the last page. Fetch the new last page before
        // publishing rows, so a populated account never looks empty.
        const lastPage = Math.max(1, Math.ceil((json.meta?.total ?? 0) / pageSize))
        if (page > lastPage) {
          setPage(lastPage)
          return
        }
        setLocalRowsState(normalizeTransactionRows(json.data ?? []))
        setTotal(json.meta?.total ?? 0)
        // The API always returns `totalsByCurrency` (line-basis under a
        // line-level filter); a missing key is unavailable (hidden), never
        // the previous totals.
        const totals = normalizeTotalsByCurrency(json.meta?.totalsByCurrency)
        setTotalsByCurrencyState(totals)
        setTotalsKey(totals ? fetchTotalsKey : null)
      })
      .catch((e) => {
        if (e.name !== 'AbortError') {
          setError(hasRowsRef.current ? 'Could not refresh — figures may be out of date' : 'Failed to load transactions')
          setTotalsByCurrencyState(undefined)
          setTotalsKey(null)
        }
      })
      .finally(() => { if (!controller.signal.aborted) setLoading(false) })

    return () => controller.abort()
  }, [page, pageSize, debouncedSearch, debouncedFilters, sortBy, sortDir, dateFrom, dateTo, initialRows])

  // eslint-disable-next-line react-hooks/exhaustive-deps, react-hooks/set-state-in-effect
  useEffect(() => fetchTransactions(), [fetchTransactions, refreshKey])

  const activeFilterCount = Object.values(debouncedFilters).filter(Boolean).length + (debouncedSearch ? 1 : 0) + (dateFrom || dateTo ? 1 : 0)
  const hasActiveFilters = activeFilterCount > 0

  // Line-level totals are line-basis (R1a), so they stay visible under a
  // line filter; totals loaded for a different applied filter set (or
  // invalidated by a mutation/failed refresh) are still hidden.
  const hasLineLevelFilter = Boolean(filters.projectId || filters.categoryId || filters.categoryGroupId)
  const currentTotalsKey = totalsKeyFor(debouncedFilters, debouncedSearch, dateFrom, dateTo)
  const visibleTotalsByCurrency = totalsKey === null || totalsKey !== currentTotalsKey
    ? undefined
    : totalsByCurrencyState

  function clearAllFilters() {
    setSearch(''); setDebouncedSearch('')
    setFilters({})
    setDebouncedFilters({})
    setDatePreset(null)
    setDateFromState(''); setDateToState(''); setCustomFrom(''); setCustomTo('')
    setPage(1)
  }

  function handleSort(field: SortField) {
    if (sortBy === field) {
      setSortDir(d => d === 'asc' ? 'desc' : 'asc')
    } else {
      setSortBy(field)
      setSortDir('desc')
    }
    setPage(1)
  }

  const refetch = useCallback(() => {
    // A mutation may already have changed the server totals: drop the cached
    // figures immediately and let the refetch repopulate them.
    setTotalsByCurrencyState(undefined)
    setTotalsKey(null)
    setRefreshKey((k) => k + 1)
  }, [])

  return {
    localRows, setLocalRows,
    total, setTotal,
    page, setPage,
    loading,
    error, setError,
    search, setSearch,
    debouncedSearch, setDebouncedSearch,
    filters, setFilters,
    debouncedFilters, setDebouncedFilters,
    openFilterCol, setOpenFilterCol,
    sortBy, setSortBy,
    sortDir, setSortDir,
    dateFrom, setDateFrom,
    dateTo, setDateTo,
    datePreset,
    customFrom, setCustomFrom,
    customTo, setCustomTo,
    activeFilterCount, hasActiveFilters,
    totalsByCurrency: visibleTotalsByCurrency,
    hasLineLevelFilter,
    applyPreset, applyCustomDates, clearDateFilter, clearAllFilters, applyTransactionView,
    handleSort,
    refetch,
    refreshKey,
    todayISO,
  }
}
