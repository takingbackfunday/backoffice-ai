import { randomUUID } from 'node:crypto'
import { PrismaPg } from '@prisma/adapter-pg'
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest'
import { PrismaClient, type Prisma } from '@/generated/prisma/client'
import { LIFETIME_MS, QUOTA, QUOTA_WINDOW_MS, readPayload as readVersionedPayload, type ProposalInput } from './policy'
import { ledgerChangeSets } from './service'
import { purgeDeadline } from './retention-policy'

// Only included by the opt-in config, which validates the explicit URL.
const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.LEDGER_CHANGE_SETS_TEST_DATABASE_URL! }) })
const date = new Date('2026-11-26T12:00:00.000Z')
const base = new Date('2026-11-28T12:00:00.000Z').getTime()
let now: number
const clock = () => new Date(now)
const sets = ledgerChangeSets(db, clock)

async function seed() {
  const token = randomUUID()
  const userId = `owner-${token}`, foreign = `other-${token}`
  const institution = await db.institutionSchema.create({ data: { name: 'Test institution', country: 'US', csvMapping: {} } })
  const account = (owner: string, name: string, currency: string) => db.account.create({
    data: { userId: owner, name, currency, type: 'CHECKING', institutionSchemaId: institution.id },
  })
  const [eur, usd, otherAccount] = await Promise.all([account(userId, 'EUR test', 'EUR'), account(userId, 'USD test', 'USD'), account(foreign, 'Foreign account', 'USD')])
  const project = (owner: string, name: string, isActive = true) => db.workspace.create({ data: { userId: owner, name, slug: name, type: 'OTHER', isActive } })
  const [target, inactive, foreignProject] = await Promise.all([project(userId, 'New project'), project(userId, 'Old project', false), project(foreign, 'Foreign project')])
  const group = await db.categoryGroup.create({ data: { userId, name: 'Expenses' } })
  const foreignGroup = await db.categoryGroup.create({ data: { userId: foreign, name: 'Other expenses' } })
  const category = (owner: string, groupId: string, name: string) => db.category.create({ data: { userId: owner, groupId, name } })
  const [travel, food, foreignCategory] = await Promise.all([category(userId, group.id, 'Travel'), category(userId, group.id, 'Food'), category(foreign, foreignGroup.id, 'Foreign category')])
  const [a, b, c, other] = ['a', 'b', 'c', 'other'].map(suffix => `${token}-${suffix}`)
  const transaction = (id: string, accountId: string, rest: Partial<Prisma.TransactionCreateManyInput>) => ({
    id, accountId, date, description: 'Sensitive full description', notes: 'Sensitive notes', amount: '-12.34',
    duplicateHash: id, tags: ['test'], rawData: { private: 'Sensitive bank payload' }, ...rest,
  })
  await db.transaction.createMany({ data: [
    transaction(a, eur.id, { category: '  ', workspaceId: inactive.id }),
    transaction(b, usd.id, { categoryId: food.id, category: 'Old legacy', amount: '4.20' }),
    transaction(c, eur.id, { categoryId: travel.id, workspaceId: target.id }),
    transaction(other, otherAccount.id, {}),
  ] })
  return { token, userId, foreign, eur, usd, target, inactive, travel, food, foreignCategory, foreignProject, a, b, c, other }
}

let f: Awaited<ReturnType<typeof seed>>
beforeEach(async () => { now = base; f = await seed() })
afterEach(() => vi.unstubAllEnvs())
afterAll(() => db.$disconnect())

function input(changes: ProposalInput['changes'] = { categoryId: f.travel.id, projectId: f.target.id }, transactionIds = [f.b, f.a, f.c]) {
  return { requestId: randomUUID(), transactionIds, changes }
}
function propose(args = input()) { return sets.propose(f.userId, args) }
function audit(id: string) { return db.ledgerChangeSet.findUniqueOrThrow({ where: { id } }) }
function ledger() { return db.transaction.findMany({ where: { account: { userId: f.userId } }, orderBy: { id: 'asc' } }) }
async function pending(args = input()) { return audit((await propose(args)).id) }
function decision(record: { id: string; reviewVersion: string }, action: 'apply' | 'discard' = 'apply') {
  return sets.resolve(f.userId, record.id, record.reviewVersion, action)
}

function readPayload(record: Parameters<typeof readVersionedPayload>[0]) {
  const payload = readVersionedPayload(record)
  if (payload.version !== 1) throw new Error('Expected the existing v1 contract')
  return payload
}

