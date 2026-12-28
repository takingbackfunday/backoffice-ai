/**
 * Disposable-PostgreSQL regressions for the accountant finance export
 * (buildFinanceExport / buildAccountantWorkbook / previewFinanceExport /
 * financeExportResult) against split parents.
 *
 * Included only by vitest.splits-postgres.config.ts, which requires an
 * explicit loopback URL whose database name ends in _test
 * (SPLITS_TEST_DATABASE_URL). All rows are synthetic.
 */
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import pg from 'pg'
import * as XLSX from 'xlsx'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'

vi.mock('@/lib/prisma', async () => {
  const { PrismaPg } = await import('@prisma/adapter-pg')
  const { PrismaClient } = await import('@/generated/prisma/client')
  return { prisma: new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.SPLITS_TEST_DATABASE_URL! }) }) }
})

import type { ProjectAccountingRole } from '@/generated/prisma/client'
import { prisma as db } from '@/lib/prisma'
import {
  buildAccountantWorkbook, buildFinanceExport, financeExportResult, previewFinanceExport,
  type FinanceExportDataset,
} from './finance-report'

const SQL_FILES = ['period-lock-guard.sql', 'ledger-line-view.sql', 'split-sum-guard.sql']
beforeAll(async () => {
  const client = new pg.Client({ connectionString: process.env.SPLITS_TEST_DATABASE_URL! })
  await client.connect()
  try {
    for (const file of SQL_FILES) await client.query(readFileSync(new URL(`../../../docs/sql/${file}`, import.meta.url), 'utf8'))
  } finally {
    await client.end()
  }
})
afterAll(() => db.$disconnect())

const RECEIPT_WARNING = 'Receipt count belongs to the bank entry, not the project or category.'
const SELECTED_LINES_WARNING = 'Selected lines only; account completeness not assessed.'
const BUSINESS_SCOPE_WARNING = 'Business scope includes owned standard (including archived) and shared overhead projects only; personal and unresolved lines are excluded.'
const LAST_IMPORT_AT = new Date('2026-06-20T12:00:00.000Z')

type ExportRow = FinanceExportDataset['rows'][number]

const scopeFor = (accountIds: string[], extra: Record<string, unknown> = {}) => ({
  dateFrom: '2026-06-01', dateTo: '2026-06-30', accountIds, ...extra,
})

const receiptTotal = (rows: ExportRow[]) =>
  rows.reduce<number>((sum, row) => sum + (row.receiptCount ?? 0), 0)

async function seedBase(currency = 'USD') {
  const token = randomUUID().replaceAll('-', '').slice(0, 12)
  const userId = `finreport-owner-${token}`
  const institution = await db.institutionSchema.create({
    data: { name: `Synthetic export bank ${token}`, country: 'US', csvMapping: {} },
  })
  const account = await db.account.create({
    data: {
      userId, institutionSchemaId: institution.id, name: `Synthetic ${currency} account ${token}`,
      type: 'CHECKING', currency, lastImportAt: LAST_IMPORT_AT,
    },
  })
  const makeProject = (
    name: string,
    slug: string,
    options: { accountingRole?: ProjectAccountingRole; isActive?: boolean } = {},
  ) => db.project.create({
    data: {
      userId, name: `${name} ${token}`, slug: `${slug}-${token}`, type: 'PROPERTY',
      accountingRole: options.accountingRole ?? 'STANDARD', isActive: options.isActive ?? true,
    },
  })
  const [projA, projB] = await Promise.all([
    makeProject('Synthetic Project A', 'export-a'),
    makeProject('Synthetic Project B', 'export-b'),
  ])
  const group = await db.categoryGroup.create({
    data: { userId, name: `Synthetic Expenses ${token}`, taxType: 'expense', scheduleRef: 'E' },
  })
  const makeCategory = (name: string) => db.category.create({
    data: { userId, name: `${name} ${token}`, groupId: group.id },
  })
  const [catA, catB] = await Promise.all([
    makeCategory('Synthetic Materials'),
    makeCategory('Synthetic Travel'),
  ])
  return { token, userId, institution, account, projA, projB, group, catA, catB, makeProject }
}

type SplitSpec = {
  amount: string
  projectId: string | null
  categoryId?: string | null
  sortOrder: number
  userId?: string
}

/** Create a split parent and its lines in one transaction so the deferred
 * split-sum guard validates the final (summed) state at commit. */
async function makeSplitParent(args: {
  userId: string
  accountId: string
  amount: string
  description: string
  date?: string
  splits: SplitSpec[]
}) {
  const parent = await db.transaction.create({
    data: {
      accountId: args.accountId, duplicateHash: randomUUID(),
      date: new Date(`${args.date ?? '2026-06-15'}T00:00:00.000Z`),
      amount: args.amount, description: args.description, rawData: {}, tags: [],
    },
  })
  const splitIds: string[] = []
  await db.$transaction(async tx => {
    await tx.transaction.update({
      where: { id: parent.id }, data: { projectId: null, categoryId: null, splitRevision: 1 },
    })
    for (const split of args.splits) {
      const row = await tx.transactionSplit.create({
        data: {
          transactionId: parent.id, userId: split.userId ?? args.userId, sortOrder: split.sortOrder,
          amount: split.amount, projectId: split.projectId, categoryId: split.categoryId ?? null,
        },
      })
      splitIds.push(row.id)
    }
  })
  return { parent, splitIds }
}

async function makeUnsplit(args: {
  accountId: string
  amount: string
  description: string
  date?: string
  projectId?: string | null
  categoryId?: string | null
}) {
  return db.transaction.create({
    data: {
      accountId: args.accountId, duplicateHash: randomUUID(),
      date: new Date(`${args.date ?? '2026-06-15'}T00:00:00.000Z`),
      amount: args.amount, description: args.description, rawData: {}, tags: [],
      projectId: args.projectId ?? null, categoryId: args.categoryId ?? null,
    },
  })
}

async function makeReceipt(args: { userId: string; transactionId: string }) {
  return db.receipt.create({
    data: {
      userId: args.userId, transactionId: args.transactionId, status: 'READY',
      originalHash: randomUUID(), originalSizeKb: 1, mimeType: 'image/jpeg',
    },
  })
}

/** Link invoice payment, a pending suggestion and a bill to a parent so its
 * parent-evidence flags are genuinely true before any withholding. */
async function attachParentEvidence(args: { userId: string; transactionId: string; projectId: string; token: string }) {
  const clientProfile = await db.clientProfile.create({ data: { projectId: args.projectId } })
  const invoice = await db.invoice.create({
    data: {
      clientProfileId: clientProfile.id, invoiceNumber: `INV-${args.token}`,
      dueDate: new Date('2026-07-01T00:00:00.000Z'),
    },
  })
  await db.invoicePayment.create({
    data: {
      invoiceId: invoice.id, transactionId: args.transactionId, amount: '-100.00',
      paidDate: new Date('2026-06-15T00:00:00.000Z'),
    },
  })
  await db.invoicePaymentSuggestion.create({
    data: {
      userId: args.userId, transactionId: args.transactionId, invoiceId: invoice.id,
      confidence: 'high', reasoning: 'Synthetic pending suggestion',
    },
  })
  const vendor = await db.vendor.create({
    data: { userId: args.userId, name: `Synthetic Vendor ${args.token}` },
  })
  const workOrder = await db.workOrder.create({
    data: {
      userId: args.userId, projectId: args.projectId, vendorId: vendor.id,
      title: `Synthetic work order ${args.token}`,
    },
  })
  await db.bill.create({
    data: {
      userId: args.userId, workOrderId: workOrder.id, vendorId: vendor.id, projectId: args.projectId,
      amount: '-100.00', issueDate: new Date('2026-06-15T00:00:00.000Z'), transactionId: args.transactionId,
    },
  })
}

