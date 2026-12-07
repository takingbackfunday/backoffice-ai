/**
 * Split writes and ledger-line parity — disposable Postgres suite (Checkpoint B).
 *
 * Only included by `vitest.splits-postgres.config.ts`, which validates an
 * explicit loopback URL with a `_test` database. Never point this at a shared
 * branch: the suite creates and deletes real rows. Run after `prisma db push`;
 * the suite then applies the idempotent `docs/sql` scripts itself:
 * `period-lock-guard.sql`, `ledger-line-view.sql` and `split-sum-guard.sql`.
 *
 * Covers the Checkpoint B gates:
 *   * split CAS conflict -> 409 and natural-key replay convergence;
 *   * locked-period split writes blocked at the service guard and the DB trigger;
 *   * foreign transaction/category/workspace/debt -> 404 with no write;
 *   * the Σ trigger rejects a direct partial write at COMMIT (R6.1);
 *   * loadLedgerLines() ≡ the "LedgerLine" view, byte-identical;
 *   * category/project totals agree across statements, accountant export, tax
 *     close, pivot SQL and the summarize filters (gate 3);
 *   * stored statements (legacy 2026.1 and current 2026.2) and stored tax-close
 *     snapshots render byte-identically after ledger edits (gate 4).
 */

import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import pg from 'pg'
import * as XLSX from 'xlsx'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'

// The global-prisma-backed surfaces (export, tax-close report, statements
// service default) run against the disposable database in this suite.
vi.mock('@/lib/prisma', async () => {
  const { PrismaPg } = await import('@prisma/adapter-pg')
  const { PrismaClient } = await import('@/generated/prisma/client')
  return { prisma: new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.SPLITS_TEST_DATABASE_URL! }) }) }
})

import { prisma as db } from '@/lib/prisma'
import { loadLedgerLines } from './ledger-lines'
import { getTransactionSplits, setTransactionSplits, unsplitTransaction } from './splits-service'
import { centsFromDecimal, type Cents } from '@/lib/tax-close/types'
import { allocationBatchService } from '@/lib/tax-close/allocation-batches'
import { buildTaxCloseReport, buildTaxCloseWorkbook, freezeTaxClose, getTaxCloseSnapshot } from '@/lib/tax-close/report'
import { createTaxClose } from '@/lib/tax-close/service'
import { createFinancialStatementsService } from '@/lib/financial-statements/service'
import { buildStatementsWorkbook } from '@/lib/financial-statements/render-xlsx'
import { buildFinanceExport } from '@/lib/mcp/finance-report'
import { ledgerLineScopeWhere, transactionFilter } from '@/lib/mcp/finance-data'

const SQL_FILES = ['period-lock-guard.sql', 'ledger-line-view.sql', 'split-sum-guard.sql']
const day = (value: string) => new Date(`${value}T00:00:00.000Z`)
const statements = createFinancialStatementsService(db)
const allocationBatches = allocationBatchService(db)

beforeAll(async () => {
  const client = new pg.Client({ connectionString: process.env.SPLITS_TEST_DATABASE_URL! })
  await client.connect()
  try {
    for (const file of SQL_FILES) {
      await client.query(readFileSync(new URL(`../../../docs/sql/${file}`, import.meta.url), 'utf8'))
    }
  } finally {
    await client.end()
  }
})