async function attributionFixture() {
  vi.stubEnv('CLOSE_VELOCITY_ENABLED', '1')
  const property = (name: string) => db.workspace.create({ data: { userId: f.userId, name, slug: name, type: 'PROPERTY' } })
  const [maple, oak] = await Promise.all([property('Maple'), property('Oakview')])
  await db.workspace.update({ where: { id: f.inactive.id }, data: { accountingRole: 'UNATTRIBUTED' } })
  await db.transaction.update({ where: { id: f.a }, data: { description: 'Maple work' } })
  await db.transaction.update({ where: { id: f.b }, data: { description: 'Oakview rent' } })
  const args = { requestId: randomUUID(), year: 2026, assignments: [
    { transactionId: f.b, targetWorkspaceId: oak.id }, { transactionId: f.a, targetWorkspaceId: maple.id },
  ] }
  return { args, maple, oak }
}

it('stores a grouped v2 attribution intent and retries approval without editing any other bookkeeping fields', async () => {
  const { args, maple, oak } = await attributionFixture()
  const before = await ledger()
  const proposal = await sets.proposeAttribution(f.userId, args)
  const stored = await audit(proposal.id)
  expect(readVersionedPayload(stored)).toMatchObject({ version: 2, groups: expect.arrayContaining([
    expect.objectContaining({ project: { id: maple.id, name: 'Maple' }, rows: [expect.objectContaining({ id: f.a, confidence: 'HIGH' })] }),
    expect.objectContaining({ project: { id: oak.id, name: 'Oakview' }, rows: [expect.objectContaining({ id: f.b, confidence: 'HIGH' })] }),
  ]) })
  expect(JSON.stringify(stored.payload)).not.toContain('Maple work')
  expect(await ledger()).toEqual(before)
  expect(await sets.proposeAttribution(f.userId, { ...args, assignments: [...args.assignments].reverse() })).toEqual(proposal)
  const receipt = await decision(stored)
  expect(receipt.status).toBe('applied')
  expect(await sets.proposeAttribution(f.userId, args)).toEqual(receipt)
  expect(await decision(stored)).toEqual(receipt)
  expect(await ledger()).toEqual([
    { ...before[0], workspaceId: maple.id, updatedAt: expect.any(Date) },
    { ...before[1], workspaceId: oak.id, updatedAt: expect.any(Date) }, before[2],
  ])
})

it('rejects a stale v2 batch without writing any selected rows or claiming the audit', async () => {
  const { args, oak } = await attributionFixture()
  const stored = await audit((await sets.proposeAttribution(f.userId, args)).id)
  await db.workspace.update({ where: { id: oak.id }, data: { accountingRole: 'PERSONAL' } })
  const before = await ledger()
  expect(await sets.review(f.userId, stored.id)).toMatchObject({ isStale: true })
  await expect(decision(stored)).rejects.toMatchObject({ status: 409 })
  expect(await ledger()).toEqual(before)
  expect(await audit(stored.id)).toEqual(stored)
})

it('rejects bill-linked rows at v2 staging and rejects invoice links added before approval', async () => {
  const { args } = await attributionFixture()
  const vendor = await db.vendor.create({ data: { userId: f.userId, name: 'Vendor' } })
  const workOrder = await db.workOrder.create({ data: { userId: f.userId, workspaceId: f.target.id, vendorId: vendor.id, title: 'Work order' } })
  const bill = await db.bill.create({ data: { userId: f.userId, workOrderId: workOrder.id, workspaceId: f.target.id, vendorId: vendor.id, amount: '12.34', issueDate: date, transactionId: f.a } })
  await expect(sets.proposeAttribution(f.userId, args)).rejects.toMatchObject({ status: 409, message: expect.stringContaining('linked') })
  expect(await db.ledgerChangeSet.count({ where: { userId: f.userId } })).toBe(0)
  await db.bill.update({ where: { id: bill.id }, data: { transactionId: null } })
  const stored = await audit((await sets.proposeAttribution(f.userId, args)).id)
  const { id: invoiceId } = await invoice()
  await db.invoicePayment.create({ data: { invoiceId, transactionId: f.b, amount: '4.20', paidDate: date } })
  const before = await ledger()
  await expect(decision(stored)).rejects.toMatchObject({ status: 409 })
  expect(await ledger()).toEqual(before)
  expect(await audit(stored.id)).toEqual(stored)
})

