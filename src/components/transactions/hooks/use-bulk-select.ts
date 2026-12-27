'use client'

import { useMemo, useRef, useState } from 'react'

export interface BulkDeleteCascadeCounts {
  splitCount: number
  receiptCount: number
}

export interface BulkDeleteBlocker {
  id: string
  code: string
  message: string
  date?: string
}

/** Structural row shape the bulk-delete flow needs (TransactionWithRelations satisfies it). */
export interface BulkDeleteRowLike {
  id: string
  date?: string | Date | null
  description?: string | null
  receipts?: readonly unknown[] | null
  splits?: readonly unknown[] | null
}

/** Snapshot taken when the confirmation dialog opens; resent as `confirmCascade`. */
export interface PendingBulkDelete {
  ids: string[]
  count: number
  dateFrom: string | null
  dateTo: string | null
  cascadeCounts: BulkDeleteCascadeCounts
  /** True after the server returned CONFIRMATION_STALE and fresh counts were applied. */
  stale: boolean
}

export type BulkDeleteOutcome =
  | { kind: 'success'; deletedCount: number; deletedIds: string[]; unlinkedReceiptCount: number }
  | { kind: 'blocked'; blockers: BulkDeleteBlocker[] }
  | { kind: 'stale'; cascadeCounts: BulkDeleteCascadeCounts }
  | { kind: 'unknown' }
  | { kind: 'error'; message: string }

export const BULK_DELETE_UNKNOWN_MESSAGE =
  'Connection lost while deleting. Some or all selected entries may already have been deleted — refresh before trying again.'

const BULK_DELETE_TIMEOUT_MS = 30_000

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isNonNegInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0
}

/** Calendar day (YYYY-MM-DD) for display; handles ISO strings and Date objects. */
export function formatCalendarDay(value: string | Date | null | undefined): string | null {
  if (value == null) return null
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString().slice(0, 10)
  }
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value.trim())
  if (!match) return null
  const month = Number(match[2])
  const day = Number(match[3])
  if (month < 1 || month > 12 || day < 1 || day > 31) return null
  return `${match[1]}-${match[2]}-${match[3]}`
}

export function computeCascadeCounts(
  rows: readonly BulkDeleteRowLike[],
  ids: Iterable<string>,
): BulkDeleteCascadeCounts {
  const wanted = new Set(ids)
  let splitCount = 0
  let receiptCount = 0
  for (const row of rows) {
    if (!wanted.has(row.id)) continue
    splitCount += row.splits?.length ?? 0
    receiptCount += row.receipts?.length ?? 0
  }
  return { splitCount, receiptCount }
}

export function computeDateSpan(
  rows: readonly BulkDeleteRowLike[],
  ids: Iterable<string>,
): { from: string; to: string } | null {
  const wanted = new Set(ids)
  let from: string | null = null
  let to: string | null = null
  for (const row of rows) {
    if (!wanted.has(row.id)) continue
    const day = formatCalendarDay(row.date)
    if (!day) continue
    if (from === null || day < from) from = day
    if (to === null || day > to) to = day
  }
  return from !== null && to !== null ? { from, to } : null
}

export function formatBulkDeleteSuccess(deletedCount: number, unlinkedReceiptCount: number): string {
  const base = `Deleted ${deletedCount} transaction${deletedCount === 1 ? '' : 's'}.`
  if (unlinkedReceiptCount <= 0) return base
  const noun = unlinkedReceiptCount === 1 ? 'receipt was' : 'receipts were'
  return `${base} ${unlinkedReceiptCount} linked ${noun} unlinked.`
}

/** Selection minus the given ids (used by "Deselect blocked"). */
export function withoutIds(selected: ReadonlySet<string>, ids: Iterable<string>): Set<string> {
  const drop = new Set(ids)
  return new Set([...selected].filter((id) => !drop.has(id)))
}

/** Selection restricted to ids still present in `rows` (post-refresh reconciliation). */
export function pruneSelection(selected: ReadonlySet<string>, rows: readonly BulkDeleteRowLike[]): Set<string> {
  const present = new Set(rows.map((r) => r.id))
  return new Set([...selected].filter((id) => present.has(id)))
}

