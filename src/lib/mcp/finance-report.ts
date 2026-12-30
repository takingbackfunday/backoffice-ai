import * as XLSX from 'xlsx'
import { z } from 'zod/v4'
import type { Prisma } from '@/generated/prisma/client'
import { money, toDisplay, type Money } from '@/lib/money'
import { toCanonicalProjectFields } from '@/lib/project-fields-v4'
import { prisma } from '@/lib/prisma'
import { withAppUrl } from './app-url'
import {
  FinanceInputError, financeTransactionWhere, id, ledgerLineScopeWhere,
  resolveLedgerCategory, transactionListSelect,
} from './finance-data'

export const ACCOUNTANT_EXPORT_PATH = '/api/finance/accountant-export'
export const ACCOUNTANT_EXPORT_LIMIT = 10_000
export const ACCOUNTANT_EXPORT_MAX_ROWS = 50_000
export const ACCOUNTANT_EXPORT_MAX_DAYS = 366
export const ACCOUNTANT_EXPORT_MAX_ACCOUNTS = 50
/** Pinned workbook/payload shape version; bump on any shape change (H2b §2.2). */
export const FINANCE_EXPORT_BUILDER_VERSION = 'h2b-1'
export const BUSINESS_ACCOUNTING_ROLES = new Set(['STANDARD', 'SHARED_OVERHEAD'])
export const UNATTRIBUTED_ACCOUNTING_ROLE = 'UNATTRIBUTED'

const scopeSchema = z.strictObject({
  dateFrom: z.iso.date(),
  dateTo: z.iso.date(),
  accountIds: z.array(id).min(1).max(ACCOUNTANT_EXPORT_MAX_ACCOUNTS),
  projectId: id.nullable().optional(),
  workspaceId: id.nullable().optional().describe('Deprecated alias for projectId.'),
  businessOnly: z.boolean().optional(),
}).transform(toCanonicalProjectFields)

export type FinanceExportScope = z.infer<typeof scopeSchema>

export class FinanceExportInputError extends FinanceInputError {
  constructor(message: string, readonly status: number) {
    super(message)
  }
}