it('rolls back the real v2 project write and approval claim if a later destination fails CAS', async () => {
  const { args } = await attributionFixture()
  const stored = await audit((await sets.proposeAttribution(f.userId, args)).id)
  const payload = readVersionedPayload(stored)
  if (payload.version !== 2) throw new Error('Expected v2')
  const nextRowId = payload.groups[1].rows[0].id
  const before = await ledger()
  let updatedGroups = 0
  const instrumented = ledgerChangeSets({
    ledgerChangeSet: db.ledgerChangeSet,
    $transaction: (run, options) => db.$transaction(tx => run(new Proxy(tx, {
      get(target, key, receiver) {
        if (key !== 'transaction') return Reflect.get(target, key, receiver)
        return new Proxy(tx.transaction, {
          get(delegate, method, delegateReceiver) {
            if (method !== 'updateMany') return Reflect.get(delegate, method, delegateReceiver)
            return async (args: Prisma.TransactionUpdateManyArgs) => {
              const result = await tx.transaction.updateMany(args)
              if (++updatedGroups === 1) {
                expect(result.count).toBe(1)
                await tx.transaction.update({ where: { id: nextRowId }, data: { description: 'Injected stale row' } })
              }
              return result
            }
          },
        })
      },
    })), options),
  }, clock)
  await expect(instrumented.resolve(f.userId, stored.id, stored.reviewVersion, 'apply')).rejects.toMatchObject({ status: 409 })
  expect(updatedGroups).toBe(2)
  expect(await ledger()).toEqual(before)
  expect(await audit(stored.id)).toEqual(stored)
})

it('stages exact mixed before/after values, then atomically writes only approved fields and retains the immutable audit', async () => {
  const original = await ledger()
  const proposal = await propose()
  expect(proposal).toEqual({ id: expect.any(String), status: 'pending', selectedCount: 3, changedCount: 2,
    createdAt: clock().toISOString(), expiresAt: new Date(now + LIFETIME_MS).toISOString(), resolvedAt: null,
    reviewPath: `/transactions/change-sets/${proposal.id}` })
  const stored = await audit(proposal.id)
  const { rows, targets } = readPayload(stored)
  expect(targets).toEqual({ category: { id: f.travel.id, name: 'Travel' }, project: { id: f.target.id, name: 'New project' } })
  const after = { categoryId: f.travel.id, legacyCategory: null, workspaceId: f.target.id, categoryName: 'Travel', projectName: 'New project' }
  expect(rows).toEqual([
    { id: f.a, accountId: f.eur.id, accountName: 'EUR test', currency: 'EUR', date: date.toISOString(), amount: '-12.34',
      before: { categoryId: null, legacyCategory: '  ', workspaceId: f.inactive.id, categoryName: null, projectName: 'Old project' },
      after, fingerprint: expect.stringMatching(/^[a-f0-9]{64}$/) },
    { id: f.b, accountId: f.usd.id, accountName: 'USD test', currency: 'USD', date: date.toISOString(), amount: '4.20',
      before: { categoryId: f.food.id, legacyCategory: 'Old legacy', workspaceId: null, categoryName: 'Food', projectName: null },
      after, fingerprint: expect.stringMatching(/^[a-f0-9]{64}$/) },
  ])
  expect(JSON.stringify(stored.payload)).not.toContain('Sensitive')
  expect(await sets.review(f.userId, proposal.id)).toEqual({ summary: proposal, reviewVersion: stored.reviewVersion, rows, isStale: false })
  expect(await ledger()).toEqual(original)
  expect(await audit(proposal.id)).toEqual(stored)

  // Skipped rows are not revalidated or edited, even if they changed since proposal.
  const skipped = await db.transaction.update({ where: { id: f.c }, data: { workspaceId: null } })
  now += 1_000
  const applied = await decision(stored)
  expect(applied).toMatchObject({ status: 'applied', resolvedAt: clock().toISOString() })
  const changedAt = expect.any(Date)
  expect(await ledger()).toEqual([
    { ...original[0], categoryId: f.travel.id, category: null, workspaceId: f.target.id, updatedAt: changedAt },
    { ...original[1], categoryId: f.travel.id, category: null, workspaceId: f.target.id, updatedAt: changedAt },
    skipped,
  ])
  expect(await audit(stored.id)).toEqual({ ...stored, state: 'APPLIED', resolvedAt: clock(), resolvedByUserId: f.userId,
    purgeAt: purgeDeadline('APPLIED', clock()) })
  expect(await db.ledgerChangeSet.count({ where: { userId: f.userId, state: 'APPLIED' } })).toBe(1)
  await db.transaction.deleteMany({ where: { id: { in: [f.a, f.b] } } })
  expect(await sets.review(f.userId, stored.id)).toMatchObject({ rows, summary: applied })
})

