import { afterEach, describe, it, expect, vi } from 'vitest'
import { deriveInvoiceStatus, recalcInvoiceStatus } from '@/lib/invoice-status'
import { computeInvoiceTotals } from '@/lib/money'

describe('computeInvoiceTotals', () => {
  it('computes total from line items', () => {
    const invoice = {
      lineItems: [
        { quantity: 2, unitPrice: 50 },
        { quantity: 1, unitPrice: 100 },
      ],
      payments: [],
    }
    const { total, paid, balance } = computeInvoiceTotals(invoice)
    expect(total.toNumber()).toBe(200)
    expect(paid.toNumber()).toBe(0)
    expect(balance.toNumber()).toBe(200)
  })

  it('excludes forgiven line items', () => {
    const invoice = {
      lineItems: [
        { quantity: 1, unitPrice: 100 },
        { quantity: 1, unitPrice: 50, forgivenAt: new Date() },
      ],
      payments: [],
    }
    const { total } = computeInvoiceTotals(invoice)
    expect(total.toNumber()).toBe(100)
  })

  it('sums payments', () => {
    const invoice = {
      lineItems: [{ quantity: 1, unitPrice: 100 }],
      payments: [
        { amount: 30 },
        { amount: 70 },
      ],
    }
    const { paid, balance } = computeInvoiceTotals(invoice)
    expect(paid.toNumber()).toBe(100)
    expect(balance.toNumber()).toBe(0)
  })

  it('excludes voided payments', () => {
    const invoice = {
      lineItems: [{ quantity: 1, unitPrice: 100 }],
      payments: [
        { amount: 50 },
        { amount: 50, voidedAt: new Date() },
      ],
    }
    const { paid } = computeInvoiceTotals(invoice)
    expect(paid.toNumber()).toBe(50)
  })

  it('handles decimal quantities and prices', () => {
    const invoice = {
      lineItems: [{ quantity: 3, unitPrice: 0.1 }],
      payments: [],
    }
    const { total } = computeInvoiceTotals(invoice)
    expect(total.toNumber()).toBe(0.3)
  })

  it('handles empty line items and payments', () => {
    const invoice = { lineItems: [], payments: [] }
    const { total, paid, balance } = computeInvoiceTotals(invoice)
    expect(total.toNumber()).toBe(0)
    expect(paid.toNumber()).toBe(0)
    expect(balance.toNumber()).toBe(0)
  })

  it('handles null/undefined quantities and prices', () => {
    const invoice = {
      lineItems: [{ quantity: null, unitPrice: 100 }],
      payments: [],
    }
    const { total } = computeInvoiceTotals(invoice)
    expect(total.toNumber()).toBe(0)
  })
})

describe('deriveInvoiceStatus', () => {
  it('returns VOID for total <= 0', () => {
    const invoice = {
      lineItems: [{ quantity: 0, unitPrice: 0 }],
      payments: [],
      status: 'SENT' as const,
      dueDate: new Date('2024-12-31'),
    }
    expect(deriveInvoiceStatus(invoice)).toBe('VOID')
  })

  it('returns PAID when paid >= total', () => {
    const invoice = {
      lineItems: [{ quantity: 1, unitPrice: 100 }],
      payments: [{ amount: 100 }],
      status: 'SENT' as const,
      dueDate: new Date('2024-12-31'),
    }
    expect(deriveInvoiceStatus(invoice)).toBe('PAID')
  })

  it('returns PARTIAL when paid > 0 but < total', () => {
    const invoice = {
      lineItems: [{ quantity: 1, unitPrice: 100 }],
      payments: [{ amount: 50 }],
      status: 'SENT' as const,
      dueDate: new Date('2024-12-31'),
    }
    expect(deriveInvoiceStatus(invoice)).toBe('PARTIAL')
  })

  it('returns OVERDUE when due date is past and no payment', () => {
    const invoice = {
      lineItems: [{ quantity: 1, unitPrice: 100 }],
      payments: [],
      status: 'SENT' as const,
      dueDate: new Date('2024-01-01'),
    }
    const now = new Date('2024-06-15')
    expect(deriveInvoiceStatus(invoice, now)).toBe('OVERDUE')
  })

  it('returns SENT when due date is future and no payment', () => {
    const invoice = {
      lineItems: [{ quantity: 1, unitPrice: 100 }],
      payments: [],
      status: 'SENT' as const,
      dueDate: new Date('2025-12-31'),
    }
    const now = new Date('2024-06-15')
    expect(deriveInvoiceStatus(invoice, now)).toBe('SENT')
  })

  it('preserves DRAFT status', () => {
    const invoice = {
      lineItems: [{ quantity: 1, unitPrice: 100 }],
      payments: [],
      status: 'DRAFT' as const,
      dueDate: new Date('2024-01-01'),
    }
    expect(deriveInvoiceStatus(invoice, new Date('2024-06-15'))).toBe('DRAFT')
  })

  it('preserves VOID status', () => {
    const invoice = {
      lineItems: [{ quantity: 1, unitPrice: 100 }],
      payments: [{ amount: 100 }],
      status: 'VOID' as const,
      dueDate: new Date('2024-12-31'),
    }
    expect(deriveInvoiceStatus(invoice)).toBe('VOID')
  })

  it('handles string dueDate', () => {
    const invoice = {
      lineItems: [{ quantity: 1, unitPrice: 100 }],
      payments: [],
      status: 'SENT' as const,
      dueDate: '2024-01-01',
    }
    const now = new Date('2024-06-15')
    expect(deriveInvoiceStatus(invoice, now)).toBe('OVERDUE')
  })

  it('handles null dueDate', () => {
    const invoice = {
      lineItems: [{ quantity: 1, unitPrice: 100 }],
      payments: [],
      status: 'SENT' as const,
      dueDate: null,
    }
    expect(deriveInvoiceStatus(invoice)).toBe('SENT')
  })

  it('uses date-only comparison (ignores time)', () => {
    const invoice = {
      lineItems: [{ quantity: 1, unitPrice: 100 }],
      payments: [],
      status: 'SENT' as const,
      dueDate: '2024-06-15',
    }
    // Due date is today at midnight, now is 11:59 PM — should still be SENT
    const now = new Date('2024-06-15T23:59:59Z')
    expect(deriveInvoiceStatus(invoice, now)).toBe('SENT')
  })

  it('transitions to OVERDUE the day after due date', () => {
    const invoice = {
      lineItems: [{ quantity: 1, unitPrice: 100 }],
      payments: [],
      status: 'SENT' as const,
      dueDate: '2024-06-15',
    }
    const now = new Date('2024-06-16T00:00:01Z')
    expect(deriveInvoiceStatus(invoice, now)).toBe('OVERDUE')
  })

  it('exceeds total (overpayment) still returns PAID', () => {
    const invoice = {
      lineItems: [{ quantity: 1, unitPrice: 100 }],
      payments: [{ amount: 150 }],
      status: 'SENT' as const,
      dueDate: new Date('2024-12-31'),
    }
    expect(deriveInvoiceStatus(invoice)).toBe('PAID')
  })
})