function sheetArrays(buffer: Buffer): Record<string, unknown[][]> {
  const workbook = XLSX.read(buffer, { type: 'buffer' })
  const sheets: Record<string, unknown[][]> = {}
  for (const name of workbook.SheetNames) {
    sheets[name] = XLSX.utils.sheet_to_json<unknown[]>(workbook.Sheets[name], { header: 1, defval: '' })
  }
  return sheets
}

function transactionObjects(buffer: Buffer): Record<string, unknown>[] {
  const workbook = XLSX.read(buffer, { type: 'buffer' })
  return XLSX.utils.sheet_to_json<Record<string, unknown>>(workbook.Sheets.Transactions, { defval: '' })
}

function normalizeSheets(sheets: Record<string, unknown[][]>): Record<string, unknown[][]> {
  const clone = JSON.parse(JSON.stringify(sheets)) as Record<string, unknown[][]>
  for (const row of clone.Coverage ?? []) {
    if (row[0] === 'Generated at') row[1] = '<generatedAt>'
  }
  return clone
}

function withoutGeneratedAt<T extends { generatedAt: string }>(value: T): Omit<T, 'generatedAt'> {
  const rest = { ...value } as Record<string, unknown>
  delete rest.generatedAt
  return rest as Omit<T, 'generatedAt'>
}

function snapshotExport(dataset: FinanceExportDataset) {
  return {
    rows: dataset.rows,
    sheets: normalizeSheets(sheetArrays(buildAccountantWorkbook(dataset))),
    result: withoutGeneratedAt(financeExportResult(dataset)),
    preview: withoutGeneratedAt(previewFinanceExport(dataset)),
  }
}

async function expectExportFailure(promise: Promise<unknown>, status: number, message?: string) {
  let caught: unknown
  try {
    await promise
  } catch (err) {
    caught = err
  }
  expect(caught).toBeDefined()
  const error = caught as { status?: unknown; message?: unknown }
  expect(error.status).toBe(status)
  if (message !== undefined) expect(error.message).toBe(message)
  return error
}

function moneyCents(value: string): number {
  const negative = value.startsWith('-')
  const [whole, fraction = ''] = value.replace('-', '').split('.')
  const cents = Number(whole) * 100 + Number(`${fraction}00`.slice(0, 2))
  return negative ? -cents : cents
}

it('counts a split parent receipt once on the first line in both sortOrders and keeps a real zero', async () => {
  const f = await seedBase()
  const victimId = `finreport-victim-${f.token}`
  const { parent, splitIds } = await makeSplitParent({
    userId: f.userId, accountId: f.account.id, amount: '-100.00',
    description: `Synthetic split receipt parent ${f.token}`,
    splits: [
      { amount: '-70.00', projectId: f.projA.id, categoryId: f.catA.id, sortOrder: 0 },
      { amount: '-30.00', projectId: f.projB.id, categoryId: f.catB.id, sortOrder: 1 },
    ],
  })
  await Promise.all([
    makeReceipt({ userId: f.userId, transactionId: parent.id }),
    makeReceipt({ userId: f.userId, transactionId: parent.id }),
    // A foreign receipt on the same bank entry must never be counted.
    makeReceipt({ userId: victimId, transactionId: parent.id }),
  ])
  const zero = await makeSplitParent({
    userId: f.userId, accountId: f.account.id, amount: '-20.00', date: '2026-06-16',
    description: `Synthetic split zero-receipt parent ${f.token}`,
    splits: [
      { amount: '-12.00', projectId: f.projA.id, categoryId: f.catA.id, sortOrder: 0 },
      { amount: '-8.00', projectId: f.projB.id, categoryId: f.catB.id, sortOrder: 1 },
    ],
  })

  const first = await buildFinanceExport(f.userId, scopeFor([f.account.id]))
  const firstRows = first.rows.filter(row => row.id === parent.id)
  expect(firstRows.map(row => [row.amount, row.receiptCount])).toEqual([['-70.00', 2], ['-30.00', null]])
  expect(receiptTotal(firstRows)).toBe(2)
  const zeroRows = first.rows.filter(row => row.id === zero.parent.id)
  expect(zeroRows.map(row => [row.amount, row.receiptCount])).toEqual([['-12.00', 0], ['-8.00', null]])
  expect(first.warnings).toContain(RECEIPT_WARNING)

  const preview = previewFinanceExport(first)
  expect(preview.warnings).toContain(RECEIPT_WARNING)
  expect(preview).not.toHaveProperty('rows')
  expect(financeExportResult(first).warnings).toContain(RECEIPT_WARNING)

  const firstWorkbook = buildAccountantWorkbook(first)
  const firstSheetRows = transactionObjects(firstWorkbook).filter(row => row['Transaction ID'] === parent.id)
  expect(firstSheetRows.map(row => row['Receipt count'])).toEqual([2, ''])
  const firstZeroRows = transactionObjects(firstWorkbook).filter(row => row['Transaction ID'] === zero.parent.id)
  expect(firstZeroRows.map(row => row['Receipt count'])).toEqual([0, ''])
  expect(JSON.stringify(sheetArrays(firstWorkbook).Coverage)).toContain(RECEIPT_WARNING)

  // Reverse the split order: the other line is now first in stable order and
  // carries the count; the previous first line goes blank.
  await db.$transaction(async tx => {
    await tx.transactionSplit.update({ where: { id: splitIds[0] }, data: { sortOrder: 1 } })
    await tx.transactionSplit.update({ where: { id: splitIds[1] }, data: { sortOrder: 0 } })
    await tx.transactionSplit.update({ where: { id: zero.splitIds[0] }, data: { sortOrder: 1 } })
    await tx.transactionSplit.update({ where: { id: zero.splitIds[1] }, data: { sortOrder: 0 } })
  })

  const second = await buildFinanceExport(f.userId, scopeFor([f.account.id]))
  const secondRows = second.rows.filter(row => row.id === parent.id)
  expect(secondRows.map(row => [row.amount, row.receiptCount])).toEqual([['-30.00', 2], ['-70.00', null]])
  expect(receiptTotal(secondRows)).toBe(2)
  const secondZeroRows = second.rows.filter(row => row.id === zero.parent.id)
  expect(secondZeroRows.map(row => [row.amount, row.receiptCount])).toEqual([['-8.00', 0], ['-12.00', null]])
  expect(second.warnings).toContain(RECEIPT_WARNING)

  const secondSheetRows = transactionObjects(buildAccountantWorkbook(second))
    .filter(row => row['Transaction ID'] === parent.id)
  expect(secondSheetRows.map(row => [row['Signed amount'], row['Receipt count']]))
    .toEqual([['-30.00', 2], ['-70.00', '']])
}, 30_000)

