import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StatementPeriodStatus } from '@/generated/prisma/client'
import { getObservedCoverage, isFullyBankReconciled, resolveCoverageTier, resolveStatementEvidence, scopeMonths, statementEvidenceNote, tierNote, type TierEvidence } from './observed-coverage'
import type { Tx } from './scope'
import { draftToHeaderData, headerSourceFromProfile } from './statement-header'

const scope = { accountIds: ['acc-1'], periodStart: '2026-12-01', periodEnd: '2026-12-31' }

const empty: TierEvidence = { headers: [], statementMonths: {} }

describe('scopeMonths', () => {
  it('lists every touched month inclusive', () => {
    expect(scopeMonths(scope)).toEqual(['2026-12'])
    expect(scopeMonths({ accountIds: [], periodStart: '2026-11-15', periodEnd: '2027-02-02' }))
      .toEqual(['2026-11', '2026-12', '2027-01', '2027-02'])
  })
})

describe('resolveCoverageTier', () => {
  it('falls back to observed with unknown when nothing is declared', () => {
    const resolved = resolveCoverageTier(scope, empty)
    expect(resolved).toEqual({ tier: 'observed', statementInterval: null, unknown: true })
  })

  it('upgrades to source-declared only when a header fully covers the scope', () => {
    const covering = { headers: [{ periodStart: '2026-12-01', periodEnd: '2026-12-31' }], statementMonths: {} }
    expect(resolveCoverageTier(scope, covering).tier).toBe('source-declared')
    const exact = { headers: [{ periodStart: '2026-12-05', periodEnd: '2026-12-20' }], statementMonths: {} }
    // Partial overlap is evidence (not unknown) but never coverage.
    const partial = resolveCoverageTier(scope, exact)
    expect(partial.tier).toBe('observed')
    expect(partial.unknown).toBe(false)
    expect(partial.statementInterval).toMatchObject({ tier: 'observed', source: 'header' })
  })

  it('upgrades to source-declared when adjacent headers union covers the scope', () => {
    const adjacent = { headers: [{ periodStart: '2026-12-01', periodEnd: '2026-12-15' }, { periodStart: '2026-12-16', periodEnd: '2026-12-31' }], statementMonths: {} }
    expect(resolveCoverageTier(scope, adjacent)).toEqual({ tier: 'source-declared', unknown: false,
      statementInterval: { tier: 'source-declared', periodStart: '2026-12-01', periodEnd: '2026-12-31', source: 'header' } })
  })

  it('upgrades to source-declared when overlapping headers union covers the scope', () => {
    const overlapping = { headers: [{ periodStart: '2026-11-28', periodEnd: '2026-12-10' }, { periodStart: '2026-12-05', periodEnd: '2027-01-02' }], statementMonths: {} }
    const resolved = resolveCoverageTier(scope, overlapping)
    expect(resolved.tier).toBe('source-declared')
    expect(resolved.statementInterval).toMatchObject({ periodStart: '2026-11-28', periodEnd: '2027-01-02', source: 'header' })
  })

  it('stays observed when the header union has a one-day gap', () => {
    const gapped = { headers: [{ periodStart: '2026-12-01', periodEnd: '2026-12-15' }, { periodStart: '2026-12-17', periodEnd: '2026-12-31' }], statementMonths: {} }
    expect(resolveCoverageTier(scope, gapped).tier).toBe('observed')
  })

  it('resolves the header union regardless of input order', () => {
    const headers = [{ periodStart: '2026-12-16', periodEnd: '2026-12-31' }, { periodStart: '2026-12-01', periodEnd: '2026-12-15' }]
    expect(resolveCoverageTier(scope, { headers, statementMonths: {} })).toEqual(resolveCoverageTier(scope, { headers: [...headers].reverse(), statementMonths: {} }))
    expect(resolveCoverageTier(scope, { headers, statementMonths: {} }).tier).toBe('source-declared')
  })

  it('treats a header that ends before the scope as unknown (no overlap)', () => {
    const before = { headers: [{ periodStart: '2026-11-01', periodEnd: '2026-11-30' }], statementMonths: {} }
    expect(resolveCoverageTier(scope, before)).toEqual({ tier: 'observed', statementInterval: null, unknown: true })
  })

  it.each(['2026-12-01', '2026-12-15'])('selects the same interval for tied headers starting %s in either order', periodStart => {
    const shorter = { periodStart, periodEnd: '2026-12-31' }
    const longer = { periodStart, periodEnd: '2027-01-05' }
    const resolve = (headers: TierEvidence['headers']) => resolveCoverageTier(scope, { headers, statementMonths: {} })
    expect(resolve([shorter, longer])).toEqual(resolve([longer, shorter]))
  })

  it('upgrades to reconciled only when every scope month is reconciled or attested', () => {
    const reconciled = { ...empty, statementMonths: { '2026-12': 'RECONCILED' as const } }
    expect(resolveCoverageTier(scope, reconciled).tier).toBe('reconciled')
    const attested = { ...empty, statementMonths: { '2026-12': 'OWNER_ATTESTED' as const } }
    expect(resolveCoverageTier(scope, attested).tier).toBe('reconciled')
    const unverified = { ...empty, statementMonths: { '2026-12': 'UNVERIFIED' as const } }
    expect(resolveCoverageTier(scope, unverified).tier).toBe('observed')
    const multi = { accountIds: ['acc-1'], periodStart: '2026-11-01', periodEnd: '2026-12-31' }
    const half = { ...empty, statementMonths: { '2026-11': 'RECONCILED' as const, '2026-12': 'NEEDS_REVIEW' as const } }
    // One uncovered month blocks the reconciled tier (no partial claims).
    expect(resolveCoverageTier(multi, half).tier).toBe('observed')
  })

  it('never masks a mismatch with a header (precedence)', () => {
    const evidence: TierEvidence = {
      headers: [{ periodStart: '2026-12-01', periodEnd: '2026-12-31' }],
      statementMonths: { '2026-12': 'MISMATCHED' },
    }
    const resolved = resolveCoverageTier(scope, evidence)
    expect(resolved.tier).toBe('mismatched')
    expect(resolved.statementInterval).toEqual({ tier: 'mismatched', periodStart: '2026-12-01', periodEnd: '2026-12-31', source: 'statement-period' })
  })

  it('prefers reconciled over source-declared', () => {
    const evidence: TierEvidence = {
      headers: [{ periodStart: '2026-12-01', periodEnd: '2026-12-31' }],
      statementMonths: { '2026-12': 'RECONCILED' },
    }
    expect(resolveCoverageTier(scope, evidence).tier).toBe('reconciled')
  })

  it('surfaces the widening note only for upgraded tiers and names the interval', () => {
    expect(tierNote('observed', null)).toBeNull()
    expect(tierNote('source-declared', { periodStart: '2026-12-01', periodEnd: '2026-12-31' })).toContain('2026-12-01 – 2026-12-31')
    expect(tierNote('source-declared', null)).not.toContain('reconciled in Tax Close for this interval')
    expect(tierNote('reconciled', null)).toContain('bank reconciliation, owner attestation, or both')
    expect(tierNote('mismatched', { periodStart: '2026-12-01', periodEnd: '2026-12-31' })).toContain('mismatch')
  })
})

