'use client'

import { useState, useCallback, useRef, useEffect, useEffectEvent } from 'react'
import type { TransactionWithRelations } from '@/types'
import type { Payee } from '@/components/rules/rule-editor'
import type { Project } from '@/generated/prisma/client'
import { toDisplay } from '@/lib/money'
import { mergeSnap, type MakeRuleSnapType } from './make-rule-snap'
import { useAssignmentConfirmation } from './use-assignment-confirmation'
import { parseAmount } from '@/lib/amount'

export type { MakeRuleSnapType }
export type EditableField = 'description' | 'category' | 'categoryId' | 'payeeId' | 'notes' | 'projectId' | 'amount' | 'date'

const SUGGEST_DELAY_MS = 30000

export function useInlineEdit(opts: {
  onRowsChanged?: () => void
  localRows: TransactionWithRelations[]
  setLocalRows: React.Dispatch<React.SetStateAction<TransactionWithRelations[]>>
  setError: React.Dispatch<React.SetStateAction<string | null>>
  projects: Project[]
  categoryGroups: { id: string; name: string; categories: { id: string; name: string }[] }[]
  payees: Payee[]
  setPayees: React.Dispatch<React.SetStateAction<Payee[]>>
  selectMode: boolean
  deletingIds: Set<string>
  setDeletingIds: React.Dispatch<React.SetStateAction<Set<string>>>
  /** AI rule suggestions opt-in (default off) — when false, edit queues are dropped without firing. */
  aiSuggestionsEnabled?: boolean
}) {
  const { localRows, setLocalRows, setError, projects, categoryGroups, payees, setPayees, selectMode, deletingIds, setDeletingIds, aiSuggestionsEnabled = false } = opts

  const [editingRowId, setEditingRowId] = useState<string | null>(null)
  const { confirmAssignment, assignmentDialog } = useAssignmentConfirmation()
  const [editingRowInitialField, setEditingRowInitialField] = useState<EditableField | null>(null)
  const [savingIds, setSavingIds] = useState<Set<string>>(new Set())
  const [errorIds, setErrorIds] = useState<Set<string>>(new Set())

  const editingRowIdRef = useRef(editingRowId)
  useEffect(() => { editingRowIdRef.current = editingRowId }, [editingRowId])

  // Edit queue for deferred rule suggestions
  const editQueueRef = useRef<Map<string, TransactionWithRelations>>(new Map())
  const suggestionTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const aiEnabledRef = useRef(aiSuggestionsEnabled)
  useEffect(() => { aiEnabledRef.current = aiSuggestionsEnabled }, [aiSuggestionsEnabled])

  // Make-rule state
  const [makeRuleSnap, setMakeRuleSnap] = useState<MakeRuleSnapType | null>(null)
  const [showMakeRuleEditor, setShowMakeRuleEditor] = useState(false)
  const [lastEditedRowId, setLastEditedRowId] = useState<string | null>(null)
  const pendingRuleSnapRef = useRef<{ rowId: string; snap: MakeRuleSnapType } | null>(null)

  // Exit guard registered by the editing row (see use-payee-create-prompt):
  // returns true when the exit must be blocked (e.g. unmatched payee draft).
  const payeeExitGuardRef = useRef<((rowId: string) => boolean) | null>(null)
  const dateDraftRef = useRef<{ rowId: string; value: string } | null>(null)

  // A filtered-out row unmounts without blur or an explicit row exit.
  useEffect(() => {
    if (editingRowId && !localRows.some((row) => row.id === editingRowId)) {
      dateDraftRef.current = null
      editingRowIdRef.current = null
      setEditingRowId(null)
      setEditingRowInitialField(null)
    }
  }, [editingRowId, localRows])

  // Fire suggestion request (deferred, background)
  const fireSuggestions = useCallback(() => {
    if (suggestionTimerRef.current) { clearTimeout(suggestionTimerRef.current); suggestionTimerRef.current = null }
    const queue = editQueueRef.current
    if (queue.size === 0) return
    const snapshots = Array.from(queue.values())
    editQueueRef.current = new Map()
    if (!aiEnabledRef.current) return // AI suggestions are opt-in — drop the queue silently
    fetch('/api/rules/suggest-from-edits', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ edits: snapshots }),
    }).catch(() => {})
  }, [])

  const promoteIfLeft = useCallback((fromRowId: string) => {
    const pending = pendingRuleSnapRef.current
    if (!pending || pending.rowId !== fromRowId) return
    if (editingRowIdRef.current === fromRowId) return

    setMakeRuleSnap(null)
    setShowMakeRuleEditor(false)
    requestAnimationFrame(() => {
      setMakeRuleSnap(pending.snap)
      setLastEditedRowId(pending.rowId)
      pendingRuleSnapRef.current = null
    })

    if (editQueueRef.current.size > 0) {
      if (suggestionTimerRef.current) clearTimeout(suggestionTimerRef.current)
      suggestionTimerRef.current = setTimeout(fireSuggestions, SUGGEST_DELAY_MS)
    }
  }, [fireSuggestions])

  function exitRowEdit(id: string, opts?: { force?: boolean }) {
    if (!opts?.force && payeeExitGuardRef.current?.(id)) return
    // Done and capture-phase click-away can unmount the input before blur fires.
    const dateDraft = dateDraftRef.current
    if (dateDraft?.rowId === id) void commitEdit(id, 'date', dateDraft.value)
    dateDraftRef.current = null
    setEditingRowId(null)
    setEditingRowInitialField(null)
    editingRowIdRef.current = null
    promoteIfLeft(id)
  }
  const handleRowExit = useEffectEvent(exitRowEdit)

  // Handle outside-click via capture (row-scoped data-row-id comparison)
  useEffect(() => {
    if (!editingRowId) return
    const rowId = editingRowId
    function handler(e: MouseEvent) {
      const target = e.target as Element | null
      if (target?.closest('[data-portal-dropdown]')) return
      const clickedRowId = target?.closest('[data-row-id]')?.getAttribute('data-row-id')
      if (clickedRowId !== rowId) {
        handleRowExit(rowId)
      }
    }
    document.addEventListener('mousedown', handler, true)
    return () => document.removeEventListener('mousedown', handler, true)
  }, [editingRowId])

  function startEdit(id: string, field: EditableField) {
    if (selectMode || savingIds.has(id) || deletingIds.has(id)) return
    // Don't abandon the current row while its payee draft is unmatched.
    const current = editingRowIdRef.current
    if (current && current !== id && payeeExitGuardRef.current?.(current)) return
    const dateDraft = dateDraftRef.current
    if (current && current !== id && dateDraft?.rowId === current) void commitEdit(current, 'date', dateDraft.value)
    if (current !== id) dateDraftRef.current = null
    setMakeRuleSnap(null)
    setShowMakeRuleEditor(false)
    pendingRuleSnapRef.current = null
    setEditingRowId(id)
    setEditingRowInitialField(field)
    editingRowIdRef.current = id
  }

  async function commitEdit(id: string, field: EditableField, rawValue: string | null, freshPayee?: Payee) {
    const row = localRows.find((r) => r.id === id)
    if (!row) {
      if (dateDraftRef.current?.rowId === id) dateDraftRef.current = null
      return
    }

    if (field === 'projectId') {
      try {
        if (!await confirmAssignment(id, rawValue)) return
        const project = projects.find(p => p.id === rawValue) ?? null
        setLocalRows(rows => rows.map(r => r.id === id ? { ...r, projectId: rawValue, project } : r))
        opts.onRowsChanged?.()
      } catch (err) { setError(err instanceof Error ? err.message : 'Could not load assignment.') }
      return
    }

    // Build patch value
    let patchValue: string | number | null = rawValue
    if (field === 'amount') {
      const n = parseAmount(rawValue ?? '', false)
      if (n == null || !Number.isFinite(n)) return
      patchValue = n
    }
    if (field === 'date') {
      if (dateDraftRef.current?.rowId === id) dateDraftRef.current = null
      if (!rawValue) return
      const d = new Date(rawValue)
      if (!/^\d{4}-\d{2}-\d{2}$/.test(rawValue) || isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== rawValue) return
      if (d.getTime() === new Date(row.date).getTime()) return
      patchValue = d.toISOString()
    }

    // Stage the make-rule snap + suggestion queue SYNCHRONOUSLY at commit
    // dispatch (before the PATCH resolves) so clicking Done quickly can't
    // orphan the snap. The PATCH result only affects rollback, not the snap.
    if (field === 'categoryId' || field === 'category' || field === 'payeeId') {
      const allCats = categoryGroups.flatMap((g) => g.categories)
      const resolvedCatName =
        field === 'categoryId'
          ? (allCats.find((c) => c.id === rawValue)?.name ?? null)
          : field === 'category'
          ? (rawValue ?? null)
          : (row.categoryRef?.name ?? (row as unknown as Record<string, unknown>).category as string ?? null)
      const resolvedPayeeName =
        field === 'payeeId'
          ? (freshPayee?.name ?? payees.find((p) => p.id === rawValue)?.name ?? null)
          : (row.payee?.name ?? null)
      const resolvedCatId = field === 'categoryId' ? rawValue : (row.categoryId ?? null)
      const resolvedPayeeId = field === 'payeeId' ? (freshPayee?.id ?? rawValue) : (row.payeeId ?? null)

      const nextSnap: MakeRuleSnapType = {
        description: row.description,
        payeeId: resolvedPayeeId,
        payeeName: resolvedPayeeName,
        categoryId: resolvedCatId,
        categoryName: resolvedCatName,
      }

      // Queue for deferred rule suggestions — nullish-aware merge so a later
      // edit that doesn't touch the payee/category can't erase earlier values.
      const prevQueue = editQueueRef.current.get(id) as unknown as Partial<MakeRuleSnapType> | undefined
      const mergedSnap = mergeSnap(prevQueue ?? null, nextSnap)
      const editSnapshot = { id: row.id, ...mergedSnap, amount: toDisplay(row.amount) }
      editQueueRef.current.set(id, editSnapshot as unknown as TransactionWithRelations)

      // Stage the popup snap — same nullish-aware merge with the previous snap
      const prevSnap = pendingRuleSnapRef.current?.rowId === id ? pendingRuleSnapRef.current.snap : null
      pendingRuleSnapRef.current = { rowId: id, snap: mergeSnap(prevSnap, nextSnap) }
    }

    // Optimistic update
    setLocalRows((rows) =>
      rows.map((r) => {
        if (r.id !== id) return r
        if (field === 'categoryId') {
          const allCats = categoryGroups.flatMap((g) => g.categories)
          const cat = allCats.find((c) => c.id === rawValue)
          const group = categoryGroups.find((g) => g.categories.some((c) => c.id === rawValue))
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const categoryRef = cat && group ? { ...cat, group } as any : null
          return { ...r, categoryId: rawValue, category: cat?.name ?? null, categoryRef }
        }
        if (field === 'payeeId') {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const payee = (freshPayee ?? payees.find((p) => p.id === rawValue) ?? null) as any
          return { ...r, payeeId: rawValue, payee }
        }
        if (field === 'date') {
          return { ...r, date: new Date(patchValue as string) }
        }
        return { ...r, [field]: patchValue }
      })
    )

    setSavingIds((s) => new Set(s).add(id))
    let saved = false

    try {
      const patchBody: Record<string, unknown> = { [field]: patchValue }
      if (field === 'categoryId') {
        const allCats = categoryGroups.flatMap((g) => g.categories)
        const cat = rawValue ? allCats.find((c) => c.id === rawValue) : null
        patchBody.category = cat?.name ?? null
      }

      const res = await fetch(`/api/transactions/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patchBody),
      })
      if (!res.ok) {
        const json = await res.json().catch(() => null) as { error?: string | null } | null
        throw new Error(json?.error || 'Could not save the transaction. Please try again.')
      }
      saved = true
    } catch (err) {
      // Revert on error and keep the server message visible instead of a brief ring only.
      if (field === 'date' && dateDraftRef.current?.rowId === id) dateDraftRef.current = null
      if (row) {
        setLocalRows((rows) => rows.map((r) => (r.id === id ? row : r)))
      }
      setError(err instanceof Error ? err.message : 'Could not save the transaction. Please try again.')
      setErrorIds((s) => new Set(s).add(id))
      setTimeout(() => setErrorIds((s) => { const n = new Set(s); n.delete(id); return n }), 1500)
    } finally {
      // A failed save leaves the ledger unchanged; refetching would also clear the visible error.
      if (saved) opts.onRowsChanged?.()
      setSavingIds((s) => { const n = new Set(s); n.delete(id); return n })
    }
  }

  return {
    editingRowId, editingRowInitialField, assignmentDialog,
    savingIds, errorIds, deletingIds, setDeletingIds,
    makeRuleSnap, setMakeRuleSnap,
    showMakeRuleEditor, setShowMakeRuleEditor,
    lastEditedRowId, setLastEditedRowId,
    startEdit, exitRowEdit, commitEdit,
    payeeExitGuardRef, dateDraftRef,
  }
}
