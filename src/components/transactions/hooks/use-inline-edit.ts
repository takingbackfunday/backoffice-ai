'use client'

import { useState, useCallback, useRef, useEffect, useEffectEvent } from 'react'
import type { TransactionWithRelations } from '@/types'
import type { Payee } from '@/components/rules/rule-editor'
import type { Project } from '@/generated/prisma/client'
import { toDisplay } from '@/lib/money'
import { hasMakeRuleOffer, mergeSnap, type MakeRuleSnapType } from './make-rule-snap'
import { useAssignmentConfirmation } from './use-assignment-confirmation'
import { parseAmount } from '@/lib/amount'

export type { MakeRuleSnapType }
export type EditableField = 'description' | 'category' | 'categoryId' | 'payeeId' | 'notes' | 'projectId' | 'amount' | 'date'

const SUGGEST_DELAY_MS = 30000
type RuleEdit = {
  patch: Partial<MakeRuleSnapType> & { description: string }
  before: TransactionWithRelations
  failed: boolean
}
const newRuleSession = () => ({ pending: 0, edits: [] as RuleEdit[] })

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
  const { localRows, setLocalRows, setError, projects, categoryGroups, payees, selectMode, deletingIds, setDeletingIds, aiSuggestionsEnabled = false } = opts

  const [editingRowId, setEditingRowId] = useState<string | null>(null)
  const { confirmAssignment, assignmentDialog } = useAssignmentConfirmation()
  const [editingRowInitialField, setEditingRowInitialField] = useState<EditableField | null>(null)
  const [savingIds, setSavingIds] = useState<Set<string>>(new Set())
  const [errorIds, setErrorIds] = useState<Set<string>>(new Set())

  const editingRowIdRef = useRef(editingRowId)
  useEffect(() => { editingRowIdRef.current = editingRowId }, [editingRowId])

  // Edit queue for deferred rule suggestions
  const editQueueRef = useRef(new Map<string, MakeRuleSnapType & { id: string; amount: number }>())
  const suggestionTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const aiEnabledRef = useRef(aiSuggestionsEnabled)
  useEffect(() => { aiEnabledRef.current = aiSuggestionsEnabled }, [aiSuggestionsEnabled])

  // Make-rule state
  const [makeRuleSnap, setMakeRuleSnap] = useState<MakeRuleSnapType | null>(null)
  const [showMakeRuleEditor, setShowMakeRuleEditor] = useState(false)
  const [lastEditedRowId, setLastEditedRowId] = useState<string | null>(null)
  const pendingRuleSnapRef = useRef<{ rowId: string; snap: MakeRuleSnapType } | null>(null)
  const ruleEdits = useRef(newRuleSession())
  const pendingSaves = useRef(new Map<string, number>())
  const promoteRafRef = useRef<number | null>(null)
  const promoteGenerationRef = useRef(0)

  const cancelPendingPromotion = useCallback(() => {
    promoteGenerationRef.current += 1
    if (promoteRafRef.current !== null) {
      cancelAnimationFrame(promoteRafRef.current)
      promoteRafRef.current = null
    }
  }, [])

  useEffect(() => cancelPendingPromotion, [cancelPendingPromotion])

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
    if (editingRowIdRef.current === fromRowId || ruleEdits.current.pending > 0) return

    // Consume synchronously so a second exit or stale rAF can't re-promote or clobber newer edits.
    cancelPendingPromotion()
    pendingRuleSnapRef.current = null

    const generation = promoteGenerationRef.current
    setMakeRuleSnap(null)
    setShowMakeRuleEditor(false)
    promoteRafRef.current = requestAnimationFrame(() => {
      promoteRafRef.current = null
      if (promoteGenerationRef.current !== generation) return
      if (editingRowIdRef.current === pending.rowId) return
      setMakeRuleSnap(pending.snap)
      setLastEditedRowId(pending.rowId)
    })

    if (editQueueRef.current.size > 0) {
      if (suggestionTimerRef.current) clearTimeout(suggestionTimerRef.current)
      suggestionTimerRef.current = setTimeout(fireSuggestions, SUGGEST_DELAY_MS)
    }
  }, [fireSuggestions, cancelPendingPromotion])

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
    cancelPendingPromotion()
    setMakeRuleSnap(null)
    setShowMakeRuleEditor(false)
    ruleEdits.current = newRuleSession()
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

    // Stage in edit order, but offer a rule only once the session's PATCHes
    // succeed. A response from an earlier session cannot promote a new one.
    const session = field === 'categoryId' || field === 'category' || field === 'payeeId'
      ? ruleEdits.current : null
    let edit: RuleEdit | undefined
    if (session) {
      session.pending++
      const allCats = categoryGroups.flatMap((g) => g.categories)
      // Only include the explicitly edited field group; omitted keys mean untouched in mergeSnap,
      // whereas explicit null is an intentional clear. Never seed ambient row payee/category.
      const nextPatch: Partial<MakeRuleSnapType> & { description: string } = { description: row.description }
      if (field === 'payeeId') {
        const payeeId = (freshPayee?.id ?? rawValue) || null
        nextPatch.payeeId = payeeId
        nextPatch.payeeName = payeeId
          ? (freshPayee?.name ?? payees.find((p) => p.id === payeeId)?.name ?? null)
          : null
      } else if (field === 'categoryId') {
        const categoryId = rawValue || null
        nextPatch.categoryId = categoryId
        nextPatch.categoryName = categoryId ? (allCats.find((c) => c.id === categoryId)?.name ?? null) : null
      } else {
        nextPatch.categoryId = null
        nextPatch.categoryName = rawValue || null
      }

      edit = { patch: nextPatch, before: row, failed: false }
      session.edits.push(edit)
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

    pendingSaves.current.set(id, (pendingSaves.current.get(id) ?? 0) + 1)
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
      // Roll back this field only. An earlier failure must not undo a later
      // successful edit, including a later choice for the very same field.
      let restore = row
      let superseded = false
      if (session && edit) {
        edit.failed = true
        const sameField = session.edits.filter(e => (e.patch.payeeId !== undefined) === (field === 'payeeId'))
        const index = sameField.indexOf(edit)
        superseded = sameField.slice(index + 1).some(e => !e.failed)
        for (let i = index - 1; i >= 0 && sameField[i].failed; i--) restore = sameField[i].before
      }
      if (!superseded) setLocalRows(rows => rows.map(r => {
        if (r.id !== id) return r
        if (field === 'payeeId') return { ...r, payeeId: restore.payeeId, payee: restore.payee }
        if (field === 'categoryId' || field === 'category') return {
          ...r, category: restore.category, categoryId: restore.categoryId, categoryRef: restore.categoryRef,
        }
        return { ...r, [field]: restore[field] }
      }))
      setError(err instanceof Error ? err.message : 'Could not save the transaction. Please try again.')
      setErrorIds((s) => new Set(s).add(id))
      setTimeout(() => setErrorIds((s) => { const n = new Set(s); n.delete(id); return n }), 1500)
    } finally {
      if (session && session === ruleEdits.current) {
        session.pending--
        if (!session.pending) {
          const snap = session.edits.reduce<MakeRuleSnapType | null>(
            (prev, e) => e.failed ? prev : mergeSnap(prev, e.patch), null)
          pendingRuleSnapRef.current = hasMakeRuleOffer(snap) ? { rowId: id, snap } : null
          if (hasMakeRuleOffer(snap)) editQueueRef.current.set(id, { id, ...snap, amount: toDisplay(row.amount) })
          else editQueueRef.current.delete(id)
          promoteIfLeft(id)
        }
      }
      // A failed save leaves the ledger unchanged; refetching would also clear the visible error.
      if (saved) opts.onRowsChanged?.()
      const remaining = (pendingSaves.current.get(id) ?? 1) - 1
      if (remaining) pendingSaves.current.set(id, remaining)
      else {
        pendingSaves.current.delete(id)
        setSavingIds((s) => { const n = new Set(s); n.delete(id); return n })
      }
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