describe('getObservedCoverage', () => {
  beforeEach(() => vi.stubEnv('STATEMENT_INTERVAL_COVERAGE_ENABLED', '1'))
  afterEach(() => vi.unstubAllEnvs())

  async function coverageFor(
    periods: { period: string; status: StatementPeriodStatus; closeId?: string; periodId?: string }[],
    atScope = scope,
    accountRow: Record<string, unknown> = { id: 'acc-1', name: 'Checking', currency: 'USD', lastImportAt: null },
  ) {
    const db = {
      account: { findMany: async () => [accountRow] },
      transaction: { groupBy: async () => [] },
      importStatementHeader: { findMany: async () => [] },
      statementPeriod: { findMany: async () => periods.map((p, i) => ({
        accountId: 'acc-1', period: p.period, status: p.status,
        closeId: p.closeId ?? `close-${i}`, id: p.periodId ?? `sp-${i}`,
      })) },
    } as unknown as Tx
    const [coverage] = await getObservedCoverage(db, 'user-1', atScope, '2026-12-31')
    return coverage
  }

  // Two closes can return the same account/month in either order.
  it.each([
    ['MISMATCHED', 'RECONCILED', 'mismatched'],
    ['RECONCILED', 'MISMATCHED', 'mismatched'],
    ['MISMATCHED', 'OWNER_ATTESTED', 'mismatched'],
    ['OWNER_ATTESTED', 'MISMATCHED', 'mismatched'],
    ['RECONCILED', 'UNVERIFIED', 'reconciled'],
    ['UNVERIFIED', 'RECONCILED', 'reconciled'],
    ['OWNER_ATTESTED', 'NEEDS_REVIEW', 'reconciled'],
    ['NEEDS_REVIEW', 'OWNER_ATTESTED', 'reconciled'],
  ] as const)('resolves overlapping closes (%s then %s) as %s', async (first, second, tier) => {
    const coverage = await coverageFor([first, second].map(status => ({ period: '2026-12', status })))
    expect(coverage).toMatchObject({
      statementIntervalTier: tier, statementIntervalUnknown: false,
      statementInterval: { tier, source: 'statement-period', periodStart: '2026-12-01', periodEnd: '2026-12-31' },
    })
  })

  it('merges competing closes per month and still requires every scoped month', async () => {
    const multi = { ...scope, periodStart: '2026-11-01' }
    const periods: { period: string; status: StatementPeriodStatus }[] = [
      { period: '2026-11', status: 'RECONCILED' },
      { period: '2026-11', status: 'UNVERIFIED' },
    ]
    const unknown = { statementIntervalTier: 'observed', statementIntervalUnknown: true }
    expect(await coverageFor(periods, multi)).toMatchObject(unknown)
    periods.push({ period: '2026-12', status: 'NEEDS_REVIEW' })
    expect(await coverageFor(periods, multi)).toMatchObject(unknown)
    periods.push({ period: '2026-12', status: 'OWNER_ATTESTED' })
    expect((await coverageFor(periods, multi)).statementIntervalTier).toBe('reconciled')
  })

  // Canonical evidence status (Slice D1): strict precedence makes a month
  // covered by both a reconciliation and an attestation count exactly once,
  // as bank-reconciled, regardless of which close is read first.
  it.each([
    ['RECONCILED', 'OWNER_ATTESTED'],
    ['OWNER_ATTESTED', 'RECONCILED'],
  ] as const)('counts %s + %s month once as bank-reconciled', async (first, second) => {
    const coverage = await coverageFor([
      { period: '2026-12', status: first, closeId: 'close-a', periodId: 'sp-a' },
      { period: '2026-12', status: second, closeId: 'close-b', periodId: 'sp-b' },
    ])
    expect(coverage.statementEvidence).toEqual({ months: 1, bankReconciled: 1, ownerAttested: 0, mismatched: 0, unresolved: 0 })
    expect(isFullyBankReconciled(coverage.statementEvidence)).toBe(true)
  })

  it('never presents an attested-only month as bank-reconciled (legacy tier preserved)', async () => {
    const coverage = await coverageFor([{ period: '2026-12', status: 'OWNER_ATTESTED' }])
    expect(coverage.statementIntervalTier).toBe('reconciled')
    expect(coverage.statementEvidence).toEqual({ months: 1, bankReconciled: 0, ownerAttested: 1, mismatched: 0, unresolved: 0 })
    expect(isFullyBankReconciled(coverage.statementEvidence)).toBe(false)
    expect(statementEvidenceNote(coverage.statementEvidence!)).toBe('1 of 1 month owner-attested; none bank-reconciled.')
  })

  it('counts absent months unresolved and conserves the month total', async () => {
    const multi = { ...scope, periodStart: '2026-11-01' }
    const coverage = await coverageFor([{ period: '2026-11', status: 'RECONCILED' }], multi)
    expect(coverage.statementEvidence).toEqual({ months: 2, bankReconciled: 1, ownerAttested: 0, mismatched: 0, unresolved: 1 })
    const { months, ...buckets } = coverage.statementEvidence!
    expect(Object.values(buckets).reduce((a, b) => a + b, 0)).toBe(months)
  })

  it('surfaces overlapping closes even when both closes agree, counting the month once', async () => {
    const coverage = await coverageFor([
      { period: '2026-12', status: 'RECONCILED', closeId: 'close-b', periodId: 'sp-b' },
      { period: '2026-12', status: 'RECONCILED', closeId: 'close-a', periodId: 'sp-a' },
    ])
    expect(coverage.statementEvidence).toEqual({ months: 1, bankReconciled: 1, ownerAttested: 0, mismatched: 0, unresolved: 0 })
    expect(coverage.overlappingCloses).toEqual([
      { closeId: 'close-a', periodId: 'sp-a', period: '2026-12', status: 'RECONCILED' },
      { closeId: 'close-b', periodId: 'sp-b', period: '2026-12', status: 'RECONCILED' },
    ])
    expect(coverage.mismatchedClose).toBeUndefined()
  })

  it('omits overlappingCloses when a single close covers the month', async () => {
    const coverage = await coverageFor([{ period: '2026-12', status: 'RECONCILED', closeId: 'close-a', periodId: 'sp-a' }])
    expect(coverage.overlappingCloses).toBeUndefined()
  })

  it('exposes the sole mismatched close so Review can link to it directly', async () => {
    const coverage = await coverageFor([{ period: '2026-12', status: 'MISMATCHED', closeId: 'close-a', periodId: 'sp-a' }])
    expect(coverage.mismatchedClose).toEqual({ closeId: 'close-a', periodId: 'sp-a', period: '2026-12', status: 'MISMATCHED' })
    expect(coverage.overlappingCloses).toBeUndefined()
  })

  it('withholds mismatchedClose when two closes cover the mismatched month (owner must choose)', async () => {
    const coverage = await coverageFor([
      { period: '2026-12', status: 'RECONCILED', closeId: 'close-a', periodId: 'sp-a' },
      { period: '2026-12', status: 'MISMATCHED', closeId: 'close-b', periodId: 'sp-b' },
    ])
    expect(coverage.statementIntervalTier).toBe('mismatched')
    expect(coverage.mismatchedClose).toBeUndefined()
    expect(coverage.overlappingCloses).toHaveLength(2)
  })

  it('carries archived/institution/hint display fields for lookalike accounts', async () => {
    const coverage = await coverageFor([], scope, {
      id: 'acc-1', name: 'Checking', currency: 'GBP', lastImportAt: null,
      archivedAt: new Date('2026-11-30T00:00:00.000Z'), type: 'CHECKING',
      bankAccountHint: '  ··1234 ', institution: { name: 'Monzo' },
    })
    expect(coverage).toMatchObject({
      archivedAt: '2026-11-30T00:00:00.000Z', institutionName: 'Monzo',
      bankAccountHint: '··1234', accountRef: '··1234',
    })
  })

  it('falls back to the id ref and nulls when no hint/institution/archival exist', async () => {
    const coverage = await coverageFor([], scope, {
      id: 'acc-1', name: 'Checking', currency: 'USD', lastImportAt: null,
      archivedAt: null, bankAccountHint: '   ', institution: undefined,
    })
    expect(coverage).toMatchObject({ archivedAt: null, institutionName: null, bankAccountHint: null, accountRef: '#acc-1' })
  })

  it('emits evidenceBasisUnavailable with flag off and no zero counts or tier fields', async () => {
    vi.stubEnv('STATEMENT_INTERVAL_COVERAGE_ENABLED', '0')
    const coverage = await coverageFor([
      { period: '2026-12', status: 'MISMATCHED', closeId: 'close-a', periodId: 'sp-a' },
      { period: '2026-12', status: 'RECONCILED', closeId: 'close-b', periodId: 'sp-b' },
    ])
    expect(coverage.evidenceBasisUnavailable).toBe(true)
    expect(coverage.statementEvidence).toBeUndefined()
    expect(coverage.statementIntervalTier).toBeUndefined()
    expect(coverage.statementInterval).toBeUndefined()
    expect(coverage.overlappingCloses).toBeUndefined()
    expect(coverage.mismatchedClose).toBeUndefined()
  })
})