async function seed() {
  const token = randomUUID()
  const userId = `splits-owner-${token}`
  const foreign = `splits-other-${token}`
  const institution = await db.institutionSchema.create({ data: { name: `Splits bank ${token}`, country: 'US', csvMapping: {} } })
  const account = await db.account.create({ data: { userId, institutionSchemaId: institution.id, name: 'Checking', type: 'CHECKING', currency: 'USD' } })
  const foreignAccount = await db.account.create({ data: { userId: foreign, institutionSchemaId: institution.id, name: 'Foreign', type: 'CHECKING', currency: 'USD' } })
  const [propertyA, propertyB] = await Promise.all([
    db.workspace.create({ data: { userId, name: 'Maple', slug: `maple-${token}`, type: 'PROPERTY' } }),
    db.workspace.create({ data: { userId, name: 'Oakview', slug: `oakview-${token}`, type: 'PROPERTY' } }),
  ])
  const foreignWorkspace = await db.workspace.create({ data: { userId: foreign, name: 'Foreign property', slug: `foreign-${token}`, type: 'PROPERTY' } })
  const incomeGroup = await db.categoryGroup.create({ data: { userId, name: 'Rental income', taxType: 'income', scheduleRef: 'E' } })
  const expenseGroup = await db.categoryGroup.create({ data: { userId, name: 'Repairs', taxType: 'expense', scheduleRef: 'E' } })
  const rent = await db.category.create({ data: { userId, groupId: incomeGroup.id, name: 'Rents received' } })
  const repair = await db.category.create({ data: { userId, groupId: expenseGroup.id, name: 'Repairs' } })
  const foreignGroup = await db.categoryGroup.create({ data: { userId: foreign, name: 'Foreign', taxType: 'expense' } })
  const foreignCategory = await db.category.create({ data: { userId: foreign, groupId: foreignGroup.id, name: 'Foreign category' } })
  const foreignDebt = await db.debt.create({ data: { userId: foreign, creditor: 'Foreign debt', kind: 'TERM_LOAN' } })
  const transaction = (suffix: string, input: { date: string; amount: string; description?: string; categoryId?: string | null; workspaceId?: string | null }) =>
    db.transaction.create({ data: {
      accountId: account.id, date: day(input.date), amount: input.amount, description: input.description ?? `Row ${suffix}`,
      categoryId: input.categoryId ?? null, workspaceId: input.workspaceId ?? null,
      duplicateHash: `dup-${token}-${suffix}`, rawData: {},
    } })
  const tx1 = await transaction('rent', { date: '2026-01-05', amount: '1000.00', categoryId: rent.id, workspaceId: propertyA.id })
  const tx2 = await transaction('split', { date: '2026-01-10', amount: '1600.00', categoryId: rent.id, workspaceId: propertyA.id })
  const tx3 = await transaction('repair', { date: '2026-01-15', amount: '-50.00', categoryId: repair.id, workspaceId: propertyA.id })
  await db.accountBalanceAnchor.createMany({ data: [
    { userId, accountId: account.id, date: day('2025-12-31'), balance: '0.00', source: 'STATEMENT', evidence: 'Dec 2025 statement', createdByUserId: userId },
    { userId, accountId: account.id, date: day('2026-01-31'), balance: '2550.00', source: 'STATEMENT', evidence: 'Jan 2026 statement', createdByUserId: userId },
  ] })
  return {
    token, userId, foreign, account, foreignAccount, propertyA, propertyB, foreignWorkspace,
    rent, repair, foreignCategory, foreignDebt, tx1, tx2, tx3,
  }
}

let f: Awaited<ReturnType<typeof seed>>
beforeEach(async () => {
  vi.stubEnv('CLOSE_VELOCITY_ENABLED', '1')
  f = await seed()
})
afterEach(() => vi.unstubAllEnvs())
afterAll(() => db.$disconnect())

/** The canonical fixture: tx2 splits into +$1,800 rent / −$200 repair. */
async function splitFixtureTransactions() {
  return setTransactionSplits(f.userId, f.tx2.id, {
    expectedSplitRevision: 0,
    idempotencyKey: 'parity-split',
    lines: [
      { amountCents: 180_000, categoryId: f.rent.id, workspaceId: f.propertyA.id },
      { amountCents: -20_000, categoryId: f.repair.id, workspaceId: f.propertyB.id },
    ],
  })
}

async function storedSplits(transactionId: string) {
  return db.transactionSplit.findMany({ where: { transactionId }, orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }] })
}

// ── CAS, replay and unsplit semantics ────────────────────────────────────────

