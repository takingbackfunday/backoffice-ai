import * as XLSX from 'xlsx'
import { z } from 'zod/v4'
import type { Prisma } from '@/generated/prisma/client'
import { money } from '@/lib/money'
import { prisma } from '@/lib/prisma'
import {
  FinanceInputError, financeTransactionWhere, id, transactionListSelect,
} from './finance-data'

export const ACCOUNTANT_EXPORT_PATH = '/api/finance/accountant-export'
export const ACCOUNTANT_EXPORT_LIMIT = 10_000
export const ACCOUNTANT_EXPORT_MAX_DAYS = 366
export const ACCOUNTANT_EXPORT_MAX_ACCOUNTS = 50

const scopeSchema = z.strictObject({
  dateFrom: z.iso.date(),
  dateTo: z.iso.date(),
  accountIds: z.array(id).min(1).max(ACCOUNTANT_EXPORT_MAX_ACCOUNTS),
  projectId: id.nullable().optional(),
})

export type FinanceExportScope = z.infer<typeof scopeSchema>

export class FinanceExportInputError extends FinanceInputError {
  constructor(message: string, readonly status: number) {
    super(message)
  }
}

export const EXPORT_WARNINGS = [
  'Statement coverage is not verified. This export is not a reconciliation to bank statements.',
  "Transfers are identified only by a resolved category label of 'Account transfer'. No bank matching, inference, or fuzzy matching is applied.",
  'Preview and download query current data separately. The workbook may differ if the books change between requests.',
]

export type ExportCategory = {
  key: string
  id: string | null
  label: string
  group: string
  taxType: string | null
  scheduleRef: string | null
}

export type ExportRow = {
  id: string
  date: string
  accountId: string
  accountName: string
  currency: string
  amount: string
  description: string
  projectId: string | null
  projectName: string | null
  category: ExportCategory
  isTransferCategorized: boolean
  invoicePayment: boolean
  pendingInvoicePaymentSuggestion: boolean
  bill: boolean
  receiptCount: number
  exceptions: ExportExceptionCode[]
}

export type ExportExceptionCode = 'UNCATEGORIZED' | 'CATEGORIZED_TRANSFER' | 'PENDING_INVOICE_MATCH'

export type MoneyRollup = {
  inflow: string
  outflow: string
  net: string
  count: number
}

export type CurrencyRollup = {
  currency: string
  all: MoneyRollup
  excludingCategorizedTransfers: MoneyRollup
}

export type CoverageRow = {
  accountId: string
  accountName: string
  currency: string
  lastImportAt: string | null
  rowCount: number
  firstObservedDate: string | null
  lastObservedDate: string | null
  reconciliationStatus: 'not_verified'
}

export type CategoryTotal = {
  currency: string
  key: string
  id: string | null
  label: string
  inflow: MoneyRollup['inflow']
  outflow: MoneyRollup['outflow']
  net: MoneyRollup['net']
  count: number
}

type Totals = { inflow: ReturnType<typeof money>; outflow: ReturnType<typeof money>; count: number }

export type FinanceExportDataset = {
  scope: FinanceExportScope
  generatedAt: string
  rowCount: number
  rows: ExportRow[]
  currencies: CurrencyRollup[]
  categoryTotals: CategoryTotal[]
  coverage: CoverageRow[]
  warnings: string[]
  exceptions: { transactionId: string; code: ExportExceptionCode }[]
  downloadPath: string
}

export type FinanceExportPreview = Omit<FinanceExportDataset, 'rows' | 'categoryTotals' | 'exceptions'>

function fail(message: string, status = 400): never {
  throw new FinanceExportInputError(message, status)
}

export function parseFinanceExportScope(input: unknown): FinanceExportScope {
  const parsed = scopeSchema.safeParse(input)
  if (!parsed.success) fail(parsed.error.issues[0]?.message ?? 'Invalid export scope.')
  const scope = parsed.data
  const from = Date.parse(`${scope.dateFrom}T00:00:00Z`)
  const to = Date.parse(`${scope.dateTo}T00:00:00Z`)
  if (from > to) fail('dateFrom must be on or before dateTo.')
  const days = Math.round((to - from) / 86_400_000) + 1
  if (days > ACCOUNTANT_EXPORT_MAX_DAYS) {
    fail(`Date range must be at most ${ACCOUNTANT_EXPORT_MAX_DAYS} calendar days inclusive.`)
  }
  if (new Set(scope.accountIds).size !== scope.accountIds.length) fail('accountIds must contain distinct IDs.')
  return scope
}