it('clears category and exact legacy label without changing project, and clears project without changing category', async () => {
  const category = await pending(input({ categoryId: null }, [f.a]))
  const project = await pending(input({ projectId: null }, [f.c]))
  expect(readPayload(category).rows[0].after).toEqual({ categoryId: null, legacyCategory: null, workspaceId: f.inactive.id, categoryName: null, projectName: 'Old project' })
  expect(readPayload(project).rows[0].after).toEqual({ categoryId: f.travel.id, legacyCategory: null, workspaceId: null, categoryName: 'Travel', projectName: null })
  await decision(category)
  await decision(project)
  const [a, , c] = await ledger()
  expect(a).toMatchObject({ categoryId: null, category: null, workspaceId: f.inactive.id })
  expect(c).toMatchObject({ categoryId: f.travel.id, category: null, workspaceId: null })
  await db.transaction.update({ where: { id: f.a }, data: { category: '' } })
  const exactEmpty = await pending(input({ projectId: f.target.id }, [f.a]))
  expect(readPayload(exactEmpty).rows[0].before.legacyCategory).toBe('')
  expect(readPayload(exactEmpty).rows[0].after.legacyCategory).toBe('')
  await decision(exactEmpty)
  expect((await ledger())[0].category).toBe('')
})

it('rejects all-no-op and oversized proposals without storing them or touching ledger rows', async () => {
  await expect(propose(input(undefined, [f.c]))).rejects.toMatchObject({ status: 400, message: expect.stringContaining('would change') })
  await db.workspace.update({ where: { id: f.target.id }, data: { name: '🧪'.repeat(70_000) } })
  const original = await ledger()
  await expect(propose()).rejects.toMatchObject({ status: 400, message: expect.stringContaining('too large') })
  expect(await ledger()).toEqual(original)
  expect(await db.ledgerChangeSet.count({ where: { userId: f.userId } })).toBe(0)
})

it('rejects missing, foreign and inactive scope uniformly, including malformed existing relations', async () => {
  const unavailable = { status: 404, message: 'Record not found.' }
  for (const args of [input(undefined, [f.a, 'missing']), input(undefined, [f.a, f.other]),
    input({ projectId: f.inactive.id }), input({ projectId: f.foreignProject.id }), input({ projectId: 'missing' }),
    input({ categoryId: f.foreignCategory.id }), input({ categoryId: 'missing' })]) {
    await expect(propose(args)).rejects.toMatchObject(unavailable)
  }
  await db.transaction.update({ where: { id: f.c }, data: { workspaceId: f.foreignProject.id } })
  await expect(propose()).rejects.toMatchObject(unavailable)
  await db.transaction.update({ where: { id: f.c }, data: { workspaceId: f.target.id, categoryId: f.foreignCategory.id } })
  await expect(propose()).rejects.toMatchObject(unavailable)
  expect(await db.ledgerChangeSet.count({ where: { userId: f.userId } })).toBe(0)
})

async function invoice() {
  const client = await db.clientProfile.create({ data: { workspaceId: f.target.id } })
  return db.invoice.create({ data: { clientProfileId: client.id, invoiceNumber: `test-${f.token}`, dueDate: date } })
}

it('rejects a voided invoice payment, a dismissed suggestion, and a void bill, even on no-op selections', async () => {
  const { id: invoiceId } = await invoice()
  await db.invoicePayment.create({ data: { invoiceId, transactionId: f.a, amount: '12.34', paidDate: date, voidedAt: date } })
  await db.invoicePaymentSuggestion.create({ data: { invoiceId, userId: f.foreign, transactionId: f.b, confidence: 'high', reasoning: 'test', status: 'DISMISSED' } })
  const vendor = await db.vendor.create({ data: { userId: f.userId, name: 'Vendor' } })
  const workOrder = await db.workOrder.create({ data: { userId: f.userId, workspaceId: f.target.id, vendorId: vendor.id, title: 'Work order' } })
  await db.bill.create({ data: { userId: f.userId, workOrderId: workOrder.id, workspaceId: f.target.id, vendorId: vendor.id, amount: '4.20', issueDate: date, transactionId: f.c, status: 'VOID' } })
  for (const id of [f.a, f.b, f.c]) await expect(propose(input(undefined, [id]))).rejects.toMatchObject({ status: 404, message: 'Record not found.' })
})

