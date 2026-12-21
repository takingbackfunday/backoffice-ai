import { randomUUID } from 'node:crypto'
import { PrismaPg } from '@prisma/adapter-pg'
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest'
import { PrismaClient, type Prisma } from '@/generated/prisma/client'
import { allocationBatchService } from './allocation-batches'

const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.ALLOCATION_BATCH_TEST_DATABASE_URL! }) })
const service = allocationBatchService(db)
const date = new Date('2026-11-26')

async function seed() {
  const userId = `owner-${randomUUID()}`
  const institution = await db.institutionSchema.create({ data: { name: 'Test institution', country: 'US', csvMapping: {} } })
  const account = await db.account.create({ data: { userId, name: 'Test checking', currency: 'USD', type: 'CHECKING', institutionSchemaId: institution.id } })
  const project = await db.project.create({ data: { userId, name: 'Rental', slug: 'test-rental', type: 'PROPERTY' } })
  const group = await db.categoryGroup.create({ data: { userId, name: 'Expenses', taxType: 'expense' } })
  const category = await db.category.create({ data: { userId, groupId: group.id, name: 'Insurance' } })
  const close = await db.taxClose.create({ data: { userId, taxYear: 2026, accountIds: [account.id], filingOwner: 'Fixture owner' } })
  const rows = await Promise.all(['-12.34', '2.50'].map(amount => db.transaction.create({ data: {
    accountId: account.id, duplicateHash: randomUUID(), projectId: project.id, categoryId: category.id,
    date, amount, description: 'Fixture transaction', rawData: {},
  } })))
  return { userId, accountId: account.id, closeId: close.id, rows, categoryId: category.id, projectId: project.id }
}

let fixture: Awaited<ReturnType<typeof seed>>
beforeEach(async () => { vi.stubEnv('CLOSE_VELOCITY_ENABLED', '1'); fixture = await seed() })
afterEach(() => vi.unstubAllEnvs())
afterAll(() => db.$disconnect())

const args = () => ({ closeId: fixture.closeId, requestId: randomUUID(), selection: fixture.rows.map(row => row.id) })
const history = () => db.allocationSet.findMany({ where: { closeId: fixture.closeId }, include: { lines: true }, orderBy: [{ transactionId: 'asc' }, { version: 'asc' }] })
const audit = (id: string) => db.allocationBatch.findUniqueOrThrow({ where: { id } })
async function stage(input: Parameters<typeof service.propose>[1] = args()) { return audit((await service.propose(fixture.userId, input)).id) }
function resolve(record: Awaited<ReturnType<typeof stage>>, action: 'apply' | 'discard' | 'revert' = 'apply') {
  return service.resolve(fixture.userId, fixture.closeId, record.id, record.reviewVersion, action)
}

async function foreignProject() {
  const userId = `foreign-${randomUUID()}`
  return db.project.create({ data: { userId, name: 'Foreign synthetic', slug: `foreign-${randomUUID()}`, type: 'PROPERTY' } })
}

async function excludedCategory() {
  const group = await db.categoryGroup.create({ data: { userId: fixture.userId, name: 'Non-deductible', taxType: 'non_deductible' } })
  return db.category.create({ data: { userId: fixture.userId, groupId: group.id, name: 'Excluded fixture' } })
}

async function syntheticTransaction(data: { amount: string; projectId?: string | null; categoryId?: string | null }) {
  return db.transaction.create({ data: { accountId: fixture.accountId, duplicateHash: randomUUID(), date,
    description: 'Synthetic batch fixture', rawData: {}, ...data } })
}

const payloadRows = (record: Awaited<ReturnType<typeof stage>>) =>
  (record.payload as { rows: { sourceFingerprint: unknown[]; predecessorId: string | null }[] }).rows

// Both lines land in one transaction so the deferred split-sum guard only
// ever validates the final state.
async function createSplits(transactionId: string, lines: { amount: string; categoryId: string | null; projectId: string | null }[]) {
  return db.$transaction(async tx => {
    for (const [sortOrder, line] of lines.entries()) {
      await tx.transactionSplit.create({ data: { transactionId, userId: fixture.userId, sortOrder, ...line } })
    }
    return tx.transactionSplit.findMany({ where: { transactionId }, orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }] })
  })
}