export function financeExportWhere(userId: string, scope: FinanceExportScope): Prisma.TransactionWhereInput {
  return {
    ...financeTransactionWhere(userId),
    accountId: { in: scope.accountIds },
    ...(scope.projectId !== undefined ? { workspaceId: scope.projectId } : {}),
    ...(typeof scope.projectId === 'string' ? { workspace: { userId } } : {}),
    date: {
      gte: new Date(`${scope.dateFrom}T00:00:00Z`),
      lte: new Date(`${scope.dateTo}T23:59:59.999Z`),
    },
  }
}

function exportSelect(userId: string) {
  return {
    ...transactionListSelect(userId),
    account: { select: { id: true, name: true, currency: true, userId: true } },
    categoryRef: {
      select: {
        id: true, name: true, groupId: true, userId: true,
        group: { select: { name: true, taxType: true, scheduleRef: true, userId: true } },
      },
    },
    _count: { select: { receipts: { where: { userId } } } },
  } satisfies Prisma.TransactionSelect
}

type ExportRowSource = Prisma.TransactionGetPayload<{ select: ReturnType<typeof exportSelect> }>

function categoryFor(row: ExportRowSource, userId: string): ExportCategory {
  const current = row.categoryId
  if (current !== null) {
    if (row.categoryRef && row.categoryRef.userId === userId) {
      const group = row.categoryRef.group?.userId === userId ? row.categoryRef.group : null
      return {
        key: `category:${row.categoryRef.id}`,
        id: row.categoryRef.id,
        label: row.categoryRef.name,
        group: group?.name ?? '',
        taxType: group?.taxType ?? null,
        scheduleRef: group?.scheduleRef ?? null,
      }
    }
    // A current category ID that cannot be resolved as owned is uncategorized.
    return { key: 'uncategorized', id: null, label: 'Uncategorized', group: '', taxType: null, scheduleRef: null }
  }
  const legacy = row.category?.trim()
  if (legacy) {
    return { key: `legacy:${legacy}`, id: null, label: legacy, group: '', taxType: null, scheduleRef: null }
  }
  return { key: 'uncategorized', id: null, label: 'Uncategorized', group: '', taxType: null, scheduleRef: null }
}

function isCategorizedTransfer(category: ExportCategory): boolean {
  return category.key !== 'uncategorized' && category.label.trim().toLowerCase() === 'account transfer'
}

function totalsFor(rows: ExportRow[], include: (row: ExportRow) => boolean): Totals {
  const totals: Totals = { inflow: money(0), outflow: money(0), count: 0 }
  for (const row of rows) {
    if (!include(row)) continue
    const amount = money(row.amount)
    if (amount.gte(0)) totals.inflow = totals.inflow.plus(amount)
    else totals.outflow = totals.outflow.plus(amount.abs())
    totals.count += 1
  }
  return totals
}

function rollup(totals: Totals): MoneyRollup {
  return {
    inflow: totals.inflow.toFixed(2),
    outflow: totals.outflow.toFixed(2),
    net: totals.inflow.minus(totals.outflow).toFixed(2),
    count: totals.count,
  }
}

export function downloadPathForScope(scope: FinanceExportScope): string {
  const params = new URLSearchParams()
  params.set('dateFrom', scope.dateFrom)
  params.set('dateTo', scope.dateTo)
  for (const accountId of scope.accountIds) params.append('accountId', accountId)
  if (typeof scope.projectId === 'string') params.set('projectId', scope.projectId)
  else if (scope.projectId === null) params.set('unassigned', 'true')
  return `${ACCOUNTANT_EXPORT_PATH}?${params.toString()}`
}

