'use client'

import { BULK_DELETE_UNKNOWN_MESSAGE, type BulkDeleteBlocker } from '../hooks/use-bulk-select'

export interface BlockedEntryView extends BulkDeleteBlocker {
  dateLabel: string
  description: string
}

export function BulkDeleteStatus({
  status,
  blockedEntries,
  blockedCount,
  unknown,
  error,
  onDeselectBlocked,
  onDismissBlocked,
  onRefresh,
  onDismissStatus,
  onDismissError,
}: {
  status: string | null
  blockedEntries: BlockedEntryView[]
  blockedCount: number
  unknown: boolean
  error: string | null
  onDeselectBlocked: () => void
  onDismissBlocked: () => void
  onRefresh: () => void
  onDismissStatus: () => void
  onDismissError: () => void
}) {
  const hasBlocked = blockedEntries.length > 0
  if (!status && !hasBlocked && !unknown && !error) return null

  return (
    <div className="space-y-2">
      {status && (
        <div
          className="flex items-center gap-3 rounded-md border border-green-300 bg-green-50 px-3 py-2 text-sm text-green-900"
          role="status"
          data-testid="bulk-delete-success"
        >
          <span>{status}</span>
          <button
            type="button"
            onClick={onDismissStatus}
            aria-label="Dismiss"
            className="ml-auto text-green-700 hover:text-green-900"
          >
            ✕
          </button>
        </div>
      )}

      {hasBlocked && (
        <div
          className="rounded-md border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-900"
          role="alert"
          data-testid="bulk-delete-blocked"
        >
          <div className="flex items-center gap-3">
            <span className="font-medium">Nothing was deleted. Some entries are blocked:</span>
            <button
              type="button"
              onClick={onDeselectBlocked}
              disabled={blockedCount === 0}
              data-testid="bulk-delete-deselect-blocked-btn"
              className="ml-auto shrink-0 rounded border border-red-300 bg-white px-2 py-1 text-xs font-medium text-red-800 hover:bg-red-100 disabled:opacity-50"
            >
              Deselect blocked ({blockedCount})
            </button>
            <button
              type="button"
              onClick={onDismissBlocked}
              aria-label="Dismiss blocked entries"
              className="shrink-0 text-red-700 hover:text-red-900"
            >
              ✕
            </button>
          </div>
          <ul className="mt-1.5 space-y-0.5 text-xs">
            {blockedEntries.map((entry) => (
              <li key={`${entry.id}-${entry.code}`}>
                <span className="font-medium">{entry.dateLabel}</span> — {entry.description}: {entry.message}
              </li>
            ))}
          </ul>
        </div>
      )}

      {unknown && (
        <div
          className="flex flex-wrap items-center gap-3 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900"
          role="alert"
          data-testid="bulk-delete-unknown"
        >
          <span>{BULK_DELETE_UNKNOWN_MESSAGE}</span>
          <button
            type="button"
            onClick={onRefresh}
            data-testid="bulk-delete-refresh-btn"
            className="ml-auto shrink-0 rounded border border-amber-400 bg-white px-2 py-1 text-xs font-medium text-amber-900 hover:bg-amber-100"
          >
            Refresh list
          </button>
        </div>
      )}

      {error && (
        <div
          className="flex items-center gap-3 rounded-md border border-destructive/50 bg-destructive/10 px-3 py-2 text-sm text-destructive"
          role="alert"
          data-testid="bulk-delete-error"
        >
          <span>{error}</span>
          <button
            type="button"
            onClick={onDismissError}
            aria-label="Dismiss"
            className="ml-auto hover:underline"
          >
            ✕
          </button>
        </div>
      )}
    </div>
  )
}
