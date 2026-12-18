import { taxCloseCoverageLabel } from './coverage-tier'
import type { AccountObservedCoverage } from './observed-coverage'

/** Observed dates can describe bank records, never prove continuous coverage. */
export function monitorCoverageSummary(coverage: readonly AccountObservedCoverage[]): string {
  const parts: string[] = []
  function add(label: string, matches: (account: AccountObservedCoverage) => boolean) {
    const names = coverage.filter(matches).map(a => a.accountName)
    if (names.length) parts.push(`${label}: ${names.join(', ')}.`)
  }

  add('Tax Close mismatch', a => a.statementIntervalTier === 'mismatched')
  add('Statement interval unknown (observed records only)', a =>
    a.statementIntervalTier === 'observed' && (a.statementIntervalUnknown || !a.statementInterval))
  add('Statement covers only part of the period', a =>
    a.statementIntervalTier === 'observed' && !a.statementIntervalUnknown && a.statementInterval?.source === 'header')
  add('Statement interval declared by the source', a => a.statementIntervalTier === 'source-declared')
  add(taxCloseCoverageLabel, a => a.statementIntervalTier === 'reconciled')

  add('Observed bank records only', a => !a.statementIntervalTier && !a.hasZeroRowsInPeriod && !a.hasTrailingGap)
  add('No bank records in this period', a => a.hasZeroRowsInPeriod)
  add('Last bank record before period end', a => !a.hasZeroRowsInPeriod && a.hasTrailingGap)
  return parts.join(' ') || 'No accounts checked.'
}
