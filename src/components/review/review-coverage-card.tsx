import Link from 'next/link'
import type { ReviewDetail } from '@/lib/domain/review-schemas'
import { isFullyBankReconciled, statementEvidenceNote, tierNote } from '@/lib/domain/coverage-tier'
import { OBSERVED_SCOPE_LIMIT, SCOPE_LIMIT_BATCH_ID, SCOPE_LIMIT_MESSAGE, type ScopedCheck, type ScopedStatementChecks } from '@/lib/source-statements/check'
import type { StatementEvidence } from './format'
import { button, card } from './styles'

/** Plain display text only: control/format characters never reach the owner UI raw. */
function sanitizeText(value: string): string {
  return value.replace(/[\p{Cc}\p{Cf}]/gu, ' ').replace(/\s+/g, ' ').trim()
}

function checkHeading(status: ScopedCheck['status']): string {
  switch (status) {
    case 'pass': return 'Bank check passed'
    case 'difference':
    case 'internal_mismatch': return 'Bank check found differences'
    case 'unavailable': return 'Bank check unavailable'
    case 'failed': return 'Bank check failed'
  }
}

function basisText(check: Exclude<ScopedCheck, { status: 'failed' }>): string {
  switch (check.basis) {
    case 'DECLARED_PERIOD':
      return check.from && check.to
        ? `Declared statement period: ${check.from} to ${check.to}.`
        : 'Declared statement period.'
    case 'OBSERVED_SPAN':
      return `${check.limit || OBSERVED_SCOPE_LIMIT}${check.from && check.to ? ` Observed rows: ${check.from} to ${check.to}.` : ''}`
    case 'UNKNOWN':
      return 'Basis unavailable: no usable statement period is available for this check.'
  }
}

function countsText(check: Exclude<ScopedCheck, { status: 'failed' }>): string {
  const parts: string[] = []
  if (check.status !== 'unavailable') parts.push(`Matched ${check.matched}`)
  if (check.missing.length) parts.push(`Statement-only ${check.missing.length}`)
  if (check.changed.length) parts.push(`Changed ${check.changed.length}`)
  if (check.extra.length) parts.push(`Ledger-only ${check.extra.length}`)
  if (check.groups.length) parts.push(`Excess groups ${check.groups.length}`)
  if (check.discrepancies.length) parts.push(`Internal discrepancies ${check.discrepancies.length}`)
  return parts.join(' · ')
}

/**
 * F4 separate read-only automatic bank check note. It never alters the
 * formal coverage tier/label above, is silent with zero deliveries, and
 * only ever reaches the owner UI (MCP strips `sourceChecks` upstream).
 */
function AutomaticBankCheckNote({ sourceChecks }: { sourceChecks: ScopedStatementChecks }) {
  const enc = encodeURIComponent
  return (
    <section aria-label="Automatic bank check (read-only)" className="space-y-2 rounded-lg border p-3">
      <h3 className="font-medium">Automatic bank check (read-only)</h3>
      {sourceChecks.checks.map((check, index) => (
        <div key={`${check.batchId}-${index}`} className="space-y-0.5">
          <p className="font-medium">
            {checkHeading(check.status)}
            {check.deliveryCount > 1 ? ` ×${check.deliveryCount} deliveries` : ''}
          </p>
          <p className="text-muted-foreground">
            <time dateTime={check.asOf}>As of {check.asOf.slice(0, 16).replace('T', ' ')} UTC</time>
          </p>
          {check.status === 'failed' && check.batchId === SCOPE_LIMIT_BATCH_ID && <p>{SCOPE_LIMIT_MESSAGE}</p>}
          {check.status !== 'failed' && (
            <>
              <p>{sanitizeText(basisText(check))}</p>
              {check.limit && check.basis !== 'OBSERVED_SPAN' && <p>{sanitizeText(check.limit)}</p>}
              {countsText(check) && <p>{countsText(check)}</p>}
              {check.from && check.to && (
                <p>
                  <Link
                    className="underline"
                    href={`/transactions?accountId=${enc(check.accountId)}&dateFrom=${enc(check.from)}&dateTo=${enc(check.to)}`}
                  >
                    Open full statement period ({check.from} to {check.to})
                  </Link>
                </p>
              )}
            </>
          )}
        </div>
      ))}
    </section>
  )
}

type CoverageAccount = ReviewDetail['coverage'][number] & { evidence?: StatementEvidence }

const STATUS_TEXT: Record<string, string> = {
  RECONCILED: 'bank-reconciled',
  OWNER_ATTESTED: 'owner-attested',
  MISMATCHED: 'mismatched',
  NEEDS_REVIEW: 'needs review',
  UNVERIFIED: 'unverified',
}

export function ReviewCoverageCard({ coverage, reviewId, periodStart, periodEnd, sourceChecks }: {
  coverage: CoverageAccount[]
  reviewId: string
  periodStart?: string
  periodEnd?: string
  sourceChecks?: ScopedStatementChecks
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
        {sourceChecks && sourceChecks.checks.length > 0 && <AutomaticBankCheckNote sourceChecks={sourceChecks} />}
      </div>
    </details>
  )
}
