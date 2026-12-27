import { describe, expect, it } from 'vitest'
import { buildStatementsPreview, StatementsEngineInput } from './preview'
import { AccountInfo, CategoryGroupInfo, MovementMatchInput, StatementRowInput } from './types'
import { priorPeriodRanges, varianceBasisPoints } from './comparative-pnl'

// ── A complete, ready-to-issue month-end fixture ────────────────────────────
// checking only; January rent, February insurance, a March owner draw, one
// duplex with cost basis and depreciation, and one lease deposit held all
// period. Everything ties: Δ = 0 and no blockers.

const groups: CategoryGroupInfo[] = [
  { id: 'g-rent', name: 'Rental income', sortOrder: 0, taxType: 'income', scheduleRef: 'E' },
  { id: 'g-ins', name: 'Insurance', sortOrder: 1, taxType: 'expense', scheduleRef: 'C,E' },
  { id: 'g-nd', name: 'Transfers & non-deductible', sortOrder: 20, taxType: 'non_deductible', scheduleRef: 'none' },
]

const cats = {
  rent: { id: 'c-rent', name: 'Rents received', statementRole: null, groupId: 'g-rent', groupName: 'Rental income', groupTaxType: 'income' as const },
  insurance: { id: 'c-ins', name: 'Property insurance', statementRole: null, groupId: 'g-ins', groupName: 'Insurance', groupTaxType: 'expense' as const },
  draw: { id: 'c-draw', name: "Owner's draw / distribution", statementRole: 'OWNER_DRAW' as const, groupId: 'g-nd', groupName: 'Transfers & non-deductible', groupTaxType: 'non_deductible' as const },
}

const accounts: AccountInfo[] = [{ id: 'checking', name: 'Business Checking', kind: 'CASH', currency: 'USD' }]

function row(transactionId: string, date: string, amountCents: number, category: StatementRowInput['category'], workspaceId: string | null = null): StatementRowInput {
  return { transactionId, accountId: 'checking', date, amountCents, category, workspaceId, description: transactionId, legacyLabel: null }
}

const input: StatementsEngineInput = {
  scope: {
    entityName: 'GMAS Properties', basis: 'CASH', fiscalYear: 2026, asOfDate: '2026-03-31', currency: 'USD',
    accountIds: ['checking'], personalWorkspaceIds: ['personal'], comparatives: ['PRIOR_YTD', 'PRIOR_FY'], includeDepreciation: true,
  },
  today: '2026-04-10',
  accounts,
  groups,
  rows: [
    row('rent-jan', '2026-01-05', 250_000, cats.rent, 'prop-a'),
    row('insurance-feb', '2026-02-10', -50_000, cats.insurance, 'prop-a'),
    row('draw-mar', '2026-03-05', -20_000, cats.draw, 'personal'),
  ],
  balanceRows: [
    row('rent-jan', '2026-01-05', 250_000, cats.rent, 'prop-a'),
    row('insurance-feb', '2026-02-10', -50_000, cats.insurance, 'prop-a'),
    row('draw-mar', '2026-03-05', -20_000, cats.draw, 'personal'),
  ],
  anchors: [
    { id: 'ck-o', accountId: 'checking', date: '2025-12-31', balanceCents: 100_000, source: 'STATEMENT', evidence: 'Dec 2025 statement' },
    { id: 'ck-d', accountId: 'checking', date: '2026-03-31', balanceCents: 280_000, source: 'STATEMENT', evidence: 'Mar 2026 statement' },
  ],
  debts: [],
  balanceItems: [
    { id: 'cost', workspaceId: 'prop-a', kind: 'FIXED_ASSET_COST', label: 'Purchase price', date: '2024-06-01', amountCents: 1_000_000, evidence: 'Closing statement' },
    { id: 'acc-o', workspaceId: 'prop-a', kind: 'ACCUMULATED_DEPRECIATION', label: 'Accumulated', date: '2025-12-31', amountCents: 50_000, evidence: '2025 Form 4562' },
    { id: 'acc-d', workspaceId: 'prop-a', kind: 'ACCUMULATED_DEPRECIATION', label: 'Accumulated', date: '2026-03-31', amountCents: 60_000, evidence: null },
  ],
  properties: [{ workspaceId: 'prop-a', name: 'Duplex', purchasePriceCents: 1_000_000, purchaseDate: '2024-06-01' }],
  leases: [{ id: 'lease-1', workspaceId: 'prop-a', startDate: '2025-06-01', endDate: '2026-12-31', status: 'ACTIVE', securityDepositCents: 30_000 }],
  waivers: [],
}

