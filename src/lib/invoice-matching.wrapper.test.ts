import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  transactionFindMany: vi.fn(),
  suggestionCreateMany: vi.fn(),
  invoicePaymentCreate: vi.fn(),
  invoiceUpdate: vi.fn(),
  runTransaction: vi.fn(),
}))

vi.mock('@/lib/prisma', () => ({
  prisma: {
    transaction: { findMany: mocks.transactionFindMany },
    invoicePaymentSuggestion: { createMany: mocks.suggestionCreateMany },
    invoicePayment: { create: mocks.invoicePaymentCreate },
    invoice: { update: mocks.invoiceUpdate },
    $transaction: mocks.runTransaction,
  },
}))

import { matchInvoicePayments } from '@/lib/invoice-matching'

function txWithInvoice(description: string) {
  return {
    id: 'tx-1',
    amount: 1200,
    description,
    notes: null,
    date: new Date('2026-01-05T00:00:00.000Z'),
    currency: 'USD',
    account: { currency: 'USD' },
    invoicePaymentSuggestions: [],
    workspace: {
      type: 'CLIENT',
      clientProfile: {
        invoices: [{
          id: 'inv-1',
          invoiceNumber: 'INV-001',
          status: 'SENT',
          currency: 'USD',
          lineItems: [{ quantity: 1, unitPrice: 1200, forgivenAt: null }],
          payments: [],
        }],
      },
      propertyProfile: null,
    },
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.suggestionCreateMany.mockResolvedValue({ count: 1 })
})

describe('matchInvoicePayments suggestion-only contract (T01)', () => {
  it('persists pending InvoicePaymentSuggestion rows only — never InvoicePayment or PAID status', async () => {
    mocks.transactionFindMany.mockResolvedValue([txWithInvoice('Security deposit — Apt 2')])
    await matchInvoicePayments('user-1', ['tx-1'])

    expect(mocks.suggestionCreateMany).toHaveBeenCalledTimes(1)
    const data = mocks.suggestionCreateMany.mock.calls[0][0].data as Array<Record<string, unknown>>
    expect(data).toHaveLength(1)
    expect(data[0]).toMatchObject({
      transactionId: 'tx-1',
      invoiceId: 'inv-1',
      confidence: 'high',
    })
    expect(String(data[0].reasoning)).toContain('deposit')
    expect(mocks.invoicePaymentCreate).not.toHaveBeenCalled()
    expect(mocks.invoiceUpdate).not.toHaveBeenCalled()
    expect(mocks.runTransaction).not.toHaveBeenCalled()
  })

  it('creates only suggestions when the invoice number matches the credit memo', async () => {
    mocks.transactionFindMany.mockResolvedValue([txWithInvoice('Payment for INV-001')])
    await matchInvoicePayments('user-1', ['tx-1'])
    expect(mocks.suggestionCreateMany).toHaveBeenCalledTimes(1)
    expect(mocks.invoicePaymentCreate).not.toHaveBeenCalled()
    expect(mocks.invoiceUpdate).not.toHaveBeenCalled()
  })
})
