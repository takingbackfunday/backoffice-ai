'use client'

export function BulkDeleteBar({
  selectMode,
  selectedIds,
  bulkDeleting,
  bulkDeletedCount,
  deletingIds,
  onRequestBulkDelete,
  onExitSelectMode,
  onSetSelectMode,
  onSetAddingRow,
  addingRow,
  onCreateInvoice,
  deleteUnknown = false,
}: {
  selectMode: boolean
  selectedIds: Set<string>
  bulkDeleting: boolean
  bulkDeletedCount: number
  deletingIds: Set<string>
  onRequestBulkDelete: () => void
  onExitSelectMode: () => void
  onSetSelectMode: (v: boolean) => void
  onSetAddingRow: (v: boolean) => void
  addingRow: boolean
  onCreateInvoice?: () => void
  /** True after a lost delete response: the owner must refresh before deleting again. */
  deleteUnknown?: boolean
}) {
  return (
    <div className="flex items-center gap-px rounded-lg border border-black/10 bg-black/[0.03] p-0.5">
      {!addingRow && (
        <button
          onClick={() => onSetAddingRow(true)}
          className="rounded-md px-2.5 py-1.5 text-xs font-medium hover:bg-white hover:shadow-sm transition-all"
          data-testid="new-transaction-btn"
        >
          + New transaction
        </button>
      )}
      <a
        href="/upload"
        className="rounded-md px-2.5 py-1.5 text-xs font-medium hover:bg-white hover:shadow-sm transition-all"
      >
        ↑ Import
      </a>
      {!bulkDeleting && (
        selectMode ? (
          <div className="flex items-center gap-1 pl-0.5">
            {selectedIds.size > 0 && (
              <span className="text-xs text-muted-foreground px-1">{selectedIds.size} selected</span>
            )}
            {onCreateInvoice && (
              <button
                type="button"
                onClick={onCreateInvoice}
                disabled={selectedIds.size === 0}
                className="rounded-md px-2.5 py-1.5 text-xs font-medium border border-violet-200 bg-violet-50 text-violet-800 hover:bg-violet-100 disabled:opacity-50 transition-colors"
                data-testid="bulk-create-invoice-btn"
              >
                Create invoice
              </button>
            )}
            <button
              onClick={onRequestBulkDelete}
              disabled={selectedIds.size === 0 || deleteUnknown}
              title={deleteUnknown ? 'Refresh the list before deleting again' : undefined}
              className="rounded-md px-2.5 py-1.5 text-xs font-medium text-white disabled:opacity-50"
              style={{
                backgroundColor: '#dc2626',
                animation: selectedIds.size > 0 && !deleteUnknown ? 'bulkDeletePulse 2s ease-in-out infinite' : 'none',
              }}
              data-testid="bulk-delete-open-btn"
              aria-label="Delete selected transactions"
            >
              {selectedIds.size > 0 ? `Delete ${selectedIds.size}` : 'Select transactions'}
            </button>
            <button
              onClick={onExitSelectMode}
              className="text-muted-foreground hover:text-foreground leading-none px-1.5 text-sm"
              aria-label="Cancel selection"
            >✕</button>
          </div>
        ) : (
          <button
            onClick={() => onSetSelectMode(true)}
            className="rounded-md px-2.5 py-1.5 text-xs font-medium text-foreground hover:bg-white hover:shadow-sm transition-all"
            data-testid="delete-transactions-btn"
          >
            Delete transactions
          </button>
        )
      )}
      {bulkDeleting && (
        <div className="flex items-center gap-1.5 px-2.5 text-xs" role="status" aria-live="polite">
          <span className="inline-block w-3 h-3 rounded-full border-2 border-red-500 border-t-transparent animate-spin" />
          <span className="text-muted-foreground">Deleting {deletingIds.size > 0 ? deletingIds.size : bulkDeletedCount} transaction{deletingIds.size === 1 ? '' : 's'}…</span>
        </div>
      )}
    </div>
  )
}
