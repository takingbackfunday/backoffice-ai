import { randomUUID } from 'node:crypto'
import { PrismaPg } from '@prisma/adapter-pg'
import { afterAll, afterEach, beforeEach, expect, it } from 'vitest'
import { PrismaClient, type Account } from '@/generated/prisma/client'
import { accountImpact, deleteAccount } from '@/lib/accounts'
import { countSourceStatementsForOwner, purgeSourceStatementsForOwner } from './purge'

// Only included by the dedicated source-statements-postgres config, which
// validates SOURCE_STATEMENTS_TEST_DATABASE_URL as a loopback *_test DB.
// Requires a migrated database with `pnpm db:guards` applied. Disposable
// databases only — never run against production.
const db = new PrismaClient({
  adapter: new PrismaPg({ connectionString: process.env.SOURCE_STATEMENTS_TEST_DATABASE_URL! }),
})

let userId: string
let foreignUserId: string
let account: Account
let foreignAccount: Account
let bankId: string

const ignore = async (run: () => Promise<unknown>) => { try { await run() } catch { /* best-effort cleanup */ } }

beforeEach(async () => {
  const token = randomUUID()
  userId = `owner-${token}`
  foreignUserId = `foreign-${token}`
  const bank = await db.institutionSchema.create({ data: { name: `Bank ${token}`, country: 'US', csvMapping: {} } })
  bankId = bank.id
  account = await db.account.create({
    data: { userId, name: 'Checking', type: 'CHECKING', institutionSchemaId: bank.id, currency: 'USD' },
  })
  foreignAccount = await db.account.create({
    data: { userId: foreignUserId, name: 'Foreign Checking', type: 'CHECKING', institutionSchemaId: bank.id, currency: 'USD' },
  })
})

afterEach(async () => {
  await ignore(() => purgeSourceStatementsForOwner(db, userId))
  await ignore(() => purgeSourceStatementsForOwner(db, foreignUserId))
  await ignore(() => db.transaction.deleteMany({ where: { accountId: { in: [account.id, foreignAccount.id] } } }))
  await ignore(() => db.account.deleteMany({ where: { id: { in: [account.id, foreignAccount.id] } } }))
  await ignore(() => db.institutionSchema.delete({ where: { id: bankId } }))
})

afterAll(() => db.$disconnect())

const batchData = (overrides: Record<string, unknown> = {}) => ({
  accountId: account.id,
  deliveryId: `delivery-${randomUUID()}`,
  fileIndex: 0,
  fileCount: 1,
  requestDigest: 'request-digest',
  evidenceDigest: 'evidence-digest',
  parserVersion: 'csv-v1',
  inputCount: 1,
  basis: 'DECLARED_PERIOD' as const,
  completeness: 'INCOMPLETE' as const,
  declaredPeriodStart: new Date('2026-12-01T00:00:00.000Z'),
  declaredPeriodEnd: new Date('2026-12-31T00:00:00.000Z'),
  currency: 'USD',
  currencyBasis: 'ACCOUNT' as const,
  insertedCount: 1,
  matchedExistingCount: 0,
  sourceOnlyCount: 0,
  excludedCount: 0,
  lockedCount: 0,
  unreadableCount: 0,
  rejectedCount: 0,
  ambiguousCount: 0,
  ...overrides,
})

const addBatch = (overrides: Record<string, unknown> = {}, accountId = account.id) =>
  db.sourceStatementBatch.create({ data: batchData({ accountId, ...overrides }) })

const lineData = (batchId: string, overrides: Record<string, unknown> = {}) => ({
  batchId,
  accountId: account.id,
  sourceOrdinal: 0,
  date: new Date('2026-12-05T00:00:00.000Z'),
  amount: '-12.50',
  currency: 'USD',
  descriptionOriginal: 'Coffee Shop',
  bankHash: `hash-${randomUUID()}`,
  occurrence: 0,
  transactionId: null,
  outcome: 'INSERTED' as const,
  ...overrides,
})

const addLine = (batchId: string, overrides: Record<string, unknown> = {}) =>
  db.sourceStatementLine.create({ data: lineData(batchId, overrides) })

const addTransaction = (accountId: string) =>
  db.transaction.create({
    data: {
      accountId, date: new Date('2026-12-05T00:00:00.000Z'), amount: '-12.50',
      description: 'Coffee Shop', rawData: {}, duplicateHash: randomUUID(),
    },
  })

it('stores a batch and its lines with no filename or raw-file columns', async () => {
  const batch = await addBatch()
  await addLine(batch.id)
  expect(await countSourceStatementsForOwner(db, userId)).toEqual({ batches: 1, lines: 1 })
  const columns = await db.$queryRaw<{ column_name: string }[]>`
    SELECT column_name FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name IN ('SourceStatementBatch', 'SourceStatementLine')`
  const names = columns.map(c => c.column_name.toLowerCase())
  expect(names).toContain('descriptionoriginal')
  expect(names.some(n => n.includes('filename'))).toBe(false)
  expect(names.some(n => n.includes('raw'))).toBe(false)
})