it('refuses a stale split revision with 409, converges an identical replay, and writes nothing extra', async () => {
  const state = await splitFixtureTransactions()
  expect(state.splitRevision).toBe(1)
  const stored = await storedSplits(f.tx2.id)
  expect(stored.map(line => line.amount.toFixed(2))).toEqual(['1800.00', '-200.00'])

  await expect(setTransactionSplits(f.userId, f.tx2.id, {
    expectedSplitRevision: 0, idempotencyKey: 'stale-write',
    lines: [{ amountCents: 100_000 }, { amountCents: 60_000 }],
  })).rejects.toMatchObject({ status: 409, code: 'SPLIT_REVISION_CONFLICT' })
  expect((await storedSplits(f.tx2.id)).map(line => line.amount.toFixed(2))).toEqual(['1800.00', '-200.00'])

  const replay = await setTransactionSplits(f.userId, f.tx2.id, {
    expectedSplitRevision: 0, idempotencyKey: 'parity-split',
    lines: [
      { amountCents: 180_000, categoryId: f.rent.id, workspaceId: f.propertyA.id },
      { amountCents: -20_000, categoryId: f.repair.id, workspaceId: f.propertyB.id },
    ],
  })
  expect(replay.splitRevision).toBe(1)
  expect((await storedSplits(f.tx2.id)).map(line => line.id)).toEqual(stored.map(line => line.id))

  await expect(unsplitTransaction(f.userId, f.tx2.id, { expectedSplitRevision: 0 }))
    .rejects.toMatchObject({ status: 409, code: 'SPLIT_REVISION_CONFLICT' })
})

it('unsplits by promoting the surviving line to the parent and restoring its category and project', async () => {
  const survivor = await setTransactionSplits(f.userId, f.tx2.id, {
    expectedSplitRevision: 0, idempotencyKey: 'promotion-split',
    lines: [
      { amountCents: 160_000, categoryId: f.rent.id, workspaceId: f.propertyA.id },
      { amountCents: 10_000 },
      { amountCents: -10_000 },
    ],
  })
  const kept = survivor.splits[0]
  await expect(unsplitTransaction(f.userId, f.tx2.id, {
    expectedSplitRevision: survivor.splitRevision, keepLineId: 'not-a-line',
  })).rejects.toMatchObject({ status: 404 })

  const unsplit = await unsplitTransaction(f.userId, f.tx2.id, {
    expectedSplitRevision: survivor.splitRevision, keepLineId: kept.id,
  })
  expect(unsplit.splits).toEqual([])
  expect(unsplit.splitRevision).toBe(survivor.splitRevision + 1)
  const parent = await db.transaction.findUniqueOrThrow({ where: { id: f.tx2.id } })
  expect(parent).toMatchObject({ categoryId: f.rent.id, workspaceId: f.propertyA.id, category: null })
  expect(await storedSplits(f.tx2.id)).toEqual([])
})

it('refuses foreign transactions, categories, workspaces and debts with 404 and no write', async () => {
  await expect(getTransactionSplits(f.foreign, f.tx1.id)).rejects.toMatchObject({ status: 404 })
  await expect(getTransactionSplits(f.userId, `missing-${f.token}`)).rejects.toMatchObject({ status: 404 })
  await expect(setTransactionSplits(f.userId, f.tx1.id, {
    expectedSplitRevision: 0, idempotencyKey: 'foreign-category',
    lines: [
      { amountCents: 60_000, categoryId: f.foreignCategory.id },
      { amountCents: 40_000 },
    ],
  })).rejects.toMatchObject({ status: 404 })
  await expect(setTransactionSplits(f.userId, f.tx1.id, {
    expectedSplitRevision: 0, idempotencyKey: 'foreign-workspace-and-debt',
    lines: [
      { amountCents: 60_000, workspaceId: f.foreignWorkspace.id },
      { amountCents: 40_000, debtId: f.foreignDebt.id },
    ],
  })).rejects.toMatchObject({ status: 404 })
  expect(await storedSplits(f.tx1.id)).toEqual([])
  expect((await db.transaction.findUniqueOrThrow({ where: { id: f.tx1.id } })).splitRevision).toBe(0)
})