export const EXPORT_WARNINGS = [
  'Statement coverage is not verified. This export is not a reconciliation to bank statements.',
  "Transfers are identified only by a resolved category label, with no bank matching, inference, or fuzzy matching. The legacy 'excludingCategorizedTransfers' rollup excludes only 'Account transfer' rows; 'excludingTransfersAndSettlements' also excludes 'Credit card payment' rows. Neither rollup is bank-matched — use Tax Close for matched movement verification.",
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
  lineId: string
  splitId: string | null
  date: string
  accountId: string
  accountName: string
  currency: string
  amount: string
  description: string | null
  projectId: string | null
  projectName: string | null
  category: ExportCategory
  isTransferCategorized: boolean
  isTransferOrSettlement: boolean
  invoicePayment: boolean | null
  pendingInvoicePaymentSuggestion: boolean | null
  bill: boolean | null
  receiptCount: number | null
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
  excludingTransfersAndSettlements: MoneyRollup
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

export type PivotTable = {
  sheetName: string
  rowLabel: string
  columnLabel: string
  currency: string
  rowKeys: string[]
  columnKeys: string[]
  /** Signed net per [rowIndex][columnIndex], two-decimal strings. */
  cells: string[][]
  rowTotals: string[]
  columnTotals: string[]
  total: string
}

type Totals = { inflow: ReturnType<typeof money>; outflow: ReturnType<typeof money>; count: number }

export type FinanceExportUnresolvedCurrency = {
  currency: string
  lineCount: number
  inflow: string
  outflow: string
}

export type FinanceExportDataset = {
  scope: FinanceExportScope
  /**
   * Always set by buildFinanceExport. Optional only so manually constructed
   * (e.g. legacy) datasets stay valid; the workbook falls back to
   * FINANCE_EXPORT_BUILDER_VERSION. Deliberately excluded from the MCP
   * preview/result projections below so the published tool output schemas
   * (and catalog contract digests) are unchanged.
   */
  builderVersion?: string
  generatedAt: string
  rowCount: number
  rows: ExportRow[]
  currencies: CurrencyRollup[]
  categoryTotals: CategoryTotal[]
  pivots: PivotTable[]
  coverage: CoverageRow[]
  warnings: string[]
  exceptions: { transactionId: string; code: ExportExceptionCode }[]
  downloadPath: string
  unresolvedByCurrency?: FinanceExportUnresolvedCurrency[]
  appUrl?: string
}

export type FinanceExportPreview = Omit<
  FinanceExportDataset, 'rows' | 'categoryTotals' | 'pivots' | 'exceptions' | 'builderVersion'
>

export type FinanceExportResult = ReturnType<typeof financeExportResult>

export const XLSX_CONTENT_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'

/**
 * Opt-in agent access to the computed accountant-workbook tables over MCP.
 * Default off, matching the other expanded MCP surfaces. Enabling it changes
 * nothing about the authenticated XLSX download, which stays app-session only.
 */
export function exportReadsEnabled() {
  return process.env.MCP_FINANCE_EXPORT_READS_ENABLED === '1'
}

function fail(message: string, status = 400): never {
  throw new FinanceExportInputError(message, status)
}

export function parseFinanceExportScope(input: unknown): FinanceExportScope {
  const parsed = scopeSchema.safeParse(input)
  if (!parsed.success) fail(parsed.error.issues[0]?.message ?? 'Invalid export scope.')
  // Aliases are canonicalized by scopeSchema's transform before this check.
  const scope = parsed.data
  if (scope.businessOnly === true && scope.projectId === null) {
    fail('businessOnly cannot be combined with unassigned or null projectId.', 400)
  }
  if (scope.businessOnly !== true) delete scope.businessOnly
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
  // ledgerLineScopeWhere returns an array of conditions; there is no existing
  // AND in financeTransactionWhere, so this cannot collide with another AND.
  // No parent workspace filter: split lines are matched by their own
  // assignment, and each line's workspace ownership is masked below.
  return {
    ...financeTransactionWhere(userId),
    accountId: { in: scope.accountIds },
    ...(scope.projectId !== undefined ? { AND: ledgerLineScopeWhere({ projectId: scope.projectId }) } : {}),
    date: {
      gte: new Date(`${scope.dateFrom}T00:00:00Z`),
      lte: new Date(`${scope.dateTo}T23:59:59.999Z`),
    },
  }
}

function exportSelect(userId: string) {
  return {
    ...transactionListSelect(userId),
    projectId: true,
    project: { select: { id: true, name: true, userId: true, accountingRole: true } },
    account: { select: { id: true, name: true, currency: true, userId: true } },
    categoryRef: {
      select: {
        id: true, name: true, groupId: true, userId: true,
        group: { select: { name: true, taxType: true, scheduleRef: true, userId: true } },
      },
    },
    // Split lines carry their own category and project (SDD §3.9).
    splits: {
      select: {
        id: true, amount: true, categoryId: true, projectId: true, sortOrder: true, userId: true,
        category: { select: { id: true, name: true, groupId: true, userId: true,
          group: { select: { name: true, taxType: true, scheduleRef: true, userId: true } } } },
        project: { select: { id: true, name: true, userId: true, accountingRole: true } },
      },
      orderBy: [{ sortOrder: 'asc' as const }, { id: 'asc' as const }],
    },
    _count: { select: { receipts: { where: { userId } } } },
  } satisfies Prisma.TransactionSelect
}

type CategorySource = {
  categoryId: string | null
  category: string | null
  categoryRef: {
    id: string; name: string; groupId: string; userId: string
    group: { name: string; taxType: string | null; scheduleRef: string | null; userId: string }
  } | null
}

function categoryFor(row: CategorySource, userId: string): ExportCategory {
  const category = resolveLedgerCategory(userId, row)
  if (category.state === 'current') {
    const { id, name, group: relatedGroup } = category.record
    const group = relatedGroup?.userId === userId ? relatedGroup : null
    return {
      key: `category:${id}`, id, label: name, group: group?.name ?? '',
      taxType: group?.taxType ?? null, scheduleRef: group?.scheduleRef ?? null,
    }
  }
  if (category.state === 'legacy') {
    return { key: `legacy:${category.label}`, id: null, label: category.label, group: '', taxType: null, scheduleRef: null }
  }
  return { key: 'uncategorized', id: null, label: 'Uncategorized', group: '', taxType: null, scheduleRef: null }
}

function isCategorizedTransfer(category: ExportCategory): boolean {
  return category.key !== 'uncategorized' && category.label.trim().toLowerCase() === 'account transfer'
}

const SETTLEMENT_LABELS = new Set([
  'account transfer',
  'credit card payment',
  'credit card payments',
  'card payment',
  'transfer',
])

export function isTransferOrSettlement(category: ExportCategory): boolean {
  if (category.key === 'uncategorized') return false
  return SETTLEMENT_LABELS.has(category.label.trim().toLowerCase())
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
  if (scope.businessOnly === true) params.set('businessOnly', 'true')
  return `${ACCOUNTANT_EXPORT_PATH}?${params.toString()}`
}

export async function buildFinanceExport(userId: string, input: unknown): Promise<FinanceExportDataset> {
  const scope = parseFinanceExportScope(input)

  const { accounts, rows } = await prisma.$transaction(async db => {
    const accounts = await db.account.findMany({
      where: { userId, id: { in: scope.accountIds } },
      select: { id: true, name: true, currency: true, lastImportAt: true },
    })
    if (accounts.length !== scope.accountIds.length) fail('Record not found.', 404)

    if (typeof scope.projectId === 'string') {
      const project = await db.project.findFirst({
        where: { id: scope.projectId, userId }, select: { id: true, accountingRole: true },
      })
      if (!project) fail('Record not found.', 404)
      if (scope.businessOnly && !BUSINESS_ACCOUNTING_ROLES.has(project.accountingRole)) {
        fail('businessOnly cannot be combined with a personal or unattributed project.', 400)
      }
    }

    const rows = await db.transaction.findMany({
      where: financeExportWhere(userId, scope),
      select: exportSelect(userId),
      orderBy: [{ date: 'asc' }, { id: 'asc' }],
      take: ACCOUNTANT_EXPORT_LIMIT + 1,
    })
    return { accounts, rows }
  }, { isolationLevel: 'RepeatableRead', timeout: 15_000 })

  const accountsById = new Map(accounts.map(account => [account.id, account]))
  const orderedAccounts = scope.accountIds.map(accountId => accountsById.get(accountId)!)

  if (rows.length > ACCOUNTANT_EXPORT_LIMIT) {
    fail('Export exceeds 10,000 transactions. Choose fewer accounts or a shorter period.', 413)
  }

  const unresolvedByCurrency = new Map<string, { lineCount: number; inflow: Money; outflow: Money }>()

  // Early 50,000-row refusal: count the lines the scope predicate below
  // would include per parent (included splits, or 1 for an included unsplit
  // parent) before the flatMap allocates any ExportRow. The post-expansion
  // check stays as defence in depth.
  const countIncludedLine = (project: { id: string; accountingRole: string } | null): boolean => {
    if (scope.businessOnly) {
      return project !== null
        && BUSINESS_ACCOUNTING_ROLES.has(project.accountingRole)
        && (scope.projectId === undefined || project.id === scope.projectId)
    }
    return scope.projectId === undefined || (project?.id ?? null) === scope.projectId
  }
  let projectedRowCount = 0
  for (const row of rows) {
    if (row.splits.length === 0) {
      if (countIncludedLine(row.project?.userId === userId ? row.project : null)) projectedRowCount += 1
    } else {
      for (const split of row.splits) {
        if (countIncludedLine(split.project?.userId === userId ? split.project : null)) projectedRowCount += 1
      }
    }
    if (projectedRowCount > ACCOUNTANT_EXPORT_MAX_ROWS) {
      fail('Export exceeds 50,000 rows. Choose fewer accounts or a shorter period.', 413)
    }
  }

  const exportRows: ExportRow[] = rows.flatMap(row => {
    if (row.account.userId !== userId) fail('Record not found.', 404)
    for (const split of row.splits) {
      if (
        split.userId !== userId
        || (split.projectId !== null && split.project?.userId !== userId)
        || (split.categoryId !== null && split.category?.userId !== userId)
      ) fail('Record not found.', 404)
    }
    if (
      scope.businessOnly
      && row.splits.length === 0
      && row.projectId !== null
      && row.projectId !== undefined
      && row.project?.userId !== userId
    ) fail('Record not found.', 404)
    const project = row.project?.userId === userId ? row.project : null
    const base = {
      id: row.id,
      date: row.date.toISOString().slice(0, 10),
      accountId: row.account.id,
      accountName: row.account.name,
      currency: row.account.currency,
    }
    const pendingInvoicePaymentSuggestion = row.invoicePaymentSuggestions.length > 0
    // One export row per ledger line: a split row exports its split lines
    // with the split's own category, project and amount (SDD §3.9).
    const lineSources = row.splits.length
      ? row.splits.map(split => ({
          lineId: `${row.id}:${split.id}`, splitId: split.id, amount: split.amount.toFixed(2),
          categorySource: { categoryId: split.categoryId, category: null, categoryRef: split.category } as CategorySource,
          project: split.project?.userId === userId ? split.project : null,
        }))
      : [{ lineId: row.id, splitId: null, amount: row.amount.toFixed(2), categorySource: row as CategorySource, project }]
    if (scope.businessOnly && scope.projectId === undefined) {
      for (const line of lineSources) {
        if (line.project === null || line.project.accountingRole === UNATTRIBUTED_ACCOUNTING_ROLE) {
          const amount = money(line.amount)
          const currency = row.account.currency
          const entry = unresolvedByCurrency.get(currency) ?? { lineCount: 0, inflow: money(0), outflow: money(0) }
          entry.lineCount += 1
          if (amount.gte(0)) entry.inflow = entry.inflow.plus(amount)
          else entry.outflow = entry.outflow.plus(amount.abs())
          unresolvedByCurrency.set(currency, entry)
        }
      }
    }
    const filteredLines = scope.businessOnly
      ? lineSources.filter(line => line.project !== null
        && BUSINESS_ACCOUNTING_ROLES.has(line.project.accountingRole)
        && (scope.projectId === undefined || (line.project?.id ?? null) === scope.projectId))
      : scope.projectId === undefined
        ? lineSources
        : lineSources.filter(line => (line.project?.id ?? null) === scope.projectId)
    const isSplit = row.splits.length > 0
    const isPartialParent = isSplit && filteredLines.length < row.splits.length
    return filteredLines.map((line, index) => {
      const category = categoryFor(line.categorySource, userId)
      const transfer = isCategorizedTransfer(category)
      const settlement = isTransferOrSettlement(category)
      const exceptions: ExportExceptionCode[] = []
      if (category.key === 'uncategorized') exceptions.push('UNCATEGORIZED')
      if (transfer) exceptions.push('CATEGORIZED_TRANSFER')
      if (!isPartialParent && pendingInvoicePaymentSuggestion) exceptions.push('PENDING_INVOICE_MATCH')
      const parentFields: Pick<ExportRow, 'description' | 'invoicePayment' | 'pendingInvoicePaymentSuggestion' | 'bill' | 'receiptCount'> = isPartialParent
        ? {
            description: null, invoicePayment: null, pendingInvoicePaymentSuggestion: null,
            bill: null, receiptCount: null,
          }
        : {
            description: row.description,
            invoicePayment: Boolean(row.invoicePayment),
            pendingInvoicePaymentSuggestion,
            bill: Boolean(row.bill),
            receiptCount: isSplit && index !== 0 ? null : row._count.receipts,
          }
      return {
        ...base,
        ...parentFields,
        lineId: line.lineId,
        splitId: line.splitId,
        amount: line.amount,
        projectId: line.project?.id ?? null,
        projectName: line.project?.name ?? null,
        category,
        isTransferCategorized: transfer,
        isTransferOrSettlement: settlement,
        exceptions,
      }
    })
  })

  if (exportRows.length > ACCOUNTANT_EXPORT_MAX_ROWS) {
    fail('Export exceeds 50,000 rows. Choose fewer accounts or a shorter period.', 413)
  }

  const isRestricted = scope.projectId !== undefined || scope.businessOnly === true

  const currencies = [...new Set(orderedAccounts.map(account => account.currency))]
    .sort((a, b) => a.localeCompare(b))
    .map(currency => ({
      currency,
      all: rollup(totalsFor(exportRows, row => row.currency === currency)),
      excludingCategorizedTransfers: rollup(totalsFor(exportRows, row => row.currency === currency && !row.isTransferCategorized)),
      excludingTransfersAndSettlements: rollup(totalsFor(exportRows, row => row.currency === currency && !row.isTransferOrSettlement)),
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
      lastImportAt: isRestricted ? null : account.lastImportAt?.toISOString() ?? null,
      rowCount: accountRows.length,
      firstObservedDate: accountRows[0]?.date ?? null,
      lastObservedDate: accountRows.at(-1)?.date ?? null,
      reconciliationStatus: 'not_verified',
    }
  })

  return {
    scope,
    builderVersion: FINANCE_EXPORT_BUILDER_VERSION,
    generatedAt: new Date().toISOString(),
    rowCount: exportRows.length,
    rows: exportRows,
    currencies,
    categoryTotals,
    pivots: computePivots(exportRows),
    coverage,
    warnings: [
      ...EXPORT_WARNINGS,
      ...(exportRows.some(r => r.splitId !== null)
        ? ['Receipt count belongs to the bank entry, not the project or category.']
        : []),
      ...(scope.businessOnly
        ? ['Business scope includes owned standard (including archived) and shared overhead projects only; personal and unresolved lines are excluded.']
        : []),
      ...(isRestricted
        ? ['Selected lines only; account completeness not assessed.']
        : []),
    ],
    exceptions: [...new Map(exportRows
      .flatMap(row => row.exceptions.map(code => ({ transactionId: row.id, code })))
      .map(exception => [`${exception.transactionId}:${exception.code}`, exception])).values()],
    ...(scope.businessOnly === true && scope.projectId === undefined
      ? {
          unresolvedByCurrency: [...unresolvedByCurrency.entries()]
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([currency, entry]) => ({
              currency,
              lineCount: entry.lineCount,
              inflow: entry.inflow.toFixed(2),
              outflow: entry.outflow.toFixed(2),
            })),
        }
      : {}),
    downloadPath: downloadPathForScope(scope),
    appUrl: withAppUrl(downloadPathForScope(scope)),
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
    appUrl: dataset.appUrl,
    ...(dataset.unresolvedByCurrency !== undefined
      ? { unresolvedByCurrency: dataset.unresolvedByCurrency }
      : {}),
  }
}