it('blocks a link committed after staging and permits discard of the stale proposal', async () => {
  const stored = await pending()
  const before = await ledger()
  const { id: invoiceId } = await invoice()
  await db.invoicePayment.create({ data: { invoiceId, transactionId: f.b, amount: '4.20', paidDate: date } })
  expect(await sets.review(f.userId, stored.id)).toMatchObject({ isStale: true })
  await expect(decision(stored)).rejects.toMatchObject({ status: 409 })
  expect(await audit(stored.id)).toEqual(stored)
  expect(await ledger()).toEqual(before)
  expect(await decision(stored, 'discard')).toMatchObject({ status: 'discarded' })
  expect(await audit(stored.id)).toMatchObject({ resolvedByUserId: f.userId, state: 'DISCARDED' })
  expect(await ledger()).toEqual(before)
})

it('rolls back the real first write and audit claim when the second write fails its editability CAS', async () => {
  const stored = await pending()
  const before = await ledger()
  const { id: invoiceId } = await invoice()
  let observedFirstWrite = false
  const instrumented = ledgerChangeSets({
    ledgerChangeSet: db.ledgerChangeSet,
    $transaction: (run, options) => db.$transaction(tx => run(new Proxy(tx, {
      get(target, key, receiver) {
        if (key !== 'transaction') return Reflect.get(target, key, receiver)
        return new Proxy(tx.transaction, {
          get(delegate, method, delegateReceiver) {
            if (method !== 'updateMany') return Reflect.get(delegate, method, delegateReceiver)
            return async (args: Prisma.TransactionUpdateManyArgs) => {
              const result = await tx.transaction.updateMany(args)
              if (!observedFirstWrite) {
                expect(result.count).toBe(1)
                expect(args.where?.id).toBe(f.a)
                expect(await tx.ledgerChangeSet.findUnique({ where: { id: stored.id } })).toMatchObject({ state: 'APPLIED' })
                observedFirstWrite = true
                // Force the actual second SQL UPDATE to match zero protected rows.
                await tx.invoicePaymentSuggestion.create({ data: {
                  invoiceId, transactionId: f.b, userId: f.userId, confidence: 'high', reasoning: 'rollback fixture',
                } })
              }
              return result
            }
          },
        })
      },
    })), options),
  }, clock)
  await expect(instrumented.resolve(f.userId, stored.id, stored.reviewVersion, 'apply')).rejects.toMatchObject({ status: 409 })
  expect(observedFirstWrite).toBe(true)
  expect(await ledger()).toEqual(before)
  expect(await audit(stored.id)).toEqual(stored)
  expect(await db.invoicePaymentSuggestion.count({ where: { invoiceId } })).toBe(0)
})

it.each([
  ['amount', { amount: '80.00' }], ['date', { date: new Date('2026-11-27T12:00:00.000Z') }],
  ['full description', { description: 'Sensitive full description revised' }],
  ['category/legacy tuple', { category: 'revised' }],
] satisfies [string, Prisma.TransactionUncheckedUpdateInput][])('blocks an ordinary writer changing %s (even with the same updatedAt)', async (_field, data) => {
  const stored = await pending()
  const { updatedAt } = (await ledger())[1]
  await db.transaction.update({ where: { id: f.b }, data: { ...data, updatedAt } })
  const current = await ledger()
  expect(await sets.review(f.userId, stored.id)).toMatchObject({ isStale: true })
  await expect(decision(stored)).rejects.toMatchObject({ status: 409 })
  expect(await ledger()).toEqual(current)
  expect(await audit(stored.id)).toEqual(stored)
})

it.each(['category rename', 'project rename', 'archive', 'account currency'] as const)('invalidates the review on %s', async operation => {
  const stored = await pending()
  if (operation === 'category rename') await db.category.update({ where: { id: f.travel.id }, data: { name: 'New name' } })
  if (operation === 'project rename') await db.workspace.update({ where: { id: f.target.id }, data: { name: 'New name' } })
  if (operation === 'archive') await db.workspace.update({ where: { id: f.target.id }, data: { isActive: false } })
  if (operation === 'account currency') await db.account.update({ where: { id: f.eur.id }, data: { currency: 'GBP' } })
  expect(await sets.review(f.userId, stored.id)).toMatchObject({ isStale: true })
  await expect(decision(stored)).rejects.toMatchObject({ status: 409 })
  expect(await audit(stored.id)).toEqual(stored)
})

