import { randomUUID } from 'node:crypto'
import { PrismaPg } from '@prisma/adapter-pg'
import { afterAll, beforeEach, expect, it } from 'vitest'
import { PrismaClient, type Account, type Prisma } from '@/generated/prisma/client'
import { accountImpact, changeAccount, deleteAccount, lockOwnedAccounts, requireActiveAccount, SOURCE_STATEMENT_EVIDENCE_HINT } from './accounts'
import { createFinancialStatementsService } from './financial-statements/service'

// Only included by the dedicated accounts-postgres config, which validates the URL.
const db = new PrismaClient({
  adapter: new PrismaPg({ connectionString: process.env.ACCOUNTS_TEST_DATABASE_URL! }),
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
const sourceStatementBatchData = (accountId = account.id) => ({
  accountId,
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
})
const addSourceStatementBatch = (accountId = account.id) =>
  db.sourceStatementBatch.create({ data: sourceStatementBatchData(accountId) })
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
  const session = await db.bankImportSession.create({ data: sessionData(status) })
  const impact = await accountImpact(db, userId, account.id)
  expect(impact.pendingImport).toBe(true)
  expect(impact.captureId).toBe(status === 'CAPTURED' ? session.id : null)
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
    name: 'transactions', label: /transaction/i, count: 2,
    arrange: async () => { await addTransaction(); await addTransaction() },
  },
  {
    name: 'an import batch', label: /import batch/i, count: 1,
    arrange: async () => { await db.importBatch.create({ data: { accountId: account.id, filename: 'export.csv', rowCount: 3 } }) },
  },
  {
    name: 'a captured source statement evidence batch', label: /source statement evidence batch/i, count: 1,
    arrange: async () => { await db.sourceStatementBatch.create({ data: sourceStatementBatchData() }) },
  },
  {
    name: 'a recorded last import with no batch', label: /recorded import/i, count: 1,
    arrange: async () => { await db.account.update({ where: { id: account.id }, data: { lastImportAt: new Date() } }) },
  },
  {
    name: 'a saved import profile default', label: /import profile/i, count: 1,
    arrange: async () => {
      await db.importProfile.create({ data: { userId, signature: randomUUID(), headers: {}, mapping: {}, accountId: account.id } })
    },
  },
  {
    name: 'a legacy bank playbook', label: /bank playbook/i, count: 1,
    arrange: async () => { await db.bankPlaybook.create({ data: { accountId: account.id, loginUrl: 'https://bank.example', steps: [] } }) },
  },
  {
    name: 'a legacy encrypted credential', label: /bank credential/i, count: 1,
    arrange: async () => { await db.encryptedCredential.create({ data: { accountId: account.id, ciphertext: 'x', iv: 'x', authTag: 'x' } }) },
  },
  {
    name: 'a legacy sync job', label: /sync/i, count: 1,
    arrange: async () => { await db.syncJob.create({ data: { accountId: account.id } }) },
  },
  {
    name: 'a statement period', label: /statement period/i, count: 1,
    arrange: async ctx => {
      const close = await db.taxClose.create({ data: { userId, taxYear: 2026, accountIds: [ctx.spare.id] } })
      await db.statementPeriod.create({
        data: { userId, closeId: close.id, accountId: account.id, period: '2026-01', currency: 'USD', openingBalance: '0', closingBalance: '0' },
      })
    },
  },
  {
    name: 'a balance anchor', label: /balance anchor/i, count: 1,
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
    name: 'financial statement scope membership', label: /financial statement set/i, count: 1,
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
    name: 'financial review scope membership', label: /financial review/i, count: 1,
    arrange: async () => {
      await db.financialReview.create({
        data: { userId, periodStart: new Date('2026-01-01'), periodEnd: new Date('2026-12-31'), periodLabel: '2026', accountIds: [account.id] },
      })
    },
  },
  {
    name: 'a debt payment rule matching the account', label: /debt payment rule/i, count: 1,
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
  {
    name: 'a saved proactive monitor configured for the account', label: /saved monitor/i, count: 1,
    arrange: async () => {
      await db.proactiveMonitor.create({
        data: { userId, type: 'REVIEW_CADENCE', config: { cadence: 'MONTHLY', accountIds: [account.id] } },
      })
    },
  },
  {
    name: 'a monitor finding scoped to the account', label: /monitor finding/i, count: 1,
    arrange: async () => {
      const monitor = await db.proactiveMonitor.create({
        data: { userId, type: 'REVIEW_CADENCE', config: { cadence: 'MONTHLY' } },
      })
      await db.monitorFinding.create({
        data: {
          monitorId: monitor.id, userId, dedupKey: randomUUID(), summary: 'Gap detected',
          evidence: { scope: { accountIds: [account.id], periodStart: '2026-01-01', periodEnd: '2026-01-31' } },
        },
      })
    },
  },
  {
    name: 'a frozen financial statement snapshot scoped to the account', label: /statement snapshot/i, count: 1,
    arrange: async ctx => {
      const set = await db.financialStatementSet.create({
        data: {
          userId, entityName: 'Test', fiscalYear: 2026, asOfDate: new Date('2026-12-31'), currency: 'USD',
          accountIds: [ctx.spare.id], personalProjectIds: [], comparatives: [],
        },
      })
      await db.financialStatementSnapshot.create({
        data: {
          userId, setId: set.id, revision: 1, contentHash: randomUUID(), createdByUserId: userId,
          payload: { kind: 'financial-statements', scope: { accountIds: [account.id] } },
        },
      })
    },
  },
  {
    name: 'final and draft tax snapshots after scope removal', label: /tax close snapshot/i, count: 2,
    arrange: async ctx => {
      const close = await db.taxClose.create({ data: { userId, taxYear: 2026, accountIds: [ctx.spare.id] } })
      await db.closeSnapshot.create({
        data: {
          userId, closeId: close.id, revision: 1, contentHash: randomUUID(), taxMapVersion: 'test',
          scope: { accounts: [{ id: account.id, currency: 'USD' }] },
          sourceVersions: {}, allocationVersions: {}, totals: {}, unresolvedItems: [], evidenceRefs: [],
        },
      })
      await db.closeSnapshot.create({ data: {
        userId, closeId: close.id, revision: 2, contentHash: randomUUID(), taxMapVersion: 'test',
        scope: { closeId: close.id }, sourceVersions: { periods: [{ accountId: account.id }] },
        allocationVersions: {}, totals: {}, unresolvedItems: [], evidenceRefs: [],
      } })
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

it('blocks deletion on captured source statement evidence, including for archived accounts', async () => {
  await addSourceStatementBatch()
  const impact = await accountImpact(db, userId, account.id)
  expect(impact.blockers).toEqual([{
    label: 'source statement evidence batch', count: 1, hint: SOURCE_STATEMENT_EVIDENCE_HINT,
  }])
  expect(impact.blockers[0].hint).toBe(
    'Deleting a transaction keeps the uploaded evidence for comparison. Approved owner erasure removes all automatic-check evidence for that owner, including earlier versions. Contact the operator to purge it before deleting this account.',
  )
  await expectBlockedDelete()

  const archived = await changeAccount(db, userId, account.id, { archived: true }, await freshUpdatedAt())
  expect(archived.archivedAt).not.toBeNull()
  expect((await accountImpact(db, userId, account.id)).blockers).toEqual(impact.blockers)
  await expectBlockedDelete()

  await addSourceStatementBatch()
  expect((await accountImpact(db, userId, account.id)).blockers).toEqual([{
    label: 'source statement evidence batches', count: 2, hint: SOURCE_STATEMENT_EVIDENCE_HINT,
  }])
})

it('reports transaction and source statement evidence blockers together, hinting only the evidence', async () => {
  await addTransaction()
  await addSourceStatementBatch()
  const impact = await accountImpact(db, userId, account.id)
  expect(impact.blockers).toHaveLength(2)
  const transaction = impact.blockers.find(b => b.label === 'transaction')
  const evidence = impact.blockers.find(b => b.label === 'source statement evidence batch')
  expect(transaction).toEqual({ label: 'transaction', count: 1 })
  expect(transaction).not.toHaveProperty('hint')
  expect(evidence).toEqual({
    label: 'source statement evidence batch', count: 1, hint: SOURCE_STATEMENT_EVIDENCE_HINT,
  })
  await expectBlockedDelete()
})

it('blocks deletion on a statement-import header tied to the account', async () => {
  const batch = await db.importBatch.create({ data: { accountId: account.id, filename: 'export.csv', rowCount: 1 } })
  await db.importStatementHeader.create({ data: { importBatchId: batch.id, accountId: account.id, currency: 'USD', source: 'csv' } })
  const impact = await accountImpact(db, userId, account.id)
  expect(impact.blockers.some(b => /statement|header/i.test(b.label))).toBe(true)
  await expectBlockedDelete()
})

it('blocks generically when a foreign-owned record references the account', async () => {
  await addTransaction()
  const foreignDebt = await db.debt.create({ data: { userId: foreign, creditor: 'ForeignCreditorSecret', kind: 'OTHER' } })
  await db.debtPaymentRule.create({
    data: {
      userId: foreign, debtId: foreignDebt.id, matchAccountId: account.id,
      scheduledPayment: '1.00', principalCategoryId: 'p', interestCategoryId: 'i',
    },
  })
  const impact = await accountImpact(db, userId, account.id)
  expect(impact.blockers).toEqual([{ label: 'linked record requiring review', count: 1 }])
  expect(impact.blockers[0].label).not.toContain(foreign)
  expect(impact.blockers[0].label).not.toContain('ForeignCreditorSecret')
  await expectBlockedDelete()
})

it('deletes the user\'s last unused account, leaving zero accounts', async () => {
  const soloUser = `solo-${randomUUID()}`
  const solo = await db.account.create({
    data: { userId: soloUser, name: 'Only', type: 'CHECKING', institutionSchemaId: account.institutionSchemaId },
  })
  expect(await accountImpact(db, soloUser, solo.id)).toMatchObject({ blockers: [], pendingImport: false })
  await deleteAccount(db, soloUser, solo.id, await freshUpdatedAt(solo.id))
  expect(await db.account.findUnique({ where: { id: solo.id } })).toBeNull()
  expect(await db.account.count({ where: { userId: soloUser } })).toBe(0)
})

it('restrictive foreign keys refuse a direct delete of a referenced account', async () => {
  await db.importBatch.create({ data: { accountId: account.id, filename: 'export.csv', rowCount: 1 } })
  await expect(db.account.delete({ where: { id: account.id } })).rejects.toMatchObject({ code: 'P2003' })

  await addTransaction(spare.id)
  await expect(db.account.delete({ where: { id: spare.id } })).rejects.toMatchObject({ code: 'P2003' })
  expect(await db.account.findUnique({ where: { id: spare.id } })).not.toBeNull()
})

type Insert = (tx: Prisma.TransactionClient) => Promise<unknown>

// Poll until N backends are queued on the holder's row lock, so both racing
// transactions are genuinely contending before the lock is released.
async function waitUntilBlocked(holderPid: number, waiters: number) {
  // The second waiter waits on the first waiter, not the original holder.
  for (let attempt = 0; attempt < 80; attempt++) {
    const [{ blocked }] = await db.$queryRaw<{ blocked: number }[]>`
      SELECT count(*)::int AS blocked FROM pg_stat_activity
      WHERE datname = current_database() AND wait_event_type = 'Lock'
      AND (${holderPid} = ANY(pg_blocking_pids(pid)) OR pg_blocking_pids(pid) &&
        ARRAY(SELECT pid FROM pg_stat_activity WHERE ${holderPid} = ANY(pg_blocking_pids(pid))))`
    if (blocked >= waiters) return
    await new Promise(resolve => setTimeout(resolve, 25))
  }
  throw new Error(`Timed out waiting for ${waiters} transaction(s) blocked by pid ${holderPid}`)
}

async function race(startWriter: () => Promise<unknown>, countRefs: () => Promise<number>, writerFirst: boolean) {
  const locked = deferred(), release = deferred()
  let holderPid = 0
  const holder = db.$transaction(async tx => {
    await requireActiveAccount(tx, userId, account.id)
    const [{ pid }] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`
    holderPid = pid
    locked.resolve()
    await release.promise
  }, { timeout: 30_000 })
  await locked.promise

  const startDelete = async () => deleteAccount(db, userId, account.id, await freshUpdatedAt())

  const contenders: Promise<unknown>[] = []
  try {
    contenders.push(writerFirst ? startWriter() : startDelete())
    await waitUntilBlocked(holderPid, 1)
    contenders.push(writerFirst ? startDelete() : startWriter())
    await waitUntilBlocked(holderPid, 2)
  } finally {
    release.resolve()
    await Promise.allSettled([holder, ...contenders])
  }
  const [writerResult, deleteResult] = await Promise.allSettled(writerFirst ? contenders : contenders.reverse())
  if (writerFirst) {
    expect(writerResult.status).toBe('fulfilled')
    expect(deleteResult).toMatchObject({ status: 'rejected', reason: { status: 409, code: 'ACCOUNT_BLOCKED' } })
    expect(await db.account.findUnique({ where: { id: account.id } })).not.toBeNull()
    expect(await countRefs()).toBeGreaterThan(0)
  } else {
    expect(deleteResult.status).toBe('fulfilled')
    expect(writerResult).toMatchObject({ status: 'rejected', reason: { status: 404 } })
    expect(await db.account.findUnique({ where: { id: account.id } })).toBeNull()
    expect(await countRefs()).toBe(0)
  }
}

const activeWrite = (insert: Insert) => () => db.$transaction(async tx => {
  await requireActiveAccount(tx, userId, account.id)
  await insert(tx)
})

it.each([true, false])('import vs deletion (writer first: %s)', first => race(
  activeWrite(tx => tx.importBatch.create({ data: { accountId: account.id, filename: 'test.csv', rowCount: 0 } })),
  () => db.importBatch.count({ where: { accountId: account.id } }), first))
it.each([true, false])('bank session vs deletion (writer first: %s)', first => race(
  activeWrite(tx => tx.bankImportSession.create({ data: sessionData('QUEUED') })),
  () => db.bankImportSession.count({ where: { accountId: account.id } }), first))
it.each([true, false])('statement set vs deletion (writer first: %s)', first => race(
  () => createFinancialStatementsService(db).createSet(userId, {
    entityName: 'Test', fiscalYear: 2026, asOfDate: '2026-12-31', accountIds: [account.id],
  }),
  () => db.financialStatementSet.count({ where: { userId, accountIds: { has: account.id } } }), first))
it.each([true, false])('source statement evidence vs deletion (writer first: %s)', first => race(
  activeWrite(tx => tx.sourceStatementBatch.create({ data: sourceStatementBatchData() })),
  () => db.sourceStatementBatch.count({ where: { accountId: account.id } }), first))
