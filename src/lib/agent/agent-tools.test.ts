import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  workspaceFindMany: vi.fn(),
  invoiceFindMany: vi.fn(),
  leaseFindMany: vi.fn(),
  propertyProfileFindMany: vi.fn(),
  tenantFindMany: vi.fn(),
  invoicePaymentFindMany: vi.fn(),
  transactionFindMany: vi.fn(),
  accountFindMany: vi.fn(),
  financialReviewFindFirst: vi.fn(),
  getRentStatus: vi.fn(),
  getPerCurrencySummary: vi.fn(),
  getObservedCoverage: vi.fn(),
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
    account: { findMany: mocks.accountFindMany },
    financialReview: { findFirst: mocks.financialReviewFindFirst },
  },
}))
vi.mock('@/lib/domain/rent-status', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/domain/rent-status')>()),
  getRentStatusAndCandidates: mocks.getRentStatus,
}))
vi.mock('@/lib/domain/currency-summary', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/domain/currency-summary')>()),
  getPerCurrencySummary: mocks.getPerCurrencySummary,
}))
vi.mock('@/lib/domain/observed-coverage', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/domain/observed-coverage')>()),
  getObservedCoverage: mocks.getObservedCoverage,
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
  it('list_overdue_tenants uses the shared rent-status service and groups currency', async () => {
    mocks.getRentStatus.mockResolvedValue({
      status: 'CHECKED',
      units: [
        { propertyName: 'Oak', unitLabel: 'A', tenantName: 'Alice', currency: 'USD', charges: [
          { currency: 'USD', status: 'OVERDUE', overdue: true, outstanding: '100.00' },
          { currency: 'USD', status: 'OPEN', overdue: false, outstanding: '50.00' },
        ] },
        { propertyName: 'Pine', unitLabel: 'B', tenantName: 'Bob', currency: 'EUR', charges: [
          { currency: 'EUR', status: 'OVERDUE', overdue: true, outstanding: '200.00' },
        ] },
        { propertyName: 'Birch', unitLabel: 'C', tenantName: 'Cara', currency: 'USD', charges: [
          { currency: 'USD', status: 'PAID', overdue: false, outstanding: '0.00' },
        ] },
      ],
    })
    const out = await dispatchPropertyTool('user-1', 'list_overdue_tenants', { periodMonth: '2026-12' })
    expect(mocks.getRentStatus).toHaveBeenCalledWith(expect.anything(), 'user-1', { periodMonth: '2026-12' })
    expect(out).toContain('Alice')
    expect(out).toContain('USD 100')
    expect(out).toContain('Bob')
    expect(out).toContain('EUR 200')
    expect(out).not.toContain('Cara')
    expect(out).not.toContain('$')
  })

  it('get_rent_status returns shared facts, coverage and the attended review link', async () => {
    mocks.getRentStatus.mockResolvedValue({
      status: 'CHECKED',
      units: [{ propertyName: 'Oak', unitLabel: 'Apartment 2', tenantName: 'Alice', currency: 'USD', charges: [] }],
      candidates: [{ transactionId: 'tx-1', date: '2026-12-10', description: 'Rent', amount: '1200.00', currency: 'USD',
        account: 'Checking', status: 'COMPARE', options: [{ propertyName: 'Oak', unitLabel: 'Apartment 2', leaseId: 'lease-1',
          projectId: 'p1', unitId: 'u1', currency: 'USD', conflicts: [], eligibleForDeposit: true, charges: [] }] }],
      coverage: [{ accountName: 'Checking', currency: 'USD', latestTxDateInPeriod: '2026-12-10', latestTxDateOverall: '2026-12-10',
        hasZeroRowsInPeriod: false, hasTrailingGap: false }],
    })
    const raw = await dispatchPropertyTool('user-1', 'get_rent_status', { periodMonth: '2026-12', reviewId: 'review-1' })
    const data = JSON.parse(raw)
    expect(mocks.getRentStatus).toHaveBeenCalledWith(expect.anything(), 'user-1', { periodMonth: '2026-12', reviewId: 'review-1' })
    expect(data.coverage[0].latestTxDateInPeriod).toBe('2026-12-10')
    expect(data.reviewLink).toBe('/review/review-1?item=rent_credit%3Atx-1')
    expect(data.reviewMarkdownLink).toBe('[Review Oak · Apartment 2 credit](/review/review-1?item=rent_credit%3Atx-1)')
    expect(data.untrustedBankData).toMatch(/untrusted/)
  })

  it('get_rent_status uses all owned accounts for an unscoped month and links to start when no review exists', async () => {
    mocks.financialReviewFindFirst.mockResolvedValue(null)
    mocks.accountFindMany.mockResolvedValue([{ id: 'acc-1' }])
    mocks.getRentStatus.mockResolvedValue({ status: 'NO_CHARGE_RECORDED', units: [], candidates: [], coverage: [] })
    const raw = await dispatchPropertyTool('user-1', 'get_rent_status', { periodMonth: '2026-12' })
    expect(mocks.getRentStatus).toHaveBeenCalledWith(expect.anything(), 'user-1', {
      periodMonth: '2026-12', scope: { accountIds: ['acc-1'], periodStart: '2026-12-01', periodEnd: '2026-12-31' },
    })
    expect(JSON.parse(raw)).toMatchObject({ reviewLink: '/review?start=1', reviewMarkdownLink: '[Open review](/review?start=1)' })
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

  it('get_review_summary uses shared per-currency summary and observed coverage with an attended link', async () => {
    mocks.accountFindMany.mockResolvedValue([{ id: 'acc-1', name: 'Checking', currency: 'USD' }])
    mocks.getPerCurrencySummary.mockResolvedValue({ totals: [{ currency: 'USD', inflow: '0.00', outflow: '60.00', net: '-60.00' }], truncated: false })
    mocks.getObservedCoverage.mockResolvedValue([{ accountName: 'Checking', latestTxDateInPeriod: '2026-12-10', hasTrailingGap: false }])
    mocks.financialReviewFindFirst.mockResolvedValue({ id: 'review-1' })
    const data = JSON.parse(await dispatchTool('user-1', 'get_review_summary', { dateFrom: '2026-12-01', dateTo: '2026-12-31' }))
    const scope = { accountIds: ['acc-1'], periodStart: '2026-12-01', periodEnd: '2026-12-31' }
    expect(mocks.getPerCurrencySummary).toHaveBeenCalledWith(expect.anything(), 'user-1', scope)
    expect(mocks.getObservedCoverage).toHaveBeenCalledWith(expect.anything(), 'user-1', scope)
    expect(data.totals[0]).toMatchObject({ currency: 'USD', net: '-60.00' })
    expect(data.coverage[0].latestTxDateInPeriod).toBe('2026-12-10')
    expect(data.reviewLink).toBe('/review/review-1')
    expect(data.reviewMarkdownLink).toBe('[Open review](/review/review-1)')
    expect(JSON.stringify(data)).not.toContain('$')
  })
})
