'use client'

import { useCallback, useState } from 'react'
import { ApiError, CloseStatus, taxApi } from './fmt'
import { ReconciliationSection } from './reconciliation-section'
import { SplitSection } from './split-section'
import { ReportSection } from './report-section'
import { ReviewProgressSection } from './review-progress-section'

export function TaxCloseDetailClient({
  initialStatus, accounts, workspaces,
}: {
  initialStatus: CloseStatus
  accounts: { id: string; name: string }[]
  workspaces: { id: string; name: string }[]
}) {
  const [status, setStatus] = useState(initialStatus)
  const [refreshError, setRefreshError] = useState<string | null>(null)

  const refresh = useCallback(async () => {
    try {
      setStatus(await taxApi<CloseStatus>(`/api/finance/tax-close/${initialStatus.closeId}`))
    } catch (err) {
      setRefreshError(err instanceof ApiError ? err.message : 'Could not refresh the close status.')
    }
  }, [initialStatus.closeId])

  return (
    <div className="space-y-10 max-w-5xl">
      <div className="flex items-baseline justify-between gap-3 flex-wrap">
        <p className="text-xs text-muted-foreground">
          Close status: <span className="font-medium">{status.status}</span> · {status.taxYear}
        </p>
        <button type="button" onClick={refresh} className="text-xs underline">Refresh</button>
      </div>
      {refreshError && <p className="text-xs text-red-600" role="alert">{refreshError}</p>}

      <ReviewProgressSection key={status.closeId} closeId={status.closeId} reconciled={status.counts.reconciled ?? 0} periods={status.periods.length} />

      <div className="border-t my-2" />

      <SplitSection closeId={status.closeId} workspaces={workspaces} onChanged={refresh} />

      <div className="border-t my-2" />

      <ReportSection closeId={status.closeId} onChanged={refresh} />

      <details className="space-y-3">
        <summary className="cursor-pointer text-sm font-semibold">Bank statement verification</summary>
        <ReconciliationSection closeId={status.closeId} status={status} accounts={accounts} onChanged={refresh} />
      </details>
    </div>
  )
}
