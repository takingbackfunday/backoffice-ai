import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as XLSX from 'xlsx'
import { money } from '@/lib/money'
import { ledgerLineScopeWhere } from './finance-data'
import {
  ACCOUNTANT_EXPORT_LIMIT, ACCOUNTANT_EXPORT_MAX_ROWS, buildAccountantWorkbook, buildFinanceExport, excelFilename,
  EXPORT_WARNINGS, FINANCE_EXPORT_BUILDER_VERSION, FinanceExportInputError, financeExportResult, financeExportWhere,
  isTransferOrSettlement, previewFinanceExport,
} from './finance-report'

const mocks = vi.hoisted(() => ({
  listAccounts: vi.fn(), listTransactions: vi.fn(), findProject: vi.fn(),
  createTransaction: vi.fn(), updateTransaction: vi.fn(), $transaction: vi.fn(),
}))
vi.mock('@/lib/prisma', () => ({ prisma: {
  account: { findMany: mocks.listAccounts },
  transaction: {
    findMany: mocks.listTransactions, create: mocks.createTransaction, update: mocks.updateTransaction,
  },
  project: { findFirst: mocks.findProject },
  $transaction: mocks.$transaction,
} }))

const tx = {
  account: { findMany: mocks.listAccounts },
  transaction: {
    findMany: mocks.listTransactions, create: mocks.createTransaction, update: mocks.updateTransaction,
  },
  project: { findFirst: mocks.findProject },
}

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
    categoryId: null, category: null, account: usdMain, project: null, projectId: null,
    categoryRef: null, invoicePayment: null, invoicePaymentSuggestions: [], bill: null,
    splits: [], _count: { receipts: 0 },
  }
  const merged = { ...base, ...overrides }
  return { ...merged, projectId: (merged.project as { id?: string } | null)?.id ?? null }
}

const projA = { id: 'projA', name: 'Project A', userId }
const projB = { id: 'projB', name: 'Project B', userId }
const businessStandard = { id: 'biz-standard', name: 'Business Standard', userId, accountingRole: 'STANDARD' }
const archivedStandard = { id: 'biz-archived', name: 'Archived Business', userId, accountingRole: 'STANDARD', isActive: false }
const businessOverhead = { id: 'biz-overhead', name: 'Shared Overhead', userId, accountingRole: 'SHARED_OVERHEAD' }
const personalProject = { id: 'personal-proj', name: 'Personal Project', userId, accountingRole: 'PERSONAL' }
const unattributedProject = { id: 'unattributed-proj', name: 'Unattributed Project', userId, accountingRole: 'UNATTRIBUTED' }
const BUSINESS_SCOPE_WARNING =
  'Business scope includes owned standard (including archived) and shared overhead projects only; personal and unresolved lines are excluded.'

function splitLine(
  splitId: string,
  amount: string,
  project: { id: string; name: string; userId: string; accountingRole?: string; isActive?: boolean } | null,
  sortOrder = 0,
) {
  return {
    id: splitId, amount: money(amount), categoryId: sales.id, projectId: project?.id ?? null,
    sortOrder, category: sales, project, userId,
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
  mocks.$transaction.mockImplementation(async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx))
  mocks.listAccounts.mockImplementation(async ({ where }) => accounts.filter(account =>
    account.userId === where.userId && (where.id as { in: string[] }).in.includes(account.id)))
  mocks.listTransactions.mockImplementation(async ({ where }) => {
    const ids = (where.accountId as { in: string[] }).in
    const from = (where.date as { gte: Date }).gte.getTime()
    const to = (where.date as { lte: Date }).lte.getTime()
    const projectId = where.projectId as string | null | undefined
    return goldenRows.filter(candidate => {
      if (!ids.includes(candidate.account.id) || candidate.account.userId !== userId) return false
      if (candidate.date.getTime() < from || candidate.date.getTime() > to) return false
      if (projectId !== undefined && candidate.projectId !== projectId) return false
      return true
    }).slice(0, where.take as number)
  })
}

async function golden() {
  return buildFinanceExport(userId, {
    dateFrom: '2025-01-01', dateTo: '2025-01-31', accountIds: selected,
  })
}

type ExportDataset = Parameters<typeof buildAccountantWorkbook>[0]

function transactionSheetRows(dataset: ExportDataset) {
  const workbook = XLSX.read(buildAccountantWorkbook(dataset), { type: 'buffer' })
  return XLSX.utils.sheet_to_json<Record<string, unknown>>(workbook.Sheets.Transactions, { defval: '' })
}

function workbookCellValues(dataset: ExportDataset) {
  const workbook = XLSX.read(buildAccountantWorkbook(dataset), { type: 'buffer' })
  const values: unknown[] = []
  for (const name of workbook.SheetNames) {
    for (const [address, cell] of Object.entries(workbook.Sheets[name])) {
      if (address.startsWith('!')) continue
      values.push(cell.v)
    }
  }
  return { workbook, values }
}

