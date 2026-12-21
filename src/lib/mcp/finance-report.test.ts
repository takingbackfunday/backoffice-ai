import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as XLSX from 'xlsx'
import { money } from '@/lib/money'
import { ledgerLineScopeWhere } from './finance-data'
import {
  ACCOUNTANT_EXPORT_LIMIT, buildAccountantWorkbook, buildFinanceExport, excelFilename,
  EXPORT_WARNINGS, FinanceExportInputError, financeExportResult, financeExportWhere,
  isTransferOrSettlement, previewFinanceExport,
} from './finance-report'

const mocks = vi.hoisted(() => ({
  listAccounts: vi.fn(), listTransactions: vi.fn(), findProject: vi.fn(),
  createTransaction: vi.fn(), updateTransaction: vi.fn(),
}))
vi.mock('@/lib/prisma', () => ({ prisma: {
  account: { findMany: mocks.listAccounts },
  transaction: {
    findMany: mocks.listTransactions, create: mocks.createTransaction, update: mocks.updateTransaction,
  },
  workspace: { findFirst: mocks.findProject },
} }))

const userId = 'user_finance_owner'
const usdMain = { id: 'usd-main', name: 'USD Main', currency: 'USD', lastImportAt: new Date('2025-02-01T12:30:00Z'), userId }
const usdSecond = { id: 'usd-second', name: 'USD Second', currency: 'USD', lastImportAt: null, userId }
const eur = { id: 'eur', name: 'EUR Account', currency: 'EUR', lastImportAt: new Date('2025-01-15T08:00:00Z'), userId }
const emptyUsd = { id: 'usd-empty', name: 'USD Empty', currency: 'USD', lastImportAt: null, userId }
const accounts = [usdMain, usdSecond, eur, emptyUsd]
const selected = accounts.map(account => account.id)

const sales = {
  id: 'cat-sales', name: 'Sales', groupId: 'grp-income', userId,
  group: { name: 'Income', taxType: 'income', scheduleRef: 'C', userId },
}
const materials = {
  id: 'cat-materials', name: 'Materials', groupId: 'grp-expense', userId,
  group: { name: 'Expenses', taxType: 'expense', scheduleRef: 'E', userId },
}
const transfer = {
  id: 'cat-transfer', name: 'Account transfer', groupId: 'grp-transfer', userId,
  group: { name: 'Transfers', taxType: 'non_deductible', scheduleRef: null, userId },
}

function row(overrides: Record<string, unknown> = {}) {
  const base = {
    id: 'tx', date: new Date('2025-01-02T00:00:00Z'), amount: money('0.00'), description: 'Entry',
    categoryId: null, category: null, account: usdMain, workspace: null, workspaceId: null,
    categoryRef: null, invoicePayment: null, invoicePaymentSuggestions: [], bill: null,
    splits: [], _count: { receipts: 0 },
  }
  const merged = { ...base, ...overrides }
  return { ...merged, workspaceId: (merged.workspace as { id?: string } | null)?.id ?? null }
}

const projA = { id: 'projA', name: 'Project A', userId }
const projB = { id: 'projB', name: 'Project B', userId }

function splitLine(
  splitId: string,
  amount: string,
  workspace: { id: string; name: string; userId: string } | null,
  sortOrder = 0,
) {
  return {
    id: splitId, amount: money(amount), categoryId: sales.id, workspaceId: workspace?.id ?? null,
    sortOrder, category: sales, workspace,
  }
}