describe('resolveStatementEvidence / statementEvidenceNote', () => {
  it('counts each resolved month once (headers never change counts)', () => {
    expect(resolveStatementEvidence(scope, {
      headers: [{ periodStart: '2026-12-01', periodEnd: '2026-12-31' }],
      statementMonths: { '2026-12': 'NEEDS_REVIEW' },
    })).toEqual({ months: 1, bankReconciled: 0, ownerAttested: 0, mismatched: 0, unresolved: 1 })
  })

  it.each([
    [{ months: 12, bankReconciled: 12, ownerAttested: 0, mismatched: 0, unresolved: 0 }, 'Bank-reconciled for all 12 months.'],
    [{ months: 12, bankReconciled: 0, ownerAttested: 12, mismatched: 0, unresolved: 0 }, '12 of 12 months owner-attested; none bank-reconciled.'],
    [{ months: 12, bankReconciled: 9, ownerAttested: 3, mismatched: 0, unresolved: 0 }, 'Covered: 9 months bank-reconciled, 3 months owner-attested.'],
    [{ months: 12, bankReconciled: 9, ownerAttested: 0, mismatched: 0, unresolved: 3 }, '9 months bank-reconciled, 3 months unresolved.'],
    [{ months: 12, bankReconciled: 9, ownerAttested: 2, mismatched: 1, unresolved: 0 }, '1 month mismatched in Tax Close. 9 months bank-reconciled, 2 months owner-attested.'],
    [{ months: 12, bankReconciled: 0, ownerAttested: 0, mismatched: 0, unresolved: 12 }, '12 months unresolved; no bank reconciliation recorded.'],
    [{ months: 0, bankReconciled: 0, ownerAttested: 0, mismatched: 0, unresolved: 0 }, 'Statement interval unknown; no bank reconciliation recorded.'],
  ])('renders %o as %s', (evidence, note) => {
    expect(statementEvidenceNote(evidence)).toBe(note)
  })

  it('reserves fully bank-reconciled strictly for all-bank scopes', () => {
    expect(isFullyBankReconciled({ months: 12, bankReconciled: 12, ownerAttested: 0, mismatched: 0, unresolved: 0 })).toBe(true)
    expect(isFullyBankReconciled({ months: 12, bankReconciled: 11, ownerAttested: 1, mismatched: 0, unresolved: 0 })).toBe(false)
    expect(isFullyBankReconciled({ months: 0, bankReconciled: 0, ownerAttested: 0, mismatched: 0, unresolved: 0 })).toBe(false)
    expect(isFullyBankReconciled(undefined)).toBe(false)
  })
})

