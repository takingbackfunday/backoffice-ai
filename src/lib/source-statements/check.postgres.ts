/**
 * F3 loader checks against disposable PostgreSQL (SDD §§6–7, §9): synthetic
 * rows only, seeded as admin, read through the app login via
 * `readStatementChecks`, and purged through the operator path. Included by
 * vitest.source-statements-postgres.config.ts (`*.postgres.ts`).
 */
import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Account } from '@/generated/prisma/client'
import { buildDuplicateHash } from '@/lib/dedup'
import { adminDb, adminPg, appDb, operatorDb } from './fixture-postgres'
import { purgeSourceStatementsForOwner } from './purge'
import { SCOPE_LIMIT_BATCH_ID } from './check'
import { readScopedStatementChecks, readStatementChecks, SCOPED_CHECK_MAX_BATCHES } from './read-checks'

let userId!: string
let foreignUserId!: string
let account!: Account
let foreignAccount!: Account
let bankId!: string

beforeEach(async () => {
  vi.stubEnv('SOURCE_STATEMENT_CHECK_ENABLED', '1')
  const token = randomUUID()
  userId = `owner-${token}`
  foreignUserId = `foreign-${token}`
  const bank = await adminDb.institutionSchema.create({
    data: { name: `Bank ${token}`, country: 'US', csvMapping: {} },
  })
  bankId = bank.id
  account = await adminDb.account.create({
    data: { userId, name: 'Checking', type: 'CHECKING', institutionSchemaId: bank.id, currency: 'USD' },
  })
  foreignAccount = await adminDb.account.create({
    data: { userId: foreignUserId, name: 'Foreign Checking', type: 'CHECKING', institutionSchemaId: bank.id, currency: 'USD' },
  })
})

afterEach(async () => {
  vi.unstubAllEnvs()
  await purgeSourceStatementsForOwner(operatorDb, userId)
  await purgeSourceStatementsForOwner(operatorDb, foreignUserId)
  await adminDb.transaction.deleteMany({ where: { accountId: { in: [account.id, foreignAccount.id] } } })
  await adminDb.account.deleteMany({ where: { id: { in: [account.id, foreignAccount.id] } } })
  await adminDb.institutionSchema.delete({ where: { id: bankId } })
})

type LineSeed = {
  date: string
  amount: string
  description: string
  occurrence?: number
  transactionId?: string | null
  outcome?: 'INSERTED' | 'MATCHED_EXISTING' | 'SOURCE_ONLY'
  currency?: string
}

// Guard-satisfying COMPLETE December batch: every count known, disqualifying
// counts zero, counts summing to inputCount, declared dates ordered.
async function seedBatch(accountId: string, seed: {
  inputCount: number
  insertedCount?: number
  matchedExistingCount?: number
  sourceOnlyCount?: number
  supersedesBatchId?: string | null
  reasonCode?: 'WRONG_MAPPING' | 'CORRECTED_FILE' | null
  evidenceDigest?: string
  basis?: 'DECLARED_PERIOD' | 'OBSERVED_SPAN'
  declaredPeriodStart?: string | null
  declaredPeriodEnd?: string | null
  createdAt?: Date
}) {
  const periodDate = (value: string | null | undefined, fallback: string) =>
    value === undefined ? new Date(fallback) : value === null ? null : new Date(`${value}T00:00:00.000Z`)
  return adminDb.sourceStatementBatch.create({
    data: {
      accountId,
      deliveryId: `delivery-${randomUUID()}`,
      fileIndex: 0,
      fileCount: 1,
      requestDigest: 'request-digest',
      evidenceDigest: seed.evidenceDigest ?? 'evidence-digest',
      parserVersion: 'csv-v1',
      inputCount: seed.inputCount,
      basis: seed.basis ?? 'DECLARED_PERIOD',
      completeness: 'COMPLETE',
      declaredPeriodStart: periodDate(seed.declaredPeriodStart, '2026-12-01T00:00:00.000Z'),
      declaredPeriodEnd: periodDate(seed.declaredPeriodEnd, '2026-12-31T00:00:00.000Z'),
      ...(seed.createdAt ? { createdAt: seed.createdAt } : {}),
      currency: 'USD',
      currencyBasis: 'ACCOUNT',
      insertedCount: seed.insertedCount ?? 0,
      matchedExistingCount: seed.matchedExistingCount ?? 0,
      sourceOnlyCount: seed.sourceOnlyCount ?? 0,
      excludedCount: 0,
      lockedCount: 0,
      unreadableCount: 0,
      rejectedCount: 0,
      ambiguousCount: 0,
      supersedesBatchId: seed.supersedesBatchId ?? null,
      reasonCode: seed.reasonCode ?? null,
    },
  })
}