it('withholds parent evidence on a partial split in both orders and is invariant to excluded-only mutations', async () => {
  const f = await seedBase()
  const secret1 = `Synthetic SECRET-parent-one-${f.token}`
  const { parent, splitIds } = await makeSplitParent({
    userId: f.userId, accountId: f.account.id, amount: '-100.00', description: secret1,
    splits: [
      { amount: '-70.00', projectId: f.projA.id, categoryId: f.catA.id, sortOrder: 0 },
      { amount: '-30.00', projectId: f.projB.id, categoryId: f.catB.id, sortOrder: 1 },
    ],
  })
  await Promise.all([
    makeReceipt({ userId: f.userId, transactionId: parent.id }),
    makeReceipt({ userId: f.userId, transactionId: parent.id }),
  ])
  await attachParentEvidence({
    userId: f.userId, transactionId: parent.id, projectId: f.projA.id, token: f.token,
  })

  // Sanity: unrestricted, the parent evidence really is present and the
  // pending-match exception really fires, so withholding below is meaningful.
  const full = await buildFinanceExport(f.userId, scopeFor([f.account.id]))
  expect(full.rows).toHaveLength(2)
  expect(full.rows[0]).toMatchObject({
    description: secret1, receiptCount: 2, invoicePayment: true,
    pendingInvoicePaymentSuggestion: true, bill: true,
  })
  expect(full.exceptions).toContainEqual({ transactionId: parent.id, code: 'PENDING_INVOICE_MATCH' })
  expect(full.coverage[0].lastImportAt).toBe(LAST_IMPORT_AT.toISOString())

  const expectPartialBoundary = (dataset: FinanceExportDataset) => {
    expect(dataset.rows).toHaveLength(1)
    expect(dataset.rows[0]).toMatchObject({
      id: parent.id, amount: '-70.00', projectId: f.projA.id, projectName: f.projA.name,
      category: { id: f.catA.id, label: f.catA.name },
    })
    expect(dataset.rows[0].description).toBeNull()
    expect(dataset.rows[0].receiptCount).toBeNull()
    expect(dataset.rows[0].invoicePayment).toBeNull()
    expect(dataset.rows[0].pendingInvoicePaymentSuggestion).toBeNull()
    expect(dataset.rows[0].bill).toBeNull()
    expect(dataset.exceptions.filter(entry => entry.transactionId === parent.id)).toEqual([])
    expect(dataset.coverage).toHaveLength(1)
    expect(dataset.coverage[0].lastImportAt).toBeNull()
    expect(dataset.warnings).toContain(SELECTED_LINES_WARNING)

    const workbook = buildAccountantWorkbook(dataset)
    const [sheetRow] = transactionObjects(workbook)
    expect(sheetRow).toMatchObject({
      'Signed amount': '-70.00', 'Project ID': f.projA.id, Description: '',
      'Receipt count': '', 'Invoice payment': '', 'Pending invoice match': '', Bill: '',
    })
    const sheets = sheetArrays(workbook)
    expect(JSON.stringify(sheets.Exceptions)).not.toContain('PENDING_INVOICE_MATCH')
    expect(sheets.Exceptions).toEqual([['Transaction ID', 'Exception code']])
    expect(JSON.stringify(sheets.Coverage)).toContain(SELECTED_LINES_WARNING)

    const result = financeExportResult(dataset)
    expect(result.exceptions.filter(entry => entry.code === 'PENDING_INVOICE_MATCH')).toEqual([])
    expect(result.coverage[0].lastImportAt).toBeNull()
    expect(result.warnings).toContain(SELECTED_LINES_WARNING)
    expect(result.currencies).toEqual([expect.objectContaining({
      currency: 'USD', all: { inflow: '0.00', outflow: '70.00', net: '-70.00', count: 1 },
    })])
    expect(result.pivots.every(pivot => pivot.total === '-70.00')).toBe(true)

    // Nothing about the excluded sibling or the parent may leak anywhere.
    const everything = JSON.stringify({ sheets, result })
    expect(everything).not.toContain(secret1)
    expect(everything).not.toContain(f.projB.name)
    expect(everything).not.toContain(f.projB.id)
    expect(everything).not.toContain(splitIds[1])
    expect(everything).not.toContain('-30.00')
    expect(everything).not.toContain('-100.00')
    return { workbook, sheets, result }
  }

  // Order 1: projA line first.
  const partial = await buildFinanceExport(f.userId, scopeFor([f.account.id], { projectId: f.projA.id }))
  const before = expectPartialBoundary(partial)
  expect(JSON.stringify(before.sheets)).not.toContain('-30.00')

  const secret2 = `Synthetic SECRET-parent-two-${f.token}`
  await db.$transaction(async tx => {
    await tx.transactionSplit.update({ where: { id: splitIds[1] }, data: { amount: '-33.00' } })
    await tx.transaction.update({ where: { id: parent.id }, data: { amount: '-103.00', description: secret2 } })
  })
  const afterExcludedMutation = await buildFinanceExport(
    f.userId, scopeFor([f.account.id], { projectId: f.projA.id }),
  )
  expect(snapshotExport(afterExcludedMutation)).toEqual(snapshotExport(partial))
  expect(JSON.stringify(sheetArrays(buildAccountantWorkbook(afterExcludedMutation))))
    .not.toContain(secret2)

  // Order 2: excluded sibling first. The boundary must hold identically.
  await db.$transaction(async tx => {
    await tx.transactionSplit.update({ where: { id: splitIds[0] }, data: { sortOrder: 1 } })
    await tx.transactionSplit.update({ where: { id: splitIds[1] }, data: { sortOrder: 0 } })
  })
  const partialReversed = await buildFinanceExport(
    f.userId, scopeFor([f.account.id], { projectId: f.projA.id }),
  )
  expectPartialBoundary(partialReversed)

  const secret3 = `Synthetic SECRET-parent-three-${f.token}`
  await db.$transaction(async tx => {
    await tx.transactionSplit.update({ where: { id: splitIds[1] }, data: { amount: '-38.00' } })
    await tx.transaction.update({ where: { id: parent.id }, data: { amount: '-108.00', description: secret3 } })
  })
  const afterReversedMutation = await buildFinanceExport(
    f.userId, scopeFor([f.account.id], { projectId: f.projA.id }),
  )
  expect(snapshotExport(afterReversedMutation)).toEqual(snapshotExport(partialReversed))
  const reversedWorkbookText = JSON.stringify(sheetArrays(buildAccountantWorkbook(afterReversedMutation)))
  expect(reversedWorkbookText).not.toContain(secret3)
  expect(reversedWorkbookText).not.toContain('-38.00')
  expect(reversedWorkbookText).not.toContain('-108.00')
}, 30_000)

it('exports nothing with restricted coverage for an owned project with no lines', async () => {
  const f = await seedBase()
  const emptyProject = await db.project.create({
    data: {
      userId: f.userId, name: `Synthetic Empty Project ${f.token}`,
      slug: `export-empty-${f.token}`, type: 'PROPERTY',
    },
  })
  // An unrelated line on the same account must not leak into the empty scope.
  await makeUnsplit({
    accountId: f.account.id, amount: '-9.00', description: `Synthetic unrelated ${f.token}`,
    projectId: f.projA.id, categoryId: f.catA.id,
  })

  const dataset = await buildFinanceExport(
    f.userId, scopeFor([f.account.id], { projectId: emptyProject.id }),
  )
  expect(dataset.rows).toEqual([])
  expect(dataset.rowCount).toBe(0)
  expect(dataset.coverage).toEqual([expect.objectContaining({
    accountId: f.account.id, lastImportAt: null, rowCount: 0,
    firstObservedDate: null, lastObservedDate: null,
  })])
  expect(dataset.warnings).toContain(SELECTED_LINES_WARNING)
  expect(dataset.exceptions).toEqual([])
  expect(dataset.pivots).toEqual([])
  expect(dataset.currencies).toEqual([expect.objectContaining({
    currency: 'USD', all: { inflow: '0.00', outflow: '0.00', net: '0.00', count: 0 },
  })])

  const preview = previewFinanceExport(dataset)
  expect(preview.coverage[0].lastImportAt).toBeNull()
  expect(preview.warnings).toContain(SELECTED_LINES_WARNING)
  expect(financeExportResult(dataset).pivots).toEqual([])

  const sheets = sheetArrays(buildAccountantWorkbook(dataset))
  expect(sheets.Transactions).toHaveLength(1)
  expect(sheets.Exceptions).toEqual([['Transaction ID', 'Exception code']])
  expect(JSON.stringify(sheets.Coverage)).toContain(SELECTED_LINES_WARNING)
  expect(JSON.stringify(sheets.Coverage)).not.toContain(LAST_IMPORT_AT.toISOString())
}, 30_000)