describe('draftToHeaderData', () => {
  it('persists a complete declared interval with decimal-rounded amounts', () => {
    const data = draftToHeaderData({
      periodStart: '2026-12-01', periodEnd: '2026-12-31',
      declaredOpeningBalance: 1000, declaredClosingBalance: 2445.1,
      declaredTotals: { credits: 2000, debits: -555 },
    })
    expect(data).toMatchObject({
      declaredOpeningBalance: '1000.00', declaredClosingBalance: '2445.10',
      declaredTotals: { credits: 2000, debits: -555 },
    })
    expect((data as { periodStart: Date }).periodStart.toISOString()).toBe('2026-12-01T00:00:00.000Z')
  })

  it('persists nothing without a complete period (totals-only never stored)', () => {
    expect(draftToHeaderData({ declaredTotals: { credits: 1, debits: -1 } })).toBeNull()
    expect(draftToHeaderData({ periodStart: '2026-12-01' })).toBeNull()
    expect(draftToHeaderData(null)).toBeNull()
  })

  it('fails closed on malformed dates and inverted periods', () => {
    expect(() => draftToHeaderData({ periodStart: 'Dec', periodEnd: '2026-12-31' })).toThrowError()
    expect(() => draftToHeaderData({ periodStart: '2026-12-31', periodEnd: '2026-12-01' })).toThrowError()
  })
})

describe('headerSourceFromProfile', () => {
  it('maps excel to xlsx and defaults to csv', () => {
    expect(headerSourceFromProfile('excel')).toBe('xlsx')
    expect(headerSourceFromProfile('pdf')).toBe('pdf')
    expect(headerSourceFromProfile(undefined)).toBe('csv')
    expect(headerSourceFromProfile('csv')).toBe('csv')
  })
})