it('stores only an intent, applies once, and reverts using unresolved successors', async () => {
  const input = args()
  const record = await stage(input)
  expect(await history()).toEqual([])
  expect(await service.propose(fixture.userId, { ...input, selection: [...input.selection].reverse() })).toMatchObject({ id: record.id, status: 'pending' })
  await expect(service.propose(fixture.userId, { ...input, selection: input.selection.slice(0, 1) })).rejects.toMatchObject({ status: 409 })
  expect(await resolve(record)).toMatchObject({ status: 'applied', groups: expect.arrayContaining([expect.objectContaining({ offset: true, signedAmount: '2.50' })]) })
  expect(await resolve(record)).toMatchObject({ status: 'applied' })
  expect(await service.propose(fixture.userId, input)).toMatchObject({ status: 'applied' })
  expect((await history()).map(set => [set.version, set.batchId, set.isActive])).toEqual([[1, record.id, true], [1, record.id, true]])
  expect(await resolve(record, 'revert')).toMatchObject({ status: 'reverted' })
  expect(await resolve(record, 'revert')).toMatchObject({ status: 'reverted' })
  for (const row of fixture.rows) {
    const [old, next] = (await history()).filter(set => set.transactionId === row.id)
    expect(old).toMatchObject({ isActive: false, supersededById: next.id, idempotencyKey: `${input.requestId}:${row.id}` })
    expect(next).toMatchObject({ isActive: true, version: 2, lines: [expect.objectContaining({ treatment: 'UNRESOLVED', amount: row.amount })] })
  }
})

it('restores stale predecessor lines exactly without undoing rows subsequently edited by the owner', async () => {
  const row = fixture.rows[0]
  const prior = await db.allocationSet.create({ data: { userId: fixture.userId, closeId: fixture.closeId, transactionId: row.id,
    currency: 'USD', sourceAmount: row.amount, derivedCategoryId: 'old-category', lines: { create: {
      userId: fixture.userId, amount: row.amount, treatment: 'EXCLUDED', evidenceRef: 'fixture-only',
    } } } })
  const record = await stage()
  await resolve(record)
  const later = fixture.rows[1]
  const applied = (await history()).find(set => set.transactionId === later.id)!
  await db.$transaction(async tx => {
    const edited = await tx.allocationSet.create({ data: { userId: fixture.userId, closeId: fixture.closeId, transactionId: later.id,
      currency: 'USD', sourceAmount: later.amount, version: 2, lines: { create: { userId: fixture.userId, amount: later.amount, treatment: 'EXPENSE' } } } })
    await tx.allocationSet.update({ where: { id: applied.id }, data: { isActive: false, supersededById: edited.id } })
  })
  await resolve(record, 'revert')
  const results = await history()
  expect(results.find(set => set.id === prior.id)?.isActive).toBe(false)
  expect(results.find(set => set.transactionId === row.id && set.isActive)).toMatchObject({ version: 3, derivedCategoryId: 'old-category',
    lines: [expect.objectContaining({ treatment: 'EXCLUDED', evidenceRef: 'fixture-only' })] })
  expect(results.find(set => set.transactionId === later.id && set.isActive)).toMatchObject({ version: 2 })
})

