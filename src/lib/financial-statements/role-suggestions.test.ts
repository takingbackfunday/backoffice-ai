import { describe, expect, it } from 'vitest'
import { suggestImprovements, suggestedRoleFor, suggestStatementRoles } from './role-suggestions'
import { ClassifiedLine } from './types'

describe('suggestedRoleFor — SDD §3.3', () => {
  it('maps the seed names case-insensitively and ignores unknown names', () => {
    expect(suggestedRoleFor('Account transfer')).toBe('TRANSFER')
    expect(suggestedRoleFor('  account TRANSFER ')).toBe('TRANSFER')
    expect(suggestedRoleFor('Credit card payment')).toBe('CARD_PAYMENT')
    expect(suggestedRoleFor("Owner's draw / distribution")).toBe('OWNER_DRAW')
    expect(suggestedRoleFor('Personal expenses (non-deductible)')).toBe('OWNER_DRAW')
    expect(suggestedRoleFor('Loan principal repayment')).toBe('LOAN_PRINCIPAL')
    expect(suggestedRoleFor('Security deposit held')).toBe('DEPOSIT_HELD')
    expect(suggestedRoleFor('Security deposit returned')).toBe('DEPOSIT_RETURNED')
    expect(suggestedRoleFor('Groceries')).toBeNull()
  })
})

describe('suggestStatementRoles — gate 15', () => {
  it('suggests only for categories without a role, with counts and dollar impact', () => {
    const categories = [
      { id: 'c1', name: 'Account transfer', statementRole: null },
      { id: 'c2', name: 'Credit card payment', statementRole: 'CARD_PAYMENT' as const },
      { id: 'c3', name: 'Groceries', statementRole: null },
    ]
    const rows = [
      { categoryId: 'c1', amountCents: -100_000 },
      { categoryId: 'c1', amountCents: 25_000 },
      { categoryId: 'c2', amountCents: -75_000 },
      { categoryId: 'c3', amountCents: -5_000 },
    ]
    const suggestions = suggestStatementRoles(categories, rows)
    expect(suggestions).toEqual([
      { categoryId: 'c1', categoryName: 'Account transfer', suggestedRole: 'TRANSFER', rowCount: 2, amountCents: -75_000 },
    ])
  })

  it('never suggests for a category with no matching rows', () => {
    expect(suggestStatementRoles([{ id: 'c1', name: 'Account transfer', statementRole: null }], [])).toEqual([])
  })
})

describe('suggestImprovements — SDD §6 assisted action', () => {
  const line = (over: Partial<ClassifiedLine> = {}): ClassifiedLine => ({
    transactionId: 't1', accountId: 'checking', workspaceId: 'prop-a', date: '2026-05-01', amountCents: -500_000,
    bucket: 'CAPITAL_PURCHASE', rule: 4, groupId: null, groupName: null, categoryId: 'c-cap',
    categoryName: 'Capital improvement / asset purchase', warnings: [],
    ...over,
  })

  it('proposes one positive IMPROVEMENTS amount per property from capital purchases', () => {
    const suggestions = suggestImprovements([
      line(),
      line({ transactionId: 't2', amountCents: -100_000 }),
      line({ transactionId: 't3', workspaceId: 'prop-b', amountCents: -250_000 }),
      line({ transactionId: 't4', bucket: 'EXPENSE' }),
    ])
    expect(suggestions).toEqual([
      { workspaceId: 'prop-a', amountCents: 600_000, transactionIds: ['t1', 't2'] },
      { workspaceId: 'prop-b', amountCents: 250_000, transactionIds: ['t3'] },
    ])
  })

  it('skips rows with no property and nets to zero', () => {
    expect(suggestImprovements([line({ workspaceId: null })])).toEqual([])
    expect(suggestImprovements([line({ amountCents: -100 }), line({ transactionId: 't2', amountCents: 100 })])).toEqual([])
  })
})