export function blockedSelectedCount(selected: ReadonlySet<string>, blockers: readonly BulkDeleteBlocker[]): number {
  return new Set(blockers.map((b) => b.id).filter((id) => selected.has(id))).size
}

function parseCascadeCounts(value: unknown): BulkDeleteCascadeCounts | null {
  if (!isRecord(value)) return null
  if (!isNonNegInt(value.splitCount) || !isNonNegInt(value.receiptCount)) return null
  return { splitCount: value.splitCount, receiptCount: value.receiptCount }
}

function parseBlockers(value: unknown): BulkDeleteBlocker[] | null {
  if (!Array.isArray(value) || value.length === 0) return null
  const blockers: BulkDeleteBlocker[] = []
  for (const entry of value) {
    if (!isRecord(entry)) return null
    if (typeof entry.id !== 'string' || !entry.id) return null
    if (typeof entry.code !== 'string' || !entry.code) return null
    if (typeof entry.message !== 'string' || !entry.message) return null
    blockers.push({
      id: entry.id,
      code: entry.code,
      message: entry.message,
      ...(typeof entry.date === 'string' && entry.date ? { date: entry.date } : {}),
    })
  }
  return blockers
}

/**
 * Parses the SDD bulk-delete envelope exactly:
 * - 200 `{ data: { deletedCount, deletedIds, unlinkedReceiptCount }, error: null }`
 * - 409 `{ data: { deletedCount: 0, blockers, cascadeCounts }, meta: { code } }`
 * Anything malformed on a 200/409, and any 5xx, is `unknown` — never a claimed success.
 */
export function parseBulkDeleteResponse(status: number, body: unknown): BulkDeleteOutcome {
  if (status >= 500) return { kind: 'unknown' }

  if (status === 200) {
    const data = isRecord(body) ? body.data : null
    if (!isRecord(data)) return { kind: 'unknown' }
    const { deletedCount, deletedIds, unlinkedReceiptCount } = data
    if (!isNonNegInt(deletedCount) || !isNonNegInt(unlinkedReceiptCount)) return { kind: 'unknown' }
    if (!Array.isArray(deletedIds) || !deletedIds.every((id) => typeof id === 'string')) return { kind: 'unknown' }
    if (deletedIds.length !== deletedCount) return { kind: 'unknown' }
    return { kind: 'success', deletedCount, deletedIds: [...deletedIds], unlinkedReceiptCount }
  }

  if (status === 409) {
    const data = isRecord(body) ? body.data : null
    const meta = isRecord(body) ? body.meta : null
    const code = isRecord(meta) && typeof meta.code === 'string' ? meta.code : null
    const blockers = isRecord(data) ? parseBlockers(data.blockers) : null
    const cascadeCounts = isRecord(data) ? parseCascadeCounts(data.cascadeCounts) : null
    if (code === 'CONFIRMATION_STALE') {
      return cascadeCounts ? { kind: 'stale', cascadeCounts } : { kind: 'unknown' }
    }
    if (code === 'BULK_DELETE_BLOCKED') {
      return blockers ? { kind: 'blocked', blockers } : { kind: 'unknown' }
    }
    // Tolerate a missing/foreign code only when the payload shape is unambiguous.
    if (blockers) return { kind: 'blocked', blockers }
    if (cascadeCounts) return { kind: 'stale', cascadeCounts }
    return { kind: 'unknown' }
  }

  const message =
    isRecord(body) && typeof body.error === 'string' && body.error.trim()
      ? body.error
      : status === 400
        ? 'Delete request was rejected.'
        : `Delete failed (${status}).`
  return { kind: 'error', message }
}

/**
 * Single atomic POST to /api/transactions/bulk-delete. Never retries: a lost
 * response is `unknown` so the caller preserves the selection and reconciles.
 */