it('fails closed with a generic 404 when any split line has foreign ownership', async () => {
  const f = await seedBase()
  const victimId = `finreport-victim-${f.token}`
  const foreignProject = await db.project.create({
    data: {
      userId: victimId, name: `Victim Foreign Secret ${f.token}`,
      slug: `export-foreign-${f.token}`, type: 'PROPERTY', description: `foreign-secret-${f.token}`,
    },
  })
  const secret = `Synthetic foreign-split parent ${f.token}`
  const { splitIds } = await makeSplitParent({
    userId: f.userId, accountId: f.account.id, amount: '-20.00', description: secret,
    splits: [
      { amount: '-12.00', projectId: f.projA.id, categoryId: f.catA.id, sortOrder: 0 },
      // Foreign-stamped split: neither its userId nor project is the caller's.
      { amount: '-8.00', projectId: foreignProject.id, categoryId: f.catA.id, sortOrder: 1, userId: victimId },
    ],
  })

  const expectNotFound = async (promise: Promise<unknown>) => {
    let caught: unknown
    try {
      await promise
    } catch (err) {
      caught = err
    }
    expect(caught).toBeDefined()
    const error = caught as { status?: unknown; message?: unknown }
    expect(error).toMatchObject({ status: 404, message: 'Record not found.' })
    const disclosed = `${String(error.message ?? '')} ${JSON.stringify(error)}`
    expect(disclosed).not.toContain(foreignProject.name)
    expect(disclosed).not.toContain(foreignProject.id)
    expect(disclosed).not.toContain(victimId)
    expect(disclosed).not.toContain(secret)
    expect(disclosed).not.toContain('-8.00')
  }

  // Unrestricted and project-filtered exports alike must disclose nothing.
  await expectNotFound(buildFinanceExport(f.userId, scopeFor([f.account.id])))
  await expectNotFound(buildFinanceExport(f.userId, scopeFor([f.account.id], { projectId: f.projA.id })))

  // Foreign project alone (split stamped with the caller's userId) still fails.
  await db.transactionSplit.update({ where: { id: splitIds[1] }, data: { userId: f.userId } })
  await expectNotFound(buildFinanceExport(f.userId, scopeFor([f.account.id])))

  // Foreign userId alone (split pointing at an owned project) also fails.
  await db.transactionSplit.update({
    where: { id: splitIds[1] }, data: { userId: victimId, projectId: f.projA.id },
  })
  await expectNotFound(buildFinanceExport(f.userId, scopeFor([f.account.id])))
}, 30_000)

it('never mixes currencies and preserves signs for a split refund across GBP and EUR accounts', async () => {
  const f = await seedBase('GBP')
  const eurAccount = await db.account.create({
    data: {
      userId: f.userId, institutionSchemaId: f.institution.id, name: `Synthetic EUR account ${f.token}`,
      type: 'CHECKING', currency: 'EUR', lastImportAt: LAST_IMPORT_AT,
    },
  })
  const refund = await makeSplitParent({
    userId: f.userId, accountId: f.account.id, amount: '50.00', date: '2026-06-17',
    description: `Synthetic GBP split refund ${f.token}`,
    splits: [
      { amount: '30.00', projectId: f.projA.id, categoryId: f.catA.id, sortOrder: 0 },
      { amount: '20.00', projectId: f.projB.id, categoryId: f.catA.id, sortOrder: 1 },
    ],
  })
  const eurRow = await makeUnsplit({
    accountId: eurAccount.id, amount: '-7.00', date: '2026-06-18',
    description: `Synthetic EUR debit ${f.token}`, projectId: f.projA.id, categoryId: f.catA.id,
  })

  const dataset = await buildFinanceExport(f.userId, scopeFor([f.account.id, eurAccount.id]))
  expect(dataset.currencies).toEqual([
    expect.objectContaining({
      currency: 'EUR', all: { inflow: '0.00', outflow: '7.00', net: '-7.00', count: 1 },
    }),
    expect.objectContaining({
      currency: 'GBP', all: { inflow: '50.00', outflow: '0.00', net: '50.00', count: 2 },
    }),
  ])

  const gbpRows = dataset.rows.filter(row => row.id === refund.parent.id)
  expect(gbpRows.map(row => [row.currency, row.amount])).toEqual([['GBP', '30.00'], ['GBP', '20.00']])
  const [onlyEurRow] = dataset.rows.filter(row => row.id === eurRow.id)
  expect(onlyEurRow).toMatchObject({ currency: 'EUR', amount: '-7.00' })

  // Same category label in both currencies stays in separate per-currency totals.
  expect(dataset.categoryTotals.filter(total => total.label === f.catA.name))
    .toEqual(expect.arrayContaining([
      expect.objectContaining({ currency: 'EUR', inflow: '0.00', outflow: '7.00', net: '-7.00', count: 1 }),
      expect.objectContaining({ currency: 'GBP', inflow: '50.00', outflow: '0.00', net: '50.00', count: 2 }),
    ]))
  expect(dataset.categoryTotals).toHaveLength(2)

  const result = financeExportResult(dataset)
  expect(result.currencies).toEqual(dataset.currencies)
  expect(result.pivots).toEqual(dataset.pivots)
  for (const pivot of result.pivots) {
    expect(pivot.total).toBe(pivot.currency === 'GBP' ? '50.00' : '-7.00')
  }
  expect(new Set(result.pivots.map(pivot => pivot.currency))).toEqual(new Set(['EUR', 'GBP']))
  expect(previewFinanceExport(dataset).currencies).toEqual(dataset.currencies)

  const sheets = sheetArrays(buildAccountantWorkbook(dataset))
  expect(JSON.stringify(sheets)).toContain('— GBP —')
  expect(JSON.stringify(sheets)).toContain('— EUR —')
  const sheetRows = transactionObjects(buildAccountantWorkbook(dataset))
  expect(sheetRows.filter(row => row.Currency === 'GBP').map(row => row['Signed amount']))
    .toEqual(['30.00', '20.00'])
  expect(sheetRows.filter(row => row.Currency === 'EUR').map(row => row['Signed amount']))
    .toEqual(['-7.00'])
}, 30_000)