it('retires expired, discarded, applied, and reverted snapshots at their deadlines without changing allocation history', async () => {
  let now = new Date('2020-12-04T00:00:00Z')
  const timed = allocationBatchService(db, () => now)
  async function stageRow(index: number) {
    const input = { ...args(), selection: [fixture.rows[index].id] }
    return { input, record: await audit((await timed.propose(fixture.userId, input)).id) }
  }
  const proposals = []
  for (let i = 0; i < 6; i++) proposals.push(await stageRow(i % 2))
  const [pending, discarded, applied, reverted, future, otherKind] = proposals
  const act = ({ record }: typeof applied, action: 'apply' | 'discard' | 'revert') => timed.resolve(fixture.userId, fixture.closeId, record.id, record.reviewVersion, action)
  await act(discarded, 'discard')
  await act(applied, 'apply')
  await act(reverted, 'apply')
  now = new Date('2020-12-04T00:01:00Z')
  await act(reverted, 'revert')
  const deadlines = await Promise.all(proposals.slice(0, 4).map(({ record }) => audit(record.id)))
  expect(deadlines.map(row => row.purgeAt.toISOString())).toEqual([
    '2021-01-03T00:30:00.000Z', '2021-01-03T00:00:00.000Z', '2021-12-04T00:00:00.000Z', '2021-12-04T00:01:00.000Z',
  ])
  now = new Date('2021-12-04T00:01:00Z')
  await db.allocationBatch.update({ where: { id: future.record.id }, data: { purgeAt: new Date(now.getTime() + 1) } })
  await db.allocationBatch.update({ where: { id: otherKind.record.id }, data: { kind: 'MOVEMENT' } })
  const before = await history()
  await expect(timed.review(fixture.userId, fixture.closeId, pending.record.id)).rejects.toMatchObject({ status: 404 })
  await expect(act(applied, 'revert')).rejects.toMatchObject({ status: 404 })
  await expect(timed.propose(fixture.userId, discarded.input)).rejects.toMatchObject({ status: 410 })
  vi.stubEnv('CLOSE_VELOCITY_ENABLED', '0')
  // Concurrent workers commit each retirement at most once.
  const results = await Promise.all([timed.retireDue(), timed.retireDue()])
  expect(results.map(result => result.retired).sort()).toEqual([0, 4])
  expect(await db.allocationBatch.count({ where: { userId: fixture.userId } })).toBe(2)
  expect(await db.retiredAllocationBatchRequest.count({ where: { userId: fixture.userId } })).toBe(4)
  expect(await history()).toEqual(before)
  vi.stubEnv('CLOSE_VELOCITY_ENABLED', '1')
  for (const { input, record } of proposals.slice(0, 4)) {
    await expect(timed.propose(fixture.userId, input)).rejects.toMatchObject({ status: 410 })
    await expect(timed.review(fixture.userId, fixture.closeId, record.id)).rejects.toMatchObject({ status: 404 })
  }
  await expect(timed.propose(fixture.userId, { ...pending.input, requestId: pending.input.requestId.toUpperCase(), selection: [fixture.rows[1].id] })).rejects.toMatchObject({ status: 410 })
  await expect(timed.propose('foreign', pending.input)).rejects.toMatchObject({ status: 404 })
})

it('rolls back snapshot removal if writing a retired request marker fails', async () => {
  const input = args()
  const old = allocationBatchService(db, () => new Date('2018-01-01T00:00:00Z'))
  const record = await audit((await old.propose(fixture.userId, input)).id)
  const timed = allocationBatchService(db, () => record.purgeAt)
  await db.retiredAllocationBatchRequest.create({ data: { userId: record.userId, requestId: record.requestId } })
  await expect(timed.retireDue()).rejects.toThrow()
  expect(await audit(record.id)).toEqual(record)
  await db.retiredAllocationBatchRequest.delete({ where: { userId_requestId: { userId: record.userId, requestId: record.requestId } } })
  expect(await timed.retireDue()).toEqual({ retired: 1, mayHaveMore: false })
})

it('rejects a stale row or foreign ID before writing any allocations or changing the intent', async () => {
  const record = await stage()
  await db.transaction.update({ where: { id: fixture.rows[1].id }, data: { projectId: null } })
  expect(await service.review(fixture.userId, fixture.closeId, record.id)).toMatchObject({ isStale: true })
  await expect(resolve(record)).rejects.toMatchObject({ status: 409 })
  await expect(service.review('foreign', fixture.closeId, record.id)).rejects.toMatchObject({ status: 404 })
  await expect(service.propose(fixture.userId, { ...args(), selection: [randomUUID()] })).rejects.toMatchObject({ status: 404 })
  expect(await history()).toEqual([])
  expect(await audit(record.id)).toEqual(record)
  expect(await resolve(record, 'discard')).toMatchObject({ status: 'discarded' })
})

it('uses a fresh Serializable transaction after P2034 and a driver commit conflict', async () => {
  const record = await stage()
  let attempts = 0
  const transaction = (<T>(fn: (tx: Prisma.TransactionClient) => Promise<T>, options?: { isolationLevel?: Prisma.TransactionIsolationLevel; timeout?: number }) => {
    expect(options?.isolationLevel).toBe('Serializable')
    if (++attempts === 1) throw Object.assign(new Error('test serialization failure'), { code: 'P2034' })
    if (attempts === 2) throw Object.assign(new Error('test commit failure', { cause: { originalCode: '40001' } }), { name: 'DriverAdapterError' })
    return db.$transaction(fn, options)
  }) as typeof db.$transaction
  const instrumented = allocationBatchService({ $transaction: transaction })
  expect(await instrumented.resolve(fixture.userId, fixture.closeId, record.id, record.reviewVersion, 'apply')).toMatchObject({ status: 'applied' })
  expect(attempts).toBe(3)
})