const goldenRows = [
  row({
    id: 'deposit', date: new Date('2025-01-02T00:00:00Z'), amount: money('125.25'),
    description: '=HYPERLINK("https://evil.example","click")', categoryId: sales.id, categoryRef: sales,
    invoicePayment: { id: 'payment-1' }, _count: { receipts: 2 },
  }),
  row({
    id: 'vendor', date: new Date('2025-01-03T00:00:00Z'), amount: money('-20.10'), description: 'Vendor bill',
    categoryId: materials.id, categoryRef: materials, bill: { id: 'bill-1' },
  }),
  row({
    id: 'transfer-out', date: new Date('2025-01-04T00:00:00Z'), amount: money('-50.00'),
    description: 'Transfer out', category: ' Account transfer ', account: usdSecond,
  }),
  row({
    id: 'transfer-in', date: new Date('2025-01-05T00:00:00Z'), amount: money('50.00'),
    description: 'Transfer in', categoryId: transfer.id, categoryRef: transfer, account: usdSecond,
  }),
  row({
    id: 'pending', date: new Date('2025-01-06T00:00:00Z'), amount: money('-5.15'), description: 'Uncategorized',
    invoicePaymentSuggestions: [{ id: 'suggestion-1' }],
  }),
  row({
    id: 'eur-row', date: new Date('2025-01-07T00:00:00Z'), amount: money('-10.00'), description: 'EUR debit',
    categoryId: materials.id, categoryRef: materials, account: eur,
  }),
  row({
    id: 'outside-range', date: new Date('2024-12-31T00:00:00Z'), amount: money('999.00'), description: 'Outside',
  }),
  row({
    id: 'foreign-account', date: new Date('2025-01-08T00:00:00Z'), amount: money('888.00'), description: 'Foreign',
    account: { id: 'foreign-account', name: 'Foreign', currency: 'USD', lastImportAt: null, userId: 'other-user' },
  }),
]

function mockDatabase() {
  mocks.listAccounts.mockImplementation(async ({ where }) => accounts.filter(account =>
    account.userId === where.userId && (where.id as { in: string[] }).in.includes(account.id)))
  mocks.listTransactions.mockImplementation(async ({ where }) => {
    const ids = (where.accountId as { in: string[] }).in
    const from = (where.date as { gte: Date }).gte.getTime()
    const to = (where.date as { lte: Date }).lte.getTime()
    const projectId = where.workspaceId as string | null | undefined
    return goldenRows.filter(candidate => {
      if (!ids.includes(candidate.account.id) || candidate.account.userId !== userId) return false
      if (candidate.date.getTime() < from || candidate.date.getTime() > to) return false
      if (projectId !== undefined && candidate.workspaceId !== projectId) return false
      return true
    }).slice(0, where.take as number)
  })
}

async function golden() {
  return buildFinanceExport(userId, {
    dateFrom: '2025-01-01', dateTo: '2025-01-31', accountIds: selected,
  })
}

