import Link from 'next/link'
import type { ReviewDetail } from '@/lib/domain/review-schemas'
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
        {coverage.map(account => (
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
            {account.hasTrailingGap && !account.hasZeroRowsInPeriod && (
              <p role="status" className="mt-1 text-amber-800">
                Possible gap at the end of the period — no records reach the period end. Add the missing statements if you have them.
              </p>
            )}
            <p className="mt-1 text-muted-foreground">
              Last import: {account.lastImportAt ? account.lastImportAt.slice(0, 10) : 'never'}. {account.reconciliationNote}
            </p>
          </div>
        ))}
      </div>
    </section>
  )
}