it('binds ownership and review digest and fails closed on an altered snapshot', async () => {
  const stored = await pending()
  const before = await ledger()
  const unknown = { status: 404, message: 'Record not found.' }
  await expect(sets.status(f.foreign, stored.id)).rejects.toMatchObject(unknown)
  await expect(sets.review(f.foreign, stored.id)).rejects.toMatchObject(unknown)
  await expect(sets.resolve(f.foreign, stored.id, stored.reviewVersion, 'apply')).rejects.toMatchObject(unknown)
  await expect(decision({ ...stored, reviewVersion: 'a'.repeat(64) })).rejects.toMatchObject({ status: 409 })
  const payload = readPayload(stored)
  payload.rows[0].accountName = 'Altered review text'
  await db.ledgerChangeSet.update({ where: { id: stored.id }, data: { payload } })
  await expect(sets.review(f.userId, stored.id)).rejects.toMatchObject({ status: 409 })
  await expect(decision(stored)).rejects.toMatchObject({ status: 409 })
  expect(await ledger()).toEqual(before)
  expect(await audit(stored.id)).toMatchObject({ state: 'PENDING', resolvedAt: null, resolvedByUserId: null })
})

it('converges concurrent same-key proposals, and retains the key at the exact expiry boundary', async () => {
  const args = input()
  const reordered = { ...args, requestId: args.requestId.toUpperCase() as typeof args.requestId, transactionIds: [f.c, ` ${f.a} `, f.b] }
  const [first, replay] = await Promise.all([propose(args), propose(reordered)])
  expect(first).toEqual(replay)
  expect(await db.ledgerChangeSet.count({ where: { userId: f.userId } })).toBe(1)
  const before = await ledger()
  const stored = await audit(first.id)
  now += LIFETIME_MS
  expect(await propose(args)).toEqual({ ...first, status: 'expired' })
  expect(await sets.status(f.userId, first.id)).toEqual({ ...first, status: 'expired' })
  await expect(decision(stored)).rejects.toMatchObject({ status: 410 })
  await expect(decision(stored, 'discard')).rejects.toMatchObject({ status: 410 })
  await expect(propose({ ...args, changes: { categoryId: null } })).rejects.toMatchObject({ status: 409, message: expect.stringContaining('already used') })
  expect(await ledger()).toEqual(before)
  expect(await audit(first.id)).toEqual(stored)
})

it('checks the deadline again immediately before claiming the proposal', async () => {
  const stored = await pending()
  const before = await ledger()
  const tick = vi.fn().mockReturnValueOnce(new Date(stored.expiresAt.getTime() - 1)).mockReturnValue(stored.expiresAt)
  const approachingDeadline = ledgerChangeSets(db, tick)
  await expect(approachingDeadline.resolve(f.userId, stored.id, stored.reviewVersion, 'apply')).rejects.toMatchObject({ status: 410 })
  expect(await ledger()).toEqual(before)
  expect(await audit(stored.id)).toEqual(stored)
})

it('enforces the rolling quota under concurrent inserts, including terminal and expired proposals', async () => {
  const originalArgs = input()
  const original = await pending(originalArgs)
  await decision(original, 'discard')
  for (let index = 1; index < QUOTA - 1; index++) await propose()
  now += LIFETIME_MS
  const args = input()
  const results = await Promise.allSettled([propose(args), propose()])
  expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1)
  expect(results).toContainEqual({ status: 'rejected', reason: expect.objectContaining({ status: 409, message: expect.stringContaining('Too many') }) })
  expect(await db.ledgerChangeSet.count({ where: { userId: f.userId } })).toBe(QUOTA)
  expect(await propose(originalArgs)).toMatchObject({ id: original.id, status: 'discarded' })
  now = base + QUOTA_WINDOW_MS
  expect(await propose()).toMatchObject({ status: 'pending' })
})

it('allows concurrent same-digest apply and post-expiry replay without a second write', async () => {
  const args = input()
  const stored = await pending(args)
  const [apply, replay] = await Promise.all([decision(stored), decision(stored)])
  expect(apply).toEqual(replay)
  expect(apply.status).toBe('applied')
  const auditReceipt = await audit(stored.id)
  const edited = await db.transaction.update({ where: { id: f.a }, data: { categoryId: f.food.id } })
  now += LIFETIME_MS
  expect(await decision(stored)).toEqual(apply)
  expect(await propose(args)).toEqual(apply)
  await expect(decision({ ...stored, reviewVersion: 'f'.repeat(64) })).rejects.toMatchObject({ status: 409 })
  await expect(decision(stored, 'discard')).rejects.toMatchObject({ status: 409 })
  expect(await audit(stored.id)).toEqual(auditReceipt)
  expect((await ledger())[0]).toEqual(edited)
})