/**
 * Read-tool payload for the computed accountant-workbook tables. Deliberately
 * excludes raw rows and the XLSX bytes: row detail stays behind the paginated
 * ledger reads and the workbook file stays behind the authenticated download
 * path, so a model response never carries the full ledger or a binary blob.
 */
export function financeExportResult(dataset: FinanceExportDataset): FinanceExportPreview & {
  categoryTotals: CategoryTotal[]
  pivots: PivotTable[]
  exceptions: FinanceExportDataset['exceptions']
} {
  const { unresolvedByCurrency: omittedUnresolvedByCurrency, ...preview } = previewFinanceExport(dataset)
  void omittedUnresolvedByCurrency
  return {
    ...preview,
    categoryTotals: dataset.categoryTotals,
    pivots: dataset.pivots,
    exceptions: dataset.exceptions,
  }
}

type Cell = XLSX.CellObject

const text = (value: unknown): Cell => ({ t: 's', v: value == null ? '' : String(value) })
const number = (value: number): Cell => ({ t: 'n', v: value })
const boolean = (value: boolean): Cell => ({ t: 'b', v: value })
const numberCell = (value: string): Cell => ({ t: 'n', v: toDisplay(money(value)) })

function transactionSheet(dataset: FinanceExportDataset): XLSX.WorkSheet {
  // Line columns appear only when the export contains split lines, so
  // unsplit exports stay byte-identical to the pre-splits workbook.
  const withLines = dataset.rows.some(row => row.splitId !== null)
  const header = [
    'Transaction ID', 'Date', 'Account ID', 'Account name', 'Currency', 'Signed amount', 'Description',
    'Project ID', 'Project name', 'Category ID', 'Category label', 'Category group', 'Tax type', 'Schedule ref',
    'Categorized transfer', 'Invoice payment', 'Pending invoice match', 'Bill', 'Receipt count',
    ...(withLines ? ['Line ID', 'Split ID'] : []),
  ].map(text)
  const rows = dataset.rows.map(row => [
    text(row.id), text(row.date), text(row.accountId), text(row.accountName), text(row.currency), numberCell(row.amount),
    text(row.description), text(row.projectId), text(row.projectName), text(row.category.id), text(row.category.label),
    text(row.category.group), text(row.category.taxType), text(row.category.scheduleRef), boolean(row.isTransferCategorized),
    row.invoicePayment === null ? text('') : boolean(row.invoicePayment),
    row.pendingInvoicePaymentSuggestion === null ? text('') : boolean(row.pendingInvoicePaymentSuggestion),
    row.bill === null ? text('') : boolean(row.bill),
    row.receiptCount === null ? text('') : number(row.receiptCount),
    ...(withLines ? [text(row.lineId), text(row.splitId)] : []),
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
      ['excludingTransfersAndSettlements', rollupRow.excludingTransfersAndSettlements],
    ] as const) {
      rows.push([
        text(type), text(rollupRow.currency), text(''), text(''),
        numberCell(value.inflow), numberCell(value.outflow), numberCell(value.net), number(value.count),
      ])
    }
  }
  for (const total of dataset.categoryTotals) {
    rows.push([
      text('category'), text(total.currency), text(total.id), text(total.label),
      numberCell(total.inflow), numberCell(total.outflow), numberCell(total.net), number(total.count),
    ])
  }
  return XLSX.utils.aoa_to_sheet(rows)
}

