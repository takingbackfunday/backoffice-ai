import { describe, expect, it } from 'vitest'
import { classifyRows } from './classify'
import { buildIncomeStatement, periodLabel } from './income-statement'
import { CategoryGroupInfo, StatementRowInput } from './types'

const groups: CategoryGroupInfo[] = [
  { id: 'g-rent', name: 'Rental income', sortOrder: 0, taxType: 'income', scheduleRef: 'E' },
  { id: 'g-ins', name: 'Insurance', sortOrder: 1, taxType: 'expense', scheduleRef: 'C,E' },
  { id: 'g-rep', name: 'Repairs', sortOrder: 2, taxType: 'expense', scheduleRef: 'C,E' },
  { id: 'g-mi', name: 'Mortgage interest', sortOrder: 10, taxType: 'expense', scheduleRef: 'E' },
  { id: 'g-oi', name: 'Other interest', sortOrder: 11, taxType: 'expense', scheduleRef: 'E' },
]

function row(id: string, amountCents: number, category: NonNullable<StatementRowInput['category']>, description = 'Fixture'): StatementRowInput {
  return {
    transactionId: id, accountId: 'checking', workspaceId: 'prop-a', date: '2026-03-01',
    amountCents, description, category, legacyLabel: null,
  }
}

const rentCategory = { id: 'c-rent', name: 'Rents received', statementRole: null, groupId: 'g-rent', groupName: 'Rental income', groupTaxType: 'income' as const }
const insuranceCategory = { id: 'c-ins', name: 'Property insurance', statementRole: null, groupId: 'g-ins', groupName: 'Insurance', groupTaxType: 'expense' as const }
const repairsCategory = { id: 'c-rep', name: 'General repairs', statementRole: null, groupId: 'g-rep', groupName: 'Repairs', groupTaxType: 'expense' as const }
const mortgageInterestCategory = { id: 'c-mi', name: 'Mortgage interest (rental property)', statementRole: null, groupId: 'g-mi', groupName: 'Mortgage interest', groupTaxType: 'expense' as const }
const otherInterestCategory = { id: 'c-oi', name: 'Credit card interest (business)', statementRole: null, groupId: 'g-oi', groupName: 'Other interest', groupTaxType: 'expense' as const }

describe('periodLabel', () => {
  it('labels the YTD period the way lenders read it', () => {
    expect(periodLabel('2026-01-01', '2026-11-30')).toBe('For the eleven months ended November 30, 2026')
    expect(periodLabel('2025-01-01', '2025-12-31')).toBe('For the year ended December 31, 2025')
    expect(periodLabel('2026-01-01', '2026-01-31')).toBe('For the month ended January 31, 2026')
    expect(periodLabel('2026-02-15', '2026-03-20')).toBe('For the period February 15, 2026 to March 20, 2026')
  })
})

describe('buildIncomeStatement — SDD §5', () => {
  const rows = [
    row('rent', 300_000, rentCategory),
    row('ins', -60_000, insuranceCategory),
    row('rep', -25_000, repairsCategory),
    row('mi', -100_000, mortgageInterestCategory),
    row('oi', -5_000, otherInterestCategory),
    { ...row('cap', -500_000, { id: 'c-cap', name: 'Capital improvement / asset purchase', statementRole: 'CAPITAL_PURCHASE', groupId: 'g-nd', groupName: 'Transfers & non-deductible', groupTaxType: 'non_deductible' }) },
    { ...row('unknown', -7_000, { id: 'c-nd', name: 'Personal expenses', statementRole: null, groupId: 'g-nd', groupName: 'Transfers & non-deductible', groupTaxType: 'non_deductible' }) },
  ]
  const classified = classifyRows({ rows })

  const build = (over: Partial<Parameters<typeof buildIncomeStatement>[0]> = {}) => buildIncomeStatement({
    from: '2026-01-01', to: '2026-06-30', lines: classified.lines, groups,
    depreciationCents: -50_000, includeDepreciation: true, annualDebtServiceCents: 2_400_000,
    ...over,
  })

  it('sorts revenue and operating expense lines by group, interest separately', () => {
    const statement = build()
    expect(statement.revenue.map(group => group.groupId)).toEqual(['g-rent'])
    expect(statement.operatingExpenses.map(group => group.groupId)).toEqual(['g-ins', 'g-rep'])
    expect(statement.interest.map(group => group.groupId)).toEqual(['g-mi', 'g-oi'])
    expect(statement.netOperatingIncomeCents).toBe(215_000)
    expect(statement.netIncomeCents).toBe(60_000)
  })

  it('never folds unclassified activity into a P&L line', () => {
    const statement = build()
    expect(statement.revenue[0].amountCents).toBe(300_000)
    expect(statement.unclassified).toEqual({ netCents: -7_000, count: 1 })
  })

  it('keeps capital purchases out of the P&L entirely', () => {
    const statement = build()
    const all = [...statement.revenue, ...statement.operatingExpenses, ...statement.interest]
    expect(all.some(group => group.groupId === 'g-nd')).toBe(false)
  })

  it('nests categories as sub-lines', () => {
    const statement = build()
    expect(statement.revenue[0].categories).toEqual([
      { categoryId: 'c-rent', categoryName: 'Rents received', amountCents: 300_000 },
    ])
    expect(statement.operatingExpenses[0].categories[0]).toMatchObject({ categoryId: 'c-ins', amountCents: -60_000 })
  })

  it('carries depreciation only when included and computes the memo', () => {
    const statement = build()
    expect(statement.depreciationCents).toBe(-50_000)
    expect(statement.memo.ebitdaCents).toBe(215_000)
    expect(statement.memo.annualDebtServiceCents).toBe(2_400_000)
    expect(statement.memo.dscr).toBe(0.09)

    const without = build({ includeDepreciation: false })
    expect(without.depreciationCents).toBe(0)
    expect(without.netIncomeCents).toBe(110_000)
    expect(without.memo.ebitdaCents).toBe(215_000)
  })

  it('withholds the coverage line when an active debt has no payment', () => {
    const statement = build({ annualDebtServiceCents: null })
    expect(statement.memo.annualDebtServiceCents).toBeNull()
    expect(statement.memo.dscr).toBeNull()
  })

  it('carries line warnings through to the statement', () => {
    const interestAsRent = classifyRows({ rows: [row('int', 1_130, rentCategory, 'Interest Earned')] })
    const statement = buildIncomeStatement({
      from: '2026-01-01', to: '2026-06-30', lines: interestAsRent.lines, groups,
      depreciationCents: 0, includeDepreciation: false, annualDebtServiceCents: null,
    })
    expect(statement.warnings).toContain('INTEREST_AS_RENT')
  })
})
