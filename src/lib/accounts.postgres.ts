import { randomUUID } from 'node:crypto'
import { PrismaPg } from '@prisma/adapter-pg'
import { afterAll, beforeEach, expect, it } from 'vitest'
import { PrismaClient, type Account, type Prisma } from '@/generated/prisma/client'
import { accountImpact, changeAccount, deleteAccount, lockOwnedAccounts, requireActiveAccount } from './accounts'

// Only included by the dedicated accounts-postgres config, which validates the
// URL. SPLITS_TEST_DATABASE_URL is the fallback shared disposable database.
const db = new PrismaClient({
  adapter: new PrismaPg({ connectionString: process.env.ACCOUNTS_TEST_DATABASE_URL ?? process.env.SPLITS_TEST_DATABASE_URL! }),
})

let userId: string, foreign: string, account: Account, spare: Account
beforeEach(async () => {
  const token = randomUUID()
  userId = `owner-${token}`
  foreign = `foreign-${token}`
  const bank = await db.institutionSchema.create({ data: { name: `Bank ${token}`, country: 'US', csvMapping: {} } })
  const make = (name: string) => db.account.create({
    data: { userId, name, type: 'CHECKING', institutionSchemaId: bank.id },
  })
  account = await make('Checking')
  spare = await make('Savings')
})
afterAll(() => db.$disconnect())

const freshUpdatedAt = async (id = account.id) =>
  (await db.account.findUniqueOrThrow({ where: { id } })).updatedAt.toISOString()
const transactionData = (accountId: string) => ({
  accountId, date: new Date('2026-12-01T00:00:00.000Z'), amount: '-10.00',
  description: 'Coffee', rawData: {}, duplicateHash: randomUUID(),
})
const addTransaction = (accountId = account.id) => db.transaction.create({ data: transactionData(accountId) })
const sessionData = (status: 'QUEUED' | 'CAPTURED' | 'COMPLETE') => ({
  userId, accountId: account.id, bankKey: 'test-bank', dateFrom: '2026-01-01', dateTo: '2026-01-31',
  expiresAt: new Date(Date.now() + 3_600_000), status,
})
const deferred = () => {
  let resolve!: () => void
  const promise = new Promise<void>(r => { resolve = r })
  return { promise, resolve }
}
async function expectBlockedDelete(id = account.id, asUser = userId) {
  await expect(deleteAccount(db, asUser, id, await freshUpdatedAt(id)))
    .rejects.toMatchObject({ status: 409, code: 'ACCOUNT_BLOCKED' })
  expect(await db.account.findUnique({ where: { id } })).not.toBeNull()
}

it('runs the real lifecycle: pristine impact, rename, archive, restore, then guarded delete', async () => {
  const impact = await accountImpact(db, userId, account.id)
  expect(impact).toMatchObject({ id: account.id, name: 'Checking', archivedAt: null, blockers: [], pendingImport: false })
  expect(typeof impact.updatedAt).toBe('string')

  const renamed = await changeAccount(db, userId, account.id, { name: 'Everyday Checking' }, impact.updatedAt)
  expect(renamed.name).toBe('Everyday Checking')
  expect(renamed.updatedAt.getTime()).toBeGreaterThan(new Date(impact.updatedAt).getTime())

  const archived = await changeAccount(db, userId, account.id, { archived: true }, renamed.updatedAt.toISOString())
  expect(archived.archivedAt).not.toBeNull()
  await expect(changeAccount(db, userId, account.id, { name: 'Nope' }, archived.updatedAt.toISOString()))
    .rejects.toMatchObject({ status: 409, code: 'ACCOUNT_ARCHIVED' })

  // Archived accounts stay resolvable for history, with the same (empty) impact.
  const archivedImpact = await accountImpact(db, userId, account.id)
  expect(archivedImpact).toMatchObject({ name: 'Everyday Checking', blockers: [], pendingImport: false })
  expect(archivedImpact.archivedAt).not.toBeNull()

  const restored = await changeAccount(db, userId, account.id, { archived: false }, archivedImpact.updatedAt)
  expect(restored.archivedAt).toBeNull()

  await deleteAccount(db, userId, account.id, (await accountImpact(db, userId, account.id)).updatedAt)
  expect(await db.account.findUnique({ where: { id: account.id } })).toBeNull()
  // Only the target row goes: the sibling account and shared institution survive.
  expect(await db.account.findUnique({ where: { id: spare.id } })).not.toBeNull()
  expect(await db.institutionSchema.findUniqueOrThrow({ where: { id: account.institutionSchemaId } })).toBeTruthy()
  await expect(deleteAccount(db, userId, account.id, impact.updatedAt)).rejects.toMatchObject({ status: 404 })
})

