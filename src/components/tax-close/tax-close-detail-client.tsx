'use client'

import { useCallback, useState } from 'react'
import { useRouter } from 'next/navigation'
import { ApiError, CloseStatus, taxApi } from './fmt'
import { ReconciliationSection } from './reconciliation-section'
import { SplitSection } from './split-section'
import { ReportSection } from './report-section'
import { ReviewProgressSection } from './review-progress-section'

export function TaxCloseDetailClient({
  initialStatus, accounts, projects, initialPeriodId,
}: {
  initialStatus: CloseStatus
  accounts: { id: string; name: string }[]
  projects: { id: string; name: string }[]
  /** URL-preselected period id, validated server-side (Slice D3). */
  initialPeriodId?: string | null
}) {
  const router = useRouter()
  const [status, setStatus] = useState(initialStatus)
  const [refreshError, setRefreshError] = useState<string | null>(null)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const [deleting, setDeleting] = useState(false)
  // A URL-preselected period (`?periodId=`) lands with Bank statement
  // verification expanded so the read-only preview is visible on arrival.
  const [reconOpen, setReconOpen] = useState(Boolean(initialPeriodId))

  const refresh = useCallback(async () => {
    try {
      setStatus(await taxApi<CloseStatus>(`/api/finance/tax-close/${initialStatus.closeId}`))
    } catch (err) {
      setRefreshError(err instanceof ApiError ? err.message : 'Could not refresh the close status.')
    }
  }, [initialStatus.closeId])

  async function remove(force: boolean) {
    if (deleting) return
    setDeleting(true)
    setDeleteError(null)
    try {
      await taxApi(`/api/finance/tax-close/${initialStatus.closeId}${force ? '?force=true' : ''}`, { method: 'DELETE' })
      router.push('/tax-close')
    } catch (err) {
      if (err instanceof ApiError && err.status === 409 && !force) {
        if (window.confirm('This close has frozen snapshots. Delete the snapshots and the close permanently?')) {
          await remove(true)
          return
        }
      }
      setDeleteError(err instanceof ApiError ? err.message : 'Could not delete the close.')
    } finally {
      setDeleting(false)
    }
  }

  function confirmDelete() {
    if (window.confirm('Delete this tax close and all its dependent rows? This cannot be undone.')) {
      void remove(false)
    }
  }

  return (
    <div className="space-y-10 max-w-5xl">
      <div className="flex items-baseline justify-between gap-3 flex-wrap">
        <p className="text-xs text-muted-foreground">
          Close status: <span className="font-medium">{status.status}</span> · {status.taxYear}
        </p>
        <div className="flex items-center gap-3">
          <button type="button" onClick={refresh} className="text-xs underline">Refresh</button>
          <button
            type="button"
            onClick={confirmDelete}
            disabled={deleting}
            className="text-xs text-red-600 underline disabled:opacity-50"
          >
            {deleting ? 'Deleting…' : 'Delete close'}
          </button>
        </div>
      </div>
      {refreshError && <p className="text-xs text-red-600" role="alert">{refreshError}</p>}
      {deleteError && <p className="text-xs text-red-600" role="alert">{deleteError}</p>}

      <ReviewProgressSection key={status.closeId} closeId={status.closeId} reconciled={status.counts.reconciled ?? 0} periods={status.periods.length} />

      <div className="border-t my-2" />

      <SplitSection closeId={status.closeId} projects={projects} onChanged={refresh} />

      <div className="border-t my-2" />

      <ReportSection closeId={status.closeId} onChanged={refresh} />

      <details className="space-y-3" open={reconOpen} onToggle={event => setReconOpen(event.currentTarget.open)}>
        <summary className="cursor-pointer text-sm font-semibold">Bank statement verification</summary>
        <ReconciliationSection closeId={status.closeId} status={status} accounts={accounts} onChanged={refresh} initialPeriodId={initialPeriodId} />
      </details>
    </div>
  )
}
