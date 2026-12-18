import Link from 'next/link'
import type { ReviewDetail } from '@/lib/domain/review-schemas'
import { tierNote } from '@/lib/domain/coverage-tier'
import { button, card } from './styles'

export function ReviewCoverageCard({ coverage, reviewId }: {
  coverage: ReviewDetail['coverage']
  reviewId: string
}) {
  return (
    <section id="coverage" aria-labelledby="coverage-heading" className={card}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <h2 id="coverage-heading" className="text-lg font-semibold">Observed dates</h2>
          <p className="text-muted-foreground">
            Selected accounts: {coverage.length}. Observed dates come from bank records, not a full statement reconciliation.
          </p>
        </div>
        <Link className={button} href={`/upload?reviewId=${encodeURIComponent(reviewId)}`}>Add files</Link>
      </div>
      <div className="grid gap-3">
        {coverage.map(account => {
          const tier = account.statementIntervalTier
          const note = tier ? tierNote(tier, account.statementInterval ?? null) : null
          const intervalCovers = tier === 'source-declared' || tier === 'reconciled'
          return (
          <div key={account.accountId} className="min-w-0 rounded-lg border p-3">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h3 className="font-medium">{account.accountName} · {account.currency}</h3>
              <span className="text-muted-foreground">{account.rowCountInPeriod} entries in period</span>
            </div>
            {account.hasZeroRowsInPeriod ? (
              <p role="status" className="mt-1 text-amber-800">No bank records in this period. Check that this account was imported.</p>
            ) : (
              <p className="mt-1">
                Observed in period: {account.earliestTxDateInPeriod} – {account.latestTxDateInPeriod}.
                Latest record overall: {account.latestTxDateOverall ?? 'none'}.
              </p>
            )}
            {note && tier === 'mismatched' ? (
              <p role="alert" className="mt-1 text-amber-800">{note}</p>
            ) : note ? (
              <p className="mt-1">{note}</p>
            ) : account.statementIntervalUnknown ? (
              <p className="mt-1 text-muted-foreground">No statement evidence for this interval yet — coverage is observed only.</p>
            ) : null}
            {account.hasTrailingGap && !account.hasZeroRowsInPeriod && !intervalCovers && (
              <p role="status" className="mt-1 text-amber-800">
                Possible gap at the end of the period — no records reach the period end. Add the missing statements if you have them.
              </p>
            )}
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