describe('comparative columns and deposit adjustments', () => {
  it('keeps prior rows out of current readiness and shows expense increases as positive variances', () => {
    const priorBad = row('prior-uncat', '2025-01-04', -50, null)
    const priorExpense = row('prior-insurance', '2025-02-05', -10_000, cats.insurance, 'prop-a')
    const priorRevenue = row('prior-rent-annual-only', '2025-10-05', 75_000, cats.rent, 'prop-a')
    const baseline = buildStatementsPreview(input)
    const view = buildStatementsPreview({ ...input, comparativeRows: [priorBad, priorExpense, priorRevenue] })
    expect(view.readiness).toEqual(baseline.readiness)
    expect(view.balanceSheet).toEqual(baseline.balanceSheet)
    expect(view.comparatives?.columns.map(col => [col.id, col.coverageStatus, col.unclassifiedCents])).toEqual([
      ['CURRENT', 'complete', 0], ['PRIOR_YTD', 'partial', -50], ['PRIOR_FY', 'partial', -50],
    ])
    expect(view.comparatives?.lines.find(line => line.kind === 'category' && line.label === 'Property insurance')).toMatchObject({
      currentCents: 50_000, priorYtdCents: 10_000, varianceCents: 40_000, variancePctBps: 40_000, priorFyCents: 10_000,
    })
    expect(view.comparatives?.lines.find(line => line.key === 'total:revenue')).toMatchObject({ priorYtdCents: 0, priorFyCents: 75_000, variancePctBps: null })
  })

  it('uses the prior-year month end for leap dates and rounds basis points without floating-point arithmetic', () => {
    expect(priorPeriodRanges(2024, '2024-02-29', ['PRIOR_YTD'])).toEqual([{ id: 'PRIOR_YTD', from: '2023-01-01', through: '2023-02-28' }])
    expect(varianceBasisPoints(-1, 20_000)).toBe(-1)
    expect(varianceBasisPoints(1, 20_000)).toBe(1)
    expect(varianceBasisPoints(3, 0)).toBeNull()
  })

  it('uses one deposit balance source per lease and keeps the equity attribution tied after non-cash income', () => {
    const deposit = { leaseId: 'lease-1', workspaceId: 'prop-a', currency: 'USD', transactionId: null, pairedEventId: null }
    const result = buildStatementsPreview({ ...input, depositEvents: [
      { ...deposit, id: 'opening', kind: 'OPENING_BALANCE', date: '2025-12-31', amountCents: 40_000 },
      { ...deposit, id: 'retained', kind: 'RETAINED_AS_INCOME', date: '2026-02-01', amountCents: 5_000 },
      { ...deposit, id: 'applied', kind: 'APPLIED_TO_RENT', date: '2026-03-20', amountCents: 15_000 },
    ] })
    expect(result.incomeStatement.revenue).toContainEqual(expect.objectContaining({ groupId: 'non-cash:deposit-income', amountCents: 20_000 }))
    expect(result.balanceSheet.depositsHeldCents).toBe(20_000)
    expect(result.balanceSheet.opening.depositsHeldCents).toBe(40_000)
    expect(result.balanceSheet.attribution.depositsCents).toBe(0)
    expect(result.balanceSheet.attribution.totalCents).toBe(result.balanceSheet.unreconciledDifferenceCents)
  })
})