it('blocks every fact update and delete outside the operator purge', async () => {
  const batch = await addBatch()
  const line = await addLine(batch.id)
  await expect(db.sourceStatementBatch.update({ where: { id: batch.id }, data: { currency: 'EUR' } }))
    .rejects.toThrow(/SOURCE_STATEMENT_IMMUTABLE/)
  await expect(db.sourceStatementLine.update({ where: { id: line.id }, data: { amount: '1.00' } }))
    .rejects.toThrow(/SOURCE_STATEMENT_IMMUTABLE/)
  await expect(db.sourceStatementLine.delete({ where: { id: line.id } }))
    .rejects.toThrow(/SOURCE_STATEMENT_IMMUTABLE/)
  await expect(db.sourceStatementBatch.delete({ where: { id: batch.id } }))
    .rejects.toThrow(/SOURCE_STATEMENT_IMMUTABLE/)
  await expect(db.$executeRaw`TRUNCATE "SourceStatementBatch", "SourceStatementLine"`)
    .rejects.toThrow(/SOURCE_STATEMENT_IMMUTABLE/)
  expect(await countSourceStatementsForOwner(db, userId)).toEqual({ batches: 1, lines: 1 })
})

it('rejects COMPLETE claims with unknown or disqualifying counts', async () => {
  await expect(addBatch({ completeness: 'COMPLETE', excludedCount: 1, insertedCount: 0 }))
    .rejects.toThrow(/COMPLETE_DISQUALIFIED/)
  await expect(addBatch({ completeness: 'COMPLETE', insertedCount: null }))
    .rejects.toThrow(/COMPLETE_UNKNOWN_COUNT/)
  const complete = await addBatch({ completeness: 'COMPLETE' })
  expect(complete.completeness).toBe('COMPLETE')
})

it('rejects COMPLETE with empty input (inputCount = 0)', async () => {
  await expect(addBatch({
    completeness: 'COMPLETE', inputCount: 0,
    insertedCount: 0, matchedExistingCount: 0, sourceOnlyCount: 0,
    excludedCount: 0, lockedCount: 0, unreadableCount: 0, rejectedCount: 0, ambiguousCount: 0,
  })).rejects.toThrow(/COMPLETE_EMPTY_INPUT/)
})

it('rejects inconsistent counts, declared-flag drift and inverted periods', async () => {
  await expect(addBatch({ insertedCount: 2 }))
    .rejects.toThrow(/COUNT_SUM/)
  await expect(addBatch({ hasDeclaredOpeningBalance: true }))
    .rejects.toThrow(/DECLARED_FLAG/)
  await expect(addBatch({ declaredPeriodEnd: new Date('2026-11-30T00:00:00.000Z') }))
    .rejects.toThrow(/DECLARED_PERIOD/)
})

it('enforces same-account batch, line, provenance and supersession links', async () => {
  const batch = await addBatch()
  // Line naming the other account against this batch: composite FK rejects.
  await expect(addLine(batch.id, { accountId: foreignAccount.id }))
    .rejects.toThrow()
  // Superseding another account's batch: composite FK rejects.
  const foreignBatch = await addBatch({}, foreignAccount.id)
  await expect(addBatch({ supersedesBatchId: foreignBatch.id }))
    .rejects.toThrow()
  // Import-batch provenance must be same-account too.
  const foreignImport = await db.importBatch.create({
    data: { accountId: foreignAccount.id, filename: 'f.csv', rowCount: 1 },
  })
  await expect(addBatch({ importBatchId: foreignImport.id }))
    .rejects.toThrow()
  const ownImport = await db.importBatch.create({
    data: { accountId: account.id, filename: 'f.csv', rowCount: 1 },
  })
  const provenanced = await addBatch({ importBatchId: ownImport.id })
  expect(provenanced.importBatchId).toBe(ownImport.id)
})

it('allows one successor, rejects forks and self-supersession', async () => {
  const first = await addBatch()
  const successor = await addBatch({ supersedesBatchId: first.id, reasonCode: 'CORRECTED_FILE' })
  expect(successor.supersedesBatchId).toBe(first.id)
  await expect(addBatch({ supersedesBatchId: first.id }))
    .rejects.toThrow()
  const selfId = `self-${randomUUID()}`
  await expect(addBatch({ id: selfId, supersedesBatchId: selfId }))
    .rejects.toThrow(/SUPERSESSION_SELF/)
})

