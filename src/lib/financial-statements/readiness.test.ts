import { describe, expect, it } from 'vitest'
import { buildReadiness, ReadinessInput } from './readiness'
import { emptyBucketTotals } from './classify'
import {
  AccountInfo, BalanceAtResult, BalanceItemInput, BalanceSheet, DebtInput, Readiness, StatementRowInput,
} from './types'

// ── Fixtures ────────────────────────────────────────────────────────────────

const accounts: AccountInfo[] = [{ id: 'checking', name: 'Business Checking', kind: 'CASH', currency: 'USD' }]

function balance(anchorDate: string | null, daysFromAnchor: number, over: Partial<BalanceAtResult> = {}): BalanceAtResult {
  return {
    accountId: 'checking', date: '2026-06-30', balanceCents: 0,
    provenance: {
      anchorId: anchorDate ? `anchor-${anchorDate}` : null, anchorDate, rowsRolled: 0,
      daysFromAnchor, noAnchor: anchorDate === null,
    },
    ...over,
  }
}

function monthlyRows(): StatementRowInput[] {
  return ['01', '02', '03', '04', '05', '06'].map((month, index) => ({
    transactionId: `t${index}`, accountId: 'checking',
    date: `2026-${month}-${month === '06' ? '20' : '10'}`,
    amountCents: 1_000, description: 'activity', workspaceId: null,
    category: { id: 'c-rent', name: 'Rents received', statementRole: null, groupId: 'g-rent', groupName: 'Rental income', groupTaxType: 'income' },
    legacyLabel: null,
  }))
}

function emptySheet(over: Partial<BalanceSheet> = {}): BalanceSheet {
  return {
    asOfDate: '2026-06-30', openingDate: '2025-12-31',
    opening: {
      date: '2025-12-31', accounts: [], cashCents: 0, cardLiabilitiesCents: 0, fixedAssets: [],
      fixedAssetsNetCents: 0, otherAssets: [], otherAssetsCents: 0, debts: [], debtTotalCents: 0,
      depositsHeldCents: 0, otherLiabilities: [], otherLiabilitiesCents: 0,
      totalAssetsCents: 0, totalLiabilitiesCents: 0, netAssetsCents: 0,
    },
    accounts: [], cashCents: 0, cardLiabilitiesCents: 0,
    fixedAssets: [], fixedAssetsNetCents: 0, otherAssets: [], otherAssetsCents: 0,
    debts: [], debtTotalCents: 0, scheduleTotalCents: 0, depositsHeldCents: 0,
    otherLiabilities: [], otherLiabilitiesCents: 0, totalAssetsCents: 0, totalLiabilitiesCents: 0,
    netAssetsCents: 0, openingEquityCents: 0, netIncomeCents: 0, contributionsCents: 0, drawsCents: 0,
    expectedEquityCents: 0, unreconciledDifferenceCents: 0,
    attribution: {
      rollForwardCents: 0, transfersCents: 0, unclassifiedCents: 0, debtCents: 0, depositsCents: 0,
      fixedAssetsCents: 0, otherItemsCents: 0, totalCents: 0,
      subjects: { accounts: [], debts: [], properties: [], transactionIds: [] },
    },
    warnings: [],
    ...over,
  }
}

function readinessInput(over: Partial<ReadinessInput> = {}): ReadinessInput {
  return {
    scope: {
      entityName: 'GMAS Properties', basis: 'CASH', fiscalYear: 2026, asOfDate: '2026-06-30', currency: 'USD',
      accountIds: ['checking'], personalWorkspaceIds: [], comparatives: [], includeDepreciation: false,
    },
    today: '2026-07-05',
    accounts,
    rows: monthlyRows(),
    balances: [{ accountId: 'checking', opening: balance('2025-12-31', 0), closing: balance('2026-06-30', 0) }],
    anchorConflicts: [],
    rollForward: [],
    classifyWarnings: [],
    bucketTotals: emptyBucketTotals(),
    balanceSheet: emptySheet(),
    debts: [],
    balanceItems: [],
    properties: [],
    waivers: [],
    ...over,
  }
}

const readiness = (over: Partial<ReadinessInput> = {}): Readiness => buildReadiness(readinessInput(over))

const blockerCodes = (result: Readiness) => Object.values(result.steps).flatMap(step => step.blockers.map(blocker => blocker.code))

// ── Scope ───────────────────────────────────────────────────────────────────

