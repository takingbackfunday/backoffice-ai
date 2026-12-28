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
import { adminDb, appDb, operatorDb } from './fixture-postgres'
import { purgeSourceStatementsForOwner } from './purge'
import { readStatementChecks } from './read-checks'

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
}) {
  return adminDb.sourceStatementBatch.create({
    data: {
      accountId,
      deliveryId: `delivery-${randomUUID()}`,
      fileIndex: 0,
      fileCount: 1,
      requestDigest: 'request-digest',
      evidenceDigest: 'evidence-digest',
      parserVersion: 'csv-v1',
      inputCount: seed.inputCount,
      basis: 'DECLARED_PERIOD',
      completeness: 'COMPLETE',
      declaredPeriodStart: new Date('2026-12-01T00:00:00.000Z'),
      declaredPeriodEnd: new Date('2026-12-31T00:00:00.000Z'),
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
      currency: 'USD',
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
