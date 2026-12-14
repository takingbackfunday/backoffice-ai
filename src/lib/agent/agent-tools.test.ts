import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  workspaceFindMany: vi.fn(),
  invoiceFindMany: vi.fn(),
  leaseFindMany: vi.fn(),
  propertyProfileFindMany: vi.fn(),
  tenantFindMany: vi.fn(),
  invoicePaymentFindMany: vi.fn(),
  transactionFindMany: vi.fn(),
}))

vi.mock('@/lib/prisma', () => ({
  prisma: {
    workspace: { findMany: mocks.workspaceFindMany },
    invoice: { findMany: mocks.invoiceFindMany },
    lease: { findMany: mocks.leaseFindMany },
    propertyProfile: { findMany: mocks.propertyProfileFindMany },
    tenant: { findMany: mocks.tenantFindMany },
    invoicePayment: { findMany: mocks.invoicePaymentFindMany },
    transaction: { findMany: mocks.transactionFindMany },
  },
}))

import { STUDIO_TOOLS, dispatchStudioTool } from '@/lib/agent/studio-tools'
import { PROPERTY_TOOLS, dispatchPropertyTool } from '@/lib/agent/property-tools'
import { FINANCE_TOOLS, dispatchTool, aggregate_transactions } from '@/lib/agent/finance-tools'

const toolNames = (tools: typeof STUDIO_TOOLS) => tools.map(t => t.function.name)

beforeEach(() => {
  vi.clearAllMocks()
})

describe('Omni tool inventory (T05)', () => {
  it('removes direct financial write tools from STUDIO_TOOLS and dispatcher', async () => {
    const names = toolNames(STUDIO_TOOLS)
    for (const removed of ['create_invoice', 'send_invoice', 'record_payment', 'send_reminder']) {
      expect(names).not.toContain(removed)
      const result = await dispatchStudioTool('user-1', removed, {})
      expect(result).toContain('Unknown tool')
    }
    expect(names).toEqual(expect.arrayContaining(['list_clients', 'find_client', 'list_invoices', 'get_outstanding_summary']))
  })

  it('removes compute_runway and get_tax_estimate from FINANCE_TOOLS and dispatcher', async () => {
    const names = toolNames(FINANCE_TOOLS)
    expect(names).not.toContain('compute_runway')
    expect(names).not.toContain('get_tax_estimate')
    expect(await dispatchTool('user-1', 'compute_runway', {})).toContain('Unknown tool')
    expect(await dispatchTool('user-1', 'get_tax_estimate', {})).toContain('Unknown tool')
  })

  it('keeps only read tools in property tools', () => {
    expect(toolNames(PROPERTY_TOOLS)).toContain('list_overdue_tenants')
  })
})

describe('get_outstanding_summary per-currency derivation (T05/T16)', () => {
  it('excludes DRAFT/VOID, respects forgiven/voided, and groups totals by currency', async () => {
    const today = new Date()
    mocks.workspaceFindMany.mockResolvedValue([{
      id: 'p1',
      name: 'Acme',
      clientProfile: {
        invoices: [
          { id: 'usd-future', invoiceNumber: 'INV-1', currency: 'USD', status: 'SENT', dueDate: new Date('2099-01-01'), lineItems: [{ quantity: 1, unitPrice: 100, forgivenAt: null }], payments: [] },
          { id: 'usd-partial', invoiceNumber: 'INV-2', currency: 'USD', status: 'SENT', dueDate: new Date('2020-01-01'), lineItems: [{ quantity: 1, unitPrice: 100, forgivenAt: null }], payments: [{ amount: 50, voidedAt: null }] },
          { id: 'usd-overdue', invoiceNumber: 'INV-3', currency: 'USD', status: 'SENT', dueDate: new Date('2020-01-01'), lineItems: [{ quantity: 1, unitPrice: 100, forgivenAt: null }, { quantity: 1, unitPrice: 50, forgivenAt: new Date() }], payments: [{ amount: 100, voidedAt: new Date() }] },
          { id: 'eur-overdue', invoiceNumber: 'INV-4', currency: 'EUR', status: 'SENT', dueDate: new Date('2020-01-01'), lineItems: [{ quantity: 1, unitPrice: 200, forgivenAt: null }], payments: [] },
          { id: 'usd-draft', invoiceNumber: 'INV-5', currency: 'USD', status: 'DRAFT', dueDate: new Date('2020-01-01'), lineItems: [{ quantity: 1, unitPrice: 999, forgivenAt: null }], payments: [] },
          { id: 'usd-void', invoiceNumber: 'INV-6', currency: 'USD', status: 'VOID', dueDate: new Date('2020-01-01'), lineItems: [{ quantity: 1, unitPrice: 999, forgivenAt: null }], payments: [] },
          { id: 'usd-today', invoiceNumber: 'INV-7', currency: 'USD', status: 'SENT', dueDate: today, lineItems: [{ quantity: 1, unitPrice: 75, forgivenAt: null }], payments: [] },
        ],
      },
    }])

    const raw = await dispatchStudioTool('user-1', 'get_outstanding_summary', {})
    const summary = JSON.parse(raw)

    expect(summary.totalsByCurrency.USD).toEqual({ outstanding: 325, overdueCount: 1, overdueTotal: 100 })
    expect(summary.totalsByCurrency.EUR).toEqual({ outstanding: 200, overdueCount: 1, overdueTotal: 200 })
    expect(summary.byClient).toEqual(expect.arrayContaining([
      { clientName: 'Acme', currency: 'USD', outstanding: 325, overdueAmount: 100 },
      { clientName: 'Acme', currency: 'EUR', outstanding: 200, overdueAmount: 200 },
    ]))
  })
})