it('deletes an archived pristine account', async () => {
  const archived = await changeAccount(db, userId, account.id, { archived: true }, await freshUpdatedAt())
  await deleteAccount(db, userId, account.id, archived.updatedAt.toISOString())
  expect(await db.account.findUnique({ where: { id: account.id } })).toBeNull()
})

it('hides foreign and missing accounts uniformly as 404 from every lifecycle entry point', async () => {
  const missing = { status: 404 }
  for (const [asUser, id] of [[foreign, account.id], [userId, 'missing-account']] as const) {
    await expect(accountImpact(db, asUser, id)).rejects.toMatchObject(missing)
    await expect(deleteAccount(db, asUser, id, new Date().toISOString())).rejects.toMatchObject(missing)
    await expect(changeAccount(db, asUser, id, { name: 'X' }, new Date().toISOString())).rejects.toMatchObject(missing)
    await expect(db.$transaction(tx => requireActiveAccount(tx, asUser, id))).rejects.toMatchObject(missing)
    await expect(db.$transaction(tx => lockOwnedAccounts(tx, asUser, [id]))).rejects.toMatchObject(missing)
  }
  expect(await db.account.findUniqueOrThrow({ where: { id: account.id } }))
    .toMatchObject({ userId, name: 'Checking', archivedAt: null })
})

it('rejects stale versions with 412 after a rename, without touching the account', async () => {
  const stale = (await accountImpact(db, userId, account.id)).updatedAt
  await changeAccount(db, userId, account.id, { name: 'Renamed' }, stale)
  await expect(deleteAccount(db, userId, account.id, stale))
    .rejects.toMatchObject({ status: 412, code: 'ACCOUNT_CHANGED' })
  await expect(changeAccount(db, userId, account.id, { name: 'Again' }, stale))
    .rejects.toMatchObject({ status: 412, code: 'ACCOUNT_CHANGED' })
  expect(await db.account.findUniqueOrThrow({ where: { id: account.id } })).toMatchObject({ name: 'Renamed' })
})

it.each(['QUEUED', 'CAPTURED'] as const)('treats a %s bank session as a pending import', async status => {
  await db.bankImportSession.create({ data: sessionData(status) })
  const impact = await accountImpact(db, userId, account.id)
  expect(impact.pendingImport).toBe(true)
  await expectBlockedDelete()
  await expect(changeAccount(db, userId, account.id, { archived: true }, impact.updatedAt))
    .rejects.toMatchObject({ status: 409, code: 'ACCOUNT_PENDING_IMPORT' })
})

it('does not treat a completed bank session as pending, but it still blocks deletion', async () => {
  await db.bankImportSession.create({ data: sessionData('COMPLETE') })
  const impact = await accountImpact(db, userId, account.id)
  expect(impact.pendingImport).toBe(false)
  expect(impact.blockers).toHaveLength(1)
  expect(impact.blockers[0].label).toMatch(/session|bank import|bank/i)
  await expectBlockedDelete()
})

