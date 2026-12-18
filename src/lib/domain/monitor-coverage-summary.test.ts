import { expect, it } from 'vitest'
import type { AccountObservedCoverage } from './observed-coverage'
import { monitorCoverageSummary } from './monitor-coverage-summary'

function account(name: string, extra: Partial<AccountObservedCoverage> = {}): AccountObservedCoverage {
  return {
    accountId: name, accountName: name, currency: 'USD', rowCountInPeriod: 1,
    earliestTxDateInPeriod: '2026-12-31', latestTxDateInPeriod: '2026-12-31', latestTxDateOverall: '2026-12-31',
    lastImportAt: null, hasZeroRowsInPeriod: false, hasTrailingGap: false, reconciliationNote: '',
    ...extra,
  }
}

it('describes only observed bank records when statement coverage is off', () => {
  const summary = monitorCoverageSummary([account('Checking')])
  expect(summary).toMatch(/observed bank records only: Checking/i)
  expect(summary).not.toMatch(/statement|complete|no gaps|reconciled/i)
})

it('distinguishes an empty account from records stopping early without implying missing transactions', () => {
  const summary = monitorCoverageSummary([
    account('Savings', { rowCountInPeriod: 0, earliestTxDateInPeriod: null, latestTxDateInPeriod: null,
      latestTxDateOverall: null, hasZeroRowsInPeriod: true, hasTrailingGap: true }),
    account('Checking', { hasTrailingGap: true, earliestTxDateInPeriod: '2026-12-05', latestTxDateInPeriod: '2026-12-05' }),
  ])
  expect(summary).toContain('No bank records in this period: Savings.')
  expect(summary).toContain('Last bank record before period end: Checking.')
  expect(summary).not.toMatch(/missing|incomplete/i)
})

it('leads with mismatches and attributes each level of statement evidence to the right accounts', () => {
  const summary = monitorCoverageSummary([
    account('Bank A', { statementIntervalTier: 'reconciled' }),
    account('Bank B', { statementIntervalTier: 'source-declared' }),
    account('Bank C', { statementIntervalTier: 'observed', statementIntervalUnknown: true, statementInterval: null }),
    account('Bank D', { statementIntervalTier: 'observed', statementIntervalUnknown: false,
      statementInterval: { tier: 'observed', source: 'header', periodStart: '2026-12-20', periodEnd: '2026-12-31' } }),
    account('Bank E', { statementIntervalTier: 'mismatched' }),
  ])
  expect(summary).toMatch(/^Tax Close mismatch: Bank E\./)
  expect(summary).toContain('Covered in Tax Close by bank reconciliation, owner attestation, or both: Bank A.')
  expect(summary).toMatch(/declared by the source: Bank B\./)
  expect(summary).toMatch(/unknown[^.]*: Bank C\./)
  expect(summary).toMatch(/only part of the period: Bank D\./)
})