describe('partial movement remainders (slice C)', () => {
  const movement = (kind: MovementMatchInput['kind'], matchedCents: number, remainderCents: number, matchId: string): MovementMatchInput =>
    ({ matchId, kind, matchedCents, remainderCents })

  it('blocks readiness non-waivably when opposite partial remainders net both buckets to zero', () => {
    const checkingRows = [
      row('partial-out-1', '2026-02-15', -11_000, cats.draw),
      row('partial-out-2', '2026-03-15', -10_000, cats.draw),
    ]
    const savingsRows = [
      { ...row('partial-in-1', '2026-02-15', 10_000, cats.draw), accountId: 'savings' },
      { ...row('partial-in-2', '2026-03-15', 11_000, cats.draw), accountId: 'savings' },
    ]
    const rows = [...input.rows, ...checkingRows, ...savingsRows]
    const view = buildStatementsPreview({
      ...input,
      scope: { ...input.scope, accountIds: ['checking', 'savings'] },
      accounts: [...accounts, { id: 'savings', name: 'Savings', kind: 'CASH', currency: 'USD' }],
      rows,
      balanceRows: rows.map(entry => ({ transactionId: entry.transactionId, accountId: entry.accountId, date: entry.date, amountCents: entry.amountCents })),
      anchors: [
        ...input.anchors.map(anchor => anchor.id === 'ck-d' ? { ...anchor, balanceCents: 259_000 } : anchor),
        { id: 'sv-o', accountId: 'savings', date: '2025-12-31', balanceCents: 0, source: 'STATEMENT' as const, evidence: null },
        { id: 'sv-d', accountId: 'savings', date: '2026-03-31', balanceCents: 21_000, source: 'STATEMENT' as const, evidence: null },
      ],
      movementMatchesByLineId: new Map([
        ['partial-out-1', movement('TRANSFER', -10_000, -1_000, 'match-1')],
        ['partial-in-1', movement('TRANSFER', 10_000, 0, 'match-1')],
        ['partial-out-2', movement('TRANSFER', -10_000, 0, 'match-2')],
        ['partial-in-2', movement('TRANSFER', 10_000, 1_000, 'match-2')],
      ]),
      waivers: [{ code: 'UNCLASSIFIED', subjectKey: 'unclassified', explanation: 'Try to waive the remainders.', byUserId: 'u', at: '2026-04-01' }],
    })
    expect(view.bucketTotals.UNCLASSIFIED).toBe(0)
    expect(view.bucketTotals.TRANSFER).toBe(0)
    const remainders = view.classified.filter(line => line.warnings.includes('PARTIAL_MOVEMENT_REMAINDER'))
    expect(remainders.map(line => line.amountCents)).toEqual([-1_000, 1_000])
    const blocker = view.readiness.steps.classify.blockers.find(entry => entry.code === 'UNCLASSIFIED')
    expect(blocker).toMatchObject({ amountCents: 2_000, lineCount: 2, waivable: false, waived: false })
    expect(view.readiness.ready).toBe(false)
    expect(view.readiness.steps.classify.warnings.filter(warning => warning.code === 'PARTIAL_MOVEMENT_REMAINDER')).toHaveLength(2)
  })

  it('shows prior-year opposite remainders gross in the comparative columns, not as zero', () => {
    const priorRows = [
      row('prior-rem-out', '2025-01-05', -11_000, cats.draw),
      row('prior-rem-in', '2025-01-06', 11_000, cats.draw),
    ]
    const view = buildStatementsPreview({
      ...input,
      comparativeRows: priorRows,
      movementMatchesByLineId: new Map([
        ['prior-rem-out', movement('TRANSFER', -10_000, -1_000, 'prior-match')],
        ['prior-rem-in', movement('TRANSFER', 10_000, 1_000, 'prior-match')],
      ]),
    })
    const byId = new Map((view.comparatives?.columns ?? []).map(column => [column.id, column]))
    // CURRENT gross is line-derived too: a true 0/0 here, proven from classified lines.
    expect(byId.get('CURRENT')).toMatchObject({ unclassifiedCents: 0, unclassifiedCount: 0, unclassifiedAbsCents: 0 })
    for (const id of ['PRIOR_YTD', 'PRIOR_FY'] as const) {
      expect(byId.get(id)).toMatchObject({ unclassifiedCents: 0, unclassifiedCount: 2, unclassifiedAbsCents: 2_000 })
    }
    // Prior partials never leak into current-period readiness.
    expect(view.readiness.ready).toBe(true)
    expect(view.classified.some(line => line.warnings.includes('PARTIAL_MOVEMENT_REMAINDER'))).toBe(false)
  })

  it('shows opposite current remainders gross on the CURRENT comparative column, not as zero', () => {
    const currentRemainders = [
      row('cur-rem-out', '2026-01-05', -11_000, cats.draw),
      row('cur-rem-in', '2026-01-06', 11_000, cats.draw),
    ]
    const view = buildStatementsPreview({
      ...input,
      rows: [...input.rows, ...currentRemainders],
      comparativeRows: [],
      movementMatchesByLineId: new Map([
        ['cur-rem-out', movement('TRANSFER', -10_000, -1_000, 'cur-match')],
        ['cur-rem-in', movement('TRANSFER', 10_000, 1_000, 'cur-match')],
      ]),
    })
    const current = view.comparatives?.columns.find(column => column.id === 'CURRENT')
    expect(current).toMatchObject({ unclassifiedCents: 0, unclassifiedCount: 2, unclassifiedAbsCents: 2_000 })
    expect(view.bucketTotals.UNCLASSIFIED).toBe(0)
    const blocker = view.readiness.steps.classify.blockers.find(entry => entry.code === 'UNCLASSIFIED')
    expect(blocker).toMatchObject({ amountCents: 2_000, lineCount: 2, waivable: false })
  })

  it('keeps a conflicting allocation non-waivable at preview level despite a wildcard waiver', () => {
    const conflictRow = row('conflict-leg', '2026-02-15', -11_000, cats.insurance, 'prop-a')
    const view = buildStatementsPreview({
      ...input,
      rows: [...input.rows, conflictRow],
      allocationsByLineId: new Map([['conflict-leg', [
        { amountCents: -10_000, treatment: 'expense' as const },
        { amountCents: -1_000, treatment: 'excluded' as const },
      ]]]),
      movementMatchesByLineId: new Map([
        ['conflict-leg', movement('TRANSFER', -10_000, -1_000, 'conflict-match')],
      ]),
      waivers: [{ code: 'UNCLASSIFIED', subjectKey: '*', explanation: 'Old wildcard waiver.', byUserId: 'u', at: '2026-04-01' }],
    })
    const lines = view.classified.filter(line => line.transactionId === 'conflict-leg')
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatchObject({ bucket: 'UNCLASSIFIED', rule: 2, amountCents: -11_000, warnings: ['CONFLICTING_MOVEMENT_ALLOCATION'] })
    const blocker = view.readiness.steps.classify.blockers.find(entry => entry.code === 'UNCLASSIFIED')
    expect(blocker).toMatchObject({ amountCents: 11_000, lineCount: 1, waivable: false, waived: false })
    expect(blocker?.message).toContain('conflicting movement allocation')
    expect(blocker?.message).toContain('cannot be waived')
    expect(blocker?.message).not.toContain('when waived')
    expect(blocker?.message).not.toContain('$')
    expect(view.readiness.ready).toBe(false)
    expect(view.readiness.steps.classify.warnings.some(warning => warning.code === 'CONFLICTING_MOVEMENT_ALLOCATION')).toBe(true)
  })

  it('pins the one-leg-in-scope asymmetry at preview level: no entry means category classification', () => {
    // Loader boundary: a match whose counterpart account is outside the set
    // scope is dropped before preview, so this leg classifies as the expense
    // its category states — there is no rule-2 entry and no remainder line.
    const leg = row('one-leg-out', '2026-02-15', -11_000, cats.insurance, 'prop-a')
    const view = buildStatementsPreview({ ...input, rows: [...input.rows, leg] })
    const lines = view.classified.filter(line => line.transactionId === 'one-leg-out')
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatchObject({ bucket: 'EXPENSE', rule: 5, amountCents: -11_000 })
    expect(lines[0].warnings).not.toContain('PARTIAL_MOVEMENT_REMAINDER')
  })
})

