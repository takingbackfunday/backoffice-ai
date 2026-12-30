/**
 * Disposable-PostgreSQL suite for saved accountant handoffs
 * (`FinanceExportSnapshot`): preview/save/list/download against the tracked
 * migration, plus concurrency, immutability, hash, size-guard, tenancy and
 * privacy-withholding regressions.
 *
 * Included only by vitest.finance-export-snapshots-postgres.config.ts, which
 * requires FINANCE_EXPORT_SNAPSHOTS_TEST_DATABASE_URL to be an explicit-port
 * loopback URL whose database name ends in _test. All rows are synthetic;
 * never point this at a shared database.
 */
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import pg from 'pg'
import * as XLSX from 'xlsx'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/prisma', async () => {
  const { PrismaPg } = await import('@prisma/adapter-pg')
  const { PrismaClient } = await import('@/generated/prisma/client')
  return {
    prisma: new PrismaClient({
      adapter: new PrismaPg({ connectionString: process.env.FINANCE_EXPORT_SNAPSHOTS_TEST_DATABASE_URL! }),
    }),
  }
})

import type { Prisma, ProjectAccountingRole } from '@/generated/prisma/client'
import { prisma as db } from '@/lib/prisma'
import {
  getAccountantHandoffDownload, listAccountantHandoffs, previewAccountantHandoff, saveAccountantHandoff,
  XLSX_CONTENT_TYPE,
} from './service'
import { sha256Hex } from './hash'

const SQL_FILES = ['period-lock-guard.sql', 'ledger-line-view.sql', 'split-sum-guard.sql']
const TEST_URL = () => process.env.FINANCE_EXPORT_SNAPSHOTS_TEST_DATABASE_URL!

beforeAll(async () => {
  const client = new pg.Client({ connectionString: TEST_URL() })
  await client.connect()
  try {
    for (const file of SQL_FILES) {
      await client.query(readFileSync(new URL(`../../../docs/sql/${file}`, import.meta.url), 'utf8'))
    }
  } finally {
    await client.end()
  }
})
afterAll(() => db.$disconnect())

const LAST_IMPORT_AT = new Date('2026-06-20T12:00:00.000Z')

async function seedBase(currency = 'USD') {
  const token = randomUUID().replaceAll('-', '').slice(0, 12)
  const userId = `snap-owner-${token}`
  const institution = await db.institutionSchema.create({
    data: { name: `Synthetic snapshot bank ${token}`, country: 'US', csvMapping: {} },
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
    makeProject('Synthetic Project A', 'snap-a'),
    makeProject('Synthetic Project B', 'snap-b'),
  ])
  const group = await db.categoryGroup.create({
    data: { userId, name: `Synthetic Expenses ${token}`, taxType: 'expense', scheduleRef: 'E' },
  })
  const [catA, catB] = await Promise.all([
    db.category.create({ data: { userId, name: `Synthetic Materials ${token}`, groupId: group.id } }),
    db.category.create({ data: { userId, name: `Synthetic Travel ${token}`, groupId: group.id } }),
  ])
  return { token, userId, institution, account, projA, projB, group, catA, catB, makeProject }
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

type SplitSpec = { amount: string; projectId: string | null; categoryId?: string | null; sortOrder: number }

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
          transactionId: parent.id, userId: args.userId, sortOrder: split.sortOrder,
          amount: split.amount, projectId: split.projectId, categoryId: split.categoryId ?? null,
        },
      })
      splitIds.push(row.id)
    }
  })
  return { parent, splitIds }
}

async function makeReceipt(args: { userId: string; transactionId: string }) {
  return db.receipt.create({
    data: {
      userId: args.userId, transactionId: args.transactionId, status: 'READY',
      originalHash: randomUUID(), originalSizeKb: 1, mimeType: 'image/jpeg',
    },
  })
}

const scopeFor = (accountIds: string[], extra: Record<string, unknown> = {}) => ({
  dateFrom: '2026-06-01', dateTo: '2026-06-30', accountIds, ...extra,
})

const snapshotCount = (userId: string) => db.financeExportSnapshot.count({ where: { userId } })
const storedRow = (id: string) => db.financeExportSnapshot.findUniqueOrThrow({ where: { id } })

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

function workbookCellValues(buffer: Buffer): unknown[] {
  const workbook = XLSX.read(buffer, { type: 'buffer' })
  const values: unknown[] = []
  for (const name of workbook.SheetNames) {
    for (const [address, cell] of Object.entries(workbook.Sheets[name])) {
      if (address.startsWith('!')) continue
      expect(cell).not.toHaveProperty('f')
      values.push(cell.v)
    }
  }
  return values
}

