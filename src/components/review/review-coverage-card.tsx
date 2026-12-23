import Link from 'next/link'
import type { ReviewDetail } from '@/lib/domain/review-schemas'
import { tierNote } from '@/lib/domain/coverage-tier'
import type { StatementEvidence } from './format'
import { button, card } from './styles'

type CoverageAccount = ReviewDetail['coverage'][number] & { evidence?: StatementEvidence }

export function ReviewCoverageCard({ coverage, reviewId }: {
  coverage: CoverageAccount[]
  reviewId: string
}) {
  const uploadHref = `/upload?reviewId=${encodeURIComponent(reviewId)}`
  const needsChecking = coverage.filter(account => {
    const tier = account.statementIntervalTier
    const evidence: StatementEvidence = account.evidence
      ?? (tier === 'mismatched' ? 'mismatched' : tier === 'source-declared' || tier === 'reconciled' ? 'full' : 'unverified')
    return evidence !== 'full'
  }).length
  return (
    <details id="coverage" className={card}>
      <summary className="flex min-h-11 cursor-pointer flex-wrap items-center justify-between gap-2">
        <span className="space-y-1">
          <h2 id="coverage-heading" tabIndex={-1} className="inline text-lg font-semibold outline-none">Statements</h2>
          {needsChecking > 0 && (
            <span className="block text-amber-800">
              {needsChecking} {needsChecking === 1 ? 'account needs' : 'accounts need'} checking
            </span>
          )}
        </span>
        <span className="text-muted-foreground">View</span>
      </summary>
      <div className="mt-3 space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <p className="text-muted-foreground">
            Selected accounts: {coverage.length}.
          </p>
          <Link className={button} href={uploadHref}>Add files</Link>
        </div>
        <div className="grid gap-3">
          {coverage.map(account => {
            const tier = account.statementIntervalTier
            const note = tier ? tierNote(tier, account.statementInterval ?? null) : null
            const evidence: StatementEvidence = account.evidence
              ?? (tier === 'mismatched' ? 'mismatched' : tier === 'source-declared' || tier === 'reconciled' ? 'full' : 'unverified')
            const observedRange = account.earliestTxDateInPeriod && account.latestTxDateInPeriod
              ? `Observed in period: ${account.earliestTxDateInPeriod} – ${account.latestTxDateInPeriod}.`
              : null
            const label = evidence === 'full' ? 'Covered' : evidence === 'mismatched' ? 'Statement mismatch' : 'Coverage unverified'
            return (
              <div key={account.accountId} className="min-w-0 rounded-lg border p-3">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <h3 className="font-medium">{account.accountName} · {account.currency}</h3>
                  <span className="text-muted-foreground">{account.rowCountInPeriod} {account.rowCountInPeriod === 1 ? 'entry' : 'entries'} in period</span>
                </div>
                <p role="status" className={evidence === 'full' ? 'mt-1' : 'mt-1 text-amber-800'}>{label}</p>
                {evidence === 'full' ? (
                  account.rowCountInPeriod === 0 || account.hasZeroRowsInPeriod ? (
                    <p className="mt-1">No bank records in this period; statement evidence covers it.</p>
                  ) : observedRange ? (
                    <p className="mt-1">{observedRange} Latest record overall: {account.latestTxDateOverall ?? 'none'}.</p>
                  ) : null
                ) : evidence === 'unverified' ? (
                  <>
                    {observedRange ? (
                      <p className="mt-1">{observedRange} Latest record overall: {account.latestTxDateOverall ?? 'none'}.</p>
                    ) : (
                      <p className="mt-1">No bank records observed</p>
                    )}
                    <p className="mt-1"><Link className="underline" href={uploadHref}>Upload a statement</Link></p>
                  </>
                ) : (
                  <>
                    {observedRange && <p className="mt-1">{observedRange}</p>}
                    <p className="mt-1"><Link className="underline" href="/tax-close">Resolve in Tax Close</Link></p>
                  </>
                )}
                {note && evidence === 'mismatched' ? (
                  <p role="alert" className="mt-1 text-amber-800">{note}</p>
                ) : note ? (
                  <p className="mt-1">{note}</p>
                ) : null}
                <p className="mt-1 text-muted-foreground">
                  Last import: {account.lastImportAt ? account.lastImportAt.slice(0, 10) : 'never'}. {account.reconciliationNote}
                </p>
              </div>
            )
          })}
        </div>
      </div>
    </details>
  )
}