it('arbitrates concurrent apply/discard with one terminal decision and a stable receipt', async () => {
  const original = await ledger()
  const stored = await pending()
  const results = await Promise.allSettled([decision(stored), decision(stored, 'discard')])
  const success = results.find(result => result.status === 'fulfilled')
  expect(success?.value.status).toMatch(/^(applied|discarded)$/)
  expect(results).toContainEqual({ status: 'rejected', reason: expect.objectContaining({ status: 409 }) })
  const receipt = await audit(stored.id)
  expect(receipt).toMatchObject({ resolvedAt: clock(), resolvedByUserId: f.userId })
  if (receipt.state === 'DISCARDED') expect(await ledger()).toEqual(original)
  else expect((await ledger()).slice(0, 2)).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: f.a, categoryId: f.travel.id, workspaceId: f.target.id }),
    expect.objectContaining({ id: f.b, categoryId: f.travel.id, workspaceId: f.target.id }),
  ]))
  now += LIFETIME_MS
  expect(await decision(stored, receipt.state === 'APPLIED' ? 'apply' : 'discard')).toEqual(success?.value)
  expect(await audit(stored.id)).toEqual(receipt)
})

it('serializes conflicting proposals without a partial write or a second audit decision', async () => {
  const first = await pending(input({ categoryId: f.travel.id }, [f.a, f.b]))
  const second = await pending(input({ projectId: f.target.id }, [f.a, f.b]))
  const results = await Promise.allSettled([decision(first), decision(second)])
  const applied = results.find(result => result.status === 'fulfilled')
  expect(applied?.value.status).toBe('applied')
  expect(results).toContainEqual({ status: 'rejected', reason: expect.objectContaining({ status: 409 }) })
  const winner = applied?.value.id === first.id ? first : second
  const loser = winner === first ? second : first
  expect(await audit(loser.id)).toEqual(loser)
  expect(await audit(winner.id)).toMatchObject({ state: 'APPLIED', resolvedByUserId: f.userId })
  expect(await db.ledgerChangeSet.count({ where: { userId: f.userId, state: 'APPLIED' } })).toBe(1)
  for (const [index, row] of (await ledger()).slice(0, 2).entries()) {
    const reviewed = readPayload(winner).rows[index]
    expect(row).toMatchObject({ id: reviewed.id, categoryId: reviewed.after.categoryId, category: reviewed.after.legacyCategory, workspaceId: reviewed.after.workspaceId })
  }
})

it('gives up on P2034 after three fresh attempts, without changing ledger or audit', async () => {
  const stored = await pending()
  const snapshot = await ledger()
  const reject = vi.fn(() => { throw Object.assign(new Error('fixture conflict'), { code: 'P2034' }) })
  const conflict = ledgerChangeSets({ ledgerChangeSet: db.ledgerChangeSet, $transaction: reject }, clock)
  await expect(conflict.resolve(f.userId, stored.id, stored.reviewVersion, 'apply')).rejects.toMatchObject({ status: 503 })
  expect(reject).toHaveBeenCalledTimes(3)
  expect(await ledger()).toEqual(snapshot)
  expect(await audit(stored.id)).toEqual(stored)
})

