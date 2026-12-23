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
  return (
    <section id="coverage" aria-labelledby="coverage-heading" className={card}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <h2 id="coverage-heading" className="text-lg font-semibold">Statements</h2>
          <p className="text-muted-foreground">
            Selected accounts: {coverage.length}.
          </p>
        </div>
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
              <span className="text-muted-foreground">{account.rowCountInPeriod} entries in period</span>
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
    </section>
  )
}
