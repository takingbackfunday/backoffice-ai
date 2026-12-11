import Link from 'next/link'
import { reviewStages } from '@/lib/tax-close/review-progress'
import type { TaxHubData } from '@/lib/tax-hub/load'

function Badge({ children, tone = 'muted' }: { children: React.ReactNode; tone?: 'muted' | 'green' | 'amber' | 'red' }) {
  const styles = {
    muted: 'bg-stone-100 text-stone-700',
    green: 'bg-green-100 text-green-800',
    amber: 'bg-amber-100 text-amber-800',
    red: 'bg-red-100 text-red-800',
  } as const
  return (
    <span className={`inline-block rounded-full px-2 py-0.5 text-[11px] font-medium ${styles[tone]}`}>
      {children}
    </span>
  )
}

function StepShell({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="rounded-lg border bg-card p-4">
      <h3 className="mb-2 text-sm font-semibold">{title}</h3>
      {children}
    </section>
  )
}

export function TaxProgressSection({ data }: { data: TaxHubData }) {
  const { taxYear, intake, closes, accountsById, isTax1099Enabled, report1099, financialSets, isPeriodLocksEnabled, periodLock } = data

  const allPeriods = closes.flatMap((close) => close.periods)
  const reconciled = allPeriods.filter((p) => p.status === 'RECONCILED').length
  const unverified = allPeriods.filter((p) => p.status === 'UNVERIFIED').length
  const needsReview = allPeriods.filter((p) => p.status === 'NEEDS_REVIEW' || p.status === 'MISMATCHED').length

  return (
    <section aria-label="Tax progress" className="space-y-3">
      <h2 className="text-base font-semibold">Progress — {taxYear}</h2>

      <StepShell title="Step 1 — Tax Intake">
        {intake ? (
          <p className="flex flex-wrap items-center gap-2 text-sm">
            <Badge tone="green">Saved</Badge>
            <span className="text-muted-foreground">
              {intake.answerCount} saved answer{intake.answerCount === 1 ? '' : 's'} · updated {intake.updatedAt.slice(0, 10)}
            </span>
          </p>
        ) : (
          <p className="flex flex-wrap items-center gap-2 text-sm">
            <Badge>Not started</Badge>
            <span className="text-muted-foreground">Run via MCP to record intake answers for {taxYear}.</span>
          </p>
        )}
      </StepShell>

      <StepShell title="Step 2 — Bank Statement Verification">
        {closes.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No tax close for {taxYear} yet. <Link className="underline" href="/tax-close">Create one via MCP</Link> to start verification.
          </p>
        ) : (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
            <Badge tone={reconciled === allPeriods.length && allPeriods.length > 0 ? 'green' : 'muted'}>
              {reconciled} of {allPeriods.length} periods reconciled
            </Badge>
            <span className="text-muted-foreground">{unverified} unverified</span>
            <span className="text-muted-foreground">{needsReview} mismatched / needs review</span>
            {closes.map((close) => (
              <Link key={close.id} className="underline" href={`/tax-close/${close.id}`}>
                Open close
              </Link>
            ))}
          </div>
        )}
      </StepShell>

      <StepShell title="Step 3 — Tax Close Review & Handoff">
        {closes.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            Nothing to review yet. <Link className="underline" href="/tax-close">Go to Tax Close</Link>
          </p>
        ) : (
          <div className="space-y-3">
            {closes.map((close) => (
              <div key={close.id} className="rounded-md border p-3">
                <div className="mb-2 flex flex-wrap items-center gap-2 text-sm">
                  <Link className="font-medium underline" href={`/tax-close/${close.id}`}>
                    Tax close · {close.taxYear}
                  </Link>
                  <Badge tone={close.status === 'RECONCILED' ? 'green' : 'muted'}>{close.status}</Badge>
                  <span className="text-xs text-muted-foreground">
                    {close.accountIds.map((id) => accountsById[id] ?? id).join(', ') || 'No accounts'}
                  </span>
                </div>
                <ul className="space-y-1 text-sm">
                  {reviewStages.map((stage) => {
                    const saved = close.reviewSummary?.stages.find((row) => row.id === stage.id)
                    const live = close.liveReview?.stages.find((row) => row.stage === stage.id)
                    const livePending = live?.pending ?? 0
                    const reviewed = Boolean(saved?.reviewed) && livePending === 0
                    return (
                      <li key={stage.id} className="flex flex-wrap items-center gap-2">
                        <span>{stage.label}</span>
                        {reviewed ? (
                          <Badge tone="green">Reviewed</Badge>
                        ) : livePending > 0 ? (
                          <Badge tone="amber">Blocked: {livePending} live blocker{livePending === 1 ? '' : 's'}</Badge>
                        ) : (
                          <Badge>Open</Badge>
                        )}
                        {saved && saved.pending > 0 && (
                          <span className="text-xs text-muted-foreground">{saved.pending} item(s) pending</span>
                        )}
                      </li>
                    )
                  })}
                </ul>
              </div>
            ))}
          </div>
        )}
      </StepShell>

      {isTax1099Enabled && (
        <StepShell title="Step 4 — 1099 Readiness">
          {report1099?.error ? (
            <p className="text-sm text-amber-800">{report1099.error}</p>
          ) : report1099 ? (
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <Badge tone="green">{report1099.counts.READY} ready</Badge>
              <Badge tone="amber">
                {report1099.counts.MISSING_W9 + report1099.counts.MISSING_TIN + report1099.counts.MISSING_ADDRESS} missing W-9 / TIN / address
              </Badge>
              <Badge tone={report1099.counts.UNLINKED_PAYEE_REVIEW > 0 ? 'red' : 'muted'}>
                {report1099.counts.UNLINKED_PAYEE_REVIEW} unlinked payees
              </Badge>
              <span className="text-muted-foreground">{report1099.totals.rowCount} candidate row(s)</span>
              <Link className="underline" href={`/tax-1099?year=${taxYear}`}>Review 1099 readiness</Link>
              <a className="underline" href={`/api/finance/tax-1099/export?year=${taxYear}`}>Download 1099 CSV</a>
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">No report available for {taxYear}.</p>
          )}
        </StepShell>
      )}

      <StepShell title="Step 5 — Financial Statements & Period Lock">
        <div className="space-y-2 text-sm">
          {financialSets.length === 0 ? (
            <p className="text-muted-foreground">No financial statement sets for {taxYear}.</p>
          ) : (
            financialSets.map((set) => {
              const latest = set.snapshots[0]
              return (
                <p key={set.id} className="flex flex-wrap items-center gap-2">
                  <Link className="font-medium underline" href={`/financial-statements/${set.id}`}>{set.entityName}</Link>
                  <Badge>{latest ? `Rev ${latest.revision} · ${latest.isDraft ? 'Draft' : 'Issued'}` : set.status}</Badge>
                  <span className="text-muted-foreground">{set.status}</span>
                </p>
              )
            })
          )}
          <p className="text-muted-foreground">
            {isPeriodLocksEnabled
              ? periodLock
                ? `Period lock: locked through ${periodLock.lockedThroughDate}`
                : 'Period lock: unlocked'
              : 'Period lock feature is off.'}
          </p>
        </div>
      </StepShell>
    </section>
  )
}
