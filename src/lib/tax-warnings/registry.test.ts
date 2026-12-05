import { describe, expect, it } from 'vitest'
import { evaluateWarnings, type WarningRow } from './registry'

const category = (name: string, groupName: string, groupTaxType = 'expense', statementRole: NonNullable<WarningRow['category']>['statementRole'] = null) =>
  ({ id: name, name, groupName, groupTaxType, statementRole })
function row(transactionId: string, amountCents: number, description: string, category: WarningRow['category'], rest: Partial<WarningRow> = {}): WarningRow {
  return { transactionId, amountCents, description, category, date: '2025-01-01', currency: 'USD', ...rest }
}

describe('tax warning registry', () => {
  it('finds pilot-shaped issues using the accounting classifications before memo cues', () => {
    const deposits = category('Deposits held', 'Liabilities', 'non_deductible', 'DEPOSIT_HELD')
    const rent = category('Rents received', 'Rental income', 'income')
    const tax = category('Property taxes', 'Property costs')
    const rows = [
      row('mileage', -6000, 'Fuel', category('Mileage (standard rate)', 'Auto & travel'), { vehicleKey: 'car' }),
      row('insurance', -20_000, 'Insurance', category('Vehicle insurance', 'Auto & travel'), { vehicleKey: 'car' }),
      row('other-car', -20_000, 'Insurance', category('Vehicle insurance', 'Auto & travel'), { vehicleKey: 'other' }),
      row('gas', -13000, 'Atmos Energy Gas', category('Gas', 'Utilities'), { vehicleKey: 'car' }),
      row('toll', -1000, 'Toll', category('Parking and tolls', 'Auto & travel'), { vehicleKey: 'car' }),
      row('lease', -100_00, 'Vehicle lease', category('Loan principal repayment', 'Debt'), { pendingRole: 'LOAN_PRINCIPAL' }),
      row('interest', 1300, 'Interest Earned', rent),
      row('deposit-in-rent', 200_00, 'SEC. DEP', rent),
      row('rent-in-deposit', 2940_00, 'deposit and March rent', deposits, { monthlyRentCents: 1470_00 }),
      row('advance-rent', 4040_00, 'move-in', deposits, { monthlyRentCents: 2020_00 }),
      row('net', 1600_00, 'Rent minus $200', rent),
      row('irrelevant', 1200_00, 'DEPOSITO', rent),
      row('tax-jan', -459490, 'County', tax, { payeeId: 'county' }),
      row('tax-dec', -459685, 'County', tax, { payeeId: 'county', date: '2025-12-31' }),
      row('prior-year', -459685, 'County', tax, { payeeId: 'county', date: '2024-12-31', project: { id: 'p', type: 'PROPERTY', accountingRole: 'STANDARD' } }),
      row('capital', -2510_00, 'Repair', category('Repairs', 'Maintenance')),
    ]
    const warnings = evaluateWarnings({ rows })
    const hits = (code: string) => warnings.filter(warning => warning.code === code).flatMap(warning => warning.transactionIds).sort()
    expect(hits('STANDARD_MILEAGE_CASH_ROW')).toEqual(['mileage'])
    expect(hits('MIXED_MILEAGE_AND_ACTUAL_AUTO')).toEqual(['insurance'])
    expect(hits('LEASE_IN_LOAN_PRINCIPAL')).toEqual(['lease'])
    expect(hits('INTEREST_AS_RENT')).toEqual(['interest'])
    expect(hits('DEPOSIT_IN_RENT')).toEqual(['deposit-in-rent'])
    expect(hits('RENT_IN_DEPOSIT')).toEqual(['rent-in-deposit'])
    expect(hits('DEPOSIT_EQUALS_RENT_MULTIPLE')).toEqual(['advance-rent', 'rent-in-deposit'])
    expect(hits('NET_RENT_RECEIPT')).toEqual(['net'])
    expect(hits('PROPERTY_TAX_UNATTRIBUTED')).toEqual(['tax-dec', 'tax-jan'])
    expect(hits('CAPITAL_CANDIDATE')).toEqual(['capital'])
    expect(warnings.find(warning => warning.code === 'PROPERTY_TAX_TIMING')).toMatchObject({ severity: 'info', totalCents: -919175,
      currency: 'USD', transactionIds: ['tax-dec', 'tax-jan'] })
    expect(warnings.flatMap(warning => warning.transactionIds)).not.toEqual(expect.arrayContaining(['gas']))
    expect(warnings.flatMap(warning => warning.transactionIds)).not.toEqual(expect.arrayContaining(['irrelevant']))
  })

  it('preserves statement warning precedence where personal and matched activity overlap', () => {
    const input = row('matched', -13000, 'transfer', category('Repairs', 'Expenses'), { matchedMovement: true, personalProject: true })
    expect(evaluateWarnings({ rows: [input] }).map(hit => hit.code)).toEqual(['MATCHED_MOVEMENT_ON_PL'])
    expect(evaluateWarnings({ rows: [{ ...input, matchedMovement: false }] }).map(hit => hit.code)).toEqual(['PERSONAL_PROJECT_PL'])
  })
})