function coverageSheet(dataset: FinanceExportDataset): XLSX.WorkSheet {
  const project = dataset.scope.businessOnly === true
    ? typeof dataset.scope.projectId === 'string'
      ? `Business scope · Project ${dataset.scope.projectId}`
      : 'Business scope (standard and shared overhead projects)'
    : dataset.scope.projectId === undefined
      ? 'All projects and unassigned'
      : dataset.scope.projectId === null ? 'Unassigned only' : `Project ${dataset.scope.projectId}`
  const rows: Cell[][] = [
    [text('Requested date from'), text(dataset.scope.dateFrom)],
    [text('Requested date to'), text(dataset.scope.dateTo)],
    [text('Project filter'), text(project)],
    [text('Generated at'), text(dataset.generatedAt)],
    [text('Builder version'), text(dataset.builderVersion ?? FINANCE_EXPORT_BUILDER_VERSION)],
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

type PivotDefinition = {
  sheetName: string
  rowLabel: string
  columnLabel: string
  rowKey: (row: ExportRow) => string
  columnKey: (row: ExportRow) => string
}

/**
 * Computed cross-tab definitions shared by the workbook and the read tool so both render the same
 * tables. Each currency renders as its own labelled block because amounts are never converted
 * across currencies. Cell values are signed net amounts (inflow minus outflow).
 */
const PIVOT_DEFINITIONS: PivotDefinition[] = [
  {
    sheetName: 'Category by Month', rowLabel: 'Category', columnLabel: 'Month',
    rowKey: row => row.category.label, columnKey: row => row.date.slice(0, 7),
  },
  {
    sheetName: 'Project by Category', rowLabel: 'Project', columnLabel: 'Category',
    rowKey: row => row.projectName ?? '(Unassigned)', columnKey: row => row.category.label,
  },
  {
    sheetName: 'Project by Month', rowLabel: 'Project', columnLabel: 'Month',
    rowKey: row => row.projectName ?? '(Unassigned)', columnKey: row => row.date.slice(0, 7),
  },
]

export function computePivots(rows: ExportRow[]): PivotTable[] {
  const currencies = [...new Set(rows.map(row => row.currency))].sort((a, b) => a.localeCompare(b))
  const tables: PivotTable[] = []
  for (const definition of PIVOT_DEFINITIONS) {
    for (const currency of currencies) {
      const scoped = rows.filter(row => row.currency === currency)
      const columnKeys = [...new Set(scoped.map(definition.columnKey))].sort((a, b) => a.localeCompare(b))
      const rowKeys = [...new Set(scoped.map(definition.rowKey))].sort((a, b) => a.localeCompare(b))
      const cells = new Map<string, Money>()
      const rowTotals = new Map<string, Money>()
      const columnTotals = new Map<string, Money>()
      let total = money(0)

      for (const row of scoped) {
        const rowKey = definition.rowKey(row)
        const columnKey = definition.columnKey(row)
        const cellKey = `${rowKey}\u0000${columnKey}`
        const amount = money(row.amount)
        cells.set(cellKey, (cells.get(cellKey) ?? money(0)).plus(amount))
        rowTotals.set(rowKey, (rowTotals.get(rowKey) ?? money(0)).plus(amount))
        columnTotals.set(columnKey, (columnTotals.get(columnKey) ?? money(0)).plus(amount))
        total = total.plus(amount)
      }

      tables.push({
        sheetName: definition.sheetName,
        rowLabel: definition.rowLabel,
        columnLabel: definition.columnLabel,
        currency,
        rowKeys,
        columnKeys,
        cells: rowKeys.map(rowKey => columnKeys.map(columnKey =>
          (cells.get(`${rowKey}\u0000${columnKey}`) ?? money(0)).toFixed(2))),
        rowTotals: rowKeys.map(rowKey => (rowTotals.get(rowKey) ?? money(0)).toFixed(2)),
        columnTotals: columnKeys.map(columnKey => (columnTotals.get(columnKey) ?? money(0)).toFixed(2)),
        total: total.toFixed(2),
      })
    }
  }
  return tables
}

function pivotSheet(sheetName: string, tables: PivotTable[]): XLSX.WorkSheet {
  if (tables.length === 0) {
    return XLSX.utils.aoa_to_sheet([[text(sheetName), text('No transactions in scope')]])
  }

  const rows: Cell[][] = []
  for (const table of tables) {
    if (rows.length > 0) rows.push([])
    rows.push([text(`${table.sheetName} — ${table.currency} — net (inflow minus outflow)`)])
    rows.push([text(table.rowLabel), ...table.columnKeys.map(key => text(key)), text('Total')])
    table.rowKeys.forEach((rowKey, index) => {
      rows.push([
        text(rowKey),
        ...table.cells[index].map(numberCell),
        numberCell(table.rowTotals[index]),
      ])
    })
    rows.push([
      text('Total'),
      ...table.columnTotals.map(numberCell),
      numberCell(table.total),
    ])
  }
  return XLSX.utils.aoa_to_sheet(rows)
}

export function excelFilename(scope: FinanceExportScope): string {
  return `backoffice-accountant-${scope.dateFrom}-to-${scope.dateTo}.xlsx`
}

export function buildAccountantWorkbook(dataset: FinanceExportDataset): Buffer {
  const workbook = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(workbook, transactionSheet(dataset), 'Transactions')
  XLSX.utils.book_append_sheet(workbook, summarySheet(dataset), 'Summary')
  for (const definition of PIVOT_DEFINITIONS) {
    const tables = dataset.pivots.filter(pivot => pivot.sheetName === definition.sheetName)
    XLSX.utils.book_append_sheet(workbook, pivotSheet(definition.sheetName, tables), definition.sheetName)
  }
  XLSX.utils.book_append_sheet(workbook, coverageSheet(dataset), 'Coverage')
  XLSX.utils.book_append_sheet(workbook, exceptionsSheet(dataset), 'Exceptions')
  return XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }) as Buffer
}
