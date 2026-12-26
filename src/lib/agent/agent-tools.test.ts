import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  projectFindMany: vi.fn(),
  invoiceFindMany: vi.fn(),
  leaseFindMany: vi.fn(),
  propertyProfileFindMany: vi.fn(),
  tenantFindMany: vi.fn(),
  invoicePaymentFindMany: vi.fn(),
  transactionFindMany: vi.fn(),
  categorizationRuleFindMany: vi.fn(),
  accountFindMany: vi.fn(),
  financialReviewFindFirst: vi.fn(),
  getRentStatus: vi.fn(),
  getPerCurrencySummary: vi.fn(),
  getObservedCoverage: vi.fn(),
}))

vi.mock('@/lib/prisma', () => ({
  prisma: {
    project: { findMany: mocks.projectFindMany },
    invoice: { findMany: mocks.invoiceFindMany },
    lease: { findMany: mocks.leaseFindMany },
    propertyProfile: { findMany: mocks.propertyProfileFindMany },
    tenant: { findMany: mocks.tenantFindMany },
    invoicePayment: { findMany: mocks.invoicePaymentFindMany },
    transaction: { findMany: mocks.transactionFindMany },
    categorizationRule: { findMany: mocks.categorizationRuleFindMany },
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
import { FINANCE_TOOLS, dispatchTool, aggregate_transactions, query_transactions, search_transactions, get_rules, get_projects } from '@/lib/agent/finance-tools'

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
    mocks.projectFindMany.mockResolvedValue([{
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
    expect(JSON.parse(raw)).toMatchObject({ reviewLink: '/review?start=1', reviewMarkdownLink: '[Review](/review?start=1)' })
  })

  it('list_properties uses scheduled lease rent by currency, never the unit listing price', async () => {
    mocks.propertyProfileFindMany.mockResolvedValue([{
      project: { name: 'Oak', slug: 'oak' },
      address: '1 Oak St',
      city: 'Springfield',
      units: [
        { id: 'u1', status: 'LEASED', monthlyRent: 999, leases: [{ currency: 'USD', monthlyRent: 100 }] },
        { id: 'u2', status: 'LEASED', monthlyRent: 999, leases: [{ currency: 'EUR', monthlyRent: 200 }] },
        { id: 'u3', status: 'LEASED', monthlyRent: 999, leases: [] },
      ],
    }])
    const out = await dispatchPropertyTool('user-1', 'list_properties', {})
    expect(out).toContain('USD 100')
    expect(out).toContain('EUR 200')
    expect(out).not.toContain('999')
    expect(out).not.toContain('$')
  })
})

describe('Finance read tools per-currency totals (T16)', () => {
  it('aggregate_transactions groups bucket and grand totals by currency', async () => {
    mocks.transactionFindMany.mockResolvedValue([
      { date: new Date('2025-01-01'), amount: 10, tags: [], category: null, categoryRef: { name: 'Income', group: { name: 'Income' } }, payee: null, account: { name: 'A', currency: 'USD' }, project: null, splits: [] },
      { date: new Date('2025-01-02'), amount: 20, tags: [], category: null, categoryRef: { name: 'Income', group: { name: 'Income' } }, payee: null, account: { name: 'A', currency: 'USD' }, project: null, splits: [] },
      { date: new Date('2025-01-03'), amount: 30, tags: [], category: null, categoryRef: { name: 'Income', group: { name: 'Income' } }, payee: null, account: { name: 'B', currency: 'EUR' }, project: null, splits: [] },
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
    expect(data.coverage[0].evidence).toBe('unverified')
    expect(data.reviewLink).toBe('/review/review-1')
    expect(data.reviewMarkdownLink).toBe('[Review](/review/review-1)')
    expect(JSON.stringify(data)).not.toContain('$')
  })
})

describe('Finance tools project ownership (B1)', () => {
  const tx = (overrides: Record<string, unknown> = {}) => ({
    date: new Date('2025-01-01'),
    amount: -10,
    description: 'Coffee',
    notes: null,
    tags: [] as string[],
    category: null,
    categoryRef: { name: 'Food', group: { name: 'Expenses' } },
    payee: null,
    account: { name: 'A', currency: 'USD' },
    project: null,
    splits: [] as unknown[],
    ...overrides,
  })

  it('get_rules shows owned project names only and selects project.userId', async () => {
    mocks.categorizationRuleFindMany.mockResolvedValue([
      { name: 'Owned rule', isActive: true, priority: 10, conditions: {}, categoryRef: { name: 'Food' }, payee: null, project: { name: 'OwnedProj', userId: 'user-1', id: 'p1' } },
      { name: 'Foreign rule', isActive: true, priority: 5, conditions: {}, categoryRef: null, payee: null, project: { name: 'ForeignProj', userId: 'user-2', id: 'p2' } },
      { name: 'Unverifiable rule', isActive: false, priority: 1, conditions: {}, categoryRef: null, payee: null, project: { name: 'MysteryProj', id: 'p3' } },
    ])

    const out = await get_rules('user-1')
    expect(out).toContain('project→OwnedProj')
    expect(out).not.toContain('ForeignProj')
    expect(out).not.toContain('MysteryProj')
    expect(mocks.categorizationRuleFindMany.mock.calls[0][0].select.project.select.userId).toBe(true)
  })

  it('query_transactions hides foreign/unverifiable transaction and split project names', async () => {
    mocks.transactionFindMany.mockResolvedValue([
      tx({ project: { name: 'OwnedProj', userId: 'user-1', id: 'p1' } }),
      tx({ description: 'Foreign proj', amount: -20, project: { name: 'ForeignProj', userId: 'user-2', id: 'p2' } }),
      tx({
        description: 'Split proj', amount: -12,
        splits: [
          { amount: -5, sortOrder: 0, category: null, project: { name: 'SplitForeign', userId: 'user-2', id: 'p3' } },
          { amount: -7, sortOrder: 1, category: null, project: { name: 'SplitOwned', userId: 'user-1', id: 'p4' } },
        ],
      }),
      tx({ description: 'Unverifiable', amount: -3, project: { name: 'MysteryProj', id: 'p5' } }),
    ])

    const out = await query_transactions('user-1', {})
    expect(out).toContain('[OwnedProj]')
    expect(out).toContain('[SplitOwned]')
    expect(out).not.toContain('ForeignProj')
    expect(out).not.toContain('SplitForeign')
    expect(out).not.toContain('MysteryProj')

    const select = mocks.transactionFindMany.mock.calls[0][0].select
    expect(select.project.select.userId).toBe(true)
    expect(select.splits.select.project.select.userId).toBe(true)
  })

  it('search_transactions hides foreign project names but keeps owned ones', async () => {
    mocks.transactionFindMany.mockResolvedValue([
      tx({ project: { name: 'OwnedProj', userId: 'user-1', id: 'p1' } }),
      tx({ description: 'Other', project: { name: 'ForeignProj', userId: 'user-2', id: 'p2' } }),
    ])

    const out = await search_transactions('user-1', { query: 'Coffee' })
    expect(out).toContain('[OwnedProj]')
    expect(out).not.toContain('ForeignProj')
  })

  it('aggregate_transactions by project preserves owned totals', async () => {
    mocks.transactionFindMany.mockResolvedValue([
      tx({ amount: -10, project: { name: 'Alpha', userId: 'user-1', id: 'p1' } }),
      tx({ amount: -20, project: { name: 'Alpha', userId: 'user-1', id: 'p1' } }),
    ])

    const out = await aggregate_transactions('user-1', { groupBy: 'project' })
    expect(out).toContain('Alpha (USD): -30.00')
  })

  it('aggregate_transactions by project fails closed on a foreign same-name project instead of merging totals', async () => {
    mocks.transactionFindMany.mockResolvedValue([
      tx({ amount: -10, project: { name: 'Alpha', userId: 'user-1', id: 'p1' } }),
      tx({ amount: -999, project: { name: 'Alpha', userId: 'user-2', id: 'p2' } }),
    ])

    const out = await aggregate_transactions('user-1', { groupBy: 'project' })
    expect(out).toContain('could not be verified as owned')
    expect(out).toContain('No totals returned')
    expect(out).not.toContain('Alpha')
    expect(out).not.toContain('999')
    expect(out).not.toContain('totals by currency: USD')
  })

  it('aggregate_transactions by project fails closed when project ownership is unverifiable', async () => {
    mocks.transactionFindMany.mockResolvedValue([
      tx({ amount: -10, project: { name: 'MysteryProj', id: 'p9' } }),
    ])

    const out = await aggregate_transactions('user-1', { groupBy: 'project' })
    expect(out).toContain('could not be verified as owned')
    expect(out).not.toContain('MysteryProj')
    expect(out).not.toContain('totals by currency: USD')
  })

  it('aggregate_transactions by project fails closed on a foreign split project', async () => {
    mocks.transactionFindMany.mockResolvedValue([
      tx({
        amount: -15,
        splits: [
          { amount: -15, sortOrder: 0, category: null, project: { name: 'SplitForeign', userId: 'user-2', id: 'p2' } },
        ],
      }),
    ])

    const out = await aggregate_transactions('user-1', { groupBy: 'project' })
    expect(out).toContain('could not be verified as owned')
    expect(out).not.toContain('SplitForeign')
  })

  it('preserves the existing name grouping for verified owned projects', async () => {
    mocks.transactionFindMany.mockResolvedValue([
      tx({ amount: -10, project: { name: 'Alpha', userId: 'user-1', id: 'p1' } }),
      tx({ amount: -20, project: { name: 'Alpha', userId: 'user-1', id: 'p2' } }),
    ])

    const out = await aggregate_transactions('user-1', { groupBy: 'project' })
    expect(out).toContain('Alpha (USD): -30.00')
  })

  it('aggregate_transactions by category does not leak a foreign project name', async () => {
    mocks.transactionFindMany.mockResolvedValue([
      tx({ amount: -10, project: { name: 'ForeignProj', userId: 'user-2', id: 'p2' } }),
    ])

    const out = await aggregate_transactions('user-1', { groupBy: 'category' })
    expect(out).toContain('Food (USD): -10.00')
    expect(out).not.toContain('ForeignProj')
  })

  it('scopes the projectNames filter to owned projects', async () => {
    mocks.transactionFindMany.mockResolvedValue([])

    await aggregate_transactions('user-1', { groupBy: 'project', projectNames: ['Alpha'] })
    const where = mocks.transactionFindMany.mock.calls[0][0].where
    expect(where.project).toEqual({ userId: 'user-1', name: { in: ['Alpha'] } })
  })

  it('get_projects does not merge a foreign same-name project into owned totals', async () => {
    mocks.projectFindMany.mockResolvedValue([
      { id: 'p1', name: 'Alpha', type: 'CLIENT', isActive: true, description: null },
    ])
    mocks.transactionFindMany.mockResolvedValue([
      tx({ amount: -100, project: { name: 'Alpha', userId: 'user-1', id: 'p1' } }),
      tx({ amount: -999, project: { name: 'Alpha', userId: 'user-2', id: 'p2' } }),
    ])

    const out = await get_projects('user-1', {})
    expect(out).toContain('expenses: 100.00')
    expect(out).not.toContain('999')
    expect(out).not.toContain('1099')
  })
})
