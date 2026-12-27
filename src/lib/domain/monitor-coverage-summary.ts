import { isFullyBankReconciled, taxCloseCoverageLabel } from './coverage-tier'
import type { AccountObservedCoverage } from './observed-coverage'

/** Observed dates can describe bank records, never prove continuous coverage. */
export function monitorCoverageSummary(coverage: readonly AccountObservedCoverage[]): string {
  const parts: string[] = []
  function add(label: string, matches: (account: AccountObservedCoverage) => boolean) {
    const names = coverage.filter(matches).map(a => a.accountName)
    if (names.length) parts.push(`${label}: ${names.join(', ')}.`)
  }

  // Canonical evidence-status split (Slice D1): within the legacy
  // 'reconciled' tier, only a fully bank-reconciled breakdown may be called
  // bank-reconciled; attested-only and mixed scopes keep their own labels,
  // and legacy rows without a breakdown stay honestly unknown.
  const bankOnly = (a: AccountObservedCoverage) => a.statementIntervalTier === 'reconciled' && isFullyBankReconciled(a.statementEvidence)
  const attestedOnly = (a: AccountObservedCoverage) => a.statementIntervalTier === 'reconciled' &&
    !!a.statementEvidence && a.statementEvidence.months > 0 &&
    a.statementEvidence.ownerAttested === a.statementEvidence.months && a.statementEvidence.mismatched === 0
  const mixedCovered = (a: AccountObservedCoverage) => a.statementIntervalTier === 'reconciled' &&
    !!a.statementEvidence && !bankOnly(a) && !attestedOnly(a) &&
    a.statementEvidence.bankReconciled > 0 && a.statementEvidence.ownerAttested > 0 &&
    a.statementEvidence.unresolved === 0 && a.statementEvidence.mismatched === 0
  const legacyCovered = (a: AccountObservedCoverage) => a.statementIntervalTier === 'reconciled' && !a.statementEvidence

  add('Tax Close mismatch', a => a.statementIntervalTier === 'mismatched')
  add('Bank-reconciled in Tax Close', bankOnly)
  add('Owner-attested in Tax Close (none bank-reconciled)', attestedOnly)
  add('Covered in Tax Close (mixed bank-reconciled and owner-attested)', mixedCovered)
  add(taxCloseCoverageLabel, legacyCovered)
  add('Statement interval unknown (observed records only)', a =>
    a.statementIntervalTier === 'observed' && (a.statementIntervalUnknown || !a.statementInterval))
  add('Statement coverage basis unavailable', a => a.evidenceBasisUnavailable === true)
  add('Statement covers only part of the period', a =>
    a.statementIntervalTier === 'observed' && !a.statementIntervalUnknown && a.statementInterval?.source === 'header')
  add('Statement interval declared by the source', a => a.statementIntervalTier === 'source-declared')

  add('Observed bank records only', a => !a.statementIntervalTier && a.evidenceBasisUnavailable !== true && !a.hasZeroRowsInPeriod && !a.hasTrailingGap)
  add('No bank records in this period', a => a.hasZeroRowsInPeriod)
  add('Last bank record before period end', a => !a.hasZeroRowsInPeriod && a.hasTrailingGap)
  return parts.join(' ') || 'No accounts checked.'
}