async function seedLines(batchId: string, accountId: string, rows: LineSeed[]): Promise<void> {
  const { count } = await adminDb.sourceStatementLine.createMany({
    data: rows.map((row, i) => ({
      batchId,
      accountId,
      sourceOrdinal: i,
      date: new Date(`${row.date}T00:00:00.000Z`),
      amount: row.amount,
      currency: row.currency ?? 'USD',
      descriptionOriginal: row.description,
      bankHash: buildDuplicateHash({
        accountId, date: row.date, amount: row.amount, description: row.description, occurrence: row.occurrence ?? 0,
      }),
      occurrence: row.occurrence ?? 0,
      transactionId: row.transactionId ?? null,
      outcome: row.outcome ?? 'INSERTED',
    })),
  })
  if (count !== rows.length) throw new Error(`seedLines guard: expected ${rows.length} lines, created ${count}`)
}

async function seedLedger(
  accountId: string,
  date = '2026-12-05',
  amount = '-12.50',
  description = 'Coffee Shop',
  occurrence = 0,
) {
  return adminDb.transaction.create({
    data: {
      accountId,
      date: new Date(`${date}T00:00:00.000Z`),
      amount,
      description,
      rawData: {},
      duplicateHash: buildDuplicateHash({ accountId, date, amount, description, occurrence }),
    },
  })
}

const seedSimple = async (ownerAccount: Account) => {
  const tx = await seedLedger(ownerAccount.id)
  const batch = await seedBatch(ownerAccount.id, { inputCount: 1, insertedCount: 1 })
  await seedLines(batch.id, ownerAccount.id, [
    { date: '2026-12-05', amount: '-12.50', description: 'Coffee Shop', transactionId: tx.id },
  ])
  return { batch, tx }
}

it('passes 201 identical linked rows plus a month-end row without a 200-row page', async () => {
  const hashes = Array.from({ length: 201 }, (_, occurrence) => buildDuplicateHash({
    accountId: account.id, date: '2026-12-10', amount: '-12.50', description: 'Coffee Shop', occurrence,
  }))
  const { count } = await adminDb.transaction.createMany({
    data: hashes.map(duplicateHash => ({
      accountId: account.id,
      date: new Date('2026-12-10T00:00:00.000Z'),
      amount: '-12.50',
      description: 'Coffee Shop',
      rawData: {},
      duplicateHash,
    })),
  })
  if (count !== 201) throw new Error(`seed guard: expected 201 ledger rows, created ${count}`)
  const linked = await adminDb.transaction.findMany({
    where: { accountId: account.id, duplicateHash: { in: hashes } },
    select: { id: true, duplicateHash: true },
  })
  if (linked.length !== 201) throw new Error(`seed guard: expected 201 linked rows, found ${linked.length}`)
  const byHash = new Map(linked.map(t => [t.duplicateHash, t.id]))
  const linkedIds = hashes.map(hash => {
    const id = byHash.get(hash)
    if (!id) throw new Error('seed guard: a seeded duplicate hash has no ledger row')
    return id
  })
  const monthEnd = await seedLedger(account.id, '2026-12-31', '-900.00', 'Rent Payment')

  const batch = await seedBatch(account.id, { inputCount: 202, insertedCount: 202 })
  await seedLines(batch.id, account.id, [
    ...linkedIds.map((transactionId, occurrence) => ({
      date: '2026-12-10', amount: '-12.50', description: 'Coffee Shop', occurrence, transactionId,
    })),
    { date: '2026-12-31', amount: '-900.00', description: 'Rent Payment', transactionId: monthEnd.id },
  ])

  const [result] = await readStatementChecks(appDb, userId, account.id, [batch.id])
  expect(result).toMatchObject({
    status: 'pass', batchId: batch.id, accountId: account.id, matched: 202, missing: [], changed: [], extra: [],
  })
  expect([result.from?.slice(0, 10), result.to?.slice(0, 10)]).toEqual(['2026-12-01', '2026-12-31'])
})

