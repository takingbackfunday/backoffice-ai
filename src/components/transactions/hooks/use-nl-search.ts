'use client'

import { useState } from 'react'
import { resolveFilterProjectId } from '../transaction-project'

type SortField = 'date' | 'amount' | 'description' | 'category'
type SortDir = 'asc' | 'desc'

interface ColumnFilters {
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
  /** Legacy spelling the search server still emits alongside `projectId`. */
  workspaceId?: string | null
}

export function useNlSearch(opts: {
  setFilters: React.Dispatch<React.SetStateAction<ColumnFilters>>
  setDebouncedFilters: React.Dispatch<React.SetStateAction<ColumnFilters>>
  setSearch: React.Dispatch<React.SetStateAction<string>>
  setDebouncedSearch: React.Dispatch<React.SetStateAction<string>>
  setDateFrom: React.Dispatch<React.SetStateAction<string>>
  setDateTo: React.Dispatch<React.SetStateAction<string>>
  setSortBy: React.Dispatch<React.SetStateAction<SortField>>
  setSortDir: React.Dispatch<React.SetStateAction<SortDir>>
  setPage: React.Dispatch<React.SetStateAction<number>>
  setError: React.Dispatch<React.SetStateAction<string | null>>
  clearAllFilters: () => void
}) {
  const { setFilters, setDebouncedFilters, setSearch, setDebouncedSearch, setDateFrom, setDateTo, setSortBy, setSortDir, setPage, setError, clearAllFilters } = opts

  const [aiMode, setAiMode] = useState(false)
  const [aiQuery, setAiQuery] = useState('')
  const [aiLoading, setAiLoading] = useState(false)
  const [aiExplanation, setAiExplanation] = useState('')

  async function handleAiSearch() {
    const q = aiQuery.trim()
    if (!q || aiLoading) return
    setAiLoading(true)
    setAiExplanation('')
    setError(null)

    try {
      const res = await fetch('/api/agent/search-transactions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query: q }),
      })
      const json = await res.json()
      if (json.error) { setError(json.error); return }

      const f = json.data.filters
      // Server emits both spellings: canonical `projectId` wins whenever the
      // key is present (explicit null = no project filter), legacy fills gaps.
      const projectId = resolveFilterProjectId(f)
      // A new NL search replaces the current scope (including any deep-linked
      // accountId); an emitted accountId is canonical over accountName.
      const nextFilters: ColumnFilters = {
        description: f.description || undefined,
        accountId: f.accountId || undefined,
        accountName: f.accountId ? undefined : f.accountName || undefined,
        payeeName: f.payeeName || undefined,
        categoryId: f.categoryId || undefined,
        projectId,
        amountMin: f.amountMin || undefined,
        amountMax: f.amountMax || undefined,
        notes: undefined,
      }
      setFilters(nextFilters)
      setDebouncedFilters(nextFilters)
      if (f.search) { setSearch(f.search); setDebouncedSearch(f.search) }
      else { setSearch(''); setDebouncedSearch('') }
      if (f.dateFrom) setDateFrom(f.dateFrom)
      if (f.dateTo) setDateTo(f.dateTo)
      if (f.sortBy) setSortBy(f.sortBy as SortField)
      if (f.sortDir) setSortDir(f.sortDir as SortDir)
      setPage(1)
      setAiExplanation(json.data.explanation || '')
    } catch {
      setError('AI search failed')
    } finally {
      setAiLoading(false)
    }
  }

  function clearAiSearch() {
    setAiMode(false)
    setAiQuery('')
    setAiExplanation('')
    clearAllFilters()
  }

  return {
    aiMode, setAiMode,
    aiQuery, setAiQuery,
    aiLoading,
    aiExplanation,
    handleAiSearch, clearAiSearch,
  }
}