describe('readiness — scope', () => {
  it('is ready on a complete, current set', () => {
    const result = readiness()
    expect(blockerCodes(result)).toEqual([])
    expect(result.ready).toBe(true)
    expect(result.nextActions).toEqual([])
  })

  it('blocks a missing entity name, an empty account list, a bad as-of date and a non-cash basis', () => {
    const result = readiness({
      scope: {
        ...readinessInput().scope, entityName: '', accountIds: [], asOfDate: '2026-06-15', basis: 'ACCRUAL',
      },
    })
    const blockers = result.steps.scope.blockers
    expect(blockers.map(blocker => blocker.subjectKey).sort()).toEqual(['accounts', 'as_of', 'basis', 'entity'])
    expect(blockers.every(blocker => blocker.waivable === false)).toBe(true)
    expect(result.ready).toBe(false)
  })

  it('blocks mixed currencies', () => {
    const result = readiness({
      accounts: [...accounts, { id: 'eur', name: 'EUR account', kind: 'CASH', currency: 'EUR' }],
    })
    expect(result.steps.scope.blockers.some(blocker => blocker.code === 'MULTI_CURRENCY')).toBe(true)
  })

  it('warns when the as-of date is more than 90 days old', () => {
    expect(readiness({ today: '2026-09-20' }).steps.scope.warnings.some(w => w.code === 'STALE_AS_OF')).toBe(false)
    expect(readiness({ today: '2026-11-01' }).steps.scope.warnings.some(w => w.code === 'STALE_AS_OF')).toBe(true)
  })
})

// ── Books: coverage and anchors ─────────────────────────────────────────────

describe('readiness — coverage (R1)', () => {
  it('flags an account with no rows at all and clears with a zero-activity waiver', () => {
    const result = readiness({ rows: [] })
    const gap = result.steps.books.blockers.find(blocker => blocker.code === 'COVERAGE_GAP')
    expect(gap?.subjectKey).toBe('checking')
    expect(gap?.waivable).toBe(true)
    const waived = readiness({
      rows: [],
      waivers: [{ code: 'COVERAGE_GAP', subjectKey: 'checking', explanation: 'Savings untouched, confirmed zero activity.', byUserId: 'user-1', at: '2026-07-01' }],
    })
    expect(waived.ready).toBe(true)
    expect(waived.steps.books.blockers[0].waived).toBe(true)
  })

  it('flags an interior month with no rows although later months have rows', () => {
    const rows = monthlyRows().filter(row => !row.date.startsWith('2026-02'))
    const result = readiness({ rows })
    const gap = result.steps.books.blockers.find(blocker => blocker.code === 'COVERAGE_GAP' && blocker.subjectKey === 'checking:2026-02')
    expect(gap).toBeDefined()
    expect(gap?.message).toContain('2026-02')
  })

  it('flags an account silent for more than 31 days before the as-of date', () => {
    const rows = monthlyRows().filter(row => row.date < '2026-04-01').map(row => ({ ...row, date: row.date < '2026-02-01' ? '2026-01-10' : '2026-03-10' }))
    const result = readiness({ rows })
    expect(result.steps.books.blockers.some(blocker => blocker.code === 'COVERAGE_GAP' && blocker.message.includes('no rows after'))).toBe(true)
  })
})

describe('readiness — anchors (R2)', () => {
  it('blocks when the opening anchor is missing or after the prior year-end', () => {
    const after = readiness({ balances: [{ accountId: 'checking', opening: balance('2026-01-31', 0), closing: balance('2026-06-30', 0) }] })
    expect(after.steps.books.blockers.some(blocker => blocker.code === 'ANCHOR_MISSING' && blocker.subjectKey === 'checking:opening')).toBe(true)
    const missing = readiness({ balances: [{ accountId: 'checking', opening: balance(null, 0), closing: balance('2026-06-30', 0) }] })
    expect(missing.steps.books.blockers.some(blocker => blocker.code === 'ANCHOR_MISSING' && blocker.subjectKey === 'checking:opening')).toBe(true)
    expect(missing.steps.books.blockers[0].waivable).toBe(false)
  })

  it('blocks a closing anchor more than 120 days away and warns between 31 and 120', () => {
    const far = readiness({ balances: [{ accountId: 'checking', opening: balance('2025-12-31', 0), closing: balance('2026-02-28', 122) }] })
    expect(far.steps.books.blockers.some(blocker => blocker.code === 'ANCHOR_MISSING' && blocker.subjectKey === 'checking:closing')).toBe(true)
    const warn = readiness({ balances: [{ accountId: 'checking', opening: balance('2025-12-31', 0), closing: balance('2026-05-20', 41) }] })
    expect(warn.steps.books.warnings.some(warning => warning.code === 'ANCHOR_FAR')).toBe(true)
  })

  it('reports anchor conflicts as blockers', () => {
    const result = readiness({ anchorConflicts: [{ accountId: 'checking', date: '2026-06-30', balancesCents: [100, 200] }] })
    expect(result.steps.books.blockers.some(blocker => blocker.code === 'ANCHOR_CONFLICT')).toBe(true)
  })
})