describe('recalcInvoiceStatus tx-aware UTC date-only', () => {
  const makeDb = () => ({
    invoice: {
      findUniqueOrThrow: vi.fn(),
      update: vi.fn(),
    },
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('uses the supplied transaction client and UTC calendar-day comparison (today-due is SENT, not OVERDUE)', async () => {
    vi.useFakeTimers({ now: new Date('2025-06-15T23:30:00.000Z') })
    const db = makeDb()
    db.invoice.findUniqueOrThrow.mockResolvedValue({
      id: 'inv-1',
      status: 'SENT',
      dueDate: new Date('2025-06-15T00:00:00.000Z'),
      lineItems: [{ quantity: 1, unitPrice: 100 }],
      payments: [],
    })
    await recalcInvoiceStatus(db as never, 'inv-1')
    expect(db.invoice.findUniqueOrThrow).toHaveBeenCalledWith({
      where: { id: 'inv-1' },
      include: { lineItems: true, payments: true },
    })
    // Same UTC calendar day -> SENT (old `new Date(dueDate) < new Date()` wrongly said OVERDUE)
    expect(db.invoice.update).not.toHaveBeenCalled()

    db.invoice.findUniqueOrThrow.mockResolvedValue({
      id: 'inv-2',
      status: 'SENT',
      dueDate: new Date('2025-06-14T00:00:00.000Z'),
      lineItems: [{ quantity: 1, unitPrice: 100 }],
      payments: [],
    })
    await recalcInvoiceStatus(db as never, 'inv-2')
    expect(db.invoice.update).toHaveBeenCalledWith({ where: { id: 'inv-2' }, data: { status: 'OVERDUE' } })
  })

  it('respects forgiven lines and voided payments via shared totals', async () => {
    const db = makeDb()
    db.invoice.findUniqueOrThrow.mockResolvedValue({
      id: 'inv-3',
      status: 'SENT',
      dueDate: new Date('2020-01-01T00:00:00.000Z'),
      lineItems: [{ quantity: 1, unitPrice: 100 }, { quantity: 1, unitPrice: 50, forgivenAt: new Date() }],
      payments: [{ amount: 100, voidedAt: new Date() }],
    })
    await recalcInvoiceStatus(db as never, 'inv-3')
    expect(db.invoice.update).toHaveBeenCalledWith({ where: { id: 'inv-3' }, data: { status: 'OVERDUE' } })
  })

  it('preserves DRAFT unless activateDraft is explicitly requested', async () => {
    const db = makeDb()
    const draft = {
      id: 'inv-4',
      status: 'DRAFT',
      dueDate: new Date('2099-01-01T00:00:00.000Z'),
      lineItems: [{ quantity: 1, unitPrice: 100 }],
      payments: [{ amount: 100 }],
    }
    db.invoice.findUniqueOrThrow.mockResolvedValue(draft)
    await recalcInvoiceStatus(db as never, 'inv-4')
    expect(db.invoice.update).not.toHaveBeenCalled()

    await recalcInvoiceStatus(db as never, 'inv-4', { activateDraft: true })
    expect(db.invoice.update).toHaveBeenCalledWith({ where: { id: 'inv-4' }, data: { status: 'PAID' } })
  })
})