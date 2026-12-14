'use client'

/**
 * Legacy dashboard analyzer panel. The cross-currency `GET /api/agent/analyze`
 * endpoint was retired in Stage A; dashboard KPIs and charts are per-currency.
 * Kept as a lightweight placeholder so existing imports don't break.
 */
export function DashboardAnalyzer() {
  return (
    <div className="rounded-lg border bg-card p-4 space-y-1">
      <p className="text-sm font-medium">Agent analysis</p>
      <p className="text-xs text-muted-foreground">
        Dashboard summaries are now shown per currency in the KPI bar and charts above.
      </p>
    </div>
  )
}