function withoutGeneratedAt(payload: unknown): unknown {
  const clone = JSON.parse(JSON.stringify(payload)) as Record<string, unknown>
  delete clone.generatedAt
  return clone
}

async function expectStatus(promise: Promise<unknown>, status: number) {
  let caught: unknown
  try {
    await promise
  } catch (error) {
    caught = error
  }
  expect(caught).toBeDefined()
  expect((caught as { status?: unknown }).status).toBe(status)
  return caught
}

describe('FinanceExportSnapshot service (disposable postgres)', () => {
  it('a. tracked migration works end-to-end: preview -> save -> list -> download', async () => {
    const f = await seedBase()
    await makeUnsplit({
      accountId: f.account.id, amount: '-42.50', description: `Synthetic snapshot entry ${f.token}`,
      projectId: f.projA.id, categoryId: f.catA.id,
    })
    const scope = scopeFor([f.account.id])

    const preview = await previewAccountantHandoff(f.userId, scope)
    expect(preview.rowCount).toBe(1)
    expect(preview.previewHash).toMatch(/^[0-9a-f]{64}$/)
    expect(preview.scopeFingerprint).toMatch(/^[0-9a-f]{64}$/)
    expect(preview.nextRevision).toBe(1)
    expect(preview.builderVersion).toBeTruthy()
    expect(await snapshotCount(f.userId)).toBe(0)

    const saved = await saveAccountantHandoff(f.userId, { scope, expectedPreviewHash: preview.previewHash })
    expect(saved).toMatchObject({ revision: 1, versionLabel: 'v1', rowCount: 1 })
    expect(saved.previewHash).toBe(preview.previewHash)
    expect(await snapshotCount(f.userId)).toBe(1)

    const list = await listAccountantHandoffs(f.userId)
    expect(list.map(item => item.id)).toEqual([saved.id])
    expect(list[0]).toMatchObject({ revision: 1, versionLabel: 'v1', workbookHash: saved.workbookHash })
    expect(list[0]).not.toHaveProperty('payload')
    expect(list[0]).not.toHaveProperty('workbook')

    const downloaded = await getAccountantHandoffDownload(f.userId, saved.id)
    expect(downloaded.filename).toBe('backoffice-accountant-2026-06-01-to-2026-06-30-v1.xlsx')
    expect(downloaded.contentType).toBe(XLSX_CONTENT_TYPE)
    expect(sha256Hex(downloaded.bytes)).toBe(saved.workbookHash)

    const stored = await storedRow(saved.id)
    expect(Buffer.from(stored.workbook).equals(downloaded.bytes)).toBe(true)
    expect(stored.payload).toMatchObject({
      kind: 'finance-export-snapshot', rowCount: 1, builderVersion: saved.builderVersion,
    })
    expect(stored.workbookSizeBytes).toBe(downloaded.bytes.byteLength)
  }, 30_000)

  it('b. concurrent saves get distinct revisions with the unique backstop holding; stale preview gets 409', async () => {
    const f = await seedBase()
    await makeUnsplit({
      accountId: f.account.id, amount: '-15.00', description: `Synthetic concurrent entry ${f.token}`,
      projectId: f.projA.id, categoryId: f.catA.id,
    })
    const scope = scopeFor([f.account.id])
    const preview = await previewAccountantHandoff(f.userId, scope)

    await expectStatus(
      saveAccountantHandoff(f.userId, { scope, expectedPreviewHash: '0'.repeat(64) }), 409,
    )
    expect(await snapshotCount(f.userId)).toBe(0)

    const [first, second] = await Promise.all([
      saveAccountantHandoff(f.userId, { scope, expectedPreviewHash: preview.previewHash }),
      saveAccountantHandoff(f.userId, { scope, expectedPreviewHash: preview.previewHash }),
    ])
    expect(first.id).not.toBe(second.id)
    expect([first.revision, second.revision].sort((a, b) => a - b)).toEqual([1, 2])
    expect(await snapshotCount(f.userId)).toBe(2)

    // Direct duplicate of an allocated (userId, scopeFingerprint, revision)
    // must be refused by the unique constraint.
    let duplicateError: unknown
    try {
      await db.financeExportSnapshot.create({
        data: {
          userId: f.userId, scopeFingerprint: first.scopeFingerprint, revision: first.revision,
          label: null, builderVersion: first.builderVersion,
          scope: first.scope as unknown as Prisma.InputJsonValue,
          previewHash: first.previewHash, workbookHash: first.workbookHash,
          workbook: Buffer.from('duplicate'), workbookSizeBytes: 9,
          payload: {} as Prisma.InputJsonValue, rowCount: 0,
        },
      })
    } catch (error) {
      duplicateError = error
    }
    expect(duplicateError).toBeDefined()
    expect((duplicateError as { code?: unknown }).code).toBe('P2002')
    expect(await snapshotCount(f.userId)).toBe(2)
  }, 30_000)

  it('c. download is byte-identical after subsequent ledger edits and deletions (no live fallback)', async () => {
    const f = await seedBase()
    const firstTx = await makeUnsplit({
      accountId: f.account.id, amount: '-42.50', description: `Synthetic immutable entry ${f.token}`,
      projectId: f.projA.id, categoryId: f.catA.id,
    })
    const secondTx = await makeUnsplit({
      accountId: f.account.id, amount: '10.00', date: '2026-06-16',
      description: `Synthetic deletable entry ${f.token}`, projectId: f.projA.id, categoryId: f.catA.id,
    })
    const scope = scopeFor([f.account.id])
    const preview = await previewAccountantHandoff(f.userId, scope)
    const saved = await saveAccountantHandoff(f.userId, { scope, expectedPreviewHash: preview.previewHash })
    const before = await getAccountantHandoffDownload(f.userId, saved.id)

    await db.transaction.update({
      where: { id: firstTx.id },
      data: { amount: '-999.99', description: `Synthetic EDITED entry ${f.token}` },
    })
    await db.transaction.delete({ where: { id: secondTx.id } })

    const afterEditDelete = await getAccountantHandoffDownload(f.userId, saved.id)
    expect(afterEditDelete.bytes.equals(before.bytes)).toBe(true)
    expect(sha256Hex(afterEditDelete.bytes)).toBe(saved.workbookHash)

    await db.transaction.delete({ where: { id: firstTx.id } })
    const afterAllDeleted = await getAccountantHandoffDownload(f.userId, saved.id)
    expect(afterAllDeleted.bytes.equals(before.bytes)).toBe(true)
    expect(sha256Hex(afterAllDeleted.bytes)).toBe(saved.workbookHash)
  }, 30_000)

  it('d. hash mismatch fails closed with 500 and never rebuilds', async () => {
    const f = await seedBase()
    const tx = await makeUnsplit({
      accountId: f.account.id, amount: '-42.50', description: `Synthetic tampered entry ${f.token}`,
      projectId: f.projA.id, categoryId: f.catA.id,
    })
    const scope = scopeFor([f.account.id])
    const preview = await previewAccountantHandoff(f.userId, scope)
    const saved = await saveAccountantHandoff(f.userId, { scope, expectedPreviewHash: preview.previewHash })
    expect((await getAccountantHandoffDownload(f.userId, saved.id)).bytes.byteLength).toBeGreaterThan(0)

    await db.$executeRaw`UPDATE "FinanceExportSnapshot" SET "workbookHash" = ${'0'.repeat(64)} WHERE "id" = ${saved.id}`
    await expectStatus(getAccountantHandoffDownload(f.userId, saved.id), 500)

    // With the ledger row gone a rebuild could only 404 or fabricate new
    // bytes; the stored row must still fail closed instead.
    await db.transaction.delete({ where: { id: tx.id } })
    await expectStatus(getAccountantHandoffDownload(f.userId, saved.id), 500)
  }, 30_000)

  it('e. size guards fail with 413 and write no row', async () => {
    const f = await seedBase()
    await makeUnsplit({
      accountId: f.account.id, amount: '-42.50', description: `Synthetic oversize entry ${f.token}`,
      projectId: f.projA.id, categoryId: f.catA.id,
    })
    const scope = scopeFor([f.account.id])
    const preview = await previewAccountantHandoff(f.userId, scope)
    expect(await snapshotCount(f.userId)).toBe(0)

    await expectStatus(saveAccountantHandoff(f.userId, {
      scope, expectedPreviewHash: preview.previewHash, maxPayloadBytes: 10,
    }), 413)
    expect(await snapshotCount(f.userId)).toBe(0)

    await expectStatus(saveAccountantHandoff(f.userId, {
      scope, expectedPreviewHash: preview.previewHash, maxWorkbookBytes: 10,
    }), 413)
    expect(await snapshotCount(f.userId)).toBe(0)

    const saved = await saveAccountantHandoff(f.userId, { scope, expectedPreviewHash: preview.previewHash })
    expect(saved.revision).toBe(1)
    expect(await snapshotCount(f.userId)).toBe(1)
  }, 30_000)

  it('f. foreign userId download returns 404 and foreign list excludes the row', async () => {
    const f = await seedBase()
    await makeUnsplit({
      accountId: f.account.id, amount: '-42.50', description: `Synthetic tenancy entry ${f.token}`,
      projectId: f.projA.id, categoryId: f.catA.id,
    })
    const scope = scopeFor([f.account.id])
    const preview = await previewAccountantHandoff(f.userId, scope)
    const saved = await saveAccountantHandoff(f.userId, { scope, expectedPreviewHash: preview.previewHash })
    const foreignUserId = `snap-foreign-${f.token}`

    await expectStatus(getAccountantHandoffDownload(foreignUserId, saved.id), 404)
    await expectStatus(getAccountantHandoffDownload(f.userId, 'missing-id'), 404)

    const foreignList = await listAccountantHandoffs(foreignUserId)
    expect(foreignList.map(item => item.id)).not.toContain(saved.id)
    expect(foreignList).toEqual([])

    const ownerList = await listAccountantHandoffs(f.userId)
    expect(ownerList.map(item => item.id)).toEqual([saved.id])
  }, 30_000)

  it('g. privacy/withholding: excluded split sibling leaves sanitized payload and workbook unchanged', async () => {
    const f = await seedBase('GBP')
    const personal = await f.makeProject('Synthetic Personal Sibling', 'snap-personal', {
      accountingRole: 'PERSONAL',
    })
    const secret1 = `Synthetic SECRET-snapshot-one-${f.token}`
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
    const scope = scopeFor([f.account.id], { projectId: f.projA.id })

    const assertClean = (
      stored: Awaited<ReturnType<typeof storedRow>>,
      listItem: Awaited<ReturnType<typeof listAccountantHandoffs>>[number],
      bytes: Buffer,
      leaks: { text: string[]; numeric: number[] },
    ) => {
      const payloadText = JSON.stringify(stored.payload)
      const listText = JSON.stringify(listItem)
      const sheets = sheetArrays(bytes)
      const workbookText = JSON.stringify(sheets)
      const cellValues = workbookCellValues(bytes)
      for (const leaked of [
        ...leaks.text, 'unresolvedByCurrency', 'downloadPath', 'appUrl',
      ]) {
        expect(payloadText).not.toContain(leaked)
        expect(listText).not.toContain(leaked)
        expect(workbookText).not.toContain(leaked)
      }
      for (const leaked of leaks.numeric) {
        expect(cellValues).not.toContain(leaked)
      }
      expect(stored.payload).not.toHaveProperty('unresolvedByCurrency')
      expect(stored.payload).not.toHaveProperty('downloadPath')
      expect(stored.payload).not.toHaveProperty('appUrl')
      expect(listItem).not.toHaveProperty('unresolvedByCurrency')
      expect(listItem).not.toHaveProperty('downloadPath')
      expect(listItem).not.toHaveProperty('appUrl')
      expect(listItem).not.toHaveProperty('payload')
      expect(listItem).not.toHaveProperty('workbook')

      const payload = stored.payload as unknown as {
        rows: Record<string, unknown>[]
        evidenceIndex: Record<string, unknown>[]
      }
      expect(payload.rows).toHaveLength(1)
      expect(payload.rows[0]).toMatchObject({
        id: parent.id, amount: '-70.00', projectId: f.projA.id, projectName: f.projA.name,
        description: null, receiptCount: null, invoicePayment: null,
        pendingInvoicePaymentSuggestion: null, bill: null,
      })
      expect(payload.evidenceIndex).toEqual([{
        lineId: `${parent.id}:${splitIds[0]}`, transactionId: parent.id,
        splitId: splitIds[0], receiptCount: null,
      }])

      const txRows = transactionObjects(bytes)
      expect(txRows).toHaveLength(1)
      expect(txRows[0]).toMatchObject({
        'Signed amount': -70, 'Project ID': f.projA.id, Description: '', 'Receipt count': '',
        'Invoice payment': '', 'Pending invoice match': '', Bill: '',
      })
    }

    const previewSaveDownload = async () => {
      const preview = await previewAccountantHandoff(f.userId, scope)
      const saved = await saveAccountantHandoff(f.userId, { scope, expectedPreviewHash: preview.previewHash })
      const stored = await storedRow(saved.id)
      const list = await listAccountantHandoffs(f.userId)
      const listItem = list.find(item => item.id === saved.id)
      expect(listItem).toBeDefined()
      const downloaded = await getAccountantHandoffDownload(f.userId, saved.id)
      return { preview, saved, stored, listItem: listItem!, bytes: downloaded.bytes }
    }

    // Order 1: business line first, personal sibling second.
    const stage1 = await previewSaveDownload()
    expect(stage1.preview.rowCount).toBe(1)
    assertClean(stage1.stored, stage1.listItem, stage1.bytes, {
      text: [secret1, '-30.00', '30.00', '-100.00', '100.00', personal.name, personal.id, splitIds[1], f.catB.name, f.catB.id],
      numeric: [-30, -100],
    })

    const secret2 = `Synthetic SECRET-snapshot-two-${f.token}`
    await db.$transaction(async tx => {
      await tx.transactionSplit.update({ where: { id: splitIds[1] }, data: { amount: '-33.00' } })
      await tx.transaction.update({
        where: { id: parent.id }, data: { amount: '-103.00', description: secret2 },
      })
    })
    const stage2 = await previewSaveDownload()
    expect(stage2.preview.previewHash).toBe(stage1.preview.previewHash)
    expect(withoutGeneratedAt(stage2.stored.payload)).toEqual(withoutGeneratedAt(stage1.stored.payload))
    expect(normalizeSheets(sheetArrays(stage2.bytes))).toEqual(normalizeSheets(sheetArrays(stage1.bytes)))
    assertClean(stage2.stored, stage2.listItem, stage2.bytes, {
      text: [secret1, secret2, '-33.00', '33.00', '-103.00', '103.00', '-30.00', '30.00', '-100.00', '100.00', personal.name, personal.id, splitIds[1]],
      numeric: [-33, -103, -30, -100],
    })

    // Order 2: personal sibling first. The boundary must hold identically.
    await db.$transaction(async tx => {
      await tx.transactionSplit.update({ where: { id: splitIds[0] }, data: { sortOrder: 1 } })
      await tx.transactionSplit.update({ where: { id: splitIds[1] }, data: { sortOrder: 0 } })
    })
    const stage3 = await previewSaveDownload()
    expect(stage3.preview.previewHash).toBe(stage1.preview.previewHash)
    expect(withoutGeneratedAt(stage3.stored.payload)).toEqual(withoutGeneratedAt(stage1.stored.payload))
    expect(normalizeSheets(sheetArrays(stage3.bytes))).toEqual(normalizeSheets(sheetArrays(stage1.bytes)))
    assertClean(stage3.stored, stage3.listItem, stage3.bytes, {
      text: [secret1, secret2, '-33.00', '33.00', '-103.00', '103.00', personal.name, personal.id, splitIds[1], f.catB.name, f.catB.id],
      numeric: [-33, -103],
    })

    const secret3 = `Synthetic SECRET-snapshot-three-${f.token}`
    await db.$transaction(async tx => {
      await tx.transactionSplit.update({ where: { id: splitIds[1] }, data: { amount: '-38.00' } })
      await tx.transaction.update({
        where: { id: parent.id }, data: { amount: '-108.00', description: secret3 },
      })
    })
    const stage4 = await previewSaveDownload()
    expect(stage4.preview.previewHash).toBe(stage1.preview.previewHash)
    expect(withoutGeneratedAt(stage4.stored.payload)).toEqual(withoutGeneratedAt(stage1.stored.payload))
    expect(normalizeSheets(sheetArrays(stage4.bytes))).toEqual(normalizeSheets(sheetArrays(stage1.bytes)))
    assertClean(stage4.stored, stage4.listItem, stage4.bytes, {
      text: [secret1, secret2, secret3, '-38.00', '38.00', '-108.00', '108.00', '-33.00', '-103.00', personal.name, personal.id, splitIds[1]],
      numeric: [-38, -108, -33, -103],
    })

    expect(stage4.saved.revision).toBe(4)
    const fullListText = JSON.stringify(await listAccountantHandoffs(f.userId))
    for (const leaked of [secret1, secret2, secret3, personal.name, personal.id, splitIds[1]]) {
      expect(fullListText).not.toContain(leaked)
    }
  }, 30_000)
})