export async function executeBulkDelete(opts: {
  ids: string[]
  confirmCascade: BulkDeleteCascadeCounts
  fetchFn?: typeof fetch
  timeoutMs?: number
}): Promise<BulkDeleteOutcome> {
  const fetchFn = opts.fetchFn ?? fetch
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? BULK_DELETE_TIMEOUT_MS)
  try {
    const response = await fetchFn('/api/transactions/bulk-delete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids: opts.ids, confirmCascade: opts.confirmCascade }),
      signal: controller.signal,
    })
    if (response.status >= 500) return { kind: 'unknown' }
    const outcome = parseBulkDeleteResponse(response.status, await response.json())
    if (outcome.kind === 'success') {
      const deleted = new Set(outcome.deletedIds)
      if (deleted.size !== outcome.deletedCount || deleted.size !== opts.ids.length ||
          opts.ids.some(id => !deleted.has(id))) return { kind: 'unknown' }
    }
    return outcome
  } catch {
    return { kind: 'unknown' }
  } finally {
    clearTimeout(timer)
  }
}

export function useBulkSelect(opts: {
  localRows: BulkDeleteRowLike[]
  setLocalRows: React.Dispatch<React.SetStateAction<BulkDeleteRowLike[]>>
  setTotal: React.Dispatch<React.SetStateAction<number>>
  /** Re-reads the list from the server (used to reconcile after a lost response). */
  onRefresh?: () => void
}) {
  const { localRows, setLocalRows, setTotal, onRefresh } = opts

  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const [selectMode, setSelectMode] = useState(false)
  const [bulkDeleting, setBulkDeleting] = useState(false)
  const [bulkDeletedCount, setBulkDeletedCount] = useState(0)
  const [deletingIds, setDeletingIds] = useState<Set<string>>(new Set())
  const [deleteConfirm, setDeleteConfirm] = useState<PendingBulkDelete | null>(null)
  const [deleteBlockers, setDeleteBlockers] = useState<BulkDeleteBlocker[] | null>(null)
  const [deleteStatus, setDeleteStatus] = useState<string | null>(null)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const [deleteUnknown, setDeleteUnknown] = useState(false)
  const [awaitingReconcile, setAwaitingReconcile] = useState(false)
  const [prevLocalRows, setPrevLocalRows] = useState(localRows)
  const inFlightRef = useRef(false)

  const allChecked = localRows.length > 0 && localRows.every((r) => selectedIds.has(r.id))
  const someChecked = selectedIds.size > 0

  // After a lost response, the next refreshed row set is the server truth:
  // drop selections for entries that no longer exist, keep the survivors.
  // (Render-time adjustment when the row set identity changes — sanctioned
  // React pattern, avoids an effect-driven cascade.)
  if (prevLocalRows !== localRows) {
    setPrevLocalRows(localRows)
    if (awaitingReconcile) {
      setAwaitingReconcile(false)
      setDeleteUnknown(false)
      setSelectedIds((prev) => pruneSelection(prev, localRows))
    }
  }

  const blockedEntries = useMemo(() => {
    if (!deleteBlockers) return []
    const byId = new Map(localRows.map((r) => [r.id, r]))
    return deleteBlockers.map((blocker) => {
      const row = byId.get(blocker.id)
      return {
        ...blocker,
        dateLabel: formatCalendarDay(row?.date) ?? formatCalendarDay(blocker.date) ?? 'Unknown date',
        description: row?.description?.trim() ? row.description : 'Unknown transaction',
      }
    })
  }, [deleteBlockers, localRows])

  const blockedCount = deleteBlockers ? blockedSelectedCount(selectedIds, deleteBlockers) : 0

  function clearSelectionFeedback() {
    setDeleteBlockers(null)
    setDeleteError(null)
  }

  function toggleAll() {
    clearSelectionFeedback()
    if (allChecked) {
      setSelectedIds(new Set())
    } else {
      setSelectedIds(new Set(localRows.map((r) => r.id)))
    }
  }

  function toggleRow(id: string) {
    clearSelectionFeedback()
    setSelectedIds((s) => {
      const n = new Set(s)
      if (n.has(id)) n.delete(id)
      else n.add(id)
      return n
    })
  }

  function openBulkDeleteConfirm() {
    if (inFlightRef.current || deleteUnknown || selectedIds.size === 0) return
    const ids = [...selectedIds]
    const span = computeDateSpan(localRows, ids)
    setDeleteStatus(null)
    setDeleteError(null)
    setDeleteBlockers(null)
    setDeleteConfirm({
      ids,
      count: ids.length,
      dateFrom: span?.from ?? null,
      dateTo: span?.to ?? null,
      cascadeCounts: computeCascadeCounts(localRows, ids),
      stale: false,
    })
  }

  function closeBulkDeleteConfirm() {
    if (inFlightRef.current) return
    setDeleteConfirm(null)
  }

  async function confirmBulkDelete() {
    const pending = deleteConfirm
    if (!pending || inFlightRef.current || bulkDeleting) return
    inFlightRef.current = true
    setBulkDeleting(true)
    setBulkDeletedCount(0)
    setDeleteError(null)
    setDeletingIds(new Set(pending.ids))

    const outcome = await executeBulkDelete({
      ids: pending.ids,
      confirmCascade: pending.cascadeCounts,
    })

    inFlightRef.current = false
    setBulkDeleting(false)
    setDeletingIds(new Set())
    setBulkDeletedCount(0)

    if (outcome.kind === 'success') {
      const deleted = new Set(outcome.deletedIds)
      setLocalRows((rows) => rows.filter((r) => !deleted.has(r.id)))
      setTotal((t) => Math.max(0, t - outcome.deletedCount))
      setSelectedIds(new Set())
      setSelectMode(false)
      setDeleteConfirm(null)
      setDeleteBlockers(null)
      setDeleteUnknown(false)
      setAwaitingReconcile(false)
      setDeleteStatus(formatBulkDeleteSuccess(outcome.deletedCount, outcome.unlinkedReceiptCount))
      return
    }

    if (outcome.kind === 'blocked') {
      // All-or-nothing refusal: nothing was deleted, selection is preserved so
      // the owner can deselect the blocked entries and retry the rest.
      setDeleteConfirm(null)
      setDeleteBlockers(outcome.blockers)
      return
    }

    if (outcome.kind === 'stale') {
      // Keep the dialog open with the server's fresh counts; the owner must
      // review them and confirm again (no silent retry).
      setDeleteConfirm((prev) => (prev ? { ...prev, cascadeCounts: outcome.cascadeCounts, stale: true } : prev))
      return
    }

    if (outcome.kind === 'unknown') {
      setDeleteConfirm(null)
      setDeleteUnknown(true)
      return
    }

    setDeleteConfirm(null)
    setDeleteError(outcome.message)
  }

  function deselectBlocked() {
    if (!deleteBlockers) return
    setSelectedIds((prev) => withoutIds(prev, deleteBlockers.map((b) => b.id)))
    setDeleteBlockers(null)
  }

  function refreshAfterUnknown() {
    setAwaitingReconcile(true)
    onRefresh?.()
  }

  function exitSelectMode() {
    if (inFlightRef.current) return
    setAwaitingReconcile(false)
    setSelectMode(false)
    setSelectedIds(new Set())
    setDeleteConfirm(null)
    setDeleteBlockers(null)
    setDeleteError(null)
    setDeleteUnknown(false)
  }

  return {
    selectedIds, setSelectedIds,
    selectMode, setSelectMode,
    bulkDeleting, setBulkDeleting,
    bulkDeletedCount, setBulkDeletedCount,
    deletingIds, setDeletingIds,
    allChecked, someChecked,
    toggleAll, toggleRow,
    openBulkDeleteConfirm, closeBulkDeleteConfirm, confirmBulkDelete, exitSelectMode,
    deleteConfirm,
    deleteBlockers, blockedEntries, blockedCount, deselectBlocked,
    clearDeleteBlockers: () => setDeleteBlockers(null),
    deleteStatus, dismissDeleteStatus: () => setDeleteStatus(null),
    deleteError, dismissDeleteError: () => setDeleteError(null),
    deleteUnknown, refreshAfterUnknown,
  }
}
