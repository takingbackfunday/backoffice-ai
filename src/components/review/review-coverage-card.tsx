import Link from 'next/link'
import type { ReviewDetail } from '@/lib/domain/review-schemas'
import { isFullyBankReconciled, statementEvidenceNote, tierNote } from '@/lib/domain/coverage-tier'
import type { StatementEvidence } from './format'
import { button, card } from './styles'

type CoverageAccount = ReviewDetail['coverage'][number] & { evidence?: StatementEvidence }

const STATUS_TEXT: Record<string, string> = {
  RECONCILED: 'bank-reconciled',
  OWNER_ATTESTED: 'owner-attested',
  MISMATCHED: 'mismatched',
  NEEDS_REVIEW: 'needs review',
  UNVERIFIED: 'unverified',
}

export function ReviewCoverageCard({ coverage, reviewId, periodStart, periodEnd }: {
  coverage: CoverageAccount[]
  reviewId: string
  periodStart?: string
  periodEnd?: string
}) {
  const enc = encodeURIComponent
  const uploadHref = `/upload?reviewId=${enc(reviewId)}`
  const returnTo = `/review/${reviewId}`
  const needsChecking = coverage.filter(account => {
    const tier = account.statementIntervalTier
    const evidence: StatementEvidence = account.evidence
      ?? (tier === 'mismatched' ? 'mismatched' : tier === 'source-declared' || tier === 'reconciled' ? 'full' : 'unverified')
    return evidence !== 'full'
  }).length
  // Statement uploads are only offered for accounts that could use them:
  // never when the evidence basis is disabled, never for archived accounts.
  const canUploadAny = coverage.some(account => account.evidenceBasisUnavailable !== true && account.archivedAt == null)
  const transactionsHref = (accountId: string) =>
    `/transactions?accountId=${enc(accountId)}` +
    `${periodStart ? `&dateFrom=${enc(periodStart)}` : ''}${periodEnd ? `&dateTo=${enc(periodEnd)}` : ''}` +
    `&returnTo=${enc(returnTo)}`
  const uploadHrefFor = (accountId: string) => `/upload?reviewId=${enc(reviewId)}&accountId=${enc(accountId)}`
  const taxCloseHref = (ref: { closeId: string; periodId: string }) =>
    `/tax-close/${enc(ref.closeId)}?periodId=${enc(ref.periodId)}&returnTo=${enc(returnTo)}`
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
          {canUploadAny && <Link className={button} href={uploadHref}>Add files</Link>}
        </div>
        <div className="grid gap-3">
          {coverage.map(account => {
            const tier = account.statementIntervalTier
            const breakdown = account.statementEvidence
            // The legacy reconciled note says the exact basis is unavailable;
            // once a breakdown exists it replaces that note (never both).
            const note = tier && !(tier === 'reconciled' && breakdown) ? tierNote(tier, account.statementInterval ?? null) : null
            const evidence: StatementEvidence = account.evidence
              ?? (tier === 'mismatched' ? 'mismatched' : tier === 'source-declared' || tier === 'reconciled' ? 'full' : 'unverified')
            const basisUnavailable = account.evidenceBasisUnavailable === true
            const archived = account.archivedAt != null
            const observedRange = account.earliestTxDateInPeriod && account.latestTxDateInPeriod
              ? `Observed in period: ${account.earliestTxDateInPeriod} – ${account.latestTxDateInPeriod}.`
              : null
            const label = basisUnavailable ? 'Basis unavailable'
              : evidence === 'full' ? (isFullyBankReconciled(breakdown) ? 'Bank-reconciled' : 'Covered')
              : evidence === 'mismatched' ? 'Statement mismatch' : 'Coverage unverified'
            const displayRef = account.bankAccountHint?.trim() || account.accountRef
            // `reviewDetail` labels duplicate names with institution/ref
            // already embedded; don't repeat a segment the name carries.
            const refToken = displayRef?.replace(/^#/, '')
            const headerParts = [
              account.accountName,
              account.institutionName && !account.accountName.includes(account.institutionName) ? account.institutionName : null,
              account.currency,
              displayRef && !account.accountName.includes(displayRef) && !(refToken && account.accountName.includes(refToken)) ? displayRef : null,
            ].filter(Boolean)
            const overlapGroups = new Map<string, NonNullable<CoverageAccount['overlappingCloses']>>()
            for (const close of account.overlappingCloses ?? []) {
              overlapGroups.set(close.period, [...(overlapGroups.get(close.period) ?? []), close])
            }
            return (
              <div key={account.accountId} className="min-w-0 rounded-lg border p-3">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <h3 className="font-medium">
                    <Link className="underline-offset-2 hover:underline" href={transactionsHref(account.accountId)}>
                      {headerParts[0]}
                    </Link>
                    {headerParts.length > 1 ? ` · ${headerParts.slice(1).join(' · ')}` : ''}
                  </h3>
                  <span className="text-muted-foreground">{account.rowCountInPeriod} {account.rowCountInPeriod === 1 ? 'entry' : 'entries'} in period</span>
                </div>
                <p role="status" className={evidence === 'full' && !basisUnavailable ? 'mt-1' : 'mt-1 text-amber-800'}>{label}</p>
                {breakdown && !basisUnavailable && <p className="mt-1">{statementEvidenceNote(breakdown)}</p>}
                {archived && <p className="mt-1">Archived account — restore in Bank Accounts before importing.</p>}
                {basisUnavailable ? (
                  <>
                    {observedRange ? (
                      <p className="mt-1">{observedRange} Latest record overall: {account.latestTxDateOverall ?? 'none'}.</p>
                    ) : (
                      <p className="mt-1">No bank records observed</p>
                    )}
                    <p className="mt-1">Statement coverage evidence is disabled in this environment.</p>
                  </>
                ) : evidence === 'full' ? (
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
                    {!archived && <p className="mt-1"><Link className="underline" href={uploadHrefFor(account.accountId)}>Upload a statement</Link></p>}
                  </>
                ) : (
                  <>
                    {observedRange && <p className="mt-1">{observedRange}</p>}
                    {(account.mismatchedClose || !overlapGroups.size) && (
                      <p className="mt-1">
                        <Link className="underline" href={account.mismatchedClose ? taxCloseHref(account.mismatchedClose) : '/tax-close'}>
                          Resolve in Tax Close
                        </Link>
                      </p>
                    )}
                  </>
                )}
                {[...overlapGroups].map(([period, closes]) => (
                  <div key={period} className="mt-1">
                    <p>Multiple Tax Closes cover {period} — choose a close before viewing close-specific figures.</p>
                    <ul className="mt-0.5 list-disc space-y-0.5 pl-5">
                      {closes.map(close => (
                        <li key={close.periodId}>
                          <Link className="underline" href={taxCloseHref(close)}>
                            Tax Close {close.closeId.slice(-6)} for {period} ({STATUS_TEXT[close.status] ?? close.status})
                          </Link>
                        </li>
                      ))}
                    </ul>
                  </div>
                ))}
                {note && evidence === 'mismatched' && !basisUnavailable ? (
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