describe('finance report builder', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    mockDatabase()
  })

  it('builds the golden totals, coverage, exceptions and a row-free preview', async () => {
    const dataset = await golden()
    expect(dataset.rows.map(entry => entry.id)).toEqual([
      'deposit', 'vendor', 'transfer-out', 'transfer-in', 'pending', 'eur-row',
    ])
    expect(dataset.currencies).toEqual([
      {
        currency: 'EUR',
        all: { inflow: '0.00', outflow: '10.00', net: '-10.00', count: 1 },
        excludingCategorizedTransfers: { inflow: '0.00', outflow: '10.00', net: '-10.00', count: 1 },
        excludingTransfersAndSettlements: { inflow: '0.00', outflow: '10.00', net: '-10.00', count: 1 },
      },
      {
        currency: 'USD',
        all: { inflow: '175.25', outflow: '75.25', net: '100.00', count: 5 },
        excludingCategorizedTransfers: { inflow: '125.25', outflow: '25.25', net: '100.00', count: 3 },
        excludingTransfersAndSettlements: { inflow: '125.25', outflow: '25.25', net: '100.00', count: 3 },
      },
    ])
    expect(dataset.coverage).toEqual([
      { accountId: 'usd-main', accountName: 'USD Main', currency: 'USD', lastImportAt: '2025-02-01T12:30:00.000Z', rowCount: 3, firstObservedDate: '2025-01-02', lastObservedDate: '2025-01-06', reconciliationStatus: 'not_verified' },
      { accountId: 'usd-second', accountName: 'USD Second', currency: 'USD', lastImportAt: null, rowCount: 2, firstObservedDate: '2025-01-04', lastObservedDate: '2025-01-05', reconciliationStatus: 'not_verified' },
      { accountId: 'eur', accountName: 'EUR Account', currency: 'EUR', lastImportAt: '2025-01-15T08:00:00.000Z', rowCount: 1, firstObservedDate: '2025-01-07', lastObservedDate: '2025-01-07', reconciliationStatus: 'not_verified' },
      { accountId: 'usd-empty', accountName: 'USD Empty', currency: 'USD', lastImportAt: null, rowCount: 0, firstObservedDate: null, lastObservedDate: null, reconciliationStatus: 'not_verified' },
    ])
    expect(dataset.exceptions).toEqual([
      { transactionId: 'transfer-out', code: 'CATEGORIZED_TRANSFER' },
      { transactionId: 'transfer-in', code: 'CATEGORIZED_TRANSFER' },
      { transactionId: 'pending', code: 'UNCATEGORIZED' },
      { transactionId: 'pending', code: 'PENDING_INVOICE_MATCH' },
    ])
    expect(dataset.warnings).toEqual(EXPORT_WARNINGS)
    expect(dataset.downloadPath).toBe(
      '/api/finance/accountant-export?dateFrom=2025-01-01&dateTo=2025-01-31&accountId=usd-main&accountId=usd-second&accountId=eur&accountId=usd-empty',
    )

    const totals = new Map<string, { inflow: ReturnType<typeof money>; outflow: ReturnType<typeof money>; count: number }>()
    for (const category of dataset.categoryTotals) {
      const current = totals.get(category.currency) ?? { inflow: money(0), outflow: money(0), count: 0 }
      current.inflow = current.inflow.plus(category.inflow)
      current.outflow = current.outflow.plus(category.outflow)
      current.count += category.count
      totals.set(category.currency, current)
    }
    for (const currency of dataset.currencies) {
      const grouped = totals.get(currency.currency)!
      expect(grouped.inflow.toFixed(2)).toBe(currency.all.inflow)
      expect(grouped.outflow.toFixed(2)).toBe(currency.all.outflow)
      expect(grouped.count).toBe(currency.all.count)
    }
    expect(new Set(dataset.categoryTotals.filter(item => item.label === 'Account transfer').map(item => item.key)))
      .toEqual(new Set(['legacy:Account transfer', 'category:cat-transfer']))

    const preview = previewFinanceExport(dataset)
    expect(preview).not.toHaveProperty('rows')
    expect(preview).not.toHaveProperty('categoryTotals')
    expect(preview).not.toHaveProperty('pivots')
    expect(preview).not.toHaveProperty('exceptions')
    expect(JSON.stringify(preview)).not.toContain('Uncategorized')
    expect(JSON.stringify(preview)).not.toContain('HYPERLINK')

    const call = mocks.listTransactions.mock.calls[0][0]
    expect(call.take).toBe(ACCOUNTANT_EXPORT_LIMIT + 1)
    expect(call.orderBy).toEqual([{ date: 'asc' }, { id: 'asc' }])
    expect(call.where).toEqual({
      account: { userId }, accountId: { in: selected },
      date: { gte: new Date('2025-01-01T00:00:00Z'), lte: new Date('2025-01-31T23:59:59.999Z') },
    })
    expect(call.select.account.select).toEqual({ id: true, name: true, currency: true, userId: true })
    expect(call.select.invoicePayment).toEqual({ where: { voidedAt: null, invoice: expect.any(Object) }, select: { id: true } })
    expect(call.select.invoicePaymentSuggestions).toMatchObject({ select: { id: true }, take: 1 })
    expect(call.select._count).toEqual({ select: { receipts: { where: { userId } } } })
    expect(call.select).not.toHaveProperty('receipts')
    expect(mocks.createTransaction).not.toHaveBeenCalled()
    expect(mocks.updateTransaction).not.toHaveBeenCalled()
  })

  it('round-trips the workbook with four tabs, text amounts and no formula cells', async () => {
    const dataset = await golden()
    const workbook = XLSX.read(buildAccountantWorkbook(dataset), { type: 'buffer' })
    expect(workbook.SheetNames).toEqual([
      'Transactions', 'Summary', 'Category by Month', 'Project by Category', 'Project by Month', 'Coverage', 'Exceptions',
    ])

    for (const name of workbook.SheetNames) {
      const sheet = workbook.Sheets[name]
      for (const address of Object.keys(sheet)) {
        if (address.startsWith('!')) continue
        expect(sheet[address]).not.toHaveProperty('f')
      }
    }

    const transactions = XLSX.utils.sheet_to_json<Record<string, unknown>>(workbook.Sheets.Transactions, { defval: '' })
    expect(transactions).toHaveLength(6)
    const deposit = transactions.find(entry => entry['Transaction ID'] === 'deposit')!
    expect(deposit['Signed amount']).toBe('125.25')
    expect(deposit['Receipt count']).toBe(2)
    expect(deposit['Description']).toBe('=HYPERLINK("https://evil.example","click")')
    const depositCell = Object.entries(workbook.Sheets.Transactions)
      .find(([address, cell]) => !address.startsWith('!') && 'v' in cell && cell.v === '125.25')![1]
    expect(depositCell.t).toBe('s')
    const formulaCell = Object.entries(workbook.Sheets.Transactions)
      .find(([address, cell]) => !address.startsWith('!') && 'v' in cell && cell.v === '=HYPERLINK("https://evil.example","click")')![1]
    expect(formulaCell.t).toBe('s')

    const summary = XLSX.utils.sheet_to_json<Record<string, unknown>>(workbook.Sheets.Summary, { defval: '' })
    expect(summary).toContainEqual(expect.objectContaining({
      'Rollup type': 'all', Currency: 'USD', Inflow: '175.25', Outflow: '75.25', Net: '100.00', Count: 5,
    }))
    expect(summary).toContainEqual(expect.objectContaining({
      'Rollup type': 'excludingCategorizedTransfers', Currency: 'USD', Inflow: '125.25', Outflow: '25.25', Net: '100.00', Count: 3,
    }))
    expect(summary).toContainEqual(expect.objectContaining({
      'Rollup type': 'excludingTransfersAndSettlements', Currency: 'USD', Inflow: '125.25', Outflow: '25.25', Net: '100.00', Count: 3,
    }))

    const coverageRaw = XLSX.utils.sheet_to_json<unknown[]>(workbook.Sheets.Coverage, { header: 1 })
    const headerIndex = coverageRaw.findIndex(candidate => candidate[0] === 'Account ID')
    const coverageHeader = coverageRaw[headerIndex]
    const coverage = coverageRaw.slice(headerIndex + 1).map(candidate =>
      Object.fromEntries(coverageHeader.map((key, index) => [key, candidate[index]])))
    expect(coverage).toContainEqual(expect.objectContaining({
      'Account ID': 'usd-empty', 'Row count': 0, 'Reconciliation status': 'not_verified',
    }))
    const exceptions = XLSX.utils.sheet_to_json<Record<string, unknown>>(workbook.Sheets.Exceptions)
    expect(exceptions).toEqual([
      { 'Transaction ID': 'transfer-out', 'Exception code': 'CATEGORIZED_TRANSFER' },
      { 'Transaction ID': 'transfer-in', 'Exception code': 'CATEGORIZED_TRANSFER' },
      { 'Transaction ID': 'pending', 'Exception code': 'UNCATEGORIZED' },
      { 'Transaction ID': 'pending', 'Exception code': 'PENDING_INVOICE_MATCH' },
    ])

    const categoryByMonth = XLSX.utils.sheet_to_json<unknown[]>(workbook.Sheets['Category by Month'], { header: 1 })
    expect(categoryByMonth).toContainEqual(['Category by Month — USD — net (inflow minus outflow)'])
    expect(categoryByMonth).toContainEqual(['Category', '2025-01', 'Total'])
    expect(categoryByMonth).toContainEqual(['Sales', 125.25, 125.25])
    expect(categoryByMonth).toContainEqual(['Account transfer', 0, 0])
    expect(categoryByMonth).toContainEqual(['Total', 100, 100])
    expect(categoryByMonth).toContainEqual(['Category by Month — EUR — net (inflow minus outflow)'])
    expect(categoryByMonth).toContainEqual(['Materials', -10, -10])

    const projectByCategory = XLSX.utils.sheet_to_json<unknown[]>(workbook.Sheets['Project by Category'], { header: 1 })
    expect(projectByCategory).toContainEqual(['Project', 'Account transfer', 'Materials', 'Sales', 'Uncategorized', 'Total'])
    expect(projectByCategory).toContainEqual(['(Unassigned)', 0, -20.1, 125.25, -5.15, 100])

    const projectByMonth = XLSX.utils.sheet_to_json<unknown[]>(workbook.Sheets['Project by Month'], { header: 1 })
    expect(projectByMonth).toContainEqual(['(Unassigned)', 100, 100])

    expect(excelFilename(dataset.scope)).toBe('backoffice-accountant-2025-01-01-to-2025-01-31.xlsx')
  })

  it('exposes the same pivot tables to the workbook and the read tool without rows or file bytes', async () => {
    const dataset = await golden()
    const result = financeExportResult(dataset)

    expect(result.pivots).toEqual(dataset.pivots)
    expect(result).not.toHaveProperty('rows')
    expect(JSON.stringify(result)).not.toContain('HYPERLINK')

    const usdCategory = dataset.pivots.find(pivot => pivot.sheetName === 'Category by Month' && pivot.currency === 'USD')!
    expect(usdCategory.rowLabel).toBe('Category')
    expect(usdCategory.columnLabel).toBe('Month')
    expect(usdCategory.rowKeys).toEqual(['Account transfer', 'Materials', 'Sales', 'Uncategorized'])
    expect(usdCategory.columnKeys).toEqual(['2025-01'])
    expect(usdCategory.cells).toEqual([['0.00'], ['-20.10'], ['125.25'], ['-5.15']])
    expect(usdCategory.rowTotals).toEqual(['0.00', '-20.10', '125.25', '-5.15'])
    expect(usdCategory.columnTotals).toEqual(['100.00'])
    expect(usdCategory.total).toBe('100.00')

    const eurCategory = dataset.pivots.find(pivot => pivot.sheetName === 'Category by Month' && pivot.currency === 'EUR')!
    expect(eurCategory.rowKeys).toEqual(['Materials'])
    expect(eurCategory.total).toBe('-10.00')

    const usdProject = dataset.pivots.find(pivot => pivot.sheetName === 'Project by Month' && pivot.currency === 'USD')!
    expect(usdProject.rowKeys).toEqual(['(Unassigned)'])
    expect(usdProject.cells).toEqual([['100.00']])

    expect(dataset.pivots).toHaveLength(6)
  })

  it('keeps the Exceptions header when there are no exceptions', async () => {
    mocks.listTransactions.mockResolvedValue([])
    const dataset = await golden()
    const workbook = XLSX.read(buildAccountantWorkbook(dataset), { type: 'buffer' })
    const rows = XLSX.utils.sheet_to_json<unknown[]>(workbook.Sheets.Exceptions, { header: 1 })
    expect(rows).toEqual([['Transaction ID', 'Exception code']])
  })

  it('financeExportWhere uses ledgerLineScopeWhere, not parent workspaceId, when projectId is set', () => {
    const base = { dateFrom: '2025-01-01', dateTo: '2025-01-31', accountIds: ['usd-main'] }
    for (const projectId of ['projA', null] as const) {
      const where = financeExportWhere(userId, { ...base, projectId })
      expect(where.AND).toEqual(ledgerLineScopeWhere({ projectId }))
      expect(where).not.toHaveProperty('workspaceId')
      expect(where).not.toHaveProperty('workspace')
      expect(where.accountId).toEqual({ in: ['usd-main'] })
      expect(where.account).toEqual({ userId })
      expect(where.date).toEqual({
        gte: new Date('2025-01-01T00:00:00Z'), lte: new Date('2025-01-31T23:59:59.999Z'),
      })
    }
    const omitted = financeExportWhere(userId, base)
    expect(omitted).not.toHaveProperty('AND')
    expect(omitted).not.toHaveProperty('workspaceId')
    expect(omitted).not.toHaveProperty('workspace')
  })

  it.each([
    ['project string', 'project-1', true],
    ['unassigned', null, false],
    ['omitted', undefined, false],
  ] as const)('applies the %s project scope in Prisma and the download path', async (_label, projectId, resolves) => {
    mocks.listTransactions.mockResolvedValue([])
    mocks.findProject.mockResolvedValue({ id: 'project-1' })
    const dataset = await buildFinanceExport(userId, {
      dateFrom: '2025-01-01', dateTo: '2025-01-31', accountIds: ['usd-main'],
      ...(projectId === undefined ? {} : { projectId }),
    })
    const where = mocks.listTransactions.mock.calls[0][0].where
    if (projectId === undefined) {
      expect(where).not.toHaveProperty('AND')
      expect(where).not.toHaveProperty('workspaceId')
      expect(where).not.toHaveProperty('workspace')
      expect(dataset.scope).not.toHaveProperty('projectId')
      expect(dataset.downloadPath).not.toContain('projectId')
      expect(dataset.downloadPath).not.toContain('unassigned')
    } else {
      expect(where.AND).toEqual(ledgerLineScopeWhere({ projectId }))
      expect(where).not.toHaveProperty('workspaceId')
      expect(where).not.toHaveProperty('workspace')
    }
    if (projectId === null) {
      expect(dataset.scope.projectId).toBeNull()
      expect(dataset.downloadPath).toContain('unassigned=true')
    }
    if (projectId === 'project-1') {
      expect(dataset.scope.projectId).toBe('project-1')
      expect(dataset.downloadPath).toContain('projectId=project-1')
    }
    expect(mocks.findProject).toHaveBeenCalledTimes(resolves ? 1 : 0)
  })

  it('filters split lines by their own project: projA emits only projA, null emits neither, omitted emits both', async () => {
    const lines = [
      splitLine('split-a', '30.00', projA, 0),
      splitLine('split-b', '-10.00', projB, 1),
    ]
    const splitTx = row({
      id: 'split-ab', amount: money('20.00'), description: 'Split AB', workspace: null, splits: lines,
    })
    expect(splitTx.workspaceId).toBeNull()
    mocks.listTransactions.mockResolvedValue([splitTx])
    mocks.findProject.mockResolvedValue({ id: 'projA' })

    // summarize_transactions semantics (finance-tools.ts): expand split lines,
    // keep only lines whose workspaceId matches projectId, total those lines.
    const summarizeTotals = (projectId: string | null | undefined) => {
      const matched = lines.filter(line => projectId === undefined || line.workspaceId === projectId)
      let inflow = money(0)
      let outflow = money(0)
      for (const line of matched) {
        if (line.amount.gte(0)) inflow = inflow.plus(line.amount)
        else outflow = outflow.plus(line.amount.abs())
      }
      return {
        inflow: inflow.toFixed(2), outflow: outflow.toFixed(2),
        net: inflow.minus(outflow).toFixed(2), count: matched.length,
      }
    }
    const base = { dateFrom: '2025-01-01', dateTo: '2025-01-31', accountIds: ['usd-main'] }
    const lastWhere = () => mocks.listTransactions.mock.calls.at(-1)![0].where

    const forA = await buildFinanceExport(userId, { ...base, projectId: 'projA' })
    expect(forA.rows).toHaveLength(1)
    expect(forA.rows[0]).toMatchObject({
      id: 'split-ab', lineId: 'split-ab:split-a', splitId: 'split-a',
      amount: '30.00', projectId: 'projA', projectName: 'Project A',
    })
    expect(forA.rowCount).toBe(1)
    expect(forA.currencies).toEqual([expect.objectContaining({
      currency: 'USD', all: { inflow: '30.00', outflow: '0.00', net: '30.00', count: 1 },
    })])
    expect(forA.currencies[0].all).toEqual(summarizeTotals('projA'))
    expect(lastWhere().AND).toEqual(ledgerLineScopeWhere({ projectId: 'projA' }))
    expect(lastWhere()).not.toHaveProperty('workspaceId')
    expect(lastWhere()).not.toHaveProperty('workspace')

    const forNull = await buildFinanceExport(userId, { ...base, projectId: null })
    expect(forNull.rows).toEqual([])
    expect(forNull.rowCount).toBe(0)
    expect(forNull.currencies).toEqual([expect.objectContaining({
      currency: 'USD', all: { inflow: '0.00', outflow: '0.00', net: '0.00', count: 0 },
    })])
    expect(forNull.currencies[0].all).toEqual(summarizeTotals(null))
    expect(lastWhere().AND).toEqual(ledgerLineScopeWhere({ projectId: null }))
    expect(lastWhere()).not.toHaveProperty('workspaceId')
    expect(lastWhere()).not.toHaveProperty('workspace')

    const forAll = await buildFinanceExport(userId, base)
    expect(forAll.rows.map(entry => [entry.splitId, entry.amount, entry.projectId])).toEqual([
      ['split-a', '30.00', 'projA'],
      ['split-b', '-10.00', 'projB'],
    ])
    expect(forAll.rowCount).toBe(2)
    expect(forAll.currencies[0].all).toEqual({
      inflow: '30.00', outflow: '10.00', net: '20.00', count: 2,
    })
    expect(forAll.currencies[0].all).toEqual(summarizeTotals(undefined))
    expect(lastWhere()).not.toHaveProperty('AND')
    expect(lastWhere()).not.toHaveProperty('workspaceId')
  })

  it('emits an unsplit unassigned transaction for projectId: null', async () => {
    mocks.listTransactions.mockResolvedValue([row({
      id: 'unsplit-null', amount: money('-7.50'), description: 'Unsplit unassigned',
      categoryId: materials.id, categoryRef: materials, workspace: null,
    })])
    const dataset = await buildFinanceExport(userId, {
      dateFrom: '2025-01-01', dateTo: '2025-01-31', accountIds: ['usd-main'], projectId: null,
    })
    expect(dataset.rows).toHaveLength(1)
    expect(dataset.rows[0]).toMatchObject({
      id: 'unsplit-null', splitId: null, amount: '-7.50', projectId: null, projectName: null,
    })
    expect(dataset.currencies).toEqual([expect.objectContaining({
      currency: 'USD', all: { inflow: '0.00', outflow: '7.50', net: '-7.50', count: 1 },
    })])
    const where = mocks.listTransactions.mock.calls[0][0].where
    expect(where.AND).toEqual(ledgerLineScopeWhere({ projectId: null }))
    expect(where).not.toHaveProperty('workspaceId')
    expect(where).not.toHaveProperty('workspace')
  })

  it('emits only the unassigned split line for projectId: null when splits are projA + null', async () => {
    const lines = [
      splitLine('split-a', '30.00', projA, 0),
      splitLine('split-unassigned', '-4.00', null, 1),
    ]
    mocks.listTransactions.mockResolvedValue([row({
      id: 'split-a-null', amount: money('26.00'), description: 'Split A plus unassigned',
      workspace: null, splits: lines,
    })])
    mocks.findProject.mockResolvedValue({ id: 'projA' })
    const base = { dateFrom: '2025-01-01', dateTo: '2025-01-31', accountIds: ['usd-main'] }

    const forNull = await buildFinanceExport(userId, { ...base, projectId: null })
    expect(forNull.rows).toHaveLength(1)
    expect(forNull.rows[0]).toMatchObject({
      id: 'split-a-null', splitId: 'split-unassigned', amount: '-4.00', projectId: null, projectName: null,
    })
    expect(forNull.currencies[0].all).toEqual({
      inflow: '0.00', outflow: '4.00', net: '-4.00', count: 1,
    })

    const forA = await buildFinanceExport(userId, { ...base, projectId: 'projA' })
    expect(forA.rows).toHaveLength(1)
    expect(forA.rows[0]).toMatchObject({
      id: 'split-a-null', splitId: 'split-a', amount: '30.00', projectId: 'projA',
    })
    expect(forA.currencies[0].all).toEqual({
      inflow: '30.00', outflow: '0.00', net: '30.00', count: 1,
    })
  })

  it('rejects foreign or missing accounts and projects without querying unrelated data', async () => {
    mocks.listAccounts.mockResolvedValue([usdMain])
    await expect(buildFinanceExport(userId, {
      dateFrom: '2025-01-01', dateTo: '2025-01-31', accountIds: ['usd-main', 'missing'],
    })).rejects.toMatchObject({ message: 'Record not found.', status: 404 })
    expect(mocks.listTransactions).not.toHaveBeenCalled()

    mocks.listAccounts.mockResolvedValue([usdMain])
    mocks.findProject.mockResolvedValue(null)
    await expect(buildFinanceExport(userId, {
      dateFrom: '2025-01-01', dateTo: '2025-01-31', accountIds: ['usd-main'], projectId: 'foreign-project',
    })).rejects.toMatchObject({ message: 'Record not found.', status: 404 })
    expect(mocks.listTransactions).not.toHaveBeenCalled()
  })

  it('enforces date, account and duplicate bounds', async () => {
    const base = { dateFrom: '2025-01-01', dateTo: '2025-01-31', accountIds: ['usd-main'] }
    await expect(buildFinanceExport(userId, { ...base, accountIds: ['usd-main', 'usd-main'] }))
      .rejects.toMatchObject({ message: 'accountIds must contain distinct IDs.', status: 400 })
    await expect(buildFinanceExport(userId, { ...base, accountIds: [] })).rejects.toBeInstanceOf(FinanceExportInputError)
    await expect(buildFinanceExport(userId, {
      ...base, accountIds: Array.from({ length: 51 }, (_, index) => `account-${index}`),
    })).rejects.toBeInstanceOf(FinanceExportInputError)
    await expect(buildFinanceExport(userId, { ...base, dateFrom: '2025-02-01', dateTo: '2025-01-31' }))
      .rejects.toMatchObject({ message: 'dateFrom must be on or before dateTo.', status: 400 })
    await expect(buildFinanceExport(userId, { ...base, dateFrom: '2025-01-01', dateTo: '2026-01-02' }))
      .rejects.toMatchObject({ message: 'Date range must be at most 366 calendar days inclusive.', status: 400 })
    await expect(buildFinanceExport(userId, { ...base, unexpected: true })).rejects.toBeInstanceOf(FinanceExportInputError)

    mocks.listTransactions.mockResolvedValue([])
    await expect(buildFinanceExport(userId, { ...base, dateTo: '2026-01-01' })).resolves.toMatchObject({ rowCount: 0 })
  })

  it('allows 10,000 rows and rejects 10,001 without truncating', async () => {
    const many = (count: number) => Array.from({ length: count }, (_, index) => row({
      id: `tx-${index}`, amount: money('1.00'), description: `Entry ${index}`,
    }))
    mocks.listTransactions.mockResolvedValue(many(10_000))
    const dataset = await buildFinanceExport(userId, {
      dateFrom: '2025-01-01', dateTo: '2025-01-31', accountIds: ['usd-main'],
    })
    expect(dataset.rows).toHaveLength(10_000)
    expect(dataset.currencies[0].all.count).toBe(10_000)

    mocks.listTransactions.mockResolvedValue(many(10_001))
    await expect(buildFinanceExport(userId, {
      dateFrom: '2025-01-01', dateTo: '2025-01-31', accountIds: ['usd-main'],
    })).rejects.toMatchObject({
      message: 'Export exceeds 10,000 transactions. Choose fewer accounts or a shorter period.', status: 413,
    })
  })

  it('treats an unowned current category as uncategorized and ignores foreign project metadata', async () => {
    mocks.listTransactions.mockResolvedValue([row({
      id: 'foreign-category', categoryId: 'foreign-cat', category: 'Legacy label',
      categoryRef: { ...sales, userId: 'other-user', group: { ...sales.group, userId: 'other-user' } },
      workspace: { id: 'foreign-project', name: 'Foreign project', userId: 'other-user' },
      workspaceId: 'foreign-project',
    })])
    const dataset = await buildFinanceExport(userId, {
      dateFrom: '2025-01-01', dateTo: '2025-01-31', accountIds: ['usd-main'],
    })
    expect(dataset.rows[0].category).toEqual({
      key: 'uncategorized', id: null, label: 'Uncategorized', group: '', taxType: null, scheduleRef: null,
    })
    expect(dataset.rows[0].projectId).toBeNull()
    expect(dataset.rows[0].projectName).toBeNull()
    expect(dataset.exceptions).toEqual([{ transactionId: 'foreign-category', code: 'UNCATEGORIZED' }])
  })

  it('identifies transfer and card-settlement labels for the additive rollup only', async () => {
    const category = (label: string, key = 'category:x') => ({
      key, id: 'x', label, group: '', taxType: null, scheduleRef: null,
    })
    expect(isTransferOrSettlement(category(' Credit Card Payment '))).toBe(true)
    expect(isTransferOrSettlement(category('credit card payments'))).toBe(true)
    expect(isTransferOrSettlement(category('Account transfer', 'legacy:Account transfer'))).toBe(true)
    expect(isTransferOrSettlement(category('Sales'))).toBe(false)
    expect(isTransferOrSettlement(category('Credit card payment', 'uncategorized'))).toBe(false)

    mocks.listTransactions.mockResolvedValue([
      row({ id: 'sale', amount: money('100.00'), categoryId: sales.id, categoryRef: sales }),
      row({ id: 'card-payment', amount: money('-73.99'), category: ' Credit Card Payment ' }),
      row({ id: 'move', amount: money('-10.00'), category: 'Account transfer' }),
    ])
    const dataset = await buildFinanceExport(userId, {
      dateFrom: '2025-01-01', dateTo: '2025-01-31', accountIds: ['usd-main'],
    })
    expect(dataset.currencies).toEqual([{
      currency: 'USD',
      all: { inflow: '100.00', outflow: '83.99', net: '16.01', count: 3 },
      excludingCategorizedTransfers: { inflow: '100.00', outflow: '73.99', net: '26.01', count: 2 },
      excludingTransfersAndSettlements: { inflow: '100.00', outflow: '0.00', net: '100.00', count: 1 },
    }])
    expect(dataset.rows.map(entry => [entry.id, entry.isTransferCategorized, entry.isTransferOrSettlement])).toEqual([
      ['sale', false, false],
      ['card-payment', false, true],
      ['move', true, true],
    ])
  })
})