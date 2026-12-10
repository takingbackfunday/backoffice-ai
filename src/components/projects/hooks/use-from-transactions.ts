'use client'

import { useState, useCallback, useRef, useEffect, useMemo } from 'react'
import {
  normalizeTx,
  toggleCachedSelection,
  addAllToCache,
  removeAllFromCache,
  cacheToList,
  type TxForPicker,
  type SelectionCache,
} from './from-transactions-helpers'

export type { TxForPicker } from './from-transactions-helpers'
export { normalizeTx } from './from-transactions-helpers'

interface UseFromTransactionsProps {
  projectId: string
}

export type AmountMode = 'expenses' | 'all'

interface TxListResponse {
  data?: unknown[]
  meta?: { total?: number; totalPages?: number; page?: number }
  error?: string | null
}

const PAGE_SIZE = 50

export function useFromTransactions({ projectId }: UseFromTransactionsProps) {
  const [tab, setTabState] = useState<'project' | 'all'>('project')
  const [search, setSearchState] = useState('')
  const [amountMode, setAmountModeState] = useState<AmountMode>('expenses')
  const [dateFrom, setDateFromState] = useState('')
  const [dateTo, setDateToState] = useState('')
  const [accountId, setAccountIdState] = useState('')
  const [categoryId, setCategoryIdState] = useState('')
  const [transactions, setTransactions] = useState<TxForPicker[]>([])
  const [selectionCache, setSelectionCache] = useState<SelectionCache>(new Map())
  const [pendingTagIds, setPendingTagIds] = useState<Set<string>>(new Set())
  const [page, setPage] = useState(1)
  const [total, setTotal] = useState(0)
  const [totalPages, setTotalPages] = useState(1)
  const [loading, setLoading] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [taggingIds, setTaggingIds] = useState<Set<string>>(new Set())
  const abortRef = useRef<AbortController | null>(null)
  const requestSeqRef = useRef(0)

  const cancelPending = useCallback(() => {
    abortRef.current?.abort()
    abortRef.current = null
  }, [])

  // A new project starts with a clean selection/tag slate.
  const projectRef = useRef(projectId)
  useEffect(() => {
    if (projectRef.current !== projectId) {
      projectRef.current = projectId
      setSelectionCache(new Map())
      setPendingTagIds(new Set())
    }
  }, [projectId])

  const fetchPage = useCallback(async (
    nextTab: 'project' | 'all',
    nextSearch: string,
    nextPage: number,
    mode: AmountMode,
    from: string,
    to: string,
    acctId: string,
    catId: string,
    append: boolean,
  ) => {
    if (!projectId) {
      setTransactions([])
      setTotal(0)
      setTotalPages(1)
      return
    }
    cancelPending()
    const seq = ++requestSeqRef.current
    if (append) setLoadingMore(true); else setLoading(true)
    setError(null)
    const controller = new AbortController()
    abortRef.current = controller
    const timeout = setTimeout(() => controller.abort(), 10000)

    try {
      const params = new URLSearchParams({
        pageSize: String(PAGE_SIZE),
        page: String(nextPage),
        sortBy: 'date',
        sortDir: 'desc',
      })
      if (mode === 'expenses') params.set('amountMax', '-0.01')
      if (nextTab === 'project') params.set('projectId', projectId)
      if (nextSearch.trim()) params.set('search', nextSearch.trim())
      if (from) params.set('dateFrom', from)
      if (to) params.set('dateTo', to)
      if (acctId) params.set('accountId', acctId)
      if (catId) params.set('categoryId', catId)

      const res = await fetch(`/api/transactions?${params.toString()}`, { signal: controller.signal })
      clearTimeout(timeout)
      const json = (await res.json().catch(() => null)) as TxListResponse | null
      if (!res.ok) throw new Error(json?.error ?? 'Failed to fetch transactions')
      if (seq !== requestSeqRef.current) return

      const rows = (json?.data ?? []).map(normalizeTx)
      setTransactions(prev => {
        if (!append) return rows
        const seen = new Set(prev.map(t => t.id))
        return [...prev, ...rows.filter(t => !seen.has(t.id))]
      })
      setPage(json?.meta?.page ?? nextPage)
      setTotal(json?.meta?.total ?? rows.length)
      setTotalPages(Math.max(1, json?.meta?.totalPages ?? 1))
    } catch (e) {
      clearTimeout(timeout)
      if ((e as Error | undefined)?.name === 'AbortError') return
      if (seq !== requestSeqRef.current) return
      setError(e instanceof Error ? e.message : 'Failed to load transactions')
    } finally {
      if (abortRef.current === controller) {
        setLoading(false)
        setLoadingMore(false)
        abortRef.current = null
      }
    }
  }, [projectId, cancelPending])

  const fetchTransactions = useCallback(
    (nextTab: 'project' | 'all', nextSearch: string) =>
      fetchPage(nextTab, nextSearch, 1, amountMode, dateFrom, dateTo, accountId, categoryId, false),
    [fetchPage, amountMode, dateFrom, dateTo, accountId, categoryId],
  )

  useEffect(() => {
    fetchTransactions(tab, search)
    return () => { cancelPending() }
  }, [tab, search, projectId, fetchTransactions, cancelPending])

  const loadMore = useCallback(async () => {
    if (loadingMore || page >= totalPages) return
    await fetchPage(tab, search, page + 1, amountMode, dateFrom, dateTo, accountId, categoryId, true)
  }, [fetchPage, tab, search, amountMode, dateFrom, dateTo, accountId, categoryId, page, totalPages, loadingMore])

  const setTab = useCallback((t: 'project' | 'all') => setTabState(t), [])
  const setSearch = useCallback((s: string) => setSearchState(s), [])
  const setAmountMode = useCallback((m: AmountMode) => setAmountModeState(m), [])
  const setDateFrom = useCallback((v: string) => setDateFromState(v), [])
  const setDateTo = useCallback((v: string) => setDateToState(v), [])
  const setAccountId = useCallback((v: string) => setAccountIdState(v), [])
  const setCategoryId = useCallback((v: string) => setCategoryIdState(v), [])

  const toggleSelection = useCallback((tx: TxForPicker) => {
    setSelectionCache(prev => toggleCachedSelection(prev, tx))
  }, [])

  const selectAll = useCallback(() => {
    setSelectionCache(prev => addAllToCache(prev, transactions))
  }, [transactions])

  const deselectAll = useCallback(() => {
    setSelectionCache(prev => removeAllFromCache(prev, transactions))
  }, [transactions])

  const clearSelection = useCallback(() => {
    setSelectionCache(new Map())
    setPendingTagIds(new Set())
  }, [])

  /** Tagging is deferred: clicking Tag only records intent until “Add to invoice”. */
  const togglePendingTag = useCallback((id: string) => {
    setPendingTagIds(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id); else next.add(id)
      return next
    })
  }, [])

  /** PATCH the given pending tags now; returns an error message on first failure. */
  const applyPendingTags = useCallback(async (ids: string[]): Promise<string | null> => {
    if (!projectId || ids.length === 0) return null
    let firstError: string | null = null
    for (const id of ids) {
      setTaggingIds(prev => new Set(prev).add(id))
      try {
        const res = await fetch(`/api/transactions/${id}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ workspaceId: projectId }),
        })
        const json = (await res.json().catch(() => null)) as { data?: unknown; error?: string | null } | null
        if (!res.ok) throw new Error(json?.error ?? 'Failed to tag transaction')
        const updated = normalizeTx(json?.data)
        // PATCH response doesn’t include receipts/splits — preserve what we already have.
        setTransactions(prev => prev.map(t => (t.id === id ? { ...updated, receipts: t.receipts, splits: updated.splits.length ? updated.splits : t.splits } : t)))
        setSelectionCache(prev => {
          if (!prev.has(id)) return prev
          const next = new Map(prev)
          const cached = prev.get(id)
          next.set(id, { ...updated, receipts: cached?.receipts ?? updated.receipts, splits: updated.splits.length ? updated.splits : (cached?.splits ?? []) })
          return next
        })
        setPendingTagIds(prev => { const next = new Set(prev); next.delete(id); return next })
      } catch (e) {
        firstError = e instanceof Error ? e.message : 'Failed to tag transaction'
        setError(firstError)
      } finally {
        setTaggingIds(prev => { const next = new Set(prev); next.delete(id); return next })
      }
    }
    return firstError
  }, [projectId])

  const getSelectedTransactions = useCallback(
    () => cacheToList(selectionCache),
    [selectionCache],
  )

  const selectedIds = useMemo(() => new Set(selectionCache.keys()), [selectionCache])

  const accountOptions = useMemo(() => {
    const byId = new Map<string, string>()
    for (const t of transactions) if (t.account.id) byId.set(t.account.id, t.account.name || t.account.id)
    return [...byId.entries()].map(([id, name]) => ({ id, name }))
  }, [transactions])

  const categoryOptions = useMemo(() => {
    const byId = new Map<string, string>()
    for (const t of transactions) {
      if (t.categoryId) byId.set(t.categoryId, t.categoryRef?.name ?? t.category ?? t.categoryId)
    }
    return [...byId.entries()].map(([id, name]) => ({ id, name }))
  }, [transactions])

  return {
    tab,
    setTab,
    search,
    setSearch,
    amountMode,
    setAmountMode,
    dateFrom,
    setDateFrom,
    dateTo,
    setDateTo,
    accountId,
    setAccountId,
    categoryId,
    setCategoryId,
    accountOptions,
    categoryOptions,
    transactions,
    selectedIds,
    selectionCache,
    pendingTagIds,
    loading,
    loadingMore,
    error,
    setError,
    taggingIds,
    page,
    total,
    totalPages,
    loadMore,
    fetchTransactions,
    toggleSelection,
    selectAll,
    deselectAll,
    clearSelection,
    togglePendingTag,
    applyPendingTags,
    getSelectedTransactions,
  }
}