it('shows a linked entry changed outside the statement scope with both facts', async () => {
  const { batch, tx } = await seedSimple(account)

  // Move the linked entry out of the December scope, then change its amount:
  // the link is still followed and reported once as changed, never as a
  // missing row plus an unrelated extra.
  await adminDb.transaction.update({
    where: { id: tx.id },
    data: { date: new Date('2027-01-05T00:00:00.000Z') },
  })
  let [result] = await readStatementChecks(appDb, userId, account.id, [batch.id])
  expect(result).toMatchObject({ status: 'difference', matched: 0, missing: [], extra: [] })
  expect(result.changed).toHaveLength(1)
  expect(result.changed[0].statement).toMatchObject({
    date: '2026-12-05', amount: '-12.50', ordinal: 0, description: 'Coffee Shop',
  })
  expect(result.changed[0].ledger).toMatchObject({ id: tx.id, date: '2027-01-05', amount: '-12.50' })

  await adminDb.transaction.update({ where: { id: tx.id }, data: { amount: '-13.50' } })
  ;[result] = await readStatementChecks(appDb, userId, account.id, [batch.id])
  expect(result).toMatchObject({ status: 'difference', matched: 0, missing: [], extra: [] })
  expect(result.changed).toHaveLength(1)
  expect(result.changed[0].ledger).toMatchObject({ id: tx.id, date: '2027-01-05', amount: '-13.50' })
})

it('reports a deleted linked entry as statement-only and keeps the source line', async () => {
  const { batch, tx } = await seedSimple(account)
  await adminDb.transaction.delete({ where: { id: tx.id } })

  const [result] = await readStatementChecks(appDb, userId, account.id, [batch.id])
  expect(result).toMatchObject({ status: 'difference', matched: 0, changed: [], extra: [] })
  expect(result.missing).toHaveLength(1)
  expect(result.missing[0]).toMatchObject({
    date: '2026-12-05', amount: '-12.50', ordinal: 0, description: 'Coffee Shop',
  })
  expect(await adminDb.sourceStatementLine.count({ where: { batchId: batch.id } })).toBe(1)
})

it('still reads the check for an archived account', async () => {
  const { batch } = await seedSimple(account)
  await adminDb.account.update({
    where: { id: account.id },
    data: { archivedAt: new Date('2026-12-28T00:00:00.000Z') },
  })

  const [result] = await readStatementChecks(appDb, userId, account.id, [batch.id])
  expect(result).toMatchObject({ status: 'pass', batchId: batch.id, accountId: account.id, matched: 1 })
})

it('treats a foreign user, account and batch as not found', async () => {
  const own = await seedSimple(account)
  const foreign = await seedSimple(foreignAccount)

  await expect(readStatementChecks(appDb, foreignUserId, account.id, [own.batch.id]))
    .rejects.toMatchObject({ status: 404 })
  await expect(readStatementChecks(appDb, userId, foreignAccount.id, [own.batch.id]))
    .rejects.toMatchObject({ status: 404 })
  await expect(readStatementChecks(appDb, userId, account.id, [foreign.batch.id]))
    .rejects.toMatchObject({ status: 404 })
})

it('rejects a superseded batch as not found while its successor remains readable', async () => {
  const predecessor = await seedSimple(account)
  const successor = await seedBatch(account.id, {
    inputCount: 1,
    sourceOnlyCount: 1,
    supersedesBatchId: predecessor.batch.id,
    reasonCode: 'CORRECTED_FILE',
  })
  await seedLines(successor.id, account.id, [
    {
      date: '2026-12-05', amount: '-12.50', description: 'Coffee Shop', transactionId: null, outcome: 'SOURCE_ONLY',
    },
  ])

  await expect(readStatementChecks(appDb, userId, account.id, [predecessor.batch.id]))
    .rejects.toMatchObject({ status: 404 })
  const [result] = await readStatementChecks(appDb, userId, account.id, [successor.id])
  expect(result).toMatchObject({ batchId: successor.id, accountId: account.id })
})

// ── readScopedStatementChecks (F4 return visits) ─────────────────────────────

async function seedScopedPass(
  accountId: string,
  period: { start: string; end: string },
  line: { date: string; amount: string; description: string },
) {
  const tx = await seedLedger(accountId, line.date, line.amount, line.description)
  const batch = await seedBatch(accountId, {
    inputCount: 1,
    insertedCount: 1,
    declaredPeriodStart: period.start,
    declaredPeriodEnd: period.end,
  })
  await seedLines(batch.id, accountId, [{ ...line, transactionId: tx.id }])
  return { batch, tx }
}