describe('readiness — roll-forward (R2)', () => {
  const check = {
    accountId: 'checking', from: '2025-12-31', to: '2026-06-30', openingCents: 0, activityCents: 100,
    expectedClosingCents: 100, actualClosingCents: 150, differenceCents: 50, ties: false, signSuspicion: false,
  }

  it('blocks a break with its dollar amount and waives with an explanation', () => {
    const result = readiness({ rollForward: [check] })
    const breaker = result.steps.books.blockers.find(blocker => blocker.code === 'ROLLFORWARD_BREAK')
    expect(breaker?.amountCents).toBe(50)
    expect(breaker?.waivable).toBe(true)
    const waived = readiness({
      rollForward: [check],
      waivers: [{ code: 'ROLLFORWARD_BREAK', subjectKey: 'checking:2025-12-31:2026-06-30', explanation: 'Bank fee pending.', byUserId: 'user-1', at: '2026-07-01' }],
    })
    expect(waived.ready).toBe(true)
  })

  it('adds the amount-sign hint when the difference is about twice the activity', () => {
    const result = readiness({ rollForward: [{ ...check, signSuspicion: true }] })
    expect(result.steps.books.blockers[0].message).toContain('amount sign')
  })
})

// ── Classify ────────────────────────────────────────────────────────────────