export async function buildFinanceExport(userId: string, input: unknown): Promise<FinanceExportDataset> {
  const scope = parseFinanceExportScope(input)

  const accounts = await prisma.account.findMany({
    where: { userId, id: { in: scope.accountIds } },
    select: { id: true, name: true, currency: true, lastImportAt: true },
  })
  if (accounts.length !== scope.accountIds.length) fail('Record not found.', 404)
  const accountsById = new Map(accounts.map(account => [account.id, account]))
  const orderedAccounts = scope.accountIds.map(accountId => accountsById.get(accountId)!)

  if (typeof scope.projectId === 'string') {
    const project = await prisma.workspace.findFirst({
      where: { id: scope.projectId, userId },
      select: { id: true },
    })
    if (!project) fail('Record not found.', 404)
  }

  const rows = await prisma.transaction.findMany({
    where: financeExportWhere(userId, scope),
    select: exportSelect(userId),
    orderBy: [{ date: 'asc' }, { id: 'asc' }],
    take: ACCOUNTANT_EXPORT_LIMIT + 1,
  })
  if (rows.length > ACCOUNTANT_EXPORT_LIMIT) {
    fail('Export exceeds 10,000 transactions. Choose fewer accounts or a shorter period.', 413)
  }

  const exportRows: ExportRow[] = rows.map(row => {
    const category = categoryFor(row, userId)
    const transfer = isCategorizedTransfer(category)
    const pending = row.invoicePaymentSuggestions.length > 0
    const exceptions: ExportExceptionCode[] = []
    if (category.key === 'uncategorized') exceptions.push('UNCATEGORIZED')
    if (transfer) exceptions.push('CATEGORIZED_TRANSFER')
    if (pending) exceptions.push('PENDING_INVOICE_MATCH')
    const project = row.workspace?.userId === userId ? row.workspace : null
    return {
      id: row.id,
      date: row.date.toISOString().slice(0, 10),
      accountId: row.account.id,
      accountName: row.account.name,
      currency: row.account.currency,
      amount: row.amount.toFixed(2),
      description: row.description,
      projectId: project?.id ?? null,
      projectName: project?.name ?? null,
      category,
      isTransferCategorized: transfer,
      invoicePayment: Boolean(row.invoicePayment),
      pendingInvoicePaymentSuggestion: pending,
      bill: Boolean(row.bill),
      receiptCount: row._count.receipts,
      exceptions,
    }
  })

  const currencies = [...new Set(orderedAccounts.map(account => account.currency))]
    .sort((a, b) => a.localeCompare(b))
    .map(currency => ({
      currency,
      all: rollup(totalsFor(exportRows, row => row.currency === currency)),
      excludingCategorizedTransfers: rollup(totalsFor(exportRows, row => row.currency === currency && !row.isTransferCategorized)),
    }))

  const categoryKeys = new Map<string, ExportCategory>()
  for (const row of exportRows) categoryKeys.set(`${row.currency}|${row.category.key}`, row.category)
  const categoryTotals: CategoryTotal[] = [...categoryKeys].map(([key, category]) => {
    const currency = key.slice(0, key.indexOf('|'))
    const totals = totalsFor(exportRows, row => row.currency === currency && row.category.key === category.key)
    return { currency, key: category.key, id: category.id, label: category.label, ...rollup(totals) }
  }).sort((a, b) => a.currency.localeCompare(b.currency) || a.label.localeCompare(b.label) || a.key.localeCompare(b.key))

  const coverage: CoverageRow[] = orderedAccounts.map(account => {
    const accountRows = exportRows.filter(row => row.accountId === account.id)
    return {
      accountId: account.id,
      accountName: account.name,
      currency: account.currency,
      lastImportAt: account.lastImportAt?.toISOString() ?? null,
      rowCount: accountRows.length,
      firstObservedDate: accountRows[0]?.date ?? null,
      lastObservedDate: accountRows.at(-1)?.date ?? null,
      reconciliationStatus: 'not_verified',
    }
  })

  return {
    scope,
    generatedAt: new Date().toISOString(),
    rowCount: exportRows.length,
    rows: exportRows,
    currencies,
    categoryTotals,
    coverage,
    warnings: [...EXPORT_WARNINGS],
    exceptions: exportRows.flatMap(row => row.exceptions.map(code => ({ transactionId: row.id, code }))),
    downloadPath: downloadPathForScope(scope),
  }
}

export function previewFinanceExport(dataset: FinanceExportDataset): FinanceExportPreview {
  return {
    scope: dataset.scope,
    generatedAt: dataset.generatedAt,
    rowCount: dataset.rowCount,
    currencies: dataset.currencies,
    coverage: dataset.coverage,
    warnings: dataset.warnings,
    downloadPath: dataset.downloadPath,
  }
}

type Cell = XLSX.CellObject

const text = (value: unknown): Cell => ({ t: 's', v: value == null ? '' : String(value) })
const number = (value: number): Cell => ({ t: 'n', v: value })
const boolean = (value: boolean): Cell => ({ t: 'b', v: value })