type Ctx = { userId: string; account: Account; spare: Account }
const blockerCases: { name: string; label: RegExp; count: number; arrange: (ctx: Ctx) => Promise<void> }[] = [
  {
    name: 'transactions', label: /transaction|ledger/i, count: 2,
    arrange: async () => { await addTransaction(); await addTransaction() },
  },
  {
    name: 'an import batch', label: /import/i, count: 1,
    arrange: async () => { await db.importBatch.create({ data: { accountId: account.id, filename: 'export.csv', rowCount: 3 } }) },
  },
  {
    name: 'a recorded last import with no batch', label: /import/i, count: 1,
    arrange: async () => { await db.account.update({ where: { id: account.id }, data: { lastImportAt: new Date() } }) },
  },
  {
    name: 'a saved import profile default', label: /import/i, count: 1,
    arrange: async () => {
      await db.importProfile.create({ data: { userId, signature: randomUUID(), headers: {}, mapping: {}, accountId: account.id } })
    },
  },
  {
    name: 'a legacy bank playbook', label: /playbook|bank/i, count: 1,
    arrange: async () => { await db.bankPlaybook.create({ data: { accountId: account.id, loginUrl: 'https://bank.example', steps: [] } }) },
  },
  {
    name: 'a legacy encrypted credential', label: /credential|bank/i, count: 1,
    arrange: async () => { await db.encryptedCredential.create({ data: { accountId: account.id, ciphertext: 'x', iv: 'x', authTag: 'x' } }) },
  },
  {
    name: 'a legacy sync job', label: /sync/i, count: 1,
    arrange: async () => { await db.syncJob.create({ data: { accountId: account.id } }) },
  },
  {
    name: 'a statement period', label: /statement period|statement|period/i, count: 1,
    arrange: async ctx => {
      const close = await db.taxClose.create({ data: { userId, taxYear: 2026, accountIds: [ctx.spare.id] } })
      await db.statementPeriod.create({
        data: { userId, closeId: close.id, accountId: account.id, period: '2026-01', currency: 'USD', openingBalance: '0', closingBalance: '0' },
      })
    },
  },
  {
    name: 'a balance anchor', label: /anchor|balance/i, count: 1,
    arrange: async () => {
      await db.accountBalanceAnchor.create({
        data: { userId, accountId: account.id, date: new Date('2026-01-01'), balance: '10.00', source: 'STATEMENT', createdByUserId: userId },
      })
    },
  },
  {
    name: 'tax close scope membership', label: /tax close/i, count: 1,
    arrange: async () => { await db.taxClose.create({ data: { userId, taxYear: 2026, accountIds: [account.id] } }) },
  },
  {
    name: 'financial statement scope membership', label: /financial statement|statement set/i, count: 1,
    arrange: async () => {
      await db.financialStatementSet.create({
        data: {
          userId, entityName: 'Test', fiscalYear: 2026, asOfDate: new Date('2026-12-31'), currency: 'USD',
          accountIds: [account.id], personalProjectIds: [], comparatives: [],
        },
      })
    },
  },
  {
    name: 'financial review scope membership', label: /review/i, count: 1,
    arrange: async () => {
      await db.financialReview.create({
        data: { userId, periodStart: new Date('2026-01-01'), periodEnd: new Date('2026-12-31'), periodLabel: '2026', accountIds: [account.id] },
      })
    },
  },
  {
    name: 'a debt payment rule matching the account', label: /debt|payment rule/i, count: 1,
    arrange: async () => {
      const debt = await db.debt.create({ data: { userId, creditor: 'Bank', kind: 'OTHER' } })
      await db.debtPaymentRule.create({
        data: {
          userId, debtId: debt.id, matchAccountId: account.id,
          scheduledPayment: '100.00', principalCategoryId: 'principal', interestCategoryId: 'interest',
        },
      })
    },
  },
]

it.each(blockerCases)('blocks deletion with $name, and the account survives', async ({ label, count, arrange }) => {
  await arrange({ userId, account, spare })
  const impact = await accountImpact(db, userId, account.id)
  expect(impact.pendingImport).toBe(false)
  expect(impact.blockers).toHaveLength(1)
  expect(impact.blockers[0]).toMatchObject({ count })
  expect(impact.blockers[0].label).toMatch(label)
  await expectBlockedDelete()
})

it('blocks deletion on a statement-import header tied to the account', async () => {
  const batch = await db.importBatch.create({ data: { accountId: account.id, filename: 'export.csv', rowCount: 1 } })
  await db.importStatementHeader.create({ data: { importBatchId: batch.id, accountId: account.id, currency: 'USD', source: 'csv' } })
  const impact = await accountImpact(db, userId, account.id)
  expect(impact.blockers.some(b => /statement|header/i.test(b.label))).toBe(true)
  await expectBlockedDelete()
})