// ── Locked periods ───────────────────────────────────────────────────────────

it('blocks split writes in a locked period at the service guard and the database trigger', async () => {
  await db.periodLock.create({ data: {
    userId: f.userId, lockedThroughDate: day('2026-01-31'), reason: 'Fixture lock', source: 'TEST',
  } })
  const unlocked = await db.transaction.create({ data: {
    accountId: f.account.id, date: day('2026-02-15'), amount: '100.00', description: 'February rent',
    categoryId: f.rent.id, workspaceId: f.propertyA.id, duplicateHash: `dup-${f.token}-feb`, rawData: {},
  } })

  await expect(setTransactionSplits(f.userId, f.tx1.id, {
    expectedSplitRevision: 0, idempotencyKey: 'locked-write',
    lines: [{ amountCents: 60_000 }, { amountCents: 40_000 }],
  })).rejects.toMatchObject({ status: 409, code: 'PERIOD_LOCKED' })

  // A direct write that bypasses the service must still fail inside the trigger.
  await expect(db.transactionSplit.create({ data: {
    transactionId: f.tx1.id, userId: f.userId, sortOrder: 0, amount: '1000.00',
  } })).rejects.toThrow(/PERIOD_LOCKED:2026-01-05/)
  expect(await storedSplits(f.tx1.id)).toEqual([])

  // The lock is date-scoped: a February row still splits.
  const february = await setTransactionSplits(f.userId, unlocked.id, {
    expectedSplitRevision: 0, idempotencyKey: 'february-split',
    lines: [{ amountCents: 6_000 }, { amountCents: 4_000 }],
  })
  expect(february.splitRevision).toBe(1)
})

// ── Database-side Σ enforcement (R6.1) ───────────────────────────────────────

it('rejects a direct partial split write at COMMIT with SPLIT_SUM_MISMATCH', async () => {
  await expect(db.$transaction(async tx => {
    await tx.transactionSplit.create({ data: { transactionId: f.tx2.id, userId: f.userId, sortOrder: 0, amount: '1000.00' } })
    await tx.transactionSplit.create({ data: { transactionId: f.tx2.id, userId: f.userId, sortOrder: 1, amount: '500.00' } })
  })).rejects.toThrow(/SPLIT_SUM_MISMATCH/)
  expect(await storedSplits(f.tx2.id)).toEqual([])

  // A direct write that does sum to the parent still commits.
  await db.$transaction(async tx => {
    await tx.transactionSplit.create({ data: { transactionId: f.tx2.id, userId: f.userId, sortOrder: 0, amount: '1600.00' } })
  })

  // Changing the parent amount under a split is refused too, even by a direct write.
  await expect(db.transaction.update({ where: { id: f.tx2.id }, data: { amount: '1700.00' } }))
    .rejects.toThrow(/SPLIT_SUM_MISMATCH/)
})

