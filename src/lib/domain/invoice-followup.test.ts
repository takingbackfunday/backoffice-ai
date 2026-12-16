import { expect, it } from 'vitest'
import { money } from '@/lib/money'
import { assembleDraft, candidateFlags, daysOverdue, type InvoiceSummary } from './invoice-followup'

const now = new Date('2026-12-16T12:00:00Z')
const summary: InvoiceSummary = {
  id: 'inv-1', invoiceNumber: 'INV-0042', status: 'OVERDUE', currency: 'USD', total: '1000.00',
  paid: '250.00', balance: '750.00', dueDate: '2026-12-01', issued: true, canDraft: true,
  reason: null, clientName: 'Acme Ltd', recipientEmail: 'jane@example.com', overdue: true,
}
const credit = {
  id: 'tx-1', date: '2026-12-10', description: 'Acme payment', amount: '750.00', currency: 'USD',
  account: 'Checking', accountId: 'acc-1', assignment: 'ASSIGNED_TO_CLIENT' as const,
  exactBalanceMatch: true, referencesInvoice: false, possibleDuplicate: false,
}

it('flags exact balances, invoice references and possible repeats without assigning', () => {
  const row = { amount: money('750.00'), description: 'Payment for INV-0042', importOverlap: true }
  expect(candidateFlags(row, money('750.00'), 'INV-0042')).toEqual({
    exactBalanceMatch: true, referencesInvoice: true, possibleDuplicate: true,
  })
  expect(candidateFlags({ ...row, description: 'Other memo' }, money('700.00'), 'INV-0042')).toEqual({
    exactBalanceMatch: false, referencesInvoice: false, possibleDuplicate: true,
  })
  expect(daysOverdue('2026-12-01', now)).toBe(15)
  expect(daysOverdue('2026-12-16', now)).toBe(0)
  expect(daysOverdue('2026-12-31', now)).toBe(0)
})

it('assembles an editable DRAFT_NOT_SENT reminder with candidate-credit warning', () => {
  const { subject, body } = assembleDraft(summary, [credit], now)
  expect(subject).toContain('INV-0042')
  expect(subject).toContain('750.00')
  expect(body).toContain('Acme Ltd')
  expect(body).toContain('1 possible matching bank credit')
  expect(body).toContain('Draft — not sent')
  expect(body).not.toContain('Sent')
})