it('withholds all parent and personal evidence for a mixed business/personal split under businessOnly in both orders', async () => {
  const f = await seedBase('GBP')
  const personal = await f.makeProject('Synthetic Personal Business Split', 'biz-split-personal', {
    accountingRole: 'PERSONAL',
  })
  const secret1 = `Synthetic SECRET-business-split-one-${f.token}`
  const { parent, splitIds } = await makeSplitParent({
    userId: f.userId, accountId: f.account.id, amount: '-100.00', description: secret1,
    splits: [
      { amount: '-70.00', projectId: f.projA.id, categoryId: f.catA.id, sortOrder: 0 },
      { amount: '-30.00', projectId: personal.id, categoryId: f.catB.id, sortOrder: 1 },
    ],
  })
  await Promise.all([
    makeReceipt({ userId: f.userId, transactionId: parent.id }),
    makeReceipt({ userId: f.userId, transactionId: parent.id }),
  ])
  await attachParentEvidence({
    userId: f.userId, transactionId: parent.id, projectId: f.projA.id, token: f.token,
  })

  // Sanity: unrestricted, the parent evidence really is present.
  const full = await buildFinanceExport(f.userId, scopeFor([f.account.id]))
  expect(full.rows).toHaveLength(2)
  expect(full.rows[0]).toMatchObject({
    description: secret1, receiptCount: 2, invoicePayment: true,
    pendingInvoicePaymentSuggestion: true, bill: true,
  })
  expect(full.exceptions).toContainEqual({ transactionId: parent.id, code: 'PENDING_INVOICE_MATCH' })

  const expectBusinessBoundary = (
    dataset: FinanceExportDataset,
    leak: { secret: string; excludedAmount: string; parentAmount: string },
  ) => {
    expect(dataset.rows).toHaveLength(1)
    expect(dataset.rows[0]).toMatchObject({
      id: parent.id, amount: '-70.00', projectId: f.projA.id, projectName: f.projA.name,
      category: { id: f.catA.id, label: f.catA.name },
    })
    expect(dataset.rows[0].description).toBeNull()
    expect(dataset.rows[0].receiptCount).toBeNull()
    expect(dataset.rows[0].invoicePayment).toBeNull()
    expect(dataset.rows[0].pendingInvoicePaymentSuggestion).toBeNull()
    expect(dataset.rows[0].bill).toBeNull()
    expect(dataset.exceptions.filter(entry => entry.transactionId === parent.id)).toEqual([])
    expect(dataset.coverage).toHaveLength(1)
    expect(dataset.coverage[0].lastImportAt).toBeNull()
    expect(dataset.warnings).toContain(BUSINESS_SCOPE_WARNING)
    expect(dataset.warnings).toContain(SELECTED_LINES_WARNING)
    // A personal sibling is excluded, never counted as unresolved.
    expect(dataset.unresolvedByCurrency).toEqual([])

    const workbook = buildAccountantWorkbook(dataset)
    const [sheetRow] = transactionObjects(workbook)
    expect(sheetRow).toMatchObject({
      'Signed amount': '-70.00', 'Project ID': f.projA.id, Description: '',
      'Receipt count': '', 'Invoice payment': '', 'Pending invoice match': '', Bill: '',
    })
    const sheets = normalizeSheets(sheetArrays(workbook))
    expect(sheets.Exceptions).toEqual([['Transaction ID', 'Exception code']])
    expect(JSON.stringify(sheets.Coverage)).toContain(BUSINESS_SCOPE_WARNING)
    expect(JSON.stringify(sheets.Coverage)).toContain(SELECTED_LINES_WARNING)

    const result = financeExportResult(dataset)
    expect(result).not.toHaveProperty('unresolvedByCurrency')
    expect(result.exceptions.filter(entry => entry.code === 'PENDING_INVOICE_MATCH')).toEqual([])
    expect(result.coverage[0].lastImportAt).toBeNull()
    expect(result.warnings).toContain(BUSINESS_SCOPE_WARNING)
    expect(result.warnings).toContain(SELECTED_LINES_WARNING)
    expect(result.currencies).toEqual([expect.objectContaining({
      currency: 'GBP', all: { inflow: '0.00', outflow: '70.00', net: '-70.00', count: 1 },
    })])
    expect(result.pivots.every(pivot => pivot.total === '-70.00')).toBe(true)

    const preview = previewFinanceExport(dataset)
    expect(preview.coverage[0].lastImportAt).toBeNull()
    expect(preview.warnings).toContain(BUSINESS_SCOPE_WARNING)
    expect(preview.warnings).toContain(SELECTED_LINES_WARNING)
    expect(preview.unresolvedByCurrency).toEqual([])

    const everything = JSON.stringify({
      sheets, result: withoutGeneratedAt(result), preview: withoutGeneratedAt(preview),
    })
    expect(everything).not.toContain(leak.secret)
    expect(everything).not.toContain(personal.name)
    expect(everything).not.toContain(personal.id)
    expect(everything).not.toContain(splitIds[1])
    expect(everything).not.toContain(f.catB.name)
    expect(everything).not.toContain(f.catB.id)
    expect(everything).not.toContain(leak.excludedAmount)
    expect(everything).not.toContain(leak.parentAmount)
    expect(everything).not.toContain('PENDING_INVOICE_MATCH')
  }

  // Order 1: business line first, personal sibling second.
  const business = await buildFinanceExport(
    f.userId, scopeFor([f.account.id], { businessOnly: true }),
  )
  expectBusinessBoundary(business, { secret: secret1, excludedAmount: '-30.00', parentAmount: '-100.00' })
  const snapshotBeforeMutation = snapshotExport(business)

  const secret2 = `Synthetic SECRET-business-split-two-${f.token}`
  await db.$transaction(async tx => {
    await tx.transactionSplit.update({ where: { id: splitIds[1] }, data: { amount: '-33.00' } })
    await tx.transaction.update({ where: { id: parent.id }, data: { amount: '-103.00', description: secret2 } })
  })
  const afterExcludedMutation = await buildFinanceExport(
    f.userId, scopeFor([f.account.id], { businessOnly: true }),
  )
  expect(snapshotExport(afterExcludedMutation)).toEqual(snapshotBeforeMutation)
  const mutatedText = JSON.stringify(normalizeSheets(sheetArrays(buildAccountantWorkbook(afterExcludedMutation))))
  expect(mutatedText).not.toContain(secret2)
  expect(mutatedText).not.toContain('-33.00')
  expect(mutatedText).not.toContain('-103.00')

  // Order 2: personal sibling first. The boundary must hold identically.
  await db.$transaction(async tx => {
    await tx.transactionSplit.update({ where: { id: splitIds[0] }, data: { sortOrder: 1 } })
    await tx.transactionSplit.update({ where: { id: splitIds[1] }, data: { sortOrder: 0 } })
  })
  const businessReversed = await buildFinanceExport(
    f.userId, scopeFor([f.account.id], { businessOnly: true }),
  )
  expectBusinessBoundary(businessReversed, { secret: secret2, excludedAmount: '-33.00', parentAmount: '-103.00' })
  const snapshotReversed = snapshotExport(businessReversed)

  const secret3 = `Synthetic SECRET-business-split-three-${f.token}`
  await db.$transaction(async tx => {
    await tx.transactionSplit.update({ where: { id: splitIds[1] }, data: { amount: '-38.00' } })
    await tx.transaction.update({ where: { id: parent.id }, data: { amount: '-108.00', description: secret3 } })
  })
  const afterReversedMutation = await buildFinanceExport(
    f.userId, scopeFor([f.account.id], { businessOnly: true }),
  )
  expect(snapshotExport(afterReversedMutation)).toEqual(snapshotReversed)
  const reversedText = JSON.stringify(normalizeSheets(sheetArrays(buildAccountantWorkbook(afterReversedMutation))))
  expect(reversedText).not.toContain(secret3)
  expect(reversedText).not.toContain('-38.00')
  expect(reversedText).not.toContain('-108.00')
}, 30_000)

