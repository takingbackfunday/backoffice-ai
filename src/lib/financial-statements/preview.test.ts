import { describe, expect, it } from 'vitest'
import { buildStatementsPreview, StatementsEngineInput } from './preview'
import { AccountInfo, CategoryGroupInfo, StatementRowInput } from './types'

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