describe('Property read tools per-currency and overdue math (T05/T16)', () => {
  it('list_overdue_tenants only counts derived OVERDUE invoices and groups currency', async () => {
    const today = new Date()
    mocks.leaseFindMany.mockResolvedValue([
      {
        tenant: { name: 'Alice', email: 'alice@example.com' },
        unit: { unitLabel: 'A', propertyProfile: { workspace: { name: 'Oak' } } },
        invoices: [
          { currency: 'USD', status: 'SENT', dueDate: new Date('2020-01-01'), lineItems: [{ quantity: 1, unitPrice: 100 }], payments: [] },
          { currency: 'USD', status: 'SENT', dueDate: new Date('2099-01-01'), lineItems: [{ quantity: 1, unitPrice: 50 }], payments: [] },
          { currency: 'USD', status: 'SENT', dueDate: today, lineItems: [{ quantity: 1, unitPrice: 20 }], payments: [] },
          { currency: 'USD', status: 'DRAFT', dueDate: new Date('2020-01-01'), lineItems: [{ quantity: 1, unitPrice: 999 }], payments: [] },
          { currency: 'USD', status: 'VOID', dueDate: new Date('2020-01-01'), lineItems: [{ quantity: 1, unitPrice: 999 }], payments: [] },
        ],
      },
      {
        tenant: { name: 'Bob', email: 'bob@example.com' },
        unit: { unitLabel: 'B', propertyProfile: { workspace: { name: 'Pine' } } },
        invoices: [
          { currency: 'EUR', status: 'SENT', dueDate: new Date('2020-01-01'), lineItems: [{ quantity: 1, unitPrice: 200 }], payments: [] },
        ],
      },
      {
        tenant: { name: 'Cara', email: 'cara@example.com' },
        unit: { unitLabel: 'C', propertyProfile: { workspace: { name: 'Birch' } } },
        invoices: [
          { currency: 'USD', status: 'DRAFT', dueDate: new Date('2020-01-01'), lineItems: [{ quantity: 1, unitPrice: 999 }], payments: [] },
          { currency: 'USD', status: 'SENT', dueDate: new Date('2099-01-01'), lineItems: [{ quantity: 1, unitPrice: 100 }], payments: [] },
        ],
      },
    ])

    const out = await dispatchPropertyTool('user-1', 'list_overdue_tenants', {})
    expect(out).toContain('Alice')
    expect(out).toContain('USD 100')
    expect(out).toContain('Bob')
    expect(out).toContain('EUR 200')
    expect(out).not.toContain('Cara')
    expect(out).not.toContain('$')
  })

  it('list_properties groups monthly revenue by lease currency', async () => {
    mocks.propertyProfileFindMany.mockResolvedValue([{
      workspace: { name: 'Oak', slug: 'oak' },
      address: '1 Oak St',
      city: 'Springfield',
      units: [
        { id: 'u1', status: 'LEASED', monthlyRent: 100, leases: [{ currency: 'USD' }] },
        { id: 'u2', status: 'LEASED', monthlyRent: 200, leases: [{ currency: 'EUR' }] },
      ],
    }])
    const out = await dispatchPropertyTool('user-1', 'list_properties', {})
    expect(out).toContain('USD 100')
    expect(out).toContain('EUR 200')
    expect(out).not.toContain('$')
  })
})

describe('Finance read tools per-currency totals (T16)', () => {
  it('aggregate_transactions groups bucket and grand totals by currency', async () => {
    mocks.transactionFindMany.mockResolvedValue([
      { date: new Date('2025-01-01'), amount: 10, tags: [], category: null, categoryRef: { name: 'Income', group: { name: 'Income' } }, payee: null, account: { name: 'A', currency: 'USD' }, workspace: null, splits: [] },
      { date: new Date('2025-01-02'), amount: 20, tags: [], category: null, categoryRef: { name: 'Income', group: { name: 'Income' } }, payee: null, account: { name: 'A', currency: 'USD' }, workspace: null, splits: [] },
      { date: new Date('2025-01-03'), amount: 30, tags: [], category: null, categoryRef: { name: 'Income', group: { name: 'Income' } }, payee: null, account: { name: 'B', currency: 'EUR' }, workspace: null, splits: [] },
    ])

    const out = await aggregate_transactions('user-1', { groupBy: 'category' })
    expect(out).toContain('Income (USD): 30.00')
    expect(out).toContain('Income (EUR): 30.00')
    expect(out).toContain('EUR 30.00; USD 30.00')
    expect(out).not.toContain('60.00')
  })
})