describe('readiness — classify (R3)', () => {
  it('blocks unclassified activity and transfer residuals, both waivable', () => {
    const buckets = emptyBucketTotals()
    buckets.UNCLASSIFIED = -7_000
    buckets.TRANSFER = -100_000
    const result = readiness({ bucketTotals: buckets })
    const unclassifiedBlocker = result.steps.classify.blockers.find(blocker => blocker.code === 'UNCLASSIFIED')
    expect(unclassifiedBlocker?.amountCents).toBe(7_000)
    expect(unclassifiedBlocker?.message).toContain('when waived')
    expect(unclassifiedBlocker?.message).not.toContain('$')
    const transfer = result.steps.classify.blockers.find(blocker => blocker.code === 'TRANSFER_RESIDUAL')
    expect(transfer?.amountCents).toBe(100_000)
    expect(transfer?.waivable).toBe(true)
    const waived = readiness({
      bucketTotals: buckets,
      waivers: [
        { code: 'UNCLASSIFIED', subjectKey: 'unclassified', explanation: 'Petty cash rows, immaterial.', byUserId: 'u', at: 'x' },
        { code: 'TRANSFER_RESIDUAL', subjectKey: '*', explanation: 'Money moved to personal accounts.', byUserId: 'u', at: 'x' },
      ],
    })
    expect(waived.ready).toBe(true)
  })

  it('blocks on unclassified line count even when opposite remainders net the bucket to zero', () => {
    const result = readiness({
      unclassified: { count: 2, absCents: 2_000 },
      partialMovementRemainders: { count: 0, absCents: 0 },
    })
    const blocker = result.steps.classify.blockers.find(entry => entry.code === 'UNCLASSIFIED')
    expect(blocker).toMatchObject({ amountCents: 2_000, lineCount: 2, waivable: true })
    expect(blocker?.message).toContain('when waived')
    expect(blocker?.message).not.toContain('$')
    expect(result.ready).toBe(false)
    const waived = readiness({
      unclassified: { count: 2, absCents: 2_000 },
      waivers: [{ code: 'UNCLASSIFIED', subjectKey: 'unclassified', explanation: 'Explained.', byUserId: 'u', at: 'x' }],
    })
    expect(waived.ready).toBe(true)
  })

  it('makes partial movement remainders non-waivable so they can never be signed away', () => {
    const result = readiness({
      unclassified: { count: 2, absCents: 2_000 },
      partialMovementRemainders: { count: 2, absCents: 2_000 },
      waivers: [{ code: 'UNCLASSIFIED', subjectKey: 'unclassified', explanation: 'Try to waive.', byUserId: 'u', at: 'x' }],
    })
    const blocker = result.steps.classify.blockers.find(entry => entry.code === 'UNCLASSIFIED')
    expect(blocker).toMatchObject({ code: 'UNCLASSIFIED', amountCents: 2_000, lineCount: 2, waivable: false, waived: false })
    expect(blocker?.message).toContain('cannot be waived')
    expect(blocker?.message).not.toContain('when waived')
    expect(blocker?.message).not.toContain('$')
    expect(blocker?.message).toContain('partial movement remainder')
    expect(result.ready).toBe(false)
    expect(result.nextActions.find(action => action.code === 'UNCLASSIFIED')).toBeDefined()
  })

  it('makes conflicting movement allocations non-waivable even under an old wildcard waiver', () => {
    const result = readiness({
      unclassified: { count: 1, absCents: 11_000 },
      conflictingMovementAllocations: { count: 1, absCents: 11_000 },
      waivers: [{ code: 'UNCLASSIFIED', subjectKey: '*', explanation: 'Old wildcard waiver.', byUserId: 'u', at: 'x' }],
    })
    const blocker = result.steps.classify.blockers.find(entry => entry.code === 'UNCLASSIFIED')
    expect(blocker).toMatchObject({ amountCents: 11_000, lineCount: 1, waivable: false, waived: false })
    expect(blocker?.message).toContain('conflicting movement allocation')
    expect(blocker?.message).toContain('cannot be waived')
    expect(blocker?.message).not.toContain('when waived')
    expect(blocker?.message).not.toContain('$')
    expect(result.ready).toBe(false)
  })

  it('derives conflict non-waivability from classifyWarnings when aggregates are absent', () => {
    const buckets = emptyBucketTotals()
    buckets.UNCLASSIFIED = 0 // signed net zero must not hide flagged lines in the fallback
    const result = readiness({
      bucketTotals: buckets,
      classifyWarnings: [
        { code: 'CONFLICTING_MOVEMENT_ALLOCATION', transactionId: 'conflict-1', subjectKey: 'conflict-1', amountCents: -11_000, message: 'conflict' },
        { code: 'PARTIAL_MOVEMENT_REMAINDER', transactionId: 'rem-1', subjectKey: 'rem-1', amountCents: 1_000, message: 'remainder' },
      ],
      waivers: [{ code: 'UNCLASSIFIED', subjectKey: '*', explanation: 'Old wildcard waiver.', byUserId: 'u', at: 'x' }],
    })
    const blocker = result.steps.classify.blockers.find(entry => entry.code === 'UNCLASSIFIED')
    expect(blocker).toMatchObject({ amountCents: 12_000, lineCount: 2, waivable: false, waived: false })
    expect(blocker?.message).toContain('conflicting movement allocation')
    expect(blocker?.message).toContain('partial movement remainder')
    expect(blocker?.message).not.toContain('when waived')
    expect(result.ready).toBe(false)
  })

  it('keeps the whole UNCLASSIFIED blocker non-waivable while any partial remainder is present', () => {
    const result = readiness({
      unclassified: { count: 3, absCents: 9_000 },
      partialMovementRemainders: { count: 1, absCents: 1_000 },
    })
    const blocker = result.steps.classify.blockers.find(entry => entry.code === 'UNCLASSIFIED')
    expect(blocker?.waivable).toBe(false)
    expect(blocker?.lineCount).toBe(3)
    expect(blocker?.amountCents).toBe(9_000)
  })
})

// ── Assets & debts ──────────────────────────────────────────────────────────

describe('readiness — assets and debts (R4, R5)', () => {
  const property = { workspaceId: 'prop-a', name: 'Duplex', purchasePriceCents: 1_000_000, purchaseDate: '2024-01-01' }
  const propertyRow = { ...monthlyRows()[0], workspaceId: 'prop-a' }

  it('flags an in-scope property with rows but no cost basis', () => {
    const result = readiness({ rows: [...monthlyRows(), propertyRow], properties: [property] })
    const blocker = result.steps.assets_debts.blockers.find(entry => entry.code === 'FIXED_ASSET_MISSING')
    expect(blocker?.subjectKey).toBe('prop-a')
    expect(blocker?.waivable).toBe(true)
    const withCost: BalanceItemInput[] = [{ id: 'cost', workspaceId: 'prop-a', kind: 'FIXED_ASSET_COST', label: 'Cost', date: '2024-01-01', amountCents: 1_000_000, evidence: null }]
    expect(readiness({ rows: [...monthlyRows(), propertyRow], properties: [property], balanceItems: withCost }).steps.assets_debts.blockers.filter(entry => entry.code === 'FIXED_ASSET_MISSING')).toEqual([])
  })

  const debt = (balances: DebtInput['balances']): DebtInput => ({
    id: 'debt-1', creditor: 'Wells Fargo', kind: 'MORTGAGE', workspaceId: 'prop-a', currency: 'USD',
    originalAmountCents: 1_000_000, originationDate: '2024-01-01', interestRatePct: 6, monthlyPaymentCents: 10_000,
    maturityDate: '2050-01-01', collateral: null, status: 'CURRENT', toBeRefinanced: false, balances,
  })

  it('blocks an active debt with no balance near the prior year-end or the as-of date', () => {
    const result = readiness({ debts: [debt([])] })
    const codes = result.steps.assets_debts.blockers.map(blocker => blocker.subjectKey)
    expect(codes).toEqual(['debt-1:opening', 'debt-1:closing'])
    expect(result.steps.assets_debts.blockers.every(blocker => blocker.waivable === false)).toBe(true)
  })

  it('accepts balances near both dates and warns when they are only within 120 days', () => {
    const near = readiness({ debts: [debt([
      { id: 'b-o', date: '2025-12-31', balanceCents: 900_000, evidence: null },
      { id: 'b-d', date: '2026-06-30', balanceCents: 850_000, evidence: null },
    ])] })
    expect(near.steps.assets_debts.blockers).toEqual([])
    const far = readiness({ debts: [debt([{ id: 'b-d', date: '2026-05-25', balanceCents: 850_000, evidence: null }])] })
    expect(far.steps.assets_debts.warnings.some(warning => warning.code === 'DEBT_BALANCE_FAR')).toBe(true)
  })

  it('ignores paid-off debts', () => {
    const result = readiness({ debts: [{ ...debt([]), status: 'PAID_OFF' }] })
    expect(result.steps.assets_debts.blockers).toEqual([])
  })
})

// ── Review and nextActions ──────────────────────────────────────────────────

describe('readiness — review and nextActions (R6)', () => {
  it('blocks a nonzero equity difference until it is waived with an explanation', () => {
    const result = readiness({ balanceSheet: emptySheet({ unreconciledDifferenceCents: -123_456 }) })
    const blocker = result.steps.review.blockers.find(entry => entry.code === 'EQUITY_DIFFERENCE')
    expect(blocker?.amountCents).toBe(123_456)
    expect(blocker?.waivable).toBe(true)
    expect(result.ready).toBe(false)
    const waived = readiness({
      balanceSheet: emptySheet({ unreconciledDifferenceCents: -123_456 }),
      waivers: [{ code: 'EQUITY_DIFFERENCE', subjectKey: 'equity', explanation: 'Timing of one deposit; see note 3.', byUserId: 'u', at: 'x' }],
    })
    expect(waived.ready).toBe(true)
    expect(waived.steps.review.blockers[0].waiverExplanation).toContain('Timing')
  })

  it('never waives a non-waivable blocker', () => {
    const result = readiness({
      balances: [{ accountId: 'checking', opening: balance(null, 0), closing: balance('2026-06-30', 0) }],
      waivers: [{ code: 'ANCHOR_MISSING', subjectKey: 'checking:opening', explanation: 'nope', byUserId: 'u', at: 'x' }],
    })
    expect(result.ready).toBe(false)
    expect(result.steps.books.blockers[0].waived).toBe(false)
  })

  it('orders nextActions by step then dollar impact and names the accounts', () => {
    const buckets = emptyBucketTotals()
    buckets.UNCLASSIFIED = -700_000
    const result = readiness({
      bucketTotals: buckets,
      balanceSheet: emptySheet({ unreconciledDifferenceCents: -1_000 }),
    })
    const steps = result.nextActions.map(action => action.step)
    expect(steps).toEqual(['classify', 'review'])
    const classify = result.nextActions.find(action => action.step === 'classify')
    expect(classify?.amountCents).toBe(700_000)
    expect(classify?.action).toContain('Classify')
  })

  it('aggregates repeated blockers and names the top subjects', () => {
    const result = readiness({ rows: [] })
    const action = result.nextActions.find(entry => entry.code === 'COVERAGE_GAP')
    expect(action?.reason).toContain('Business Checking')
  })
})