it('retires expired, discarded and applied snapshots at their own retention deadlines without ledger changes', async () => {
  now = Date.parse('2024-02-29T12:00:00.000Z')
  const expiryArgs = input()
  const expired = await pending(expiryArgs)
  const discarded = await pending()
  const applied = await pending()
  await decision(discarded, 'discard')
  await decision(applied)
  const before = await ledger()
  const marker = (requestId: string) => db.retiredLedgerChangeSetRequest.findUnique({ where: { userId_requestId: { userId: f.userId, requestId } } })
  const discardPurge = Date.parse('2024-03-30T12:00:00.000Z')
  const expiryPurge = Date.parse('2024-03-30T12:30:00.000Z')
  const applyPurge = Date.parse('2025-02-28T12:00:00.000Z')
  expect((await audit(discarded.id)).purgeAt.getTime()).toBe(discardPurge)
  expect(expired.purgeAt.getTime()).toBe(expiryPurge)
  expect((await audit(applied.id)).purgeAt.getTime()).toBe(applyPurge)

  now = discardPurge - 1
  expect(await sets.retireDue()).toMatchObject({ retired: 0 })
  now = discardPurge
  expect(await sets.retireDue()).toMatchObject({ retired: 1 })
  expect(await marker(discarded.requestId)).toEqual({ userId: f.userId, requestId: discarded.requestId })
  expect(await sets.status(f.userId, expired.id)).toMatchObject({ status: 'expired' })

  now = expiryPurge
  await expect(propose(expiryArgs)).rejects.toMatchObject({ status: 410, message: expect.stringContaining('retired') })
  await expect(sets.review(f.userId, expired.id)).rejects.toMatchObject({ status: 404 })
  const parallel = await Promise.all([sets.retireDue(), sets.retireDue()])
  expect(parallel.map(x => x.retired).sort()).toEqual([0, 1])
  expect(await marker(expired.requestId)).toEqual({ userId: f.userId, requestId: expired.requestId })
  await expect(propose(expiryArgs)).rejects.toMatchObject({ status: 410 })
  await expect(propose({ ...expiryArgs, changes: { categoryId: null } })).rejects.toMatchObject({ status: 410 })

  now = applyPurge - 1
  expect(await sets.status(f.userId, applied.id)).toMatchObject({ status: 'applied' })
  expect(await sets.retireDue()).toMatchObject({ retired: 0 })
  now = applyPurge
  expect(await sets.retireDue()).toMatchObject({ retired: 1 })
  expect(await sets.retireDue()).toEqual({ retired: 0, mayHaveMore: false })
  expect(await marker(applied.requestId)).toEqual({ userId: f.userId, requestId: applied.requestId })
  expect(await db.ledgerChangeSet.count({ where: { userId: f.userId } })).toBe(0)
  expect(await ledger()).toEqual(before)
})

it('limits each retirement transaction to 100 due snapshots', async () => {
  now = Date.parse('2023-01-01T12:00:00.000Z')
  const seed = await pending()
  // These fixture rows are used only to test the sweeper's batch, not approval.
  const payload = readPayload(seed)
  await db.ledgerChangeSet.createMany({ data: Array.from({ length: 100 }, () => ({ ...seed, payload, id: randomUUID(), requestId: randomUUID() })) })
  now = seed.purgeAt.getTime()
  expect(await sets.retireDue()).toEqual({ retired: 100, mayHaveMore: true })
  expect(await sets.retireDue()).toEqual({ retired: 1, mayHaveMore: false })
  expect(await db.retiredLedgerChangeSetRequest.count({ where: { userId: f.userId } })).toBe(101)
})

it('rolls back snapshot deletion if marker insertion fails', async () => {
  now = Date.parse('2022-01-01T12:00:00.000Z')
  const snapshot = await pending()
  const key = { userId: f.userId, requestId: snapshot.requestId }
  await db.retiredLedgerChangeSetRequest.create({ data: key })
  now = snapshot.purgeAt.getTime()
  await expect(sets.retireDue()).rejects.toMatchObject({ code: 'P2002' })
  expect(await audit(snapshot.id)).toEqual(snapshot)
  await db.retiredLedgerChangeSetRequest.delete({ where: { userId_requestId: key } })
  expect(await sets.retireDue()).toEqual({ retired: 1, mayHaveMore: false })
})

it('erases only the verified owner’s C2 records, including pending snapshots and retired request IDs', async () => {
  const snapshot = await pending()
  const markerId = randomUUID()
  const otherArgs = input({ projectId: null, categoryId: f.foreignCategory.id }, [f.other])
  const other = await sets.propose(f.foreign, { ...otherArgs, requestId: snapshot.requestId })
  await db.retiredLedgerChangeSetRequest.createMany({ data: [
    { userId: f.userId, requestId: markerId }, { userId: f.foreign, requestId: markerId },
  ] })
  const before = await ledger()
  await expect(sets.eraseOwner('')).rejects.toThrow('Expected an exact owner ID.')
  expect(await sets.eraseOwner(f.userId)).toEqual({ snapshots: 1, markers: 1 })
  expect(await sets.eraseOwner(f.userId)).toEqual({ snapshots: 0, markers: 0 })
  await expect(sets.status(f.userId, snapshot.id)).rejects.toMatchObject({ status: 404 })
  await expect(sets.status(f.foreign, other.id)).resolves.toMatchObject({ status: 'pending' })
  expect(await db.retiredLedgerChangeSetRequest.findMany({ where: { requestId: markerId } })).toEqual([{ userId: f.foreign, requestId: markerId }])
  expect(await ledger()).toEqual(before)
})