it('resolves filing owners from stored propertyOwners, with a call-time ownerMap overriding them', async () => {
  await db.taxClose.update({ where: { id: fixture.closeId }, data: {
    filingOwner: null, propertyOwners: { [fixture.projectId]: 'Stored owner' },
  } })
  const stored = await stage()
  await resolve(stored)
  const storedSets = await history()
  expect(storedSets.map(set => set.lines[0]?.filingOwner)).toEqual(['Stored owner', 'Stored owner'])

  const accountId = (await db.transaction.findUniqueOrThrow({ where: { id: fixture.rows[0].id }, select: { accountId: true } })).accountId
  const extra = await Promise.all(['-3.00', '4.00'].map(amount => db.transaction.create({ data: {
    accountId,
    duplicateHash: randomUUID(), projectId: fixture.projectId, categoryId: fixture.categoryId,
    date, amount, description: 'Fixture transaction', rawData: {},
  } })))
  const overridden = await stage({ closeId: fixture.closeId, requestId: randomUUID(),
    selection: extra.map(row => row.id), ownerMap: { [fixture.projectId]: 'Override owner' } })
  await resolve(overridden)
  const overriddenSets = (await history()).filter(set => extra.some(row => row.id === set.transactionId) && set.isActive)
  expect(overriddenSets.map(set => set.lines[0]?.filingOwner)).toEqual(['Override owner', 'Override owner'])
})

it('rejects an excluded row whose scalar project is unverified', async () => {
  const foreign = await foreignProject()
  const excluded = await excludedCategory()
  const tx = await syntheticTransaction({ amount: '-9.99', projectId: foreign.id, categoryId: excluded.id })
  await expect(service.propose(fixture.userId, { closeId: fixture.closeId, requestId: randomUUID(), selection: [tx.id] }))
    .rejects.toMatchObject({ status: 404 })
  expect(await db.allocationBatch.count({ where: { userId: fixture.userId } })).toBe(0)
  expect((await history()).filter(set => set.transactionId === tx.id)).toEqual([])
})

it('rejects a foreign split project, then applies excluded split rows with exact split identity once owned', async () => {
  const foreign = await foreignProject()
  const excluded = await excludedCategory()
  const tx = await syntheticTransaction({ amount: '-100.00', projectId: fixture.projectId, categoryId: null })
  const splits = await createSplits(tx.id, [
    { amount: '-60.00', categoryId: excluded.id, projectId: foreign.id },
    { amount: '-40.00', categoryId: excluded.id, projectId: fixture.projectId },
  ])
  await expect(service.propose(fixture.userId, { closeId: fixture.closeId, requestId: randomUUID(), selection: [tx.id] }))
    .rejects.toMatchObject({ status: 404 })
  expect(await db.allocationBatch.count({ where: { userId: fixture.userId } })).toBe(0)

  await db.transactionSplit.update({ where: { id: splits[0].id }, data: { projectId: fixture.projectId } })
  const record = await stage({ closeId: fixture.closeId, requestId: randomUUID(), selection: [tx.id] })
  expect(new Set(payloadRows(record).map(row => row.sourceFingerprint[8]))).toEqual(new Set(splits.map(split => split.id)))
  await resolve(record)
  const applied = (await history()).filter(set => set.transactionId === tx.id)
  expect(applied).toHaveLength(1)
  expect(applied[0]).toMatchObject({ derivedCategoryId: null, derivedProjectId: null })
  expect(applied[0].lines).toHaveLength(2)
  expect(new Set(applied[0].lines.map(line => line.splitId))).toEqual(new Set(splits.map(split => split.id)))
  expect(applied[0].lines.every(line => line.treatment === 'EXCLUDED' && line.projectId === null)).toBe(true)
})

it('rejects a split row owned by another user at propose and at apply without writes', async () => {
  const tx = await syntheticTransaction({ amount: '-100.00', projectId: fixture.projectId, categoryId: fixture.categoryId })
  const splits = await createSplits(tx.id, [
    { amount: '-60.00', categoryId: fixture.categoryId, projectId: fixture.projectId },
    { amount: '-40.00', categoryId: fixture.categoryId, projectId: fixture.projectId },
  ])
  const foreignUserId = `foreign-${randomUUID()}`
  await db.transactionSplit.update({ where: { id: splits[1].id }, data: { userId: foreignUserId } })
  await expect(service.propose(fixture.userId, { closeId: fixture.closeId, requestId: randomUUID(), selection: [tx.id] }))
    .rejects.toMatchObject({ status: 404 })
  expect((await history()).filter(set => set.transactionId === tx.id)).toEqual([])

  await db.transactionSplit.update({ where: { id: splits[1].id }, data: { userId: fixture.userId } })
  const record = await stage({ closeId: fixture.closeId, requestId: randomUUID(), selection: [tx.id] })
  await db.transactionSplit.update({ where: { id: splits[0].id }, data: { userId: foreignUserId } })
  await expect(resolve(record)).rejects.toMatchObject({ status: 409 })
  expect(await audit(record.id)).toMatchObject({ state: 'PENDING' })
  expect((await history()).filter(set => set.transactionId === tx.id)).toEqual([])
})