it('blocks deleting the user\'s last account until a sibling exists', async () => {
  const soloUser = `solo-${randomUUID()}`
  const solo = await db.account.create({
    data: { userId: soloUser, name: 'Only', type: 'CHECKING', institutionSchemaId: account.institutionSchemaId },
  })
  const impact = await accountImpact(db, soloUser, solo.id)
  expect(impact.blockers).toHaveLength(1)
  expect(impact.blockers[0].label).toMatch(/last|only/i)
  await expectBlockedDelete(solo.id, soloUser)

  await db.account.create({
    data: { userId: soloUser, name: 'Second', type: 'SAVINGS', institutionSchemaId: account.institutionSchemaId },
  })
  await deleteAccount(db, soloUser, solo.id, await freshUpdatedAt(solo.id))
  expect(await db.account.findUnique({ where: { id: solo.id } })).toBeNull()
})

it('restrictive foreign keys refuse a direct delete of a referenced account', async () => {
  await db.importBatch.create({ data: { accountId: account.id, filename: 'export.csv', rowCount: 1 } })
  await expect(db.account.delete({ where: { id: account.id } })).rejects.toMatchObject({ code: 'P2003' })

  await addTransaction(spare.id)
  await expect(db.account.delete({ where: { id: spare.id } })).rejects.toMatchObject({ code: 'P2003' })
  expect(await db.account.findUnique({ where: { id: spare.id } })).not.toBeNull()
})

type Insert = (tx: Prisma.TransactionClient) => Promise<unknown>
type Lock = (tx: Prisma.TransactionClient) => Promise<unknown>
const lockActive: Lock = tx => requireActiveAccount(tx, userId, account.id)
const lockOwned: Lock = tx => lockOwnedAccounts(tx, userId, [account.id])

// Writer locks the account row and inserts while holding it; the delete must
// wait, then recount and refuse. Separate transaction on a separate connection.
async function writerWinsRace(insert: Insert, lock: Lock) {
  const locked = deferred(), release = deferred()
  const writer = db.$transaction(async tx => {
    await lock(tx)
    await insert(tx)
    locked.resolve()
    await release.promise
  })
  await locked.promise
  const deletion = deleteAccount(db, userId, account.id, await freshUpdatedAt())
  release.resolve()
  await writer
  await expect(deletion).rejects.toMatchObject({ status: 409, code: 'ACCOUNT_BLOCKED' })
  expect(await db.account.findUnique({ where: { id: account.id } })).not.toBeNull()
}

// Delete commits first; the writer's lock attempt then finds no owned row.
async function deleteWinsRace(insert: Insert, lock: Lock) {
  const gate = deferred()
  const writer = db.$transaction(async tx => {
    await gate.promise
    await lock(tx)
    await insert(tx)
  })
  const deletion = deleteAccount(db, userId, account.id, await freshUpdatedAt())
  await deletion
  gate.resolve()
  await expect(writer).rejects.toMatchObject({ status: 404 })
  expect(await db.account.findUnique({ where: { id: account.id } })).toBeNull()
  expect(await db.transaction.count({ where: { accountId: account.id } })).toBe(0)
}

const insertTransaction: Insert = tx => tx.transaction.create({ data: transactionData(account.id) })
const insertSession: Insert = tx => tx.bankImportSession.create({ data: sessionData('QUEUED') })
const insertScope: Insert = tx => tx.taxClose.create({ data: { userId, taxYear: 2026, accountIds: [account.id] } })

it('race: an import committed under the account lock blocks a concurrent delete', () => writerWinsRace(insertTransaction, lockActive))
it('race: a delete committed first makes a concurrent import fail', () => deleteWinsRace(insertTransaction, lockActive))
it('race: a bank session created under the account lock blocks a concurrent delete', () => writerWinsRace(insertSession, lockActive))
it('race: a delete committed first makes a concurrent session creation fail', () => deleteWinsRace(insertSession, lockActive))
it('race: a scope saved under the account lock blocks a concurrent delete', () => writerWinsRace(insertScope, lockOwned))
it('race: a delete committed first makes a concurrent scope save fail', () => deleteWinsRace(insertScope, lockOwned))