it('role wins over name and archival with a multi-currency owner-only unresolved summary', async () => {
  const f = await seedBase('GBP')
  const eurAccount = await db.account.create({
    data: {
      userId: f.userId, institutionSchemaId: f.institution.id, name: `Synthetic EUR account ${f.token}`,
      type: 'CHECKING', currency: 'EUR', lastImportAt: LAST_IMPORT_AT,
    },
  })
  const archivedStandard = await f.makeProject('Synthetic Archived Standard', 'biz-archived-standard', {
    accountingRole: 'STANDARD', isActive: false,
  })
  const sharedOverhead = await f.makeProject('Synthetic Shared Overhead', 'biz-shared-overhead', {
    accountingRole: 'SHARED_OVERHEAD',
  })
  const renamedPersonal = await f.makeProject('Client Billing', 'biz-renamed-personal', {
    accountingRole: 'PERSONAL',
  })
  const unattributed = await f.makeProject('Synthetic Unattributed', 'biz-unattributed', {
    accountingRole: 'UNATTRIBUTED',
  })

  const personalGbpDesc = `Synthetic GBP renamed personal secret ${f.token}`
  const personalEurDesc = `Synthetic EUR renamed personal secret ${f.token}`
  const unattributedGbpDesc = `Synthetic GBP unattributed secret ${f.token}`
  const unattributedEurDesc = `Synthetic EUR unattributed secret ${f.token}`
  const nullGbpDesc = `Synthetic GBP unassigned secret ${f.token}`
  const nullEurDesc = `Synthetic EUR unassigned secret ${f.token}`

  await Promise.all([
    makeUnsplit({
      accountId: f.account.id, amount: '-11.11', date: '2026-06-15',
      description: `Synthetic GBP archived standard ${f.token}`, projectId: archivedStandard.id, categoryId: f.catA.id,
    }),
    makeUnsplit({
      accountId: f.account.id, amount: '12.12', date: '2026-06-16',
      description: `Synthetic GBP shared overhead ${f.token}`, projectId: sharedOverhead.id, categoryId: f.catA.id,
    }),
    makeUnsplit({
      accountId: f.account.id, amount: '-33.33', date: '2026-06-17',
      description: personalGbpDesc, projectId: renamedPersonal.id, categoryId: f.catA.id,
    }),
    makeUnsplit({
      accountId: f.account.id, amount: '-44.44', date: '2026-06-18',
      description: unattributedGbpDesc, projectId: unattributed.id, categoryId: f.catA.id,
    }),
    makeUnsplit({
      accountId: f.account.id, amount: '55.55', date: '2026-06-19',
      description: nullGbpDesc, projectId: null, categoryId: f.catA.id,
    }),
    makeUnsplit({
      accountId: eurAccount.id, amount: '-66.66', date: '2026-06-20',
      description: `Synthetic EUR archived standard ${f.token}`, projectId: archivedStandard.id, categoryId: f.catA.id,
    }),
    makeUnsplit({
      accountId: eurAccount.id, amount: '77.77', date: '2026-06-21',
      description: `Synthetic EUR shared overhead ${f.token}`, projectId: sharedOverhead.id, categoryId: f.catA.id,
    }),
    makeUnsplit({
      accountId: eurAccount.id, amount: '88.88', date: '2026-06-22',
      description: personalEurDesc, projectId: renamedPersonal.id, categoryId: f.catA.id,
    }),
    makeUnsplit({
      accountId: eurAccount.id, amount: '-99.99', date: '2026-06-23',
      description: unattributedEurDesc, projectId: unattributed.id, categoryId: f.catA.id,
    }),
    makeUnsplit({
      accountId: eurAccount.id, amount: '10.10', date: '2026-06-24',
      description: nullEurDesc, projectId: null, categoryId: f.catA.id,
    }),
  ])

  const expectedAllByCurrency = {
    EUR: { inflow: '176.75', outflow: '166.65', net: '10.10', count: 5 },
    GBP: { inflow: '67.67', outflow: '88.88', net: '-21.21', count: 5 },
  }
  const personalByCurrency = {
    EUR: { inflow: '88.88', outflow: '0.00', count: 1 },
    GBP: { inflow: '0.00', outflow: '33.33', count: 1 },
  }

  // Ground truth: the unrestricted export sees every seeded line.
  const unrestricted = await buildFinanceExport(f.userId, scopeFor([f.account.id, eurAccount.id]))
  expect(unrestricted.rows).toHaveLength(10)
  expect(unrestricted.currencies).toEqual([
    expect.objectContaining({ currency: 'EUR', all: expectedAllByCurrency.EUR }),
    expect.objectContaining({ currency: 'GBP', all: expectedAllByCurrency.GBP }),
  ])

  const dataset = await buildFinanceExport(
    f.userId, scopeFor([f.account.id, eurAccount.id], { businessOnly: true }),
  )
  // Archived STANDARD and SHARED_OVERHEAD are included; the renamed
  // PERSONAL project ('Client Billing') is excluded by role, not name.
  expect(dataset.rows.map(row => [row.projectId, row.amount, row.currency])).toEqual([
    [archivedStandard.id, '-11.11', 'GBP'],
    [sharedOverhead.id, '12.12', 'GBP'],
    [archivedStandard.id, '-66.66', 'EUR'],
    [sharedOverhead.id, '77.77', 'EUR'],
  ])
  expect(dataset.rows.map(row => row.projectId)).toContain(archivedStandard.id)
  expect(dataset.rows.map(row => row.projectId)).toContain(sharedOverhead.id)
  expect(dataset.rows.map(row => row.projectId)).not.toContain(renamedPersonal.id)
  expect(dataset.rows.map(row => row.projectId)).not.toContain(unattributed.id)
  expect(dataset.rows.map(row => row.projectId)).not.toContain(null)
  expect(dataset.currencies).toEqual([
    expect.objectContaining({
      currency: 'EUR', all: { inflow: '77.77', outflow: '66.66', net: '11.11', count: 2 },
    }),
    expect.objectContaining({
      currency: 'GBP', all: { inflow: '12.12', outflow: '11.11', net: '1.01', count: 2 },
    }),
  ])
  expect(dataset.coverage.every(row => row.lastImportAt === null)).toBe(true)
  expect(dataset.warnings).toContain(BUSINESS_SCOPE_WARNING)
  expect(dataset.warnings).toContain(SELECTED_LINES_WARNING)

  // Owner-only preview: unresolved counts only null + UNATTRIBUTED lines,
  // separated by currency with exact decimals; PERSONAL never counts here.
  const preview = previewFinanceExport(dataset)
  expect(preview.unresolvedByCurrency).toEqual([
    { currency: 'EUR', lineCount: 2, inflow: '10.10', outflow: '99.99' },
    { currency: 'GBP', lineCount: 2, inflow: '55.55', outflow: '44.44' },
  ])
  expect(dataset.unresolvedByCurrency).toEqual(preview.unresolvedByCurrency)
  expect(preview.currencies).toEqual(dataset.currencies)

  // Internal invariant (never published as a difference):
  // all = included + personal + unresolved, per currency.
  for (const currency of ['EUR', 'GBP'] as const) {
    const included = dataset.currencies.find(row => row.currency === currency)?.all
    const unresolved = preview.unresolvedByCurrency?.find(row => row.currency === currency)
    const personal = personalByCurrency[currency]
    const expectedAll = expectedAllByCurrency[currency]
    expect(included).toBeDefined()
    expect(unresolved).toBeDefined()
    expect(
      moneyCents(included?.inflow ?? '0.00') + moneyCents(personal.inflow) + moneyCents(unresolved?.inflow ?? '0.00'),
    ).toBe(moneyCents(expectedAll.inflow))
    expect(
      moneyCents(included?.outflow ?? '0.00') + moneyCents(personal.outflow) + moneyCents(unresolved?.outflow ?? '0.00'),
    ).toBe(moneyCents(expectedAll.outflow))
    expect((included?.count ?? 0) + personal.count + (unresolved?.lineCount ?? 0)).toBe(expectedAll.count)
    expect(
      moneyCents(included?.net ?? '0.00')
      + moneyCents(personal.inflow) - moneyCents(personal.outflow)
      + moneyCents(unresolved?.inflow ?? '0.00') - moneyCents(unresolved?.outflow ?? '0.00'),
    ).toBe(moneyCents(expectedAll.net))
  }

  // Downloadable / read projections carry no unresolved field and no
  // personal (or unresolved) amounts, names or descriptions.
  const result = financeExportResult(dataset)
  expect(result).not.toHaveProperty('unresolvedByCurrency')
  const sheets = normalizeSheets(sheetArrays(buildAccountantWorkbook(dataset)))
  const downloadable = JSON.stringify({ sheets, result: withoutGeneratedAt(result) })
  expect(downloadable).not.toContain('unresolvedByCurrency')
  for (const leaked of [
    '-33.33', '88.88', '-44.44', '55.55', '-99.99', '10.10',
    renamedPersonal.name, renamedPersonal.id,
    personalGbpDesc, personalEurDesc, unattributedGbpDesc, unattributedEurDesc, nullGbpDesc, nullEurDesc,
  ]) {
    expect(downloadable).not.toContain(leaked)
  }
  for (const sheetRows of Object.values(sheets)) {
    const sheetText = JSON.stringify(sheetRows)
    expect(sheetText).not.toContain('unresolvedByCurrency')
    expect(sheetText).not.toContain('-33.33')
    expect(sheetText).not.toContain('88.88')
    expect(sheetText).not.toContain(renamedPersonal.name)
    expect(sheetText).not.toContain(renamedPersonal.id)
  }

  // The owner preview itself must contain no personal amounts or identity,
  // while its unresolved summary (checked exactly above) stays owner-only.
  const previewText = JSON.stringify(withoutGeneratedAt(preview))
  for (const leaked of ['-33.33', '88.88', renamedPersonal.name, renamedPersonal.id, personalGbpDesc, personalEurDesc]) {
    expect(previewText).not.toContain(leaked)
  }
}, 30_000)