it('rejects revert when the predecessor derived project alone is foreign', async () => {
  const foreign = await foreignProject()
  const row = fixture.rows[0]
  const prior = await db.allocationSet.create({ data: { userId: fixture.userId, closeId: fixture.closeId, transactionId: row.id,
    currency: 'USD', sourceAmount: row.amount, derivedProjectId: foreign.id, sourceSplitRevision: 99,
    lines: { create: { userId: fixture.userId, amount: row.amount, treatment: 'EXCLUDED', projectId: null } } } })
  const record = await stage({ closeId: fixture.closeId, requestId: randomUUID(), selection: [row.id] })
  await resolve(record)
  const before = await history()
  await expect(resolve(record, 'revert')).rejects.toMatchObject({ status: 409 })
  expect(await audit(record.id)).toMatchObject({ state: 'APPLIED' })
  expect(await history()).toEqual(before)
  expect((await history()).find(set => set.id === prior.id)).toMatchObject({ isActive: false })
})

it('rejects revert when a predecessor line project alone is foreign', async () => {
  const foreign = await foreignProject()
  const row = fixture.rows[0]
  const prior = await db.allocationSet.create({ data: { userId: fixture.userId, closeId: fixture.closeId, transactionId: row.id,
    currency: 'USD', sourceAmount: row.amount, sourceSplitRevision: 99,
    lines: { create: { userId: fixture.userId, amount: row.amount, treatment: 'EXCLUDED', projectId: foreign.id } } } })
  const record = await stage({ closeId: fixture.closeId, requestId: randomUUID(), selection: [row.id] })
  await resolve(record)
  const before = await history()
  await expect(resolve(record, 'revert')).rejects.toMatchObject({ status: 409 })
  expect(await audit(record.id)).toMatchObject({ state: 'APPLIED' })
  expect(await history()).toEqual(before)
  expect((await history()).find(set => set.id === prior.id)).toMatchObject({ isActive: false })
})

it('rejects revert when an applied source transaction is no longer owned', async () => {
  const row = fixture.rows[0]
  const record = await stage({ closeId: fixture.closeId, requestId: randomUUID(), selection: [row.id] })
  await resolve(record)
  const institution = await db.institutionSchema.create({ data: { name: 'Foreign institution', country: 'US', csvMapping: {} } })
  const foreignAccount = await db.account.create({ data: {
    userId: `foreign-${randomUUID()}`, name: 'Foreign checking', currency: 'USD', type: 'CHECKING', institutionSchemaId: institution.id,
  } })
  await db.transaction.update({ where: { id: row.id }, data: { accountId: foreignAccount.id } })
  const before = await history()
  await expect(resolve(record, 'revert')).rejects.toMatchObject({ status: 409 })
  expect(await audit(record.id)).toMatchObject({ state: 'APPLIED' })
  expect(await history()).toEqual(before)
})

it('rejects revert when an applied source transaction is missing', async () => {
  const row = fixture.rows[0]
  const record = await stage({ closeId: fixture.closeId, requestId: randomUUID(), selection: [row.id] })
  await resolve(record)
  await db.transaction.delete({ where: { id: row.id } })
  const before = await history()
  await expect(resolve(record, 'revert')).rejects.toMatchObject({ status: 409 })
  expect(await audit(record.id)).toMatchObject({ state: 'APPLIED' })
  expect(await history()).toEqual(before)
})