it('scoped read returns only declared batches intersecting the requested range', async () => {
  const dec = await seedScopedPass(account.id, { start: '2025-12-01', end: '2025-12-31' },
    { date: '2025-12-05', amount: '-1.00', description: 'December Tx' })
  const jan = await seedScopedPass(account.id, { start: '2026-01-01', end: '2026-01-31' },
    { date: '2026-01-05', amount: '-2.00', description: 'January Tx' })
  const feb = await seedScopedPass(account.id, { start: '2026-02-01', end: '2026-02-28' },
    { date: '2026-02-05', amount: '-3.00', description: 'February Tx' })

  const january = await readScopedStatementChecks(appDb, userId, account.id,
    { dateFrom: '2026-01-01', dateTo: '2026-01-31' })
  expect(january?.checks).toHaveLength(1)
  expect(january?.checks[0]).toMatchObject({ status: 'pass', batchId: jan.batch.id, deliveryCount: 1 })

  const all = await readScopedStatementChecks(appDb, userId, account.id)
  expect(all?.checks.map(c => c.batchId)).toEqual([feb.batch.id, jan.batch.id, dec.batch.id])
  expect(all?.checks.every(c => c.status === 'pass' && c.deliveryCount === 1)).toBe(true)
})

it('scoped read includes an observed batch whose span intersects but has no line inside the filter', async () => {
  const first = await seedLedger(account.id, '2026-01-01', '-10.00', 'Observed One')
  const last = await seedLedger(account.id, '2026-01-31', '-20.00', 'Observed Two')
  const batch = await seedBatch(account.id, {
    inputCount: 2,
    insertedCount: 2,
    basis: 'OBSERVED_SPAN',
    declaredPeriodStart: null,
    declaredPeriodEnd: null,
  })
  await seedLines(batch.id, account.id, [
    { date: '2026-01-01', amount: '-10.00', description: 'Observed One', transactionId: first.id },
    { date: '2026-01-31', amount: '-20.00', description: 'Observed Two', transactionId: last.id },
  ])

  const inside = await readScopedStatementChecks(appDb, userId, account.id,
    { dateFrom: '2026-01-10', dateTo: '2026-01-20' })
  expect(inside?.checks).toHaveLength(1)
  expect(inside?.checks[0]).toMatchObject({
    status: 'pass', batchId: batch.id, from: '2026-01-01', to: '2026-01-31', deliveryCount: 1,
  })

  const outside = await readScopedStatementChecks(appDb, userId, account.id,
    { dateFrom: '2026-02-01', dateTo: '2026-02-28' })
  expect(outside?.checks).toEqual([])
})

it('applies the observed-span limit after filtering, before collapsing equivalent deliveries', async () => {
  const observed = { inputCount: 1, sourceOnlyCount: 1, basis: 'OBSERVED_SPAN',
    declaredPeriodStart: null, declaredPeriodEnd: null } as const
  for (let i = 0; i < SCOPED_CHECK_MAX_BATCHES; i++) {
    const old = await seedBatch(account.id, observed)
    await seedLines(old.id, account.id, [
      { date: '2025-12-15', amount: '-1.00', description: 'Prior month', outcome: 'SOURCE_ONLY' },
    ])
  }
  const current = await seedBatch(account.id, observed)
  await seedLines(current.id, account.id, [
    { date: '2026-01-15', amount: '-2.00', description: 'Current month', outcome: 'SOURCE_ONLY' },
  ])

  const january = await readScopedStatementChecks(appDb, userId, account.id, { dateFrom: '2026-01-01' })
  expect(january?.checks).toMatchObject([{ batchId: current.id, status: 'difference' }])
  const both = await readScopedStatementChecks(appDb, userId, account.id, { dateTo: '2026-01-31' })
  expect(both?.checks).toMatchObject([{ batchId: SCOPE_LIMIT_BATCH_ID, status: 'failed' }])
})

it('scoped read still reads history for an archived account', async () => {
  const { batch } = await seedSimple(account)
  await adminDb.account.update({
    where: { id: account.id },
    data: { archivedAt: new Date('2026-12-28T00:00:00.000Z') },
  })

  const result = await readScopedStatementChecks(appDb, userId, account.id)
  expect(result?.checks).toHaveLength(1)
  expect(result?.checks[0]).toMatchObject({ status: 'pass', batchId: batch.id, deliveryCount: 1 })
})

