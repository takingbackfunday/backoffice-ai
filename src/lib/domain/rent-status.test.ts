import { expect, it } from 'vitest'
import { chargeStatus } from './rent-status'

const now = new Date('2026-12-01T22:00:00Z')
const line = { chargeType: 'RENT', quantity: 1, unitPrice: '1200.00' }
const issued = { status: 'SENT' as const, dueDate: '2026-12-01', lineItems: [line], payments: [] }

it('distinguishes no charge, mixed lines and actual rent, even on a stored paid invoice', () => {
  for (const status of ['DRAFT', 'VOID'] as const) {
    expect(chargeStatus({ ...issued, status }, now)).toBe('NO_CHARGE_RECORDED')
  }
  const fee = { ...line, chargeType: 'LATE_FEE' }
  expect(chargeStatus({ ...issued, lineItems: [fee] }, now)).toBe('NO_CHARGE_RECORDED')
  expect(chargeStatus({ ...issued, status: 'PAID', lineItems: [line, fee] }, now)).toBe('MIXED_CHARGE_LINES')
  expect(chargeStatus({ ...issued, lineItems: [line, { ...fee, forgivenAt: now }] }, now)).toBe('OPEN')
})

it('uses UTC days and only non-voided payments down to the last cent', () => {
  expect(chargeStatus(issued, now)).toBe('OPEN')
  expect(chargeStatus(issued, new Date('2026-12-02'))).toBe('OVERDUE')
  expect(chargeStatus({ ...issued, payments: [{ amount: '1199.99' }, { amount: '0.01', voidedAt: now }] }, now)).toBe('PARTIAL')
  expect(chargeStatus({ ...issued, payments: [{ amount: '1199.99' }, { amount: '0.01' }] }, now)).toBe('PAID')
})
