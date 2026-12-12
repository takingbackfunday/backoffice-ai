import { describe, expect, it } from 'vitest'
import {
  SCHEDULE_E_LINE_CODES, buildScheduleE, resolveScheduleELine,
} from './schedule-e'

describe('resolveScheduleELine', () => {
  it('maps every seeded Schedule E expense group to its canonical line', () => {
    const cases: [string, string][] = [
      ['Advertising', 'LINE_5_ADVERTISING'],
      ['Auto & travel', 'LINE_6_AUTO_TRAVEL'],
      ['Car & truck expenses', 'LINE_6_AUTO_TRAVEL'],
      ['Cleaning & maintenance', 'LINE_7_CLEANING_MAINTENANCE'],
      ['Landscaping & grounds', 'LINE_7_CLEANING_MAINTENANCE'],
      ['Commissions', 'LINE_8_COMMISSIONS'],
      ['Commissions & fees', 'LINE_8_COMMISSIONS'],
      ['Insurance', 'LINE_9_INSURANCE'],
      ['Legal & other professional fees', 'LINE_10_LEGAL_PROFESSIONAL'],
      ['Management fees', 'LINE_11_MANAGEMENT_FEES'],
      ['Mortgage interest', 'LINE_12_MORTGAGE_INTEREST'],
      ['Other interest', 'LINE_13_OTHER_INTEREST'],
      ['Repairs', 'LINE_14_REPAIRS'],
      ['Supplies', 'LINE_15_SUPPLIES'],
      ['Taxes', 'LINE_16_TAXES'],
      ['Utilities', 'LINE_17_UTILITIES'],
      ['Depreciation & Section 179', 'LINE_18_DEPRECIATION'],
    ]
    for (const [groupName, expected] of cases) {
      expect(resolveScheduleELine({ treatment: 'expense', groupName }), groupName).toBe(expected)
    }
  })

  it('routes rent_income to Line 3, and a Royalties category to Line 4', () => {
    expect(resolveScheduleELine({ treatment: 'rent_income', categoryName: 'Rents received' })).toBe('LINE_3_RENTS')
    expect(resolveScheduleELine({ treatment: 'rent_income', categoryName: 'Royalties' })).toBe('LINE_4_ROYALTIES')
    expect(resolveScheduleELine({ treatment: 'rent_income', categoryName: '  royalties ' })).toBe('LINE_4_ROYALTIES')
    expect(resolveScheduleELine({ treatment: 'rent_income' })).toBe('LINE_3_RENTS')
  })

  it('lets an expense-line override win, but ignores income-line overrides on expenses', () => {
    expect(resolveScheduleELine({
      treatment: 'expense', groupName: 'Repairs', scheduleELineOverride: 'LINE_19_OTHER',
    })).toBe('LINE_19_OTHER')
    expect(resolveScheduleELine({
      treatment: 'expense', groupName: 'Repairs', scheduleELineOverride: 'LINE_3_RENTS',
    })).toBe('LINE_14_REPAIRS')
    expect(resolveScheduleELine({
      treatment: 'expense', groupName: 'Repairs', scheduleELineOverride: 'LINE_99_NOPE',
    })).toBe('LINE_14_REPAIRS')
  })

  it('falls back deterministically to Line 19 for unmapped groups', () => {
    for (const groupName of ['HOA & condo fees', 'Tenant-related expenses', 'Office expense', 'Other expenses', 'Custom group', null, undefined]) {
      expect(resolveScheduleELine({ treatment: 'expense', groupName }), String(groupName)).toBe('LINE_19_OTHER')
    }
  })
})

