'use client'

import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import type { PendingBulkDelete } from '../hooks/use-bulk-select'

export function BulkDeleteDialog({
  pending,
  deleting,
  onConfirm,
  onClose,
}: {
  pending: PendingBulkDelete | null
  deleting: boolean
  onConfirm: () => void
  onClose: () => void
}) {
  if (!pending) return null
  const { count, dateFrom, dateTo, cascadeCounts, stale } = pending
  const { splitCount, receiptCount } = cascadeCounts
  const dateSpan =
    dateFrom && dateTo
      ? dateFrom === dateTo
        ? `Entries from ${dateFrom} will be permanently deleted.`
        : `Entries from ${dateFrom} to ${dateTo} will be permanently deleted.`
      : 'The selected entries will be permanently deleted.'

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent className="max-w-md">
        <div data-testid="bulk-delete-dialog">
          <DialogHeader>
            <DialogTitle>
              Delete {count} transaction{count === 1 ? '' : 's'}?
            </DialogTitle>
            <DialogDescription>{dateSpan} This cannot be undone.</DialogDescription>
          </DialogHeader>

          <div className="mt-3 space-y-1 text-sm">
            {splitCount > 0 && (
              <p>
                {splitCount} split line{splitCount === 1 ? '' : 's'} will also be deleted.
              </p>
            )}
            {receiptCount > 0 && (
              <p>
                {receiptCount} linked receipt{receiptCount === 1 ? '' : 's'} will be unlinked.
              </p>
            )}
            {stale && (
              <p role="alert" className="font-medium text-amber-700">
                These counts changed since you opened this confirmation. Review the updated counts and confirm again.
              </p>
            )}
          </div>

          <DialogFooter className="mt-4">
            <button
              type="button"
              onClick={onClose}
              disabled={deleting}
              className="rounded-lg border px-3 py-1.5 text-xs font-medium hover:bg-muted disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={onConfirm}
              disabled={deleting}
              data-testid="bulk-delete-confirm-btn"
              className="rounded-lg bg-red-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-red-700 disabled:opacity-50"
            >
              {deleting ? 'Deleting…' : `Delete ${count}`}
            </button>
          </DialogFooter>
        </div>
      </DialogContent>
    </Dialog>
  )
}