describe('buildStatementsPreview — end to end', () => {
  const preview = buildStatementsPreview(input)

  it('is ready with no blockers and a $0.00 difference', () => {
    expect(preview.readiness.ready).toBe(true)
    expect(Object.values(preview.readiness.steps).flatMap(step => step.blockers)).toEqual([])
    expect(preview.balanceSheet.unreconciledDifferenceCents).toBe(0)
    expect(preview.balanceSheet.expectedEquityCents).toBe(preview.balanceSheet.netAssetsCents)
  })

  it('produces the P&L with depreciation as its own line', () => {
    expect(preview.incomeStatement.label).toBe('For the three months ended March 31, 2026')
    expect(preview.incomeStatement.netOperatingIncomeCents).toBe(200_000)
    expect(preview.incomeStatement.depreciationCents).toBe(-10_000)
    expect(preview.incomeStatement.netIncomeCents).toBe(190_000)
  })

  it('produces the balance sheet comparative dates and the equity roll-forward', () => {
    const sheet = preview.balanceSheet
    expect(sheet.asOfDate).toBe('2026-03-31')
    expect(sheet.openingDate).toBe('2025-12-31')
    expect(sheet.cashCents).toBe(280_000)
    expect(sheet.fixedAssetsNetCents).toBe(940_000)
    expect(sheet.depositsHeldCents).toBe(30_000)
    expect(sheet.netAssetsCents).toBe(1_190_000)
    expect(sheet.openingEquityCents).toBe(1_020_000)
    expect(sheet.drawsCents).toBe(20_000)
    expect(sheet.expectedEquityCents).toBe(1_190_000)
  })

  it('classifies every row with a rule number for the detail tab', () => {
    const byTransaction = new Map(preview.classified.map(line => [line.transactionId, line]))
    expect(byTransaction.get('rent-jan')).toMatchObject({ bucket: 'REVENUE', rule: 5 })
    expect(byTransaction.get('insurance-feb')).toMatchObject({ bucket: 'EXPENSE', rule: 5 })
    // personal project and a draw role: rule 3 keeps it in equity, never an expense
    expect(byTransaction.get('draw-mar')).toMatchObject({ bucket: 'OWNER_DRAW', rule: 3 })
    expect(preview.bucketTotals.OWNER_DRAW).toBe(-20_000)
  })

  it('keeps buckets disjoint against the gross and is JSON-serializable for MCP', () => {
    const accounted = Object.values(preview.bucketTotals).reduce((total, value) => total + value, 0)
    expect(accounted).toBe(preview.grossActivityCents)
    const roundTripped = JSON.parse(JSON.stringify(preview)) as typeof preview
    expect(roundTripped.balanceSheet.unreconciledDifferenceCents).toBe(0)
    expect(roundTripped.readiness.ready).toBe(true)
  })

  it('ties the debt schedule to the liabilities (no debts, no cards)', () => {
    expect(preview.balanceSheet.scheduleTotalCents).toBe(0)
    expect(preview.balanceSheet.debtTotalCents + preview.balanceSheet.cardLiabilitiesCents).toBe(0)
  })
})