describe('buildScheduleE', () => {
  const roles = new Map([['prop-a', 'STANDARD'], ['prop-b', 'STANDARD'], ['overhead', 'SHARED_OVERHEAD'], ['personal', 'OTHER']])
  const roleOf = (workspaceId: string) => (roles.get(workspaceId) ?? 'OTHER') as 'STANDARD' | 'SHARED_OVERHEAD' | 'OTHER'

  it('assembles lines 3–21 with cash, non-cash and Line 19 detail tied to the cent', () => {
    const workpaper = buildScheduleE({
      workspaceRole: roleOf,
      cashLines: [
        { workspaceId: 'prop-a', treatment: 'rent_income', amountCents: 100_000, categoryName: 'Rents received', groupName: 'Rental income' },
        { workspaceId: 'prop-a', treatment: 'expense', amountCents: -5_000, categoryName: 'Plumbing', groupName: 'Repairs' },
        { workspaceId: 'prop-a', treatment: 'expense', amountCents: -3_000, categoryName: 'HOA dues', groupName: 'HOA & condo fees' },
        { workspaceId: 'prop-a', treatment: 'expense', amountCents: -1_000, categoryName: 'Bank & wire fees (rental)', groupName: 'Other expenses' },
        { workspaceId: 'prop-b', treatment: 'rent_income', amountCents: 2_500, categoryName: 'Royalties' },
        { workspaceId: 'personal', treatment: 'expense', amountCents: -9_999, groupName: 'Repairs' },
      ],
      nonCashLines: [
        { workspaceId: 'prop-a', kind: 'DEPOSIT_INCOME', amountCents: 2_000, label: 'Retained deposit' },
      ],
    })

    expect(workpaper.properties.map(property => property.workspaceId)).toEqual(['prop-a', 'prop-b'])
    const propA = workpaper.properties[0]
    const line = (code: string) => propA.lines.find(entry => entry.lineCode === code)!
    expect(SCHEDULE_E_LINE_CODES).toHaveLength(propA.lines.length)
    expect(line('LINE_3_RENTS')).toMatchObject({ lineNumber: 3, directCashCents: 100_000, directNonCashCents: 2_000, totalCents: 102_000 })
    expect(line('LINE_14_REPAIRS').totalCents).toBe(5_000)
    expect(line('LINE_19_OTHER')).toMatchObject({ directCashCents: 4_000, totalCents: 4_000 })
    expect(propA.line19Detail).toEqual([
      { workspaceId: 'prop-a', description: 'HOA & condo fees: HOA dues', directCashCents: 3_000, directNonCashCents: 0, proratedOverheadCents: 0, totalCents: 3_000 },
      { workspaceId: 'prop-a', description: 'Other expenses: Bank & wire fees (rental)', directCashCents: 1_000, directNonCashCents: 0, proratedOverheadCents: 0, totalCents: 1_000 },
    ])
    expect(propA.line20TotalExpensesCents).toBe(9_000)
    expect(propA.line21CandidateNetCents).toBe(93_000)
    const propB = workpaper.properties[1]
    expect(propB.lines.find(entry => entry.lineCode === 'LINE_4_ROYALTIES')!.totalCents).toBe(2_500)
    expect(propB.line21CandidateNetCents).toBe(2_500)
  })

  it('routes mileage to Line 6 and depreciation to Line 18 as segregated non-cash', () => {
    const workpaper = buildScheduleE({
      workspaceRole: roleOf,
      cashLines: [
        { workspaceId: 'prop-a', treatment: 'rent_income', amountCents: 100_000, categoryName: 'Rents received', groupName: 'Rental income' },
      ],
      nonCashLines: [
        { workspaceId: 'prop-a', kind: 'DEPOSIT_INCOME', amountCents: 2_000, label: 'Retained deposit' },
        { workspaceId: 'prop-a', kind: 'MILEAGE', amountCents: 2_100, label: 'Standard mileage' },
        { workspaceId: 'prop-a', kind: 'DEPRECIATION', amountCents: 12_000, label: 'Depreciation' },
        { workspaceId: 'overhead', kind: 'MILEAGE', amountCents: 700, label: 'Standard mileage' },
      ],
    })
    const propA = workpaper.properties[0]
    const line = (code: string) => propA.lines.find(entry => entry.lineCode === code)!
    expect(line('LINE_3_RENTS')).toMatchObject({ directCashCents: 100_000, directNonCashCents: 2_000 })
    expect(line('LINE_6_AUTO_TRAVEL')).toMatchObject({ directCashCents: 0, directNonCashCents: 2_100, totalCents: 2_100 })
    expect(line('LINE_18_DEPRECIATION')).toMatchObject({ directCashCents: 0, directNonCashCents: 12_000, totalCents: 12_000 })
    expect(propA.line20TotalExpensesCents).toBe(14_100)
    expect(propA.line21CandidateNetCents).toBe(100_000 + 2_000 - 14_100)
    // Overhead mileage stays in the preparer column at Line 6 (proratable pool).
    expect(workpaper.sharedOverhead?.lines.find(entry => entry.lineCode === 'LINE_6_AUTO_TRAVEL')!.directNonCashCents).toBe(700)
  })

  it('routes escrow disbursements to Lines 16/9/19 as non-cash, itemizing Line 19 (R3)', () => {
    const workpaper = buildScheduleE({
      workspaceRole: roleOf,
      cashLines: [
        { workspaceId: 'prop-a', treatment: 'rent_income', amountCents: 100_000, categoryName: 'Rents received', groupName: 'Rental income' },
        { workspaceId: 'prop-a', treatment: 'expense', amountCents: -3_000, categoryName: 'Bank fees', groupName: 'Other expenses' },
      ],
      nonCashLines: [
        { workspaceId: 'prop-a', kind: 'ESCROW_TAX', amountCents: 15_000, label: 'Property taxes paid from escrow (non-cash)' },
        { workspaceId: 'prop-a', kind: 'ESCROW_INSURANCE', amountCents: 9_000, label: 'Private mortgage insurance (escrow)' },
        { workspaceId: 'prop-a', kind: 'ESCROW_OTHER', amountCents: 4_200, label: 'HOA paid from escrow (non-cash)' },
        { workspaceId: 'overhead', kind: 'ESCROW_TAX', amountCents: 2_000, label: 'Property taxes paid from escrow (non-cash)' },
      ],
    })
    const propA = workpaper.properties[0]
    const line = (code: string) => propA.lines.find(entry => entry.lineCode === code)!
    expect(line('LINE_16_TAXES')).toMatchObject({ directCashCents: 0, directNonCashCents: 15_000, totalCents: 15_000 })
    expect(line('LINE_9_INSURANCE')).toMatchObject({ directCashCents: 0, directNonCashCents: 9_000, totalCents: 9_000 })
    expect(line('LINE_19_OTHER')).toMatchObject({ directCashCents: 3_000, directNonCashCents: 4_200, totalCents: 7_200 })
    // Line 19 detail ties exactly, including the non-cash escrow row.
    expect(propA.line19Detail.reduce((s, row) => s + row.totalCents, 0)).toBe(7_200)
    expect(propA.line19Detail).toContainEqual(expect.objectContaining({
      description: 'HOA paid from escrow (non-cash)', directCashCents: 0, directNonCashCents: 4_200,
    }))
    // Overhead escrow enters the preparer column (proratable pool) at Line 16.
    expect(workpaper.sharedOverhead?.lines.find(entry => entry.lineCode === 'LINE_16_TAXES')!.directNonCashCents).toBe(2_000)
    // Cash bridge untouched by escrow non-cash.
    expect(line('LINE_3_RENTS')).toMatchObject({ directCashCents: 100_000, directNonCashCents: 0 })
  })

  it('cash lines tie to treatment sums across all properties and the overhead pool', () => {
    const cashLines = [
      { workspaceId: 'prop-a', treatment: 'rent_income' as const, amountCents: 10_001 },
      { workspaceId: 'prop-b', treatment: 'rent_income' as const, amountCents: -250 },
      { workspaceId: 'prop-a', treatment: 'expense' as const, amountCents: -7_777, groupName: 'Taxes' },
      { workspaceId: 'prop-b', treatment: 'expense' as const, amountCents: 123, groupName: 'Utilities' },
      { workspaceId: 'overhead', treatment: 'expense' as const, amountCents: -999, groupName: 'Insurance' },
    ]
    const workpaper = buildScheduleE({ workspaceRole: roleOf, cashLines })
    const all = [...workpaper.properties, ...(workpaper.sharedOverhead ? [workpaper.sharedOverhead] : [])]
    const incomeCash = all.flatMap(p => p.lines).filter(l => l.lineNumber <= 4).reduce((s, l) => s + l.directCashCents, 0)
    const expenseCash = all.flatMap(p => p.lines).filter(l => l.lineNumber >= 5).reduce((s, l) => s + l.directCashCents, 0)
    expect(incomeCash).toBe(cashLines.filter(l => l.treatment === 'rent_income').reduce((s, l) => s + l.amountCents, 0))
    // Expense presentation is the negated ledger sum (credits offset inside their line).
    expect(expenseCash).toBe(-cashLines.filter(l => l.treatment === 'expense').reduce((s, l) => s + l.amountCents, 0))
    for (const property of all) {
      expect(property.line19Detail.reduce((s, row) => s + row.totalCents, 0))
        .toBe(property.lines.find(l => l.lineCode === 'LINE_19_OTHER')!.totalCents)
    }
  })

  it('keeps shared overhead in its own column and excludes other roles', () => {
    const workpaper = buildScheduleE({
      workspaceRole: roleOf,
      cashLines: [
        { workspaceId: 'overhead', treatment: 'expense', amountCents: -4_200, groupName: 'Insurance' },
        { workspaceId: 'overhead', treatment: 'expense', amountCents: -300, categoryName: 'Bank fees', groupName: 'Other expenses' },
      ],
    })
    expect(workpaper.properties).toEqual([])
    expect(workpaper.sharedOverhead?.workspaceId).toBe('overhead')
    expect(workpaper.sharedOverhead?.lines.find(l => l.lineCode === 'LINE_9_INSURANCE')!.totalCents).toBe(4_200)
    expect(workpaper.sharedOverhead?.line20TotalExpensesCents).toBe(4_500)
  })

  it('returns an empty workpaper for no eligible lines', () => {
    const workpaper = buildScheduleE({ workspaceRole: roleOf, cashLines: [] })
    expect(workpaper.properties).toEqual([])
    expect(workpaper.sharedOverhead).toBeNull()
    expect(workpaper.disclaimer).toContain('Candidate Schedule E workpaper')
  })
})