it('restores split predecessors only when current split identity still matches exactly', async () => {
  const tx = await syntheticTransaction({ amount: '-100.00', projectId: fixture.projectId, categoryId: fixture.categoryId })
  const splits = await createSplits(tx.id, [
    { amount: '-60.00', categoryId: fixture.categoryId, projectId: fixture.projectId },
    { amount: '-40.00', categoryId: fixture.categoryId, projectId: fixture.projectId },
  ])
  await db.allocationSet.create({ data: { userId: fixture.userId, closeId: fixture.closeId, transactionId: tx.id,
    currency: 'USD', sourceAmount: '-100.00', sourceSplitRevision: 99,
    lines: { create: splits.map((split, sortOrder) => ({
      userId: fixture.userId, amount: split.amount, treatment: 'EXPENSE' as const, projectId: fixture.projectId,
      splitId: split.id, sortOrder,
    })) } } })
  const record = await stage({ closeId: fixture.closeId, requestId: randomUUID(), selection: [tx.id] })
  await resolve(record)

  const replacementId = `replacement-${randomUUID()}`
  await db.transactionSplit.update({ where: { id: splits[0].id }, data: { id: replacementId } })
  const before = await history()
  await expect(resolve(record, 'revert')).rejects.toMatchObject({ status: 409 })
  expect(await audit(record.id)).toMatchObject({ state: 'APPLIED' })
  expect(await history()).toEqual(before)

  await db.transactionSplit.update({ where: { id: replacementId }, data: { id: splits[0].id } })
  await resolve(record, 'revert')
  const restored = (await history()).filter(set => set.transactionId === tx.id && set.isActive)
  expect(restored).toHaveLength(1)
  expect(new Set(restored[0].lines.map(line => line.splitId))).toEqual(new Set(splits.map(split => split.id)))
  expect(restored[0].lines.every(line => line.projectId === fixture.projectId)).toBe(true)
  const bySplit = new Map(restored[0].lines.map(line => [line.splitId, Number(line.amount)]))
  expect(bySplit.get(splits[0].id)).toBe(-60)
  expect(bySplit.get(splits[1].id)).toBe(-40)
})

it('restores a legacy transaction-level predecessor over a split row when the parent sum matches', async () => {
  const tx = await syntheticTransaction({ amount: '-100.00', projectId: fixture.projectId, categoryId: fixture.categoryId })
  await createSplits(tx.id, [
    { amount: '-60.00', categoryId: fixture.categoryId, projectId: fixture.projectId },
    { amount: '-40.00', categoryId: fixture.categoryId, projectId: fixture.projectId },
  ])
  await db.allocationSet.create({ data: { userId: fixture.userId, closeId: fixture.closeId, transactionId: tx.id,
    currency: 'USD', sourceAmount: '-100.00', sourceSplitRevision: 99,
    lines: { create: { userId: fixture.userId, amount: '-100.00', treatment: 'EXPENSE', projectId: fixture.projectId } } } })
  const record = await stage({ closeId: fixture.closeId, requestId: randomUUID(), selection: [tx.id] })
  await resolve(record)
  await resolve(record, 'revert')
  const restored = (await history()).filter(set => set.transactionId === tx.id && set.isActive)
  expect(restored).toHaveLength(1)
  expect(restored[0].lines).toHaveLength(1)
  expect(restored[0].lines[0]).toMatchObject({ treatment: 'EXPENSE', projectId: fixture.projectId, splitId: null })
  expect(Number(restored[0].lines[0].amount)).toBe(-100)
})

it('fails review and apply after historical ownership loss without rewriting sealed history', async () => {
  const row = fixture.rows[0]
  const record = await stage({ closeId: fixture.closeId, requestId: randomUUID(), selection: [row.id] })
  const sealed = await audit(record.id)
  const foreignUserId = `foreign-${randomUUID()}`
  await db.project.update({ where: { id: fixture.projectId }, data: { userId: foreignUserId } })
  await expect(service.review(fixture.userId, fixture.closeId, record.id)).rejects.toMatchObject({ status: 404 })
  await expect(resolve(record)).rejects.toMatchObject({ status: 409 })
  expect(await audit(record.id)).toMatchObject({ state: 'PENDING', reviewVersion: sealed.reviewVersion })
  expect((await audit(record.id)).payload).toEqual(sealed.payload)
  expect((await history()).filter(set => set.transactionId === row.id)).toEqual([])

  await db.project.update({ where: { id: fixture.projectId }, data: { userId: fixture.userId } })
  await expect(service.review(fixture.userId, fixture.closeId, record.id)).resolves.toMatchObject({ isStale: false })
  await resolve(record)
  const appliedHistory = await history()
  await db.project.update({ where: { id: fixture.projectId }, data: { userId: foreignUserId } })
  await expect(service.review(fixture.userId, fixture.closeId, record.id)).rejects.toMatchObject({ status: 404 })
  expect(await audit(record.id)).toMatchObject({ state: 'APPLIED', reviewVersion: sealed.reviewVersion })
  expect((await audit(record.id)).payload).toEqual(sealed.payload)
  expect(await history()).toEqual(appliedHistory)
})