it('rejects incompatible businessOnly scopes and intersects a named business project', async () => {
  const f = await seedBase('GBP')
  const personal = await f.makeProject('Synthetic Personal Scope', 'biz-scope-personal', {
    accountingRole: 'PERSONAL',
  })
  const unattributed = await f.makeProject('Synthetic Unattributed Scope', 'biz-scope-unattributed', {
    accountingRole: 'UNATTRIBUTED',
  })
  const sharedOverhead = await f.makeProject('Synthetic Shared Overhead Scope', 'biz-scope-overhead', {
    accountingRole: 'SHARED_OVERHEAD',
  })
  const victimId = `finreport-victim-${f.token}`
  const foreign = await db.project.create({
    data: {
      userId: victimId, name: `Foreign Scope Secret ${f.token}`,
      slug: `biz-scope-foreign-${f.token}`, type: 'PROPERTY', description: `foreign-scope-secret-${f.token}`,
    },
  })

  await Promise.all([
    makeUnsplit({
      accountId: f.account.id, amount: '-21.21', date: '2026-06-15',
      description: `Synthetic named standard ${f.token}`, projectId: f.projA.id, categoryId: f.catA.id,
    }),
    makeUnsplit({
      accountId: f.account.id, amount: '-22.22', date: '2026-06-16',
      description: `Synthetic other standard ${f.token}`, projectId: f.projB.id, categoryId: f.catA.id,
    }),
    makeUnsplit({
      accountId: f.account.id, amount: '-23.23', date: '2026-06-17',
      description: `Synthetic personal scope ${f.token}`, projectId: personal.id, categoryId: f.catA.id,
    }),
    makeUnsplit({
      accountId: f.account.id, amount: '-24.24', date: '2026-06-18',
      description: `Synthetic unattributed scope ${f.token}`, projectId: unattributed.id, categoryId: f.catA.id,
    }),
    makeUnsplit({
      accountId: f.account.id, amount: '-25.25', date: '2026-06-19',
      description: `Synthetic unassigned scope ${f.token}`, projectId: null, categoryId: f.catA.id,
    }),
    makeUnsplit({
      accountId: f.account.id, amount: '-26.26', date: '2026-06-20',
      description: `Synthetic overhead scope ${f.token}`, projectId: sharedOverhead.id, categoryId: f.catA.id,
    }),
  ])
  const split = await makeSplitParent({
    userId: f.userId, accountId: f.account.id, amount: '-35.35', date: '2026-06-21',
    description: `Synthetic named split secret ${f.token}`,
    splits: [
      { amount: '-30.30', projectId: f.projA.id, categoryId: f.catA.id, sortOrder: 0 },
      { amount: '-5.05', projectId: f.projB.id, categoryId: f.catB.id, sortOrder: 1 },
    ],
  })
  await makeReceipt({ userId: f.userId, transactionId: split.parent.id })

  const personalError = await expectExportFailure(
    buildFinanceExport(f.userId, scopeFor([f.account.id], { businessOnly: true, projectId: personal.id })),
    400, 'businessOnly cannot be combined with a personal or unattributed project.',
  )
  const personalDisclosed = `${String(personalError.message ?? '')} ${JSON.stringify(personalError)}`
  expect(personalDisclosed).not.toContain(personal.name)
  expect(personalDisclosed).not.toContain(personal.id)

  const unattributedError = await expectExportFailure(
    buildFinanceExport(f.userId, scopeFor([f.account.id], { businessOnly: true, projectId: unattributed.id })),
    400, 'businessOnly cannot be combined with a personal or unattributed project.',
  )
  const unattributedDisclosed = `${String(unattributedError.message ?? '')} ${JSON.stringify(unattributedError)}`
  expect(unattributedDisclosed).not.toContain(unattributed.name)
  expect(unattributedDisclosed).not.toContain(unattributed.id)

  await expectExportFailure(
    buildFinanceExport(f.userId, scopeFor([f.account.id], { businessOnly: true, projectId: null })),
    400, 'businessOnly cannot be combined with unassigned or null projectId.',
  )

  const foreignError = await expectExportFailure(
    buildFinanceExport(f.userId, scopeFor([f.account.id], { businessOnly: true, projectId: foreign.id })),
    404, 'Record not found.',
  )
  const foreignDisclosed = `${String(foreignError.message ?? '')} ${JSON.stringify(foreignError)}`
  expect(foreignDisclosed).not.toContain(foreign.name)
  expect(foreignDisclosed).not.toContain(foreign.id)
  expect(foreignDisclosed).not.toContain(victimId)

  const unknownError = await expectExportFailure(
    buildFinanceExport(f.userId, scopeFor([f.account.id], { businessOnly: true, projectId: randomUUID() })),
    404, 'Record not found.',
  )
  expect(unknownError.message).toBe(foreignError.message)

  // Owned STANDARD named project intersects: only that project's lines,
  // never widened to other business, personal or unresolved lines.
  const dataset = await buildFinanceExport(
    f.userId, scopeFor([f.account.id], { businessOnly: true, projectId: f.projA.id }),
  )
  expect(dataset.rows.map(row => [row.projectId, row.amount])).toEqual([
    [f.projA.id, '-21.21'],
    [f.projA.id, '-30.30'],
  ])
  expect(dataset.rows.every(row => row.projectId === f.projA.id)).toBe(true)
  const splitRow = dataset.rows.find(row => row.id === split.parent.id)
  expect(splitRow).toMatchObject({ amount: '-30.30', projectId: f.projA.id })
  expect(splitRow?.description).toBeNull()
  expect(splitRow?.receiptCount).toBeNull()
  expect(dataset.currencies).toEqual([expect.objectContaining({
    currency: 'GBP', all: { inflow: '0.00', outflow: '51.51', net: '-51.51', count: 2 },
  })])
  expect(dataset.coverage[0].lastImportAt).toBeNull()
  expect(dataset.warnings).toContain(BUSINESS_SCOPE_WARNING)
  expect(dataset.warnings).toContain(SELECTED_LINES_WARNING)
  // A named business scope must not reach outside it for unresolved amounts.
  expect(dataset.unresolvedByCurrency).toBeUndefined()
  const preview = previewFinanceExport(dataset)
  expect(preview).not.toHaveProperty('unresolvedByCurrency')
  const result = financeExportResult(dataset)
  expect(result).not.toHaveProperty('unresolvedByCurrency')

  const downloadable = JSON.stringify({
    sheets: normalizeSheets(sheetArrays(buildAccountantWorkbook(dataset))),
    result: withoutGeneratedAt(result),
    preview: withoutGeneratedAt(preview),
  })
  for (const leaked of [
    '-22.22', '-23.23', '-24.24', '-25.25', '-26.26', '-5.05', '-35.35',
    f.projB.name, f.projB.id, personal.name, personal.id,
    unattributed.name, unattributed.id, sharedOverhead.id,
    split.parent.description, split.splitIds[1],
  ]) {
    expect(downloadable).not.toContain(leaked)
  }

  // A named SHARED_OVERHEAD project is likewise a valid business intersect.
  const overheadDataset = await buildFinanceExport(
    f.userId, scopeFor([f.account.id], { businessOnly: true, projectId: sharedOverhead.id }),
  )
  expect(overheadDataset.rows.map(row => [row.projectId, row.amount])).toEqual([
    [sharedOverhead.id, '-26.26'],
  ])
  expect(overheadDataset.unresolvedByCurrency).toBeUndefined()
  expect(previewFinanceExport(overheadDataset)).not.toHaveProperty('unresolvedByCurrency')
}, 30_000)

it('returns no rows with restricted coverage when every line is personal under businessOnly', async () => {
  const f = await seedBase('GBP')
  const personal = await f.makeProject('Synthetic Personal Only', 'biz-personal-only', {
    accountingRole: 'PERSONAL',
  })
  const secretDesc = `Synthetic personal-only split secret ${f.token}`
  await makeUnsplit({
    accountId: f.account.id, amount: '-13.13', date: '2026-06-15',
    description: `Synthetic personal-only unsplit ${f.token}`, projectId: personal.id, categoryId: f.catA.id,
  })
  const split = await makeSplitParent({
    userId: f.userId, accountId: f.account.id, amount: '-30.30', date: '2026-06-16', description: secretDesc,
    splits: [
      { amount: '-10.10', projectId: personal.id, categoryId: f.catA.id, sortOrder: 0 },
      { amount: '-20.20', projectId: personal.id, categoryId: f.catB.id, sortOrder: 1 },
    ],
  })
  await makeReceipt({ userId: f.userId, transactionId: split.parent.id })

  const dataset = await buildFinanceExport(
    f.userId, scopeFor([f.account.id], { businessOnly: true }),
  )
  expect(dataset.rows).toEqual([])
  expect(dataset.rowCount).toBe(0)
  expect(dataset.exceptions).toEqual([])
  expect(dataset.pivots).toEqual([])
  expect(dataset.currencies).toEqual([expect.objectContaining({
    currency: 'GBP', all: { inflow: '0.00', outflow: '0.00', net: '0.00', count: 0 },
  })])
  expect(dataset.coverage).toEqual([expect.objectContaining({
    accountId: f.account.id, lastImportAt: null, rowCount: 0,
    firstObservedDate: null, lastObservedDate: null,
  })])
  expect(dataset.warnings).toContain(BUSINESS_SCOPE_WARNING)
  expect(dataset.warnings).toContain(SELECTED_LINES_WARNING)
  // Personal lines are excluded, not unresolved lines.
  expect(dataset.unresolvedByCurrency).toEqual([])

  const preview = previewFinanceExport(dataset)
  expect(preview.coverage[0].lastImportAt).toBeNull()
  expect(preview.warnings).toContain(BUSINESS_SCOPE_WARNING)
  expect(preview.warnings).toContain(SELECTED_LINES_WARNING)
  expect(preview.unresolvedByCurrency).toEqual([])

  const result = financeExportResult(dataset)
  expect(result).not.toHaveProperty('unresolvedByCurrency')
  expect(result.pivots).toEqual([])
  expect(result.exceptions).toEqual([])
  expect(result.coverage[0].lastImportAt).toBeNull()

  const sheets = normalizeSheets(sheetArrays(buildAccountantWorkbook(dataset)))
  expect(sheets.Transactions).toHaveLength(1)
  expect(sheets.Exceptions).toEqual([['Transaction ID', 'Exception code']])
  expect(JSON.stringify(sheets.Coverage)).toContain(BUSINESS_SCOPE_WARNING)
  expect(JSON.stringify(sheets.Coverage)).toContain(SELECTED_LINES_WARNING)
  expect(JSON.stringify(sheets.Coverage)).not.toContain(LAST_IMPORT_AT.toISOString())

  const everything = JSON.stringify({
    sheets, result: withoutGeneratedAt(result), preview: withoutGeneratedAt(preview),
  })
  for (const leaked of [
    '-13.13', '-30.30', '-10.10', '-20.20',
    personal.name, personal.id, secretDesc, f.catB.name, f.catB.id,
    split.splitIds[0], split.splitIds[1],
  ]) {
    expect(everything).not.toContain(leaked)
  }
}, 30_000)

it('fails closed with a uniform 404 for a foreign unsplit project under businessOnly', async () => {
  const f = await seedBase('GBP')
  const victimId = `finreport-victim-${f.token}`
  const foreign = await db.project.create({
    data: {
      userId: victimId, name: `Victim Foreign Unsplit Secret ${f.token}`,
      slug: `biz-foreign-unsplit-${f.token}`, type: 'PROPERTY', accountingRole: 'STANDARD',
      description: `foreign-unsplit-secret-${f.token}`,
    },
  })
  const secret = `Synthetic foreign unsplit parent ${f.token}`
  await makeUnsplit({
    accountId: f.account.id, amount: '-66.66', description: secret,
    projectId: foreign.id, categoryId: f.catA.id,
  })
  await makeUnsplit({
    accountId: f.account.id, amount: '-5.55', date: '2026-06-16',
    description: `Synthetic owned standard alongside foreign ${f.token}`,
    projectId: f.projA.id, categoryId: f.catA.id,
  })

  const error = await expectExportFailure(
    buildFinanceExport(f.userId, scopeFor([f.account.id], { businessOnly: true })),
    404, 'Record not found.',
  )
  const disclosed = `${String(error.message ?? '')} ${JSON.stringify(error)}`
  expect(disclosed).not.toContain(foreign.name)
  expect(disclosed).not.toContain(foreign.id)
  expect(disclosed).not.toContain(victimId)
  expect(disclosed).not.toContain(secret)
  expect(disclosed).not.toContain('-66.66')
  expect(disclosed).not.toContain('unresolvedByCurrency')
  expect(disclosed).not.toContain('unresolved')
}, 30_000)