it('keeps loadLedgerLines() byte-identical to the "LedgerLine" view', async () => {
  await splitFixtureTransactions()
  const rows = await db.transaction.findMany({
    where: { accountId: f.account.id },
    select: {
      id: true, accountId: true, date: true, amount: true, categoryId: true, workspaceId: true, payeeId: true, description: true,
      splits: { select: { id: true, amount: true, categoryId: true, workspaceId: true }, orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }] },
    },
    orderBy: { id: 'asc' },
  })
  const tsLines = loadLedgerLines(rows.map(row => ({
    transactionId: row.id, accountId: row.accountId, date: row.date.toISOString().slice(0, 10),
    amountCents: centsFromDecimal(row.amount), categoryId: row.categoryId, workspaceId: row.workspaceId,
    payeeId: row.payeeId, description: row.description,
    splits: row.splits.map(split => ({
      id: split.id, amountCents: centsFromDecimal(split.amount), categoryId: split.categoryId, workspaceId: split.workspaceId,
    })),
  })))

  const sqlRows = await db.$queryRaw<{
    lineId: string; transactionId: string; splitId: string | null; accountId: string; date: string
    amountCents: string; categoryId: string | null; workspaceId: string | null; payeeId: string | null; description: string
  }[]>`
    SELECT "lineId", "transactionId", "splitId", "accountId", "date"::text AS date,
      "amountCents"::text AS "amountCents", "categoryId", "workspaceId", "payeeId", "description"
    FROM "LedgerLine"
    WHERE "userId" = ${f.userId}
  `
  const sqlLines = sqlRows.map(row => ({
    lineId: row.lineId, transactionId: row.transactionId, splitId: row.splitId, accountId: row.accountId,
    date: row.date, amountCents: Number(row.amountCents), categoryId: row.categoryId, workspaceId: row.workspaceId,
    payeeId: row.payeeId, description: row.description,
  }))

  const byLineId = (lines: typeof tsLines) => [...lines].sort((a, b) => a.lineId.localeCompare(b.lineId))
  expect(byLineId(tsLines)).toHaveLength(4)
  expect(JSON.stringify(byLineId(tsLines))).toBe(JSON.stringify(byLineId(sqlLines)))
})

it('keeps the "LedgerLine" view readable when a numeric NaN amount exists (NULL cents, row visible)', async () => {
  const client = new pg.Client({ connectionString: process.env.SPLITS_TEST_DATABASE_URL! })
  await client.connect()
  const id = randomUUID()
  try {
    await client.query(
      `INSERT INTO "Transaction" (id, "accountId", date, amount, description, "duplicateHash", "rawData", tags, "updatedAt")
       VALUES ($1, $2, $3, 'NaN'::numeric, 'NaN guard fixture', $4, '{}'::jsonb, '{}'::text[], now())`,
      [id, f.account.id, day('2022-06-29'), `dup-${f.token}-nan-guard`],
    )
    const row = await client.query(
      `SELECT "amountCents", "lineId" FROM "LedgerLine" WHERE "transactionId" = $1`, [id],
    )
    expect(row.rowCount).toBe(1)
    expect(row.rows[0].amountCents).toBeNull()

    const totals = await client.query(
      `SELECT count(*)::int AS lines, count("amountCents")::int AS lines_with_cents
       FROM "LedgerLine" WHERE "userId" = $1`, [f.userId],
    )
    expect(totals.rows[0]).toEqual({ lines: 4, lines_with_cents: 3 })
  } finally {
    await client.query('DELETE FROM "Transaction" WHERE id = $1', [id])
    await client.end()
  }
})

// ── Cross-surface parity (gate 3) ────────────────────────────────────────────

