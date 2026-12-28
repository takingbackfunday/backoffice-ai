'use client'

import { useState } from 'react'
import {
  addTransactionView,
  buildTransactionView,
  captureTransactionViewFilters,
  parseStoredTransactionViews,
  removeTransactionView,
  validateTransactionViewScope,
  MISSING_SCOPE_LABELS,
  type CurrentTransactionViewInput,
  type TransactionView,
  type TransactionViewScope,
} from '@/lib/transactions/saved-views'

export type PersistViewsOutcome =
  | { kind: 'success'; views: TransactionView[] }
  | { kind: 'error'; message: string }

/**
 * Persist the whole `transactionViews` list through `/api/preferences`.
 * Success is only claimed on a 200 whose returned list parses cleanly; any
 * other outcome (network failure, 5xx, error envelope, malformed body) is an
 * error and the caller keeps its previous list — never a guessed success.
 */
export async function persistTransactionViews(
  views: TransactionView[],
  fetchFn: typeof fetch = (...args) => fetch(...args),
): Promise<PersistViewsOutcome> {
  try {
    const res = await fetchFn('/api/preferences', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ transactionViews: views }),
    })
    const json = await res.json().catch(() => null) as { data?: { transactionViews?: unknown } | null; error?: string | null } | null
    if (!res.ok || json?.error) {
      return { kind: 'error', message: json?.error || 'Could not save this view. Try again.' }
    }
    const returned = parseStoredTransactionViews(json?.data?.transactionViews)
    // The server echoes the stored list; if it does not parse back to the
    // list we sent, trust our validated list rather than a partial echo.
    return { kind: 'success', views: returned.length === views.length ? returned : views }
  } catch {
    return { kind: 'error', message: 'Could not save this view. Check your connection and try again.' }
  }
}

/**
 * Fail-closed apply: a view referencing scope that no longer belongs to the
 * owner is never applied (partially or widened). Returns false without
 * touching the current filters in that case.
 */
export function applySavedViewGuarded(
  view: TransactionView,
  scope: TransactionViewScope,
  onApply: (view: TransactionView) => void,
): { ok: true } | { ok: false; message: string } {
  const checked = validateTransactionViewScope(view, scope)
  if (!checked.ok) {
    const kinds = checked.missing.map((kind) => MISSING_SCOPE_LABELS[kind]).join(', ')
    return {
      ok: false,
      message: `“${view.name}” was not applied: it references a missing ${kinds}. Delete the view or recreate it from current filters.`,
    }
  }
  onApply(view)
  return { ok: true }
}

function newViewId(): string {
  const cryptoObj = globalThis.crypto as Crypto | undefined
  if (cryptoObj && typeof cryptoObj.randomUUID === 'function') return cryptoObj.randomUUID()
  return `view-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

export function useSavedViews(opts: {
  initialViews?: TransactionView[]
  /** Live URL-backed filter state to capture on save. */
  current: CurrentTransactionViewInput
  scope: TransactionViewScope
  onApply: (view: TransactionView) => void
}) {
  const { current, scope, onApply } = opts
  const [views, setViews] = useState<TransactionView[]>(() => parseStoredTransactionViews(opts.initialViews))
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [deletingId, setDeletingId] = useState<string | null>(null)

  const currentFilters = captureTransactionViewFilters(current)
  const canSaveCurrent = Object.keys(currentFilters).length > 0

  async function saveView(name: string): Promise<boolean> {
    setError(null)
    setNotice(null)
    const built = buildTransactionView(name, current, newViewId(), new Date().toISOString())
    if (!built.ok) {
      setError(built.error)
      return false
    }
    // Fail closed at capture too: never persist a view pointing at scope
    // that is not (or no longer) the owner's.
    const checkedScope = validateTransactionViewScope(built.view, scope)
    if (!checkedScope.ok) {
      const kinds = checkedScope.missing.map((kind) => MISSING_SCOPE_LABELS[kind]).join(', ')
      setError(`This view was not saved: the current filters reference a missing ${kinds}.`)
      return false
    }
    const added = addTransactionView(views, built.view)
    if (!added.ok) {
      setError(added.error)
      return false
    }
    setSaving(true)
    try {
      const outcome = await persistTransactionViews(added.views)
      if (outcome.kind === 'error') {
        setError(outcome.message)
        return false
      }
      setViews(outcome.views)
      setNotice(`“${built.view.name}” saved.`)
      return true
    } finally {
      setSaving(false)
    }
  }

  async function deleteView(view: TransactionView): Promise<boolean> {
    setError(null)
    setNotice(null)
    const next = removeTransactionView(views, view.id)
    setDeletingId(view.id)
    try {
      const outcome = await persistTransactionViews(next)
      if (outcome.kind === 'error') {
        setError(outcome.message)
        return false
      }
      setViews(outcome.views)
      setNotice(`“${view.name}” deleted.`)
      return true
    } finally {
      setDeletingId(null)
    }
  }

  function applyView(view: TransactionView): boolean {
    const result = applySavedViewGuarded(view, scope, onApply)
    if (!result.ok) {
      setError(result.message)
      setNotice(null)
      return false
    }
    setError(null)
    setNotice(`Viewing “${view.name}”.`)
    return true
  }

  return {
    views,
    error,
    notice,
    saving,
    deletingId,
    canSaveCurrent,
    currentFilters,
    saveView,
    deleteView,
    applyView,
  }
}