function sanitizedWorkbookCells(dataset: ExportDataset) {
  const workbook = XLSX.read(buildAccountantWorkbook(dataset), { type: 'buffer' })
  return workbook.SheetNames.map(name => ({
    name,
    rows: XLSX.utils.sheet_to_json<unknown[]>(workbook.Sheets[name], { header: 1, defval: '' })
      .map(cells => (cells[0] === 'Generated at' ? ['Generated at', ''] : cells)),
  }))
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
    expect(dataset.builderVersion).toBe(FINANCE_EXPORT_BUILDER_VERSION)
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

  it('round-trips the workbook with four tabs, numeric amounts and no formula cells', async () => {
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
    expect(deposit['Signed amount']).toBe(125.25)
    expect(deposit['Receipt count']).toBe(2)
    expect(deposit['Description']).toBe('=HYPERLINK("https://evil.example","click")')
    const depositCell = Object.entries(workbook.Sheets.Transactions)
      .find(([address, cell]) => !address.startsWith('!') && 'v' in cell && cell.v === 125.25)![1]
    expect(depositCell.t).toBe('n')
    // JSON payload amounts stay two-decimal strings; only XLSX cells are numeric.
    expect(dataset.rows.find(entry => entry.id === 'deposit')!.amount).toBe('125.25')
    expect(dataset.currencies.find(entry => entry.currency === 'USD')!.all.inflow).toBe('175.25')
    const formulaCell = Object.entries(workbook.Sheets.Transactions)
      .find(([address, cell]) => !address.startsWith('!') && 'v' in cell && cell.v === '=HYPERLINK("https://evil.example","click")')![1]
    expect(formulaCell.t).toBe('s')

    const summary = XLSX.utils.sheet_to_json<Record<string, unknown>>(workbook.Sheets.Summary, { defval: '' })
    expect(summary).toContainEqual(expect.objectContaining({
      'Rollup type': 'all', Currency: 'USD', Inflow: 175.25, Outflow: 75.25, Net: 100, Count: 5,
    }))
    expect(summary).toContainEqual(expect.objectContaining({
      'Rollup type': 'excludingCategorizedTransfers', Currency: 'USD', Inflow: 125.25, Outflow: 25.25, Net: 100, Count: 3,
    }))
    expect(summary).toContainEqual(expect.objectContaining({
      'Rollup type': 'excludingTransfersAndSettlements', Currency: 'USD', Inflow: 125.25, Outflow: 25.25, Net: 100, Count: 3,
    }))
    const summaryMoneyCell = Object.values(workbook.Sheets.Summary)
      .find(cell => cell !== null && typeof cell === 'object' && 'v' in cell && cell.v === 175.25)!
    expect(summaryMoneyCell.t).toBe('n')
    const categoryMoneyCell = Object.values(workbook.Sheets.Summary)
      .find(cell => cell !== null && typeof cell === 'object' && 'v' in cell && cell.v === -20.1)!
    expect(categoryMoneyCell.t).toBe('n')

    const coverageRaw = XLSX.utils.sheet_to_json<unknown[]>(workbook.Sheets.Coverage, { header: 1 })
    expect(coverageRaw).toContainEqual(['Builder version', FINANCE_EXPORT_BUILDER_VERSION])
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

  it('financeExportWhere uses ledgerLineScopeWhere, not parent projectId, when projectId is set', () => {
    const base = { dateFrom: '2025-01-01', dateTo: '2025-01-31', accountIds: ['usd-main'] }
    for (const projectId of ['projA', null] as const) {
      const where = financeExportWhere(userId, { ...base, projectId })
      expect(where.AND).toEqual(ledgerLineScopeWhere({ projectId }))
      expect(where).not.toHaveProperty('projectId')
      expect(where).not.toHaveProperty('project')
      expect(where.accountId).toEqual({ in: ['usd-main'] })
      expect(where.account).toEqual({ userId })
      expect(where.date).toEqual({
        gte: new Date('2025-01-01T00:00:00Z'), lte: new Date('2025-01-31T23:59:59.999Z'),
      })
    }
    const omitted = financeExportWhere(userId, base)
    expect(omitted).not.toHaveProperty('AND')
    expect(omitted).not.toHaveProperty('projectId')
    expect(omitted).not.toHaveProperty('project')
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
      expect(where).not.toHaveProperty('projectId')
      expect(where).not.toHaveProperty('project')
      expect(dataset.scope).not.toHaveProperty('projectId')
      expect(dataset.downloadPath).not.toContain('projectId')
      expect(dataset.downloadPath).not.toContain('unassigned')
    } else {
      expect(where.AND).toEqual(ledgerLineScopeWhere({ projectId }))
      expect(where).not.toHaveProperty('projectId')
      expect(where).not.toHaveProperty('project')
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
      id: 'split-ab', amount: money('20.00'), description: 'Split AB', project: null, splits: lines,
    })
    expect(splitTx.projectId).toBeNull()
    mocks.listTransactions.mockResolvedValue([splitTx])
    mocks.findProject.mockResolvedValue({ id: 'projA' })

    // summarize_transactions semantics (finance-tools.ts): expand split lines,
    // keep only lines whose projectId matches projectId, total those lines.
    const summarizeTotals = (projectId: string | null | undefined) => {
      const matched = lines.filter(line => projectId === undefined || line.projectId === projectId)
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
    expect(lastWhere()).not.toHaveProperty('projectId')
    expect(lastWhere()).not.toHaveProperty('project')

    const forNull = await buildFinanceExport(userId, { ...base, projectId: null })
    expect(forNull.rows).toEqual([])
    expect(forNull.rowCount).toBe(0)
    expect(forNull.currencies).toEqual([expect.objectContaining({
      currency: 'USD', all: { inflow: '0.00', outflow: '0.00', net: '0.00', count: 0 },
    })])
    expect(forNull.currencies[0].all).toEqual(summarizeTotals(null))
    expect(lastWhere().AND).toEqual(ledgerLineScopeWhere({ projectId: null }))
    expect(lastWhere()).not.toHaveProperty('projectId')
    expect(lastWhere()).not.toHaveProperty('project')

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
    expect(lastWhere()).not.toHaveProperty('projectId')
  })

  it('emits an unsplit unassigned transaction for projectId: null', async () => {
    mocks.listTransactions.mockResolvedValue([row({
      id: 'unsplit-null', amount: money('-7.50'), description: 'Unsplit unassigned',
      categoryId: materials.id, categoryRef: materials, project: null,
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
    expect(where).not.toHaveProperty('projectId')
    expect(where).not.toHaveProperty('project')
  })

  it('emits only the unassigned split line for projectId: null when splits are projA + null', async () => {
    const lines = [
      splitLine('split-a', '30.00', projA, 0),
      splitLine('split-unassigned', '-4.00', null, 1),
    ]
    mocks.listTransactions.mockResolvedValue([row({
      id: 'split-a-null', amount: money('26.00'), description: 'Split A plus unassigned',
      project: null, splits: lines,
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
      project: { id: 'foreign-project', name: 'Foreign project', userId: 'other-user' },
      projectId: 'foreign-project',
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

  it('counts receipts once on the first line of a full split parent in both split orders, and keeps a real zero', async () => {
    const base = { dateFrom: '2025-01-01', dateTo: '2025-01-31', accountIds: ['usd-main'] }

    for (let reversed = 0; reversed < 2; reversed += 1) {
      const first = reversed === 0
        ? splitLine('split-a', '-70.00', projA, 0)
        : splitLine('split-b', '-30.00', projB, 0)
      const second = reversed === 0
        ? splitLine('split-b', '-30.00', projB, 1)
        : splitLine('split-a', '-70.00', projA, 1)
      mocks.listTransactions.mockResolvedValue([row({
        id: 'full-split', amount: money('-100.00'), description: 'Shared purchase',
        invoicePayment: { id: 'payment-1' }, bill: { id: 'bill-1' },
        invoicePaymentSuggestions: [{ id: 'suggestion-1' }],
        splits: [first, second], _count: { receipts: 2 },
      })])
      const dataset = await buildFinanceExport(userId, base)
      expect(dataset.rows.map(entry => entry.receiptCount)).toEqual([2, null])
      expect(dataset.rows.reduce((sum, entry) => sum + (entry.receiptCount ?? 0), 0)).toBe(2)
      expect(dataset.rows.map(entry => entry.amount)).toEqual(reversed === 0 ? ['-70.00', '-30.00'] : ['-30.00', '-70.00'])
      expect(dataset.warnings).toEqual([
        ...EXPORT_WARNINGS,
        'Receipt count belongs to the bank entry, not the project or category.',
      ])
      expect(mocks.$transaction).toHaveBeenCalledWith(expect.any(Function), { isolationLevel: 'RepeatableRead', timeout: 15_000 })

      const sheetRows = transactionSheetRows(dataset)
      expect(sheetRows.map(entry => entry['Receipt count'])).toEqual([2, ''])
      expect(sheetRows.map(entry => entry.Description)).toEqual(['Shared purchase', 'Shared purchase'])
    }

    mocks.listTransactions.mockResolvedValue([row({
      id: 'full-split-zero', amount: money('-100.00'), description: 'No receipts',
      splits: [splitLine('split-a', '-70.00', projA, 0), splitLine('split-b', '-30.00', projB, 1)],
      _count: { receipts: 0 },
    })])
    const zeroDataset = await buildFinanceExport(userId, base)
    expect(zeroDataset.rows.map(entry => entry.receiptCount)).toEqual([0, null])
    expect(transactionSheetRows(zeroDataset).map(entry => entry['Receipt count'])).toEqual([0, ''])
  })

  it('withholds parent evidence for a partial split parent in both split orders without leaking excluded details', async () => {
    const personalCategory = {
      id: 'cat-personal', name: 'PersonalStuff', groupId: 'grp-personal', userId,
      group: { name: 'PersonalGroup', taxType: 'none', scheduleRef: null, userId },
    }
    const base = { dateFrom: '2025-01-01', dateTo: '2025-01-31', accountIds: ['usd-main'], projectId: 'projA' }

    for (let reversed = 0; reversed < 2; reversed += 1) {
      const included = {
        ...splitLine('split-a', '-70.00', projA, reversed === 0 ? 0 : 1),
      }
      const excluded = {
        ...splitLine('split-b', '-30.00', projB, reversed === 0 ? 1 : 0),
        categoryId: personalCategory.id, category: personalCategory,
      }
      mocks.listTransactions.mockResolvedValue([row({
        id: 'partial-split', amount: money('-100.00'), description: 'SHARED_MEMO_XYZ',
        invoicePayment: { id: 'payment-1' }, bill: { id: 'bill-1' },
        invoicePaymentSuggestions: [{ id: 'suggestion-1' }],
        splits: reversed === 0 ? [included, excluded] : [excluded, included],
        _count: { receipts: 7 },
      })])
      mocks.findProject.mockResolvedValue({ id: 'projA' })

      const dataset = await buildFinanceExport(userId, base)
      expect(dataset.rows).toHaveLength(1)
      expect(dataset.rows[0]).toMatchObject({
        id: 'partial-split', splitId: 'split-a', amount: '-70.00',
        projectId: 'projA', projectName: 'Project A',
      })
      expect(dataset.rows[0].category.label).toBe('Sales')
      expect(dataset.rows[0].description).toBeNull()
      expect(dataset.rows[0].receiptCount).toBeNull()
      expect(dataset.rows[0].invoicePayment).toBeNull()
      expect(dataset.rows[0].pendingInvoicePaymentSuggestion).toBeNull()
      expect(dataset.rows[0].bill).toBeNull()
      expect(dataset.rows[0].exceptions).not.toContain('PENDING_INVOICE_MATCH')
      expect(dataset.exceptions).not.toContainEqual({ transactionId: 'partial-split', code: 'PENDING_INVOICE_MATCH' })
      expect(dataset.currencies).toEqual([expect.objectContaining({
        currency: 'USD', all: { inflow: '0.00', outflow: '70.00', net: '-70.00', count: 1 },
      })])
      expect(dataset.coverage.every(entry => entry.lastImportAt === null)).toBe(true)

      const sheetRows = transactionSheetRows(dataset)
      expect(sheetRows).toHaveLength(1)
      expect(sheetRows[0]).toMatchObject({
        'Signed amount': -70, Description: '', 'Receipt count': '',
        'Invoice payment': '', 'Pending invoice match': '', Bill: '',
      })

      const { workbook, values } = workbookCellValues(dataset)
      const serialized = JSON.stringify(values)
      expect(serialized).not.toContain('SHARED_MEMO_XYZ')
      expect(serialized).not.toContain('PersonalStuff')
      expect(serialized).not.toContain('PersonalGroup')
      expect(serialized).not.toContain('Project B')
      expect(values).not.toContain('-30.00')
      expect(values).not.toContain('-100.00')
      expect(values).not.toContain(-30)
      expect(values).not.toContain(-100)
      expect(values).not.toContain(7)
      for (const name of workbook.SheetNames) {
        const sheet = workbook.Sheets[name]
        expect(sheet).not.toHaveProperty('!hyperlinks')
        for (const [address, cell] of Object.entries(sheet)) {
          if (address.startsWith('!')) continue
          expect(cell).not.toHaveProperty('f')
          expect(cell).not.toHaveProperty('l')
        }
      }
    }
  })

  it('keeps line-owned exceptions on a partial parent while suppressing the parent-only pending exception', async () => {
    const uncategorizedSplit = {
      ...splitLine('split-a', '-70.00', projA, 0), categoryId: null, category: null,
    }
    mocks.listTransactions.mockResolvedValue([row({
      id: 'partial-uncategorized', amount: money('-100.00'), description: 'SHARED_MEMO_XYZ',
      invoicePaymentSuggestions: [{ id: 'suggestion-1' }],
      splits: [uncategorizedSplit, splitLine('split-b', '-30.00', projB, 1)],
      _count: { receipts: 3 },
    })])
    mocks.findProject.mockResolvedValue({ id: 'projA' })
    const dataset = await buildFinanceExport(userId, {
      dateFrom: '2025-01-01', dateTo: '2025-01-31', accountIds: ['usd-main'], projectId: 'projA',
    })
    expect(dataset.rows).toHaveLength(1)
    expect(dataset.rows[0].exceptions).toEqual(['UNCATEGORIZED'])
    expect(dataset.exceptions).toEqual([{ transactionId: 'partial-uncategorized', code: 'UNCATEGORIZED' }])
  })

  it('is invariant to mutating only the excluded sibling amount, parent total and parent memo', async () => {
    const buildVariant = (parentTotal: string, memo: string, excludedAmount: string) => {
      mocks.listTransactions.mockResolvedValue([row({
        id: 'invariant-split', amount: money(parentTotal), description: memo,
        invoicePayment: { id: 'payment-1' }, bill: { id: 'bill-1' },
        invoicePaymentSuggestions: [{ id: 'suggestion-1' }],
        splits: [
          splitLine('split-a', '-70.00', projA, 0),
          splitLine('split-b', excludedAmount, projB, 1),
        ],
        _count: { receipts: 5 },
      })])
      mocks.findProject.mockResolvedValue({ id: 'projA' })
      return buildFinanceExport(userId, {
        dateFrom: '2025-01-01', dateTo: '2025-01-31', accountIds: ['usd-main'], projectId: 'projA',
      })
    }

    const first = await buildVariant('-100.00', 'MEMO_ONE', '-30.00')
    const second = await buildVariant('-999.99', 'MEMO_TWO_MUTATED', '-777.77')

    expect(second.rows).toEqual(first.rows)
    expect(sanitizedWorkbookCells(second)).toEqual(sanitizedWorkbookCells(first))
    expect({ ...financeExportResult(second), generatedAt: '' })
      .toEqual({ ...financeExportResult(first), generatedAt: '' })
    expect(JSON.stringify(sanitizedWorkbookCells(second))).not.toContain('MEMO_TWO_MUTATED')
    expect(JSON.stringify(sanitizedWorkbookCells(second))).not.toContain('777.77')
    expect(JSON.stringify(sanitizedWorkbookCells(second))).not.toContain('999.99')
  })

  it('reports an empty restricted selection with suppressed lastImportAt and the Coverage warning', async () => {
    mocks.listTransactions.mockResolvedValue([row({
      id: 'excluded-only', amount: money('-40.00'), description: 'Excluded memo',
      splits: [
        splitLine('split-b', '-25.00', projB, 0),
        splitLine('split-null', '-15.00', null, 1),
      ],
      _count: { receipts: 4 },
    })])
    mocks.findProject.mockResolvedValue({ id: 'projA' })
    const dataset = await buildFinanceExport(userId, {
      dateFrom: '2025-01-01', dateTo: '2025-01-31', accountIds: ['usd-main', 'eur'], projectId: 'projA',
    })
    expect(dataset.rows).toEqual([])
    expect(dataset.rowCount).toBe(0)
    expect(dataset.coverage).toHaveLength(2)
    expect(dataset.coverage.every(entry => entry.lastImportAt === null)).toBe(true)
    expect(dataset.warnings).toEqual([
      ...EXPORT_WARNINGS,
      'Selected lines only; account completeness not assessed.',
    ])
    expect(dataset.exceptions).toEqual([])
    expect(transactionSheetRows(dataset)).toEqual([])
  })

  it('keeps mixed currencies separate and retains split refund signs', async () => {
    mocks.listTransactions.mockResolvedValue([
      row({
        id: 'usd-refund', amount: money('100.00'), description: 'USD refund', account: usdMain,
        splits: [splitLine('usd-a', '70.00', projA, 0), splitLine('usd-b', '30.00', projB, 1)],
        _count: { receipts: 1 },
      }),
      row({
        id: 'eur-debit', amount: money('-50.00'), description: 'EUR debit', account: eur,
        splits: [splitLine('eur-a', '-40.00', projA, 0), splitLine('eur-b', '-10.00', projB, 1)],
        _count: { receipts: 0 },
      }),
    ])
    const dataset = await buildFinanceExport(userId, {
      dateFrom: '2025-01-01', dateTo: '2025-01-31', accountIds: ['usd-main', 'eur'],
    })
    expect(dataset.rows.map(entry => [entry.currency, entry.amount, entry.receiptCount])).toEqual([
      ['USD', '70.00', 1],
      ['USD', '30.00', null],
      ['EUR', '-40.00', 0],
      ['EUR', '-10.00', null],
    ])
    expect(dataset.currencies).toEqual([
      {
        currency: 'EUR',
        all: { inflow: '0.00', outflow: '50.00', net: '-50.00', count: 2 },
        excludingCategorizedTransfers: { inflow: '0.00', outflow: '50.00', net: '-50.00', count: 2 },
        excludingTransfersAndSettlements: { inflow: '0.00', outflow: '50.00', net: '-50.00', count: 2 },
      },
      {
        currency: 'USD',
        all: { inflow: '100.00', outflow: '0.00', net: '100.00', count: 2 },
        excludingCategorizedTransfers: { inflow: '100.00', outflow: '0.00', net: '100.00', count: 2 },
        excludingTransfersAndSettlements: { inflow: '100.00', outflow: '0.00', net: '100.00', count: 2 },
      },
    ])
    const eurPivot = dataset.pivots.find(pivot => pivot.sheetName === 'Category by Month' && pivot.currency === 'EUR')!
    const usdPivot = dataset.pivots.find(pivot => pivot.sheetName === 'Category by Month' && pivot.currency === 'USD')!
    expect(eurPivot.total).toBe('-50.00')
    expect(usdPivot.total).toBe('100.00')
  })

  it('fails closed with 404 for a foreign split user, project or category, and a foreign account', async () => {
    const base = { dateFrom: '2025-01-01', dateTo: '2025-01-31', accountIds: ['usd-main'] }
    const foreignProject = { id: 'foreign-project', name: 'Foreign project', userId: 'other-user' }
    const foreignCategory = {
      ...sales, userId: 'other-user', group: { ...sales.group, userId: 'other-user' },
    }
    const badRows = [
      row({
        id: 'foreign-split-user', amount: money('-10.00'), description: 'Bad',
        splits: [{ ...splitLine('split-a', '-10.00', projA, 0), userId: 'other-user' }],
      }),
      row({
        id: 'foreign-split-project', amount: money('-10.00'), description: 'Bad',
        splits: [splitLine('split-a', '-10.00', foreignProject, 0)],
      }),
      row({
        id: 'foreign-split-category', amount: money('-10.00'), description: 'Bad',
        splits: [{
          ...splitLine('split-a', '-10.00', projA, 0),
          categoryId: foreignCategory.id, category: foreignCategory,
        }],
      }),
      row({
        id: 'foreign-account-row', amount: money('-10.00'), description: 'Bad',
        account: { id: 'foreign-account', name: 'Foreign', currency: 'USD', lastImportAt: null, userId: 'other-user' },
      }),
    ]
    for (const badRow of badRows) {
      mocks.listTransactions.mockResolvedValue([badRow])
      await expect(buildFinanceExport(userId, base)).rejects.toMatchObject({
        message: 'Record not found.', status: 404,
      })
    }
  })

  it('treats businessOnly false and omitted identically to the unrestricted H2a-1 scope', async () => {
    const omitted = await golden()
    const explicitFalse = await buildFinanceExport(userId, {
      dateFrom: '2025-01-01', dateTo: '2025-01-31', accountIds: selected, businessOnly: false,
    })

    expect(explicitFalse.scope).toEqual(omitted.scope)
    expect(explicitFalse.scope).not.toHaveProperty('businessOnly')
    expect(omitted.scope).not.toHaveProperty('businessOnly')
    expect(explicitFalse.downloadPath).toBe(omitted.downloadPath)
    expect(explicitFalse.downloadPath).not.toContain('businessOnly')
    expect(explicitFalse.rows).toEqual(omitted.rows)
    expect(explicitFalse.rows.map(entry => entry.id)).toEqual([
      'deposit', 'vendor', 'transfer-out', 'transfer-in', 'pending', 'eur-row',
    ])
    expect(explicitFalse.currencies).toEqual(omitted.currencies)
    expect(explicitFalse.warnings).toEqual(omitted.warnings)
    expect(explicitFalse.warnings).not.toContain(BUSINESS_SCOPE_WARNING)
    expect(explicitFalse).not.toHaveProperty('unresolvedByCurrency')
    expect(omitted).not.toHaveProperty('unresolvedByCurrency')
    expect(previewFinanceExport(explicitFalse)).not.toHaveProperty('unresolvedByCurrency')
    expect(previewFinanceExport(omitted)).not.toHaveProperty('unresolvedByCurrency')
    expect(financeExportResult(explicitFalse)).not.toHaveProperty('unresolvedByCurrency')
  })

  it('businessOnly includes STANDARD (archived) and SHARED_OVERHEAD, excludes PERSONAL, and classifies null/UNATTRIBUTED as unresolved only in the preview', async () => {
    const businessRow = (
      id: string, amount: string, project: typeof businessStandard | typeof archivedStandard | typeof businessOverhead | typeof personalProject | typeof unattributedProject | null,
      account = usdMain,
    ) => row({
      id, amount: money(amount), description: `Entry ${id}`, account,
      categoryId: sales.id, categoryRef: sales, project,
    })
    mocks.listTransactions.mockResolvedValue([
      businessRow('usd-standard', '100.00', businessStandard),
      businessRow('usd-archived', '-20.00', archivedStandard),
      businessRow('usd-overhead', '-10.00', businessOverhead),
      businessRow('usd-personal', '-33.33', personalProject),
      businessRow('usd-null', '-5.55', null),
      businessRow('usd-unattributed', '7.77', unattributedProject),
      businessRow('eur-standard', '40.00', businessStandard, eur),
      businessRow('eur-null', '-3.33', null, eur),
      businessRow('eur-unattributed', '-2.77', unattributedProject, eur),
    ])

    const dataset = await buildFinanceExport(userId, {
      dateFrom: '2025-01-01', dateTo: '2025-01-31', accountIds: ['usd-main', 'eur'], businessOnly: true,
    })

    expect(dataset.scope).toMatchObject({ businessOnly: true })
    expect(dataset.scope).not.toHaveProperty('projectId')
    expect(dataset.downloadPath).toContain('businessOnly=true')
    expect(dataset.downloadPath).not.toContain('projectId')
    expect(dataset.downloadPath).not.toContain('unassigned')
    expect(dataset.rows.map(entry => [entry.id, entry.amount, entry.projectId])).toEqual([
      ['usd-standard', '100.00', 'biz-standard'],
      ['usd-archived', '-20.00', 'biz-archived'],
      ['usd-overhead', '-10.00', 'biz-overhead'],
      ['eur-standard', '40.00', 'biz-standard'],
    ])
    expect(dataset.currencies).toEqual([
      expect.objectContaining({
        currency: 'EUR', all: { inflow: '40.00', outflow: '0.00', net: '40.00', count: 1 },
      }),
      expect.objectContaining({
        currency: 'USD', all: { inflow: '100.00', outflow: '30.00', net: '70.00', count: 3 },
      }),
    ])
    expect(dataset.exceptions).toEqual([])
    expect(dataset.coverage.every(entry => entry.lastImportAt === null)).toBe(true)
    expect(dataset.warnings).toContain(BUSINESS_SCOPE_WARNING)
    expect(dataset.warnings).toContain('Selected lines only; account completeness not assessed.')

    const preview = previewFinanceExport(dataset)
    expect(preview.scope.businessOnly).toBe(true)
    expect(preview.unresolvedByCurrency).toEqual([
      { currency: 'EUR', lineCount: 2, inflow: '0.00', outflow: '6.10' },
      { currency: 'USD', lineCount: 2, inflow: '7.77', outflow: '5.55' },
    ])
    expect(JSON.stringify({ ...preview, generatedAt: '' })).not.toContain('33.33')
    expect(JSON.stringify({ ...preview, generatedAt: '' })).not.toContain('Personal Project')

    const result = financeExportResult(dataset)
    expect(result).not.toHaveProperty('unresolvedByCurrency')
    expect(result.scope.businessOnly).toBe(true)
    expect(result.downloadPath).toContain('businessOnly=true')
    const resultJson = JSON.stringify({ ...result, generatedAt: '' })
    for (const leaked of ['33.33', '5.55', '7.77', '3.33', '2.77', '6.10', 'Personal Project', 'Unattributed Project']) {
      expect(resultJson).not.toContain(leaked)
    }

    const { workbook, values } = workbookCellValues(dataset)
    expect(workbook.SheetNames).toEqual([
      'Transactions', 'Summary', 'Category by Month', 'Project by Category', 'Project by Month', 'Coverage', 'Exceptions',
    ])
    const workbookJson = JSON.stringify(values)
    for (const leaked of [
      'Personal Project', 'Unattributed Project', 'unresolvedByCurrency',
      '2025-02-01T12:30:00.000Z', '2025-01-15T08:00:00.000Z',
    ]) {
      expect(workbookJson).not.toContain(leaked)
    }
    for (const leakedAmount of ['-33.33', '-5.55', '7.77', '-3.33', '-2.77', '6.10']) {
      expect(values).not.toContain(leakedAmount)
    }
    expect(values).not.toContain(-33.33)
    expect(values).not.toContain(-5.55)
    expect(values).not.toContain(7.77)
    expect(values).not.toContain(-3.33)
    expect(values).not.toContain(-2.77)
    expect(transactionSheetRows(dataset).map(entry => entry['Transaction ID'])).toEqual([
      'usd-standard', 'usd-archived', 'usd-overhead', 'eur-standard',
    ])
  })

  it('businessOnly with an owned business project intersects and carries no unresolved summary', async () => {
    const businessRow = (
      id: string, amount: string,
      project: typeof businessStandard | typeof businessOverhead | typeof personalProject | typeof unattributedProject | null,
    ) => row({
      id, amount: money(amount), description: `Entry ${id}`,
      categoryId: sales.id, categoryRef: sales, project,
    })
    mocks.listTransactions.mockResolvedValue([
      businessRow('standard-line', '-70.00', businessStandard),
      businessRow('overhead-line', '-10.00', businessOverhead),
      businessRow('personal-line', '-33.33', personalProject),
      businessRow('null-line', '-5.55', null),
      businessRow('unattributed-line', '7.77', unattributedProject),
    ])
    mocks.findProject.mockResolvedValue({ id: 'biz-standard', accountingRole: 'STANDARD' })

    const dataset = await buildFinanceExport(userId, {
      dateFrom: '2025-01-01', dateTo: '2025-01-31', accountIds: ['usd-main'],
      projectId: 'biz-standard', businessOnly: true,
    })

    expect(dataset.rows.map(entry => [entry.id, entry.amount, entry.projectId])).toEqual([
      ['standard-line', '-70.00', 'biz-standard'],
    ])
    expect(dataset.scope).toMatchObject({ projectId: 'biz-standard', businessOnly: true })
    expect(dataset.downloadPath).toContain('projectId=biz-standard')
    expect(dataset.downloadPath).toContain('businessOnly=true')
    expect(dataset).not.toHaveProperty('unresolvedByCurrency')
    expect(previewFinanceExport(dataset)).not.toHaveProperty('unresolvedByCurrency')
    expect(financeExportResult(dataset)).not.toHaveProperty('unresolvedByCurrency')
    expect(mocks.findProject).toHaveBeenCalledWith({
      where: { id: 'biz-standard', userId }, select: { id: true, accountingRole: true },
    })
    const resultJson = JSON.stringify({ ...financeExportResult(dataset), generatedAt: '' })
    for (const leaked of ['33.33', '5.55', '7.77', 'Unattributed Project', 'Personal Project']) {
      expect(resultJson).not.toContain(leaked)
    }
  })

  it('businessOnly with a PERSONAL, UNATTRIBUTED or null-role project rejects 400, with null projectId 400, and unknown/foreign 404', async () => {
    const base = { dateFrom: '2025-01-01', dateTo: '2025-01-31', accountIds: ['usd-main'] }

    for (const accountingRole of ['PERSONAL', 'UNATTRIBUTED', null] as const) {
      mocks.listTransactions.mockClear()
      mocks.findProject.mockResolvedValue({ id: 'named-project', accountingRole })
      await expect(buildFinanceExport(userId, {
        ...base, projectId: 'named-project', businessOnly: true,
      })).rejects.toMatchObject({
        message: 'businessOnly cannot be combined with a personal or unattributed project.', status: 400,
      })
      expect(mocks.listTransactions).not.toHaveBeenCalled()
    }

    mocks.listAccounts.mockClear()
    mocks.listTransactions.mockClear()
    mocks.findProject.mockClear()
    await expect(buildFinanceExport(userId, {
      ...base, projectId: null, businessOnly: true,
    })).rejects.toMatchObject({
      message: 'businessOnly cannot be combined with unassigned or null projectId.', status: 400,
    })
    expect(mocks.listAccounts).not.toHaveBeenCalled()
    expect(mocks.listTransactions).not.toHaveBeenCalled()
    expect(mocks.findProject).not.toHaveBeenCalled()

    mocks.listTransactions.mockClear()
    mocks.findProject.mockResolvedValue(null)
    await expect(buildFinanceExport(userId, {
      ...base, projectId: 'missing-project', businessOnly: true,
    })).rejects.toMatchObject({ message: 'Record not found.', status: 404 })
    expect(mocks.listTransactions).not.toHaveBeenCalled()
  })

  it('fails closed with 404 for a foreign unsplit project under businessOnly', async () => {
    const foreignBusiness = {
      id: 'foreign-biz', name: 'Foreign Business', userId: 'other-user', accountingRole: 'STANDARD',
    }
    mocks.listTransactions.mockResolvedValue([row({
      id: 'foreign-unsplit', amount: money('-10.00'), description: 'Bad business',
      categoryId: sales.id, categoryRef: sales, project: foreignBusiness,
    })])
    await expect(buildFinanceExport(userId, {
      dateFrom: '2025-01-01', dateTo: '2025-01-31', accountIds: ['usd-main'], businessOnly: true,
    })).rejects.toMatchObject({ message: 'Record not found.', status: 404 })
  })

  it('withholds shared evidence on a mixed business/personal split under businessOnly and suppresses lastImportAt', async () => {
    const personalCategory = {
      id: 'cat-personal', name: 'PersonalStuff', groupId: 'grp-personal', userId,
      group: { name: 'PersonalGroup', taxType: 'none', scheduleRef: null, userId },
    }
    const base = { dateFrom: '2025-01-01', dateTo: '2025-01-31', accountIds: ['usd-main'], businessOnly: true }

    for (let reversed = 0; reversed < 2; reversed += 1) {
      const included = splitLine('split-biz', '-70.00', businessStandard, reversed === 0 ? 0 : 1)
      const excluded = {
        ...splitLine('split-personal', '-30.00', personalProject, reversed === 0 ? 1 : 0),
        categoryId: personalCategory.id, category: personalCategory,
      }
      mocks.listTransactions.mockResolvedValue([row({
        id: 'mixed-biz-personal', amount: money('-100.00'), description: 'SHARED_MEMO_XYZ',
        invoicePayment: { id: 'payment-1' }, bill: { id: 'bill-1' },
        invoicePaymentSuggestions: [{ id: 'suggestion-1' }],
        splits: reversed === 0 ? [included, excluded] : [excluded, included],
        _count: { receipts: 7 },
      })])

      const dataset = await buildFinanceExport(userId, base)
      expect(dataset.rows).toHaveLength(1)
      expect(dataset.rows[0]).toMatchObject({
        id: 'mixed-biz-personal', splitId: 'split-biz', amount: '-70.00',
        projectId: 'biz-standard', projectName: 'Business Standard',
      })
      const only = dataset.rows[0]
      expect(only.description).toBeNull()
      expect(only.receiptCount).toBeNull()
      expect(only.invoicePayment).toBeNull()
      expect(only.pendingInvoicePaymentSuggestion).toBeNull()
      expect(only.bill).toBeNull()
      expect(only.exceptions).not.toContain('PENDING_INVOICE_MATCH')
      expect(dataset.exceptions).not.toContainEqual(
        { transactionId: 'mixed-biz-personal', code: 'PENDING_INVOICE_MATCH' },
      )
      expect(dataset.currencies[0].all).toEqual({
        inflow: '0.00', outflow: '70.00', net: '-70.00', count: 1,
      })
      expect(dataset.unresolvedByCurrency).toEqual([])
      expect(financeExportResult(dataset)).not.toHaveProperty('unresolvedByCurrency')
      expect(dataset.coverage.every(entry => entry.lastImportAt === null)).toBe(true)
      expect(dataset.warnings).toContain(BUSINESS_SCOPE_WARNING)
      expect(dataset.warnings).toContain('Selected lines only; account completeness not assessed.')

      const sheetRows = transactionSheetRows(dataset)
      expect(sheetRows).toHaveLength(1)
      expect(sheetRows[0]).toMatchObject({
        'Signed amount': -70, Description: '', 'Receipt count': '',
        'Invoice payment': '', 'Pending invoice match': '', Bill: '',
      })

      const { workbook, values } = workbookCellValues(dataset)
      const serialized = JSON.stringify(values)
      expect(serialized).not.toContain('SHARED_MEMO_XYZ')
      expect(serialized).not.toContain('PersonalStuff')
      expect(serialized).not.toContain('PersonalGroup')
      expect(serialized).not.toContain('Personal Project')
      expect(values).not.toContain('-30.00')
      expect(values).not.toContain('-100.00')
      expect(values).not.toContain(-30)
      expect(values).not.toContain(-100)
      expect(values).not.toContain(7)
      expect(serialized).not.toContain('2025-02-01T12:30:00.000Z')
      for (const name of workbook.SheetNames) {
        const sheet = workbook.Sheets[name]
        expect(sheet).not.toHaveProperty('!hyperlinks')
        for (const [address, cell] of Object.entries(sheet)) {
          if (address.startsWith('!')) continue
          expect(cell).not.toHaveProperty('f')
          expect(cell).not.toHaveProperty('l')
        }
      }
    }
  })

  it('refuses expanded worksheet rows over 50,000 with 413 before constructing rows', async () => {
    expect(ACCOUNTANT_EXPORT_MAX_ROWS).toBe(50_000)
    // Poisoned amounts: expansion calls amount.toFixed(2) per line, so any
    // ExportRow construction would throw this instead of the 413 refusal.
    // The shared split object keeps construction cheap.
    const poisonedAmount = {
      toFixed: () => { throw new Error('expanded before the early 50,000-row check') },
    }
    const sharedSplit = {
      id: 'split-shared', amount: poisonedAmount, categoryId: sales.id,
      projectId: businessStandard.id, sortOrder: 0, category: sales, project: businessStandard, userId,
    }
    // One parent (well under the 10,000-parent limit) expanding past the
    // worksheet-row guard; the early count refuses before flatMap expansion.
    const splits = Array.from({ length: ACCOUNTANT_EXPORT_MAX_ROWS + 1 }, () => sharedSplit)
    mocks.listTransactions.mockResolvedValue([row({
      id: 'expanded-overflow', amount: money('-50001.00'), description: 'Expanded overflow',
      categoryId: sales.id, categoryRef: sales, splits,
    })])
    await expect(buildFinanceExport(userId, {
      dateFrom: '2025-01-01', dateTo: '2025-01-31', accountIds: ['usd-main'], businessOnly: true,
    })).rejects.toMatchObject({
      message: 'Export exceeds 50,000 rows. Choose fewer accounts or a shorter period.', status: 413,
    })
  })

  it('allows exactly 50,000 projected rows when the extra split is excluded by businessOnly', async () => {
    const includedSplit = {
      id: 'split-included', amount: money('-1.00'), categoryId: sales.id,
      projectId: businessStandard.id, sortOrder: 0, category: sales, project: businessStandard, userId,
    }
    const excludedSplit = {
      ...includedSplit, id: 'split-excluded', projectId: personalProject.id, project: personalProject,
    }
    // 50,001 splits on one parent, but only the 50,000 business lines count.
    const splits = [
      ...Array.from({ length: ACCOUNTANT_EXPORT_MAX_ROWS }, () => includedSplit),
      excludedSplit,
    ]
    mocks.listTransactions.mockResolvedValue([row({
      id: 'expanded-exact-cap', amount: money('-50000.00'), description: 'Expanded exact cap',
      categoryId: sales.id, categoryRef: sales, splits,
    })])
    const dataset = await buildFinanceExport(userId, {
      dateFrom: '2025-01-01', dateTo: '2025-01-31', accountIds: ['usd-main'], businessOnly: true,
    })
    expect(dataset.rowCount).toBe(ACCOUNTANT_EXPORT_MAX_ROWS)
    expect(dataset.rows).toHaveLength(ACCOUNTANT_EXPORT_MAX_ROWS)
    expect(dataset.currencies[0].all).toEqual({
      inflow: '0.00', outflow: '50000.00', net: '-50000.00', count: ACCOUNTANT_EXPORT_MAX_ROWS,
    })
  }, 30_000)

  it('counts only project-matching splits toward the early 50,000-row cap', async () => {
    const otherSplit = {
      id: 'split-other', amount: money('-1.00'), categoryId: sales.id,
      projectId: projB.id, sortOrder: 0, category: sales, project: projB, userId,
    }
    mocks.findProject.mockResolvedValue({ id: 'projA' })
    mocks.listTransactions.mockResolvedValue([row({
      id: 'expanded-other-project', amount: money('-50001.00'), description: 'Expanded other project',
      categoryId: sales.id, categoryRef: sales,
      splits: Array.from({ length: ACCOUNTANT_EXPORT_MAX_ROWS + 1 }, () => otherSplit),
    })])
    const dataset = await buildFinanceExport(userId, {
      dateFrom: '2025-01-01', dateTo: '2025-01-31', accountIds: ['usd-main'], projectId: 'projA',
    })
    expect(dataset.rows).toEqual([])
    expect(dataset.rowCount).toBe(0)
  })

  it('pins builderVersion on the dataset and Coverage tab without exposing it through the MCP preview/result', async () => {
    expect(FINANCE_EXPORT_BUILDER_VERSION).toBe('h2b-1')
    const dataset = await golden()
    expect(dataset.builderVersion).toBe(FINANCE_EXPORT_BUILDER_VERSION)
    // MCP output schemas intentionally unchanged: no builderVersion leaks into
    // the preview/result projections served to MCP clients.
    expect(previewFinanceExport(dataset)).not.toHaveProperty('builderVersion')
    expect(financeExportResult(dataset)).not.toHaveProperty('builderVersion')

    const workbook = XLSX.read(buildAccountantWorkbook(dataset), { type: 'buffer' })
    const coverageRaw = XLSX.utils.sheet_to_json<unknown[]>(workbook.Sheets.Coverage, { header: 1 })
    expect(coverageRaw).toContainEqual(['Builder version', FINANCE_EXPORT_BUILDER_VERSION])

    // A manually constructed dataset without the optional field renders the
    // pinned constant in the Coverage tab.
    const legacyDataset = { ...dataset, builderVersion: undefined }
    const legacyWorkbook = XLSX.read(buildAccountantWorkbook(legacyDataset), { type: 'buffer' })
    const legacyCoverage = XLSX.utils.sheet_to_json<unknown[]>(legacyWorkbook.Sheets.Coverage, { header: 1 })
    expect(legacyCoverage).toContainEqual(['Builder version', FINANCE_EXPORT_BUILDER_VERSION])
  })
})