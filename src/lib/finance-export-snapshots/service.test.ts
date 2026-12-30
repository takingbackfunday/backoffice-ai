import { createHash } from 'node:crypto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { money } from '@/lib/money'
import { normalizeProjectFields } from '@/lib/project-aliases'
import {
  FINANCE_EXPORT_BUILDER_VERSION, XLSX_CONTENT_TYPE,
  type FinanceExportDataset,
} from '@/lib/mcp/finance-report'
import {
  buildSanitizedSnapshotPayload, computeExportPreviewHash, computeExportScopeFingerprint,
  FinanceExportSnapshotError, getAccountantHandoffDownload, listAccountantHandoffs,
  NON_STATEMENT_WARNING, previewAccountantHandoff, saveAccountantHandoff,
} from './service'

const mocks = vi.hoisted(() => ({
  listAccounts: vi.fn(), listTransactions: vi.fn(), findProject: vi.fn(),
  snapshotFindMany: vi.fn(), snapshotFindFirst: vi.fn(), snapshotCreate: vi.fn(),
  $transaction: vi.fn(),
}))
vi.mock('@/lib/prisma', () => ({ prisma: {
  account: { findMany: mocks.listAccounts },
  transaction: { findMany: mocks.listTransactions },
  project: { findFirst: mocks.findProject },
  financeExportSnapshot: {
    findMany: mocks.snapshotFindMany, findFirst: mocks.snapshotFindFirst, create: mocks.snapshotCreate,
  },
  $transaction: mocks.$transaction,
} }))

const tx = {
  account: { findMany: mocks.listAccounts },
  transaction: { findMany: mocks.listTransactions },
  project: { findFirst: mocks.findProject },
  financeExportSnapshot: {
    findMany: mocks.snapshotFindMany, findFirst: mocks.snapshotFindFirst, create: mocks.snapshotCreate,
  },
}

const userId = 'user_owner'
const otherUserId = 'user_other'
const LEGACY_PROJECT_KEY = 'work' + 'spaceId'
const usdMain = { id: 'acct-main', name: 'USD Main', currency: 'USD', lastImportAt: new Date('2025-02-01T12:30:00Z'), userId }
const accounts = [usdMain]
const sales = {
  id: 'cat-sales', name: 'Sales', groupId: 'grp-income', userId,
  group: { name: 'Income', taxType: 'income', scheduleRef: 'C', userId },
}
const businessStandard = { id: 'biz-standard', name: 'Business Standard', userId, accountingRole: 'STANDARD' }
const baseScope = { dateFrom: '2025-01-01', dateTo: '2025-01-31', accountIds: ['acct-main'] }

function txRow(overrides: Record<string, unknown> = {}) {
  const base = {
    id: 'tx', date: new Date('2025-01-02T00:00:00Z'), amount: money('0.00'), description: 'Entry',
    categoryId: null, category: null, account: usdMain, project: null, projectId: null,
    categoryRef: null, invoicePayment: null, invoicePaymentSuggestions: [], bill: null,
    splits: [], _count: { receipts: 0 },
  }
  const merged = { ...base, ...overrides }
  return { ...merged, projectId: (merged.project as { id?: string } | null)?.id ?? null }
}

function defaultRows() {
  return [
    txRow({
      id: 'deposit', amount: money('125.25'), description: 'Deposit',
      categoryId: sales.id, categoryRef: sales, invoicePayment: { id: 'pay-1' }, _count: { receipts: 2 },
    }),
    txRow({
      id: 'vendor', date: new Date('2025-01-03T00:00:00Z'), amount: money('-20.10'),
      description: 'Vendor', categoryId: sales.id, categoryRef: sales,
    }),
  ]
}

type SavedSnapshotRow = {
  id: string; userId: string; scopeFingerprint: string; revision: number; label: string | null
  builderVersion: string; scope: unknown; previewHash: string; workbookHash: string
  workbook: Buffer; workbookSizeBytes: number; payload: unknown; rowCount: number; createdAt: Date
}

let transactionRows = defaultRows()
let savedRows: SavedSnapshotRow[] = []
let snapshotSeq = 0

function mockDatabase() {
  mocks.$transaction.mockImplementation(async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx))
  mocks.listAccounts.mockImplementation(async ({ where }: { where: { userId: string; id: { in: string[] } } }) =>
    accounts.filter(account => account.userId === where.userId && where.id.in.includes(account.id)))
  mocks.listTransactions.mockImplementation(async ({ where }: {
    where: { accountId: { in: string[] }; date: { gte: Date; lte: Date } }
  }) => transactionRows.filter(candidate =>
    where.accountId.in.includes(candidate.account.id)
    && candidate.date.getTime() >= where.date.gte.getTime()
    && candidate.date.getTime() <= where.date.lte.getTime()))
  mocks.findProject.mockImplementation(async () => null)
  mocks.snapshotFindFirst.mockImplementation(async (args: {
    where: Record<string, string>; orderBy?: { revision?: string }
  }) => {
    const filtered = savedRows.filter(row =>
      Object.entries(args.where).every(([key, value]) => row[key as keyof SavedSnapshotRow] === value))
    if (args.orderBy?.revision === 'desc') filtered.sort((a, b) => b.revision - a.revision)
    return filtered[0] ?? null
  })
  mocks.snapshotFindMany.mockImplementation(async (args: { where: { userId: string } }) =>
    [...savedRows].filter(row => row.userId === args.where.userId)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime()))
  mocks.snapshotCreate.mockImplementation(async ({ data }: { data: Omit<SavedSnapshotRow, 'id' | 'createdAt'> }) => {
    snapshotSeq += 1
    const row: SavedSnapshotRow = {
      ...data, id: `snap-${snapshotSeq}`,
      createdAt: new Date(Date.UTC(2025, 1, 2, 0, 0, snapshotSeq)),
    }
    savedRows.push(row)
    return row
  })
}

function fakeDataset(): FinanceExportDataset {
  const category = { key: 'category:cat-sales', id: 'cat-sales', label: 'Sales', group: 'Income', taxType: 'income', scheduleRef: 'C' }
  const rollup = { inflow: '10.00', outflow: '4.00', net: '6.00', count: 2 }
  return {
    scope: { dateFrom: '2025-01-01', dateTo: '2025-01-31', accountIds: ['acct-main'] },
    builderVersion: 'test-builder',
    generatedAt: '2025-02-01T00:00:00.000Z',
    rowCount: 2,
    rows: [
      {
        id: 'tx-full', lineId: 'tx-full', splitId: null, date: '2025-01-02', accountId: 'acct-main',
        accountName: 'USD Main', currency: 'USD', amount: '10.00', description: 'Full',
        projectId: null, projectName: null, category, isTransferCategorized: false,
        isTransferOrSettlement: false, invoicePayment: false, pendingInvoicePaymentSuggestion: false,
        bill: false, receiptCount: 3, exceptions: [],
      },
      {
        id: 'tx-partial', lineId: 'tx-partial:split-1', splitId: 'split-1', date: '2025-01-03',
        accountId: 'acct-main', accountName: 'USD Main', currency: 'USD', amount: '-4.00',
        description: null, projectId: null, projectName: null, category, isTransferCategorized: false,
        isTransferOrSettlement: false, invoicePayment: null, pendingInvoicePaymentSuggestion: null,
        bill: null, receiptCount: null, exceptions: ['UNCATEGORIZED'],
      },
    ],
    currencies: [{
      currency: 'USD', all: rollup,
      excludingCategorizedTransfers: rollup, excludingTransfersAndSettlements: rollup,
    }],
    categoryTotals: [],
    pivots: [],
    coverage: [{
      accountId: 'acct-main', accountName: 'USD Main', currency: 'USD', lastImportAt: null,
      rowCount: 2, firstObservedDate: '2025-01-02', lastObservedDate: '2025-01-03',
      reconciliationStatus: 'not_verified',
    }],
    warnings: ['Existing warning.'],
    exceptions: [{ transactionId: 'tx-partial', code: 'UNCATEGORIZED' }],
    downloadPath: '/api/finance/accountant-export?secret=1',
    appUrl: 'https://app.example/api/finance/accountant-export?secret=1',
    unresolvedByCurrency: [{ currency: 'USD', lineCount: 1, inflow: '0.00', outflow: '99.00' }],
  }
}

describe('computeExportScopeFingerprint', () => {
  it('is insensitive to account order, canonicalized alias spelling and builderVersion', () => {
    const a = computeExportScopeFingerprint({ ...baseScope, accountIds: ['acct-b', 'acct-a'] })
    const b = computeExportScopeFingerprint({ ...baseScope, accountIds: ['acct-a', 'acct-b'] })
    expect(a).toBe(b)
    const canonicalized = normalizeProjectFields(
      { ...baseScope, [LEGACY_PROJECT_KEY]: 'proj-a' }, 'canonical',
    )
    expect(canonicalized).toMatchObject({ projectId: 'proj-a' })
    expect(canonicalized).not.toHaveProperty(LEGACY_PROJECT_KEY)
    expect(computeExportScopeFingerprint(canonicalized as typeof baseScope & { projectId: string }))
      .toBe(computeExportScopeFingerprint({ ...baseScope, projectId: 'proj-a' }))
    // Agreeing canonical/alias values canonicalize cleanly; conflicting
    // values are rejected by normalizeProjectFields before hashing.
    expect(normalizeProjectFields(
      { ...baseScope, projectId: 'proj-a', [LEGACY_PROJECT_KEY]: 'proj-a' }, 'canonical',
    )).toMatchObject({ projectId: 'proj-a' })
    expect(normalizeProjectFields(
      { ...baseScope, projectId: 'proj-a', [LEGACY_PROJECT_KEY]: 'proj-b' }, 'canonical',
    )).toBeNull()
    expect(computeExportScopeFingerprint({ ...baseScope, builderVersion: 'h2b-1' }))
      .toBe(computeExportScopeFingerprint({ ...baseScope, builderVersion: 'h2b-2' }))
    expect(computeExportScopeFingerprint({ ...baseScope, businessOnly: false }))
      .toBe(computeExportScopeFingerprint(baseScope))
  })

  it('distinguishes omitted vs null vs project and businessOnly', () => {
    const omitted = computeExportScopeFingerprint(baseScope)
    const unassigned = computeExportScopeFingerprint({ ...baseScope, projectId: null })
    const project = computeExportScopeFingerprint({ ...baseScope, projectId: 'proj-a' })
    expect(new Set([omitted, unassigned, project]).size).toBe(3)
    expect(computeExportScopeFingerprint({ ...baseScope, businessOnly: true })).not.toBe(omitted)
    expect(computeExportScopeFingerprint({ ...baseScope, dateTo: '2025-02-01' })).not.toBe(omitted)
  })
})

describe('buildSanitizedSnapshotPayload / computeExportPreviewHash', () => {
  it('strips owner-only and live-only fields and derives evidenceIndex from rows only', () => {
    const dataset = fakeDataset()
    const payload = buildSanitizedSnapshotPayload(dataset, computeExportScopeFingerprint(dataset.scope))
    expect(payload.kind).toBe('finance-export-snapshot')
    expect(payload).not.toHaveProperty('unresolvedByCurrency')
    expect(payload).not.toHaveProperty('downloadPath')
    expect(payload).not.toHaveProperty('appUrl')
    const serialized = JSON.stringify(payload)
    expect(serialized).not.toContain('unresolvedByCurrency')
    expect(serialized).not.toContain('app.example')
    expect(serialized).not.toContain('secret=1')
    expect(payload.warnings).toContain(NON_STATEMENT_WARNING)
    // Partial-split parent fields stay null, never backfilled from the parent.
    expect(payload.rows[1]).toMatchObject({ description: null, receiptCount: null, invoicePayment: null, bill: null })
    expect(payload.evidenceIndex).toEqual([
      { lineId: 'tx-full', transactionId: 'tx-full', splitId: null, receiptCount: 3 },
      { lineId: 'tx-partial:split-1', transactionId: 'tx-partial', splitId: 'split-1', receiptCount: null },
    ])
    const withWarning = buildSanitizedSnapshotPayload(
      { ...dataset, warnings: [NON_STATEMENT_WARNING] },
      computeExportScopeFingerprint(dataset.scope),
    )
    expect(withWarning.warnings.filter(warning => warning === NON_STATEMENT_WARNING)).toHaveLength(1)
  })

  it('previewHash ignores generatedAt/label/owner-only fields but changes on lines or builderVersion', () => {
    const dataset = fakeDataset()
    const payload = buildSanitizedSnapshotPayload(dataset, computeExportScopeFingerprint(dataset.scope))
    const baseline = computeExportPreviewHash(payload)
    expect(computeExportPreviewHash({ ...payload, generatedAt: '2026-01-01T00:00:00.000Z' })).toBe(baseline)
    expect(computeExportPreviewHash({ ...payload, label: 'Quarterly pack' })).toBe(baseline)
    expect(computeExportPreviewHash({
      ...payload,
      unresolvedByCurrency: [{ currency: 'USD', lineCount: 9, inflow: '0.00', outflow: '1.00' }],
      downloadPath: '/elsewhere', appUrl: 'https://elsewhere.example',
    })).toBe(baseline)
    const amountChanged = {
      ...payload,
      rows: payload.rows.map((row, index) => (index === 0 ? { ...row, amount: '11.00' } : row)),
    }
    expect(computeExportPreviewHash(amountChanged)).not.toBe(baseline)
    expect(computeExportPreviewHash({ ...payload, builderVersion: 'other-builder' })).not.toBe(baseline)
  })
})

describe('accountant handoff service (mocked prisma)', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    savedRows = []
    snapshotSeq = 0
    transactionRows = defaultRows()
    mockDatabase()
  })

  it('previews with builderVersion, fingerprint, hash, nextRevision and the non-statement warning', async () => {
    const preview = await previewAccountantHandoff(userId, baseScope)
    expect(preview.builderVersion).toBe(FINANCE_EXPORT_BUILDER_VERSION)
    expect(preview.scopeFingerprint).toBe(computeExportScopeFingerprint(baseScope))
    expect(preview.previewHash).toMatch(/^[0-9a-f]{64}$/)
    expect(preview.nextRevision).toBe(1)
    expect(preview.nonStatementWarning).toBe(NON_STATEMENT_WARNING)
    expect(preview.warnings).toContain(NON_STATEMENT_WARNING)
    expect(preview.rowCount).toBe(2)
    expect(preview).not.toHaveProperty('unresolvedByCurrency')
    expect(savedRows).toHaveLength(0)
  })

  it('keeps businessOnly unresolved totals owner-only in preview and out of the stored payload', async () => {
    transactionRows = [
      txRow({
        id: 'biz', amount: money('70.00'), description: 'Business',
        project: businessStandard, categoryId: sales.id, categoryRef: sales,
      }),
      txRow({ id: 'unresolved', date: new Date('2025-01-03T00:00:00Z'), amount: money('-30.00'), description: 'Unresolved' }),
    ]
    const scope = { ...baseScope, businessOnly: true }
    const preview = await previewAccountantHandoff(userId, scope)
    expect(preview.rowCount).toBe(1)
    expect(preview.unresolvedByCurrency).toEqual([
      { currency: 'USD', lineCount: 1, inflow: '0.00', outflow: '30.00' },
    ])
    const saved = await saveAccountantHandoff(userId, { scope, expectedPreviewHash: preview.previewHash })
    expect(saved.rowCount).toBe(1)
    expect(JSON.stringify(savedRows[0].payload)).not.toContain('unresolvedByCurrency')
    expect(JSON.stringify(savedRows[0].payload)).not.toContain('"30.00"')
  })

  it('stale save throws 409 with zero inserts', async () => {
    await expect(saveAccountantHandoff(userId, {
      scope: baseScope, expectedPreviewHash: '0'.repeat(64),
    })).rejects.toEqual(expect.objectContaining({ status: 409 }))
    await expect(saveAccountantHandoff(userId, {
      scope: baseScope, expectedPreviewHash: '0'.repeat(64),
    })).rejects.toBeInstanceOf(FinanceExportSnapshotError)
    expect(savedRows).toHaveLength(0)
    expect(mocks.snapshotCreate).not.toHaveBeenCalled()
  })

  it('size guards throw 413 with zero inserts', async () => {
    const preview = await previewAccountantHandoff(userId, baseScope)
    await expect(saveAccountantHandoff(userId, {
      scope: baseScope, expectedPreviewHash: preview.previewHash, maxPayloadBytes: 10,
    })).rejects.toMatchObject({ status: 413 })
    await expect(saveAccountantHandoff(userId, {
      scope: baseScope, expectedPreviewHash: preview.previewHash, maxWorkbookBytes: 10,
    })).rejects.toMatchObject({ status: 413 })
    expect(savedRows).toHaveLength(0)
    expect(mocks.snapshotCreate).not.toHaveBeenCalled()
  })

  it('trims labels, stores them outside the hash, and refuses >120 chars with 400', async () => {
    const preview = await previewAccountantHandoff(userId, baseScope)
    const first = await saveAccountantHandoff(userId, {
      scope: baseScope, expectedPreviewHash: preview.previewHash, label: '  Quarterly pack  ',
    })
    expect(first.label).toBe('Quarterly pack')
    expect(first.previewHash).toBe(preview.previewHash)
    expect(savedRows[0].label).toBe('Quarterly pack')

    const second = await saveAccountantHandoff(userId, {
      scope: baseScope, expectedPreviewHash: preview.previewHash, label: '   ',
    })
    expect(second.label).toBeNull()
    expect(second.revision).toBe(2)

    await expect(saveAccountantHandoff(userId, {
      scope: baseScope, expectedPreviewHash: preview.previewHash, label: 'x'.repeat(121),
    })).rejects.toMatchObject({ status: 400 })
    expect(savedRows).toHaveLength(2)
  })

  it('allocates v1/v2 revisions, auto-labels, lists metadata newest-first and formats download filenames', async () => {
    const preview = await previewAccountantHandoff(userId, baseScope)
    const first = await saveAccountantHandoff(userId, { scope: baseScope, expectedPreviewHash: preview.previewHash })
    expect(first).toMatchObject({
      revision: 1, versionLabel: 'v1', autoLabel: '2025-01-01 → 2025-01-31 · v1', label: null, rowCount: 2,
    })
    expect(first).not.toHaveProperty('payload')
    expect(first).not.toHaveProperty('workbook')
    expect(savedRows[0].workbookSizeBytes).toBe(savedRows[0].workbook.byteLength)
    expect(first.workbookHash).toBe(createHash('sha256').update(savedRows[0].workbook).digest('hex'))

    const preview2 = await previewAccountantHandoff(userId, baseScope)
    expect(preview2.nextRevision).toBe(2)
    const second = await saveAccountantHandoff(userId, { scope: baseScope, expectedPreviewHash: preview.previewHash })
    expect(second).toMatchObject({ revision: 2, versionLabel: 'v2', autoLabel: '2025-01-01 → 2025-01-31 · v2' })

    const list = await listAccountantHandoffs(userId)
    expect(list.map(item => item.revision)).toEqual([2, 1])
    expect(list[0]).toMatchObject({ versionLabel: 'v2', autoLabel: '2025-01-01 → 2025-01-31 · v2' })
    expect(list[0]).not.toHaveProperty('payload')
    expect(list[0]).not.toHaveProperty('workbook')
    const listSelect = mocks.snapshotFindMany.mock.calls.at(-1)?.[0].select
    expect(listSelect).not.toHaveProperty('payload')
    expect(listSelect).not.toHaveProperty('workbook')
    expect(await listAccountantHandoffs(otherUserId)).toEqual([])

    const download1 = await getAccountantHandoffDownload(userId, first.id)
    expect(download1.filename).toBe('backoffice-accountant-2025-01-01-to-2025-01-31-v1.xlsx')
    expect(download1.contentType).toBe(XLSX_CONTENT_TYPE)
    expect(download1.bytes).toEqual(savedRows[0].workbook)
    const download2 = await getAccountantHandoffDownload(userId, second.id)
    expect(download2.filename).toBe('backoffice-accountant-2025-01-01-to-2025-01-31-v2.xlsx')
    expect(createHash('sha256').update(download2.bytes).digest('hex')).toBe(second.workbookHash)
  })

  it('download fails closed on hash mismatch (500, never rebuilds) and 404s foreign/missing ids', async () => {
    const preview = await previewAccountantHandoff(userId, baseScope)
    const saved = await saveAccountantHandoff(userId, { scope: baseScope, expectedPreviewHash: preview.previewHash })
    const builderCalls = mocks.listTransactions.mock.calls.length

    savedRows[0].workbook = Buffer.from('tampered-bytes')
    await expect(getAccountantHandoffDownload(userId, saved.id)).rejects.toMatchObject({ status: 500 })
    expect(mocks.listTransactions.mock.calls).toHaveLength(builderCalls)

    await expect(getAccountantHandoffDownload(userId, 'missing-id')).rejects.toMatchObject({ status: 404 })
    await expect(getAccountantHandoffDownload(otherUserId, saved.id)).rejects.toMatchObject({ status: 404 })
  })

  it('download selects only id/scope/revision/workbook/workbookHash and list passes take: 200', async () => {
    const preview = await previewAccountantHandoff(userId, baseScope)
    const saved = await saveAccountantHandoff(userId, { scope: baseScope, expectedPreviewHash: preview.previewHash })

    await getAccountantHandoffDownload(userId, saved.id)
    const downloadArg = mocks.snapshotFindFirst.mock.calls.at(-1)?.[0]
    expect(downloadArg.select).toEqual({
      id: true, scope: true, revision: true, workbook: true, workbookHash: true,
    })
    expect(downloadArg.select).not.toHaveProperty('payload')

    await listAccountantHandoffs(userId)
    const listArg = mocks.snapshotFindMany.mock.calls.at(-1)?.[0]
    expect(listArg.take).toBe(200)
    expect(listArg.select).not.toHaveProperty('payload')
    expect(listArg.select).not.toHaveProperty('workbook')
  })
})