it('rejects a supersession cycle built by one multi-row insert, atomically', async () => {
  const a = `cycle-a-${randomUUID()}`
  const b = `cycle-b-${randomUUID()}`
  const insert = (id: string, supersedes: string, delivery: string) => `
    ('${id}', '${account.id}', '${delivery}', 0, 1, 'req', 'ev', 'csv-v1', 0,
     'UNKNOWN', 'UNKNOWN', 'ACCOUNT', 'USD', false, false, false, false, '${supersedes}')`
  await expect(db.$executeRawUnsafe(`
    INSERT INTO "SourceStatementBatch"
      ("id", "accountId", "deliveryId", "fileIndex", "fileCount", "requestDigest",
       "evidenceDigest", "parserVersion", "inputCount", "basis", "completeness",
       "currencyBasis", "currency", "hasDeclaredOpeningBalance",
       "hasDeclaredClosingBalance", "hasDeclaredCredits", "hasDeclaredDebits",
       "supersedesBatchId")
    VALUES ${insert(a, b, `d-${a}`)}, ${insert(b, a, `d-${b}`)}
  `)).rejects.toThrow(/SUPERSESSION_CYCLE/)
  expect(await db.sourceStatementBatch.findUnique({ where: { id: a } })).toBeNull()
  expect(await db.sourceStatementBatch.findUnique({ where: { id: b } })).toBeNull()
})

it('keeps delivery identity unique per account/file and distinct per repeat', async () => {
  const deliveryId = `delivery-${randomUUID()}`
  await addBatch({ deliveryId, fileIndex: 0, fileCount: 2 })
  await expect(addBatch({ deliveryId, fileIndex: 0, fileCount: 2 }))
    .rejects.toThrow()
  await addBatch({ deliveryId, fileIndex: 1, fileCount: 2 })
  // The same delivery id on another account is a different delivery.
  await addBatch({ deliveryId, fileIndex: 0, fileCount: 2 }, foreignAccount.id)
})

it('checks line ledger links at insert, then allows the ledger row to be deleted', async () => {
  const batch = await addBatch()
  const own = await addTransaction(account.id)
  const line = await addLine(batch.id, { transactionId: own.id })
  expect(line.transactionId).toBe(own.id)

  const foreign = await addTransaction(foreignAccount.id)
  await expect(addLine(batch.id, { sourceOrdinal: 1, transactionId: foreign.id }))
    .rejects.toThrow(/TRANSACTION_ACCOUNT_MISMATCH/)
  await expect(addLine(batch.id, { sourceOrdinal: 2, transactionId: `missing-${randomUUID()}` }))
    .rejects.toThrow(/TRANSACTION_ACCOUNT_MISMATCH/)
  await expect(addLine(batch.id, { sourceOrdinal: 3, currency: 'EUR' }))
    .rejects.toThrow(/LINE_CURRENCY/)

  // Deleting the linked transaction is allowed; the evidence line stays.
  await db.transaction.delete({ where: { id: own.id } })
  expect(await db.sourceStatementLine.findUniqueOrThrow({ where: { id: line.id } }))
    .toMatchObject({ transactionId: own.id })
})

it('blocks hard account deletion while source records exist, then purges fully', async () => {
  const first = await addBatch()
  const successor = await addBatch({ supersedesBatchId: first.id })
  await addLine(first.id, { sourceOrdinal: 0 })
  await addLine(first.id, { sourceOrdinal: 1, outcome: 'SOURCE_ONLY' })
  await addLine(successor.id, { sourceOrdinal: 0 })
  await addLine(successor.id, { sourceOrdinal: 1, outcome: 'MATCHED_EXISTING' })
  const foreignBatch = await addBatch({}, foreignAccount.id)
  await addLine(foreignBatch.id, { accountId: foreignAccount.id })

  const freshUpdatedAt = async () =>
    (await db.account.findUniqueOrThrow({ where: { id: account.id } })).updatedAt.toISOString()
  expect((await accountImpact(db, userId, account.id)).blockers).toContainEqual({
    label: 'source statement evidence batches',
    count: 2,
    hint: 'Deleting a transaction keeps the uploaded evidence for comparison. Approved owner erasure removes all automatic-check evidence for that owner, including earlier versions. Contact the operator to purge it before deleting this account.',
  })
  await expect(deleteAccount(db, userId, account.id, await freshUpdatedAt()))
    .rejects.toMatchObject({ status: 409, code: 'ACCOUNT_BLOCKED' })
  expect(await db.account.findUnique({ where: { id: account.id } })).not.toBeNull()

  // The operator purge removes the whole chain including superseded rows,
  // verifies zero remain, and leaves the other owner untouched.
  const purged = await purgeSourceStatementsForOwner(db, userId)
  expect(purged).toEqual({ batchesDeleted: 2, linesDeleted: 4 })
  expect(await countSourceStatementsForOwner(db, userId)).toEqual({ batches: 0, lines: 0 })
  expect(await countSourceStatementsForOwner(db, foreignUserId)).toEqual({ batches: 1, lines: 1 })
  await expect(purgeSourceStatementsForOwner(db, userId))
    .resolves.toEqual({ batchesDeleted: 0, linesDeleted: 0 })
  expect((await accountImpact(db, userId, account.id)).blockers
    .some(b => /source statement evidence/i.test(b.label))).toBe(false)

  await deleteAccount(db, userId, account.id, await freshUpdatedAt())
  expect(await db.account.findUnique({ where: { id: account.id } })).toBeNull()
})