it('scoped read treats a foreign user, foreign account and unknown account as not found', async () => {
  const own = await seedSimple(account)
  await seedSimple(foreignAccount)

  await expect(readScopedStatementChecks(appDb, foreignUserId, account.id))
    .rejects.toMatchObject({ status: 404 })
  await expect(readScopedStatementChecks(appDb, userId, foreignAccount.id))
    .rejects.toMatchObject({ status: 404 })
  await expect(readScopedStatementChecks(appDb, userId, randomUUID()))
    .rejects.toMatchObject({ status: 404 })
  expect(own.batch.id).toBeTruthy()
})

it('scoped read returns undefined while the flag is off, without touching the account', async () => {
  vi.stubEnv('SOURCE_STATEMENT_CHECK_ENABLED', '0')
  await expect(readScopedStatementChecks(appDb, userId, randomUUID())).resolves.toBeUndefined()
})

it('scoped read collapses equivalent deliveries, keeping the most recent batchId', async () => {
  const tx = await seedLedger(account.id)
  const line = { date: '2026-12-05', amount: '-12.50', description: 'Coffee Shop', transactionId: tx.id }
  const older = await seedBatch(account.id, {
    inputCount: 1, insertedCount: 1, evidenceDigest: 'digest-eq', createdAt: new Date('2026-12-20T10:00:00.000Z'),
  })
  await seedLines(older.id, account.id, [line])
  const newer = await seedBatch(account.id, {
    inputCount: 1, insertedCount: 1, evidenceDigest: 'digest-eq', createdAt: new Date('2026-12-20T11:00:00.000Z'),
  })
  await seedLines(newer.id, account.id, [line])
  const distinct = await seedBatch(account.id, {
    inputCount: 1, insertedCount: 1, evidenceDigest: 'digest-other', createdAt: new Date('2026-12-20T12:00:00.000Z'),
  })
  await seedLines(distinct.id, account.id, [line])

  const result = await readScopedStatementChecks(appDb, userId, account.id)
  expect(result?.checks).toHaveLength(2)
  const collapsed = result?.checks.find(c => c.batchId === newer.id)
  expect(collapsed).toMatchObject({ status: 'pass', deliveryCount: 2 })
  const separate = result?.checks.find(c => c.batchId === distinct.id)
  expect(separate).toMatchObject({ status: 'pass', deliveryCount: 1 })
})

it('scoped read isolates a corrupt batch failure from a passing sibling', async () => {
  const good = await seedSimple(account)
  const corrupt = await seedBatch(account.id, { inputCount: 1, insertedCount: 1, evidenceDigest: 'digest-corrupt' })
  // The line guard rejects a currency-inconsistent line at insert; disable it
  // for this one seed (as table owner, on this disposable database only) so
  // the loader's own per-batch guard is what reports the failure.
  let guardDisabled = false
  try {
    await adminPg.query('ALTER TABLE "SourceStatementLine" DISABLE TRIGGER backoffice_source_statement_line_insert_guard')
    guardDisabled = true
    await seedLines(corrupt.id, account.id, [
      { date: '2026-12-05', amount: '-12.50', description: 'Coffee Shop', transactionId: good.tx.id, currency: 'EUR' },
    ])
  } finally {
    if (guardDisabled) {
      await adminPg.query('ALTER TABLE "SourceStatementLine" ENABLE TRIGGER backoffice_source_statement_line_insert_guard')
    }
  }

  const result = await readScopedStatementChecks(appDb, userId, account.id)
  expect(result?.checks).toHaveLength(2)
  expect(result?.checks[0]).toEqual({
    status: 'failed', batchId: corrupt.id, asOf: result?.asOf, deliveryCount: 1,
  })
  expect(result?.checks[1]).toMatchObject({ status: 'pass', batchId: good.batch.id, deliveryCount: 1 })
})

it('scoped read excludes superseded batches and keeps only the successor', async () => {
  const predecessor = await seedSimple(account)
  const successor = await seedBatch(account.id, {
    inputCount: 1,
    sourceOnlyCount: 1,
    supersedesBatchId: predecessor.batch.id,
    reasonCode: 'CORRECTED_FILE',
  })
  await seedLines(successor.id, account.id, [
    {
      date: '2026-12-05', amount: '-12.50', description: 'Coffee Shop', transactionId: null, outcome: 'SOURCE_ONLY',
    },
  ])

  const unfiltered = await readScopedStatementChecks(appDb, userId, account.id)
  expect(unfiltered?.checks.map(c => c.batchId)).toEqual([successor.id])
  const december = await readScopedStatementChecks(appDb, userId, account.id,
    { dateFrom: '2026-12-01', dateTo: '2026-12-31' })
  expect(december?.checks.map(c => c.batchId)).toEqual([successor.id])
})