it('agrees on category and project totals across every ledger-line surface', async () => {
  await splitFixtureTransactions()
  const expectedByCategory = new Map<string, Cents>([[f.rent.id, 280_000], [f.repair.id, -25_000]])
  const expectedByProject = new Map<string, Cents>([[f.propertyA.id, 275_000], [f.propertyB.id, -20_000]])
  const totalOf = (pairs: [string | null, Cents][]) => {
    const totals = new Map<string, Cents>()
    for (const [key, cents] of pairs) {
      if (!key) continue
      totals.set(key, (totals.get(key) ?? 0) + cents)
    }
    return totals
  }

  // Statements loader: the preview classifies one entry per ledger line.
  const set = await statements.createSet(f.userId, {
    entityName: 'Parity fixture', fiscalYear: 2026, asOfDate: '2026-01-31',
    accountIds: [f.account.id], personalWorkspaceIds: [], comparatives: [], includeDepreciation: false,
  })
  const preview = (await statements.previewStatements(f.userId, set.id)).preview
  expect(totalOf(preview.classified.map(line => [line.categoryId, line.amountCents] as [string | null, Cents])))
    .toEqual(expectedByCategory)
  expect(totalOf(preview.classified.map(line => [line.workspaceId, line.amountCents] as [string | null, Cents])))
    .toEqual(expectedByProject)

  // Accountant export: one row per ledger line with the split's own fields.
  const dataset = await buildFinanceExport(f.userId, {
    dateFrom: '2026-01-01', dateTo: '2026-01-31', accountIds: [f.account.id],
  })
  expect(dataset.rows).toHaveLength(4)
  const exportCategory = (categoryId: string) => dataset.categoryTotals.find(total => total.id === categoryId)
  expect(exportCategory(f.rent.id)).toMatchObject({ net: '2800.00' })
  expect(exportCategory(f.repair.id)).toMatchObject({ net: '-250.00' })
  expect(totalOf(dataset.rows.map(row => [row.projectId, centsFromDecimal(row.amount)] as [string | null, Cents])))
    .toEqual(expectedByProject)

  // Tax close: the split-aware bulk allocation derives one line per split line.
  const close = await createTaxClose(f.userId, { taxYear: 2026, accountIds: [f.account.id], filingOwner: 'Fixture owner' })
  const requestId = randomUUID()
  const proposed = await allocationBatches.propose(f.userId, {
    closeId: close.id, requestId, selection: [f.tx1.id, f.tx2.id, f.tx3.id],
  })
  const batch = await db.allocationBatch.findUniqueOrThrow({ where: { id: proposed.id } })
  await allocationBatches.resolve(f.userId, close.id, batch.id, batch.reviewVersion, 'apply')
  const closeTransactions = await db.allocationSet.findMany({
    where: { closeId: close.id, transactionId: f.tx2.id, isActive: true }, include: { lines: true },
  })
  expect(closeTransactions[0].lines.every(line => line.splitId !== null)).toBe(true)
  const report = await buildTaxCloseReport(f.userId, close.id)
  const property = (workspaceId: string) => report.propertyTotals.find(total => total.workspaceId === workspaceId)
  expect(property(f.propertyA.id)).toMatchObject({ rentIncomeCents: 280_000, expenseCents: -5_000 })
  expect(property(f.propertyB.id)).toMatchObject({ rentIncomeCents: 0, expenseCents: -20_000 })

  // Pivot SQL: the raw view grouped by category and project.
  const pivotRows = await db.$queryRaw<{ categoryId: string | null; workspaceId: string | null; total: string }[]>`
    SELECT "categoryId", "workspaceId", sum("amountCents")::text AS total
    FROM "LedgerLine" WHERE "userId" = ${f.userId}
    GROUP BY "categoryId", "workspaceId"
  `
  expect(totalOf(pivotRows.map(row => [row.categoryId, Number(row.total)] as [string | null, Cents]))).toEqual(expectedByCategory)
  expect(totalOf(pivotRows.map(row => [row.workspaceId, Number(row.total)] as [string | null, Cents]))).toEqual(expectedByProject)

  // Summarize filters: the same line-level where/expand path summarize_transactions uses.
  const summarize = async (filter: { categoryId?: string; projectId?: string }) => {
    const { categoryId, projectId, ...rest } = filter
    const rows = await db.transaction.findMany({
      where: { AND: [transactionFilter(f.userId, rest), ...ledgerLineScopeWhere({ categoryId, projectId })] },
      select: { amount: true, categoryId: true, workspaceId: true,
        splits: { select: { amount: true, categoryId: true, workspaceId: true } } },
    })
    let net: Cents = 0
    for (const row of rows) {
      const lines = row.splits.length
        ? row.splits.map(split => ({ amount: split.amount, categoryId: split.categoryId, workspaceId: split.workspaceId }))
        : [{ amount: row.amount, categoryId: row.categoryId, workspaceId: row.workspaceId }]
      for (const line of lines) {
        if (categoryId !== undefined && line.categoryId !== categoryId) continue
        if (projectId !== undefined && line.workspaceId !== projectId) continue
        net += centsFromDecimal(line.amount)
      }
    }
    return net
  }
  expect(await summarize({ categoryId: f.rent.id })).toBe(280_000)
  expect(await summarize({ categoryId: f.repair.id })).toBe(-25_000)
  expect(await summarize({ projectId: f.propertyB.id })).toBe(-20_000)
  expect(await summarize({})).toBe(255_000)
})