function transactionSheet(dataset: FinanceExportDataset): XLSX.WorkSheet {
  const header = [
    'Transaction ID', 'Date', 'Account ID', 'Account name', 'Currency', 'Signed amount', 'Description',
    'Project ID', 'Project name', 'Category ID', 'Category label', 'Category group', 'Tax type', 'Schedule ref',
    'Categorized transfer', 'Invoice payment', 'Pending invoice match', 'Bill', 'Receipt count',
  ].map(text)
  const rows = dataset.rows.map(row => [
    text(row.id), text(row.date), text(row.accountId), text(row.accountName), text(row.currency), text(row.amount),
    text(row.description), text(row.projectId), text(row.projectName), text(row.category.id), text(row.category.label),
    text(row.category.group), text(row.category.taxType), text(row.category.scheduleRef), boolean(row.isTransferCategorized),
    boolean(row.invoicePayment), boolean(row.pendingInvoicePaymentSuggestion), boolean(row.bill), number(row.receiptCount),
  ])
  return XLSX.utils.aoa_to_sheet([header, ...rows])
}

function summarySheet(dataset: FinanceExportDataset): XLSX.WorkSheet {
  const rows: Cell[][] = [[
    'Rollup type', 'Currency', 'Category ID', 'Category label', 'Inflow', 'Outflow', 'Net', 'Count',
  ].map(text)]
  for (const rollupRow of dataset.currencies) {
    for (const [type, value] of [
      ['all', rollupRow.all],
      ['excludingCategorizedTransfers', rollupRow.excludingCategorizedTransfers],
    ] as const) {
      rows.push([
        text(type), text(rollupRow.currency), text(''), text(''),
        text(value.inflow), text(value.outflow), text(value.net), number(value.count),
      ])
    }
  }
  for (const total of dataset.categoryTotals) {
    rows.push([
      text('category'), text(total.currency), text(total.id), text(total.label),
      text(total.inflow), text(total.outflow), text(total.net), number(total.count),
    ])
  }
  return XLSX.utils.aoa_to_sheet(rows)
}

function coverageSheet(dataset: FinanceExportDataset): XLSX.WorkSheet {
  const project = dataset.scope.projectId === undefined
    ? 'All projects and unassigned'
    : dataset.scope.projectId === null ? 'Unassigned only' : `Project ${dataset.scope.projectId}`
  const rows: Cell[][] = [
    [text('Requested date from'), text(dataset.scope.dateFrom)],
    [text('Requested date to'), text(dataset.scope.dateTo)],
    [text('Project filter'), text(project)],
    [text('Generated at'), text(dataset.generatedAt)],
    ...dataset.warnings.map((warning, index) => [text(index === 0 ? 'Warning' : 'Warning'), text(warning)]),
    [],
    [
      'Account ID', 'Account name', 'Currency', 'Last import at', 'Row count',
      'First observed date', 'Last observed date', 'Reconciliation status',
    ].map(text),
    ...dataset.coverage.map(row => [
      text(row.accountId), text(row.accountName), text(row.currency), text(row.lastImportAt), number(row.rowCount),
      text(row.firstObservedDate), text(row.lastObservedDate), text(row.reconciliationStatus),
    ]),
  ]
  return XLSX.utils.aoa_to_sheet(rows)
}

function exceptionsSheet(dataset: FinanceExportDataset): XLSX.WorkSheet {
  return XLSX.utils.aoa_to_sheet([
    [text('Transaction ID'), text('Exception code')],
    ...dataset.exceptions.map(exception => [text(exception.transactionId), text(exception.code)]),
  ])
}

export function excelFilename(scope: FinanceExportScope): string {
  return `backoffice-accountant-${scope.dateFrom}-to-${scope.dateTo}.xlsx`
}

export function buildAccountantWorkbook(dataset: FinanceExportDataset): Buffer {
  const workbook = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(workbook, transactionSheet(dataset), 'Transactions')
  XLSX.utils.book_append_sheet(workbook, summarySheet(dataset), 'Summary')
  XLSX.utils.book_append_sheet(workbook, coverageSheet(dataset), 'Coverage')
  XLSX.utils.book_append_sheet(workbook, exceptionsSheet(dataset), 'Exceptions')
  return XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }) as Buffer
}