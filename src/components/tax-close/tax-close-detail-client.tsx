'use client'

import { useCallback, useState } from 'react'
import { ApiError, CloseStatus, taxApi } from './fmt'
import { ReconciliationSection } from './reconciliation-section'
import { SplitSection } from './split-section'
import { ReportSection } from './report-section'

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
          Status: <span className="font-medium">{status.status}</span> · {status.taxYear} ·{' '}
          {status.periods.length} periods · {status.counts.reconciled ?? 0} reconciled ·{' '}
          {status.counts.unverified ?? 0} unverified
        </p>
        <button type="button" onClick={refresh} className="text-xs underline">Refresh</button>
      </div>
      {refreshError && <p className="text-xs text-red-600" role="alert">{refreshError}</p>}

      <ReconciliationSection
        closeId={status.closeId}
        status={status}
        accounts={accounts}
        onChanged={refresh}
      />

      <div className="border-t my-2" />

      <SplitSection closeId={status.closeId} workspaces={workspaces} onChanged={refresh} />

      <div className="border-t my-2" />

      <ReportSection closeId={status.closeId} onChanged={refresh} />
    </div>
  )
}