// ── Snapshot compatibility (gate 4) ──────────────────────────────────────────

it('renders stored statements snapshots byte-identically after ledger edits, legacy 2026.1 included', async () => {
  await splitFixtureTransactions()
  const set = await statements.createSet(f.userId, {
    entityName: 'Parity fixture', fiscalYear: 2026, asOfDate: '2026-01-31',
    accountIds: [f.account.id], personalWorkspaceIds: [], comparatives: [], includeDepreciation: false,
  })
  const frozen = await statements.freezeStatements(f.userId, set.id, { createdByUserId: f.userId })
  const stored = await db.financialStatementSnapshot.findUniqueOrThrow({ where: { id: frozen.id } })
  const current = buildStatementsWorkbook(stored)
  await db.transaction.update({ where: { id: f.tx1.id }, data: { amount: '1100.00', description: 'Later edit' } })
  expect(buildStatementsWorkbook(await db.financialStatementSnapshot.findUniqueOrThrow({ where: { id: frozen.id } })).equals(current)).toBe(true)

  // A stored legacy 2026.1 payload (no comparatives, no variance notes) renders
  // from its persisted JSON only and never gains the comparative tab.
  const payload = stored.payload as Record<string, unknown>
  const legacy = { ...payload, version: '2026.1', comparatives: undefined, varianceNotes: undefined }
  await db.financialStatementSnapshot.create({ data: {
    setId: set.id, userId: f.userId, revision: 2, contentHash: 'legacy-2026.1', isDraft: true,
    createdByUserId: f.userId, payload: JSON.parse(JSON.stringify(legacy)),
  } })
  const legacyRow = await db.financialStatementSnapshot.findUniqueOrThrow({ where: { setId_revision: { setId: set.id, revision: 2 } } })
  const legacyBytes = buildStatementsWorkbook(legacyRow)
  expect(legacyBytes.equals(buildStatementsWorkbook(await db.financialStatementSnapshot.findUniqueOrThrow({ where: { id: legacyRow.id } })))).toBe(true)
  const legacySheets = XLSX.read(legacyBytes, { type: 'buffer' }).SheetNames
  expect(legacySheets).toContain('Income Statement')
  expect(legacySheets).not.toContain('Comparative P&L')
})

it('renders stored tax-close snapshots byte-identically after ledger edits', async () => {
  await splitFixtureTransactions()
  const close = await createTaxClose(f.userId, { taxYear: 2026, accountIds: [f.account.id], filingOwner: 'Fixture owner' })
  const proposed = await allocationBatches.propose(f.userId, {
    closeId: close.id, requestId: randomUUID(), selection: [f.tx1.id, f.tx2.id, f.tx3.id],
  })
  const batch = await db.allocationBatch.findUniqueOrThrow({ where: { id: proposed.id } })
  await allocationBatches.resolve(f.userId, close.id, batch.id, batch.reviewVersion, 'apply')
  const frozen = await freezeTaxClose(f.userId, close.id, { createdByUserId: f.userId })
  const stored = await getTaxCloseSnapshot(f.userId, frozen.id)
  const bytes = buildTaxCloseWorkbook(stored)
  await db.transaction.update({ where: { id: f.tx3.id }, data: { amount: '-60.00', description: 'Later repair correction' } })
  expect(buildTaxCloseWorkbook(await getTaxCloseSnapshot(f.userId, frozen.id)).equals(bytes)).toBe(true)
})
