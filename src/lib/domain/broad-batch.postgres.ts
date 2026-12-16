import { randomUUID } from 'node:crypto'
import { afterAll, expect, it } from 'vitest'
import { db, owner } from './postgres-fixture'
import { AssignmentBatchChoicesSchema, AssignmentBatchPreviewSchema } from './review-schemas'
import { assignmentBatchChoices, commitAssignmentBatch, previewAssignmentBatch } from './broad-batch'
import { previewCorrection, reverseReviewReceipt } from './corrections'
import { reviewDetail } from './review-service'

afterAll(() => db.$disconnect())

async function batchFixture() {
  const { userId, base, reviewId, scope, checking, lock } = await owner('property')
  const [oak, elm] = await Promise.all(['Oak', 'Elm'].map(name =>
    db.workspace.create({ data: { userId, type: 'PROPERTY', name, slug: name.toLowerCase() } })))
  const personal = await db.workspace.create({ data: { userId, type: 'PROPERTY', name: 'Personal', slug: 'personal', accountingRole: 'PERSONAL' } })
  const legacy = await db.workspace.create({ data: { userId, type: 'PROPERTY', name: 'Business', slug: 'business', accountingRole: 'UNATTRIBUTED' } })
  const row = (amount: number, date: string, extra: Record<string, unknown> = {}) => db.transaction.create({ data: {
    ...base, accountId: checking.id, amount, date: new Date(date), duplicateHash: randomUUID(), ...extra,
  } })
  const unassigned = await row(-60, '2026-12-02', { description: 'Cleaning one', category: 'Cleaning' })
  const legacyRow = await row(-40, '2026-12-03', { description: 'Cleaning two', category: 'Cleaning', workspaceId: legacy.id })
  const alreadyOak = await row(-30, '2026-12-04', { description: 'Repairs', category: 'Repairs', workspaceId: oak.id })
  const split = await row(-30, '2026-12-05', { description: 'Split row', splits: { create: [
    { userId, workspaceId: oak.id, amount: -20 }, { userId, workspaceId: personal.id, amount: -10, sortOrder: 1 },
  ] } })
  const close = await db.taxClose.create({ data: { userId, taxYear: 2026, accountIds: scope.accountIds } })
  const allocated = await row(-25, '2026-12-06', { description: 'Allocated', category: 'Cleaning', workspaceId: legacy.id })
  await db.allocationSet.create({ data: { userId, transactionId: allocated.id, currency: 'USD', sourceAmount: allocated.amount, closeId: close.id } })
  return { userId, base, reviewId, scope, checking, lock, oak, elm, personal, legacy, unassigned, legacyRow, alreadyOak, split,
    allocated, close }
}

it('offers only assignable destinations and never the legacy UNATTRIBUTED project', async () => {
  const f = await batchFixture()
  const other = await owner('property')
  const choices = AssignmentBatchChoicesSchema.parse(await assignmentBatchChoices(db, f.userId, f.reviewId))
  expect(choices.choices.map(c => c.projectId).sort()).toEqual([f.oak.id, f.elm.id, f.personal.id, null].sort())
  expect(choices.choices.find(c => c.projectId === f.personal.id)).toMatchObject({ role: 'PERSONAL' })
  expect(choices.choices.some(c => c.projectId === f.legacy.id)).toBe(false)
  await expect(assignmentBatchChoices(db, other.userId, f.reviewId)).rejects.toMatchObject({ status: 404 })
})

it('previews, commits once across retries, reverses through the receipt, and blocks unsafe rows', async () => {
  const f = await batchFixture()
  const select = { transactionIds: [f.unassigned.id, f.legacyRow.id], projectId: f.oak.id }
  const preview = AssignmentBatchPreviewSchema.parse(await previewAssignmentBatch(db, f.userId, f.reviewId, select))
  expect(preview).toMatchObject({ targetProjectId: f.oak.id, targetName: 'Oak', targetRole: 'STANDARD',
    eligibleCount: 2, totalSelected: 2, blockedRows: [], currencyTotals: [{ currency: 'USD', count: 2, totalAmount: '-100.00' }] })
  expect(preview.expectedVersions).toHaveProperty(f.unassigned.id)
  expect(preview.expectedVersions).toHaveProperty(f.legacyRow.id)
  const input = { ...select, previewVersion: preview.previewVersion, expectedVersions: preview.expectedVersions,
    idempotencyKey: randomUUID() }

  await expect(previewAssignmentBatch(db, f.userId, f.reviewId, { ...select, projectId: f.legacy.id })).rejects.toMatchObject({ status: 400 })
  const foreign = await db.workspace.create({ data: { userId: randomUUID(), type: 'PROPERTY', name: 'Foreign', slug: 'foreign' } })
  await expect(previewAssignmentBatch(db, f.userId, f.reviewId, { ...select, projectId: foreign.id })).rejects.toMatchObject({ status: 404 })
  await expect(previewAssignmentBatch(db, f.userId, f.reviewId, { ...select, transactionIds: [f.unassigned.id, foreign.id] })).rejects.toMatchObject({ status: 404 })
  await expect(commitAssignmentBatch(db, f.userId, f.reviewId, { ...input, previewVersion: 'stale' })).rejects.toMatchObject({ status: 409 })

  const [a, b] = await Promise.all([commitAssignmentBatch(db, f.userId, f.reviewId, input), commitAssignmentBatch(db, f.userId, f.reviewId, input)])
  expect(a.id).toBe(b.id)
  expect(a.actionType).toBe('ASSIGNMENT_BATCH_APPLY')
  expect(a.summary).toContain('→ Oak')
  expect(await db.reviewReceipt.count({ where: { userId: f.userId } })).toBe(1)
  expect((await db.transaction.findUniqueOrThrow({ where: { id: f.unassigned.id } })).workspaceId).toBe(f.oak.id)
  expect((await db.transaction.findUniqueOrThrow({ where: { id: f.legacyRow.id } })).workspaceId).toBe(f.oak.id)
  await expect(commitAssignmentBatch(db, f.userId, f.reviewId, { ...input, projectId: f.elm.id })).rejects.toMatchObject({ status: 409 })
  const detail = await reviewDetail(db, f.userId, f.reviewId)
  expect(detail.queue.undecided.map(item => item.rows[0].id)).toEqual([f.allocated.id])

  const { previewVersion } = await previewCorrection(db, f.userId, a.id)
  const reversed = await reverseReviewReceipt(db, f.userId, a.id, { previewVersion, reason: 'Wrong property', idempotencyKey: randomUUID() })
  expect(reversed.actionType).toBe('ASSIGNMENT_BATCH_REVERSE')
  expect((await db.transaction.findUniqueOrThrow({ where: { id: f.unassigned.id } })).workspaceId).toBeNull()
  expect((await db.transaction.findUniqueOrThrow({ where: { id: f.legacyRow.id } })).workspaceId).toBe(f.legacy.id)
  await expect(previewCorrection(db, f.userId, a.id)).rejects.toMatchObject({ status: 409 })

  const blocked = AssignmentBatchPreviewSchema.parse(await previewAssignmentBatch(db, f.userId, f.reviewId, {
    transactionIds: [f.alreadyOak.id, f.split.id, f.allocated.id], projectId: f.oak.id,
  }))
  expect(blocked.eligibleCount).toBe(0)
  expect(Object.fromEntries(blocked.blockedRows.map(r => [r.id, r.reason]))).toEqual({
    [f.alreadyOak.id]: 'Already assigned to this destination.',
    [f.split.id]: 'Use the split editor for this transaction.',
    [f.allocated.id]: 'Review the active tax allocation before changing this assignment.',
  })
  await expect(commitAssignmentBatch(db, f.userId, f.reviewId, {
    transactionIds: [f.alreadyOak.id, f.allocated.id], projectId: f.oak.id,
    previewVersion: blocked.previewVersion, expectedVersions: blocked.expectedVersions, idempotencyKey: randomUUID(),
  })).rejects.toMatchObject({ status: 409 })
  expect((await db.transaction.findUniqueOrThrow({ where: { id: f.allocated.id } })).workspaceId).toBe(f.legacy.id)
})

it('blocks rows in an account/year covered by a non-draft tax close', async () => {
  const { userId, base, reviewId, scope, checking } = await owner('property')
  const oak = await db.workspace.create({ data: { userId, type: 'PROPERTY', name: 'Oak', slug: 'oak' } })
  const row = await db.transaction.create({ data: { ...base, accountId: checking.id, amount: -20,
    date: new Date('2026-12-02'), description: 'Repair', duplicateHash: randomUUID() } })
  await db.taxClose.create({ data: { userId, taxYear: 2026, accountIds: scope.accountIds, status: 'NEEDS_REVIEW' } })
  const preview = await previewAssignmentBatch(db, userId, reviewId, { transactionIds: [row.id], projectId: oak.id })
  expect(preview.blockedRows).toEqual([{ id: row.id, reason: 'Review the closed period before changing this assignment.', description: 'Repair' }])
})

it('refuses locked periods, out-of-scope rows and reversal after a later edit or deactivated destination', async () => {
  const f = await batchFixture()
  await f.lock('2026-12-04')
  const locked = await previewAssignmentBatch(db, f.userId, f.reviewId, { transactionIds: [f.unassigned.id], projectId: f.oak.id })
  expect(locked.blockedRows).toEqual([{ id: f.unassigned.id, reason: 'The period is locked.', description: 'Cleaning one' }])
  await expect(commitAssignmentBatch(db, f.userId, f.reviewId, {
    transactionIds: [f.unassigned.id], projectId: f.oak.id, previewVersion: locked.previewVersion,
    expectedVersions: locked.expectedVersions, idempotencyKey: randomUUID(),
  })).rejects.toMatchObject({ status: 409 })
  await db.periodLock.deleteMany({ where: { userId: f.userId } })

  const outside = await db.transaction.create({ data: { ...f.base, accountId: f.checking.id, amount: -15,
    date: new Date('2027-01-02'), description: 'Next year', duplicateHash: randomUUID() } })
  await expect(previewAssignmentBatch(db, f.userId, f.reviewId, { transactionIds: [outside.id], projectId: f.oak.id }))
    .rejects.toMatchObject({ status: 409 })

  const elmRow = await db.transaction.create({ data: { ...f.base, accountId: f.checking.id, amount: -18, workspaceId: f.elm.id,
    date: new Date('2026-12-08'), description: 'Elm repair', duplicateHash: randomUUID() } })
  const preview = await previewAssignmentBatch(db, f.userId, f.reviewId, { transactionIds: [elmRow.id], projectId: f.oak.id })
  const receipt = await commitAssignmentBatch(db, f.userId, f.reviewId, { transactionIds: [elmRow.id], projectId: f.oak.id,
    previewVersion: preview.previewVersion, expectedVersions: preview.expectedVersions, idempotencyKey: randomUUID() })
  await db.transaction.update({ where: { id: elmRow.id }, data: { notes: 'Later edit' } })
  await expect(previewCorrection(db, f.userId, receipt.id)).rejects.toMatchObject({ status: 409 })

  const second = await db.transaction.create({ data: { ...f.base, accountId: f.checking.id, amount: -19, workspaceId: f.elm.id,
    date: new Date('2026-12-09'), description: 'Elm second', duplicateHash: randomUUID() } })
  const p2 = await previewAssignmentBatch(db, f.userId, f.reviewId, { transactionIds: [second.id], projectId: f.oak.id })
  const receipt2 = await commitAssignmentBatch(db, f.userId, f.reviewId, { transactionIds: [second.id], projectId: f.oak.id,
    previewVersion: p2.previewVersion, expectedVersions: p2.expectedVersions, idempotencyKey: randomUUID() })
  await db.workspace.update({ where: { id: f.elm.id }, data: { isActive: false } })
  await expect(previewCorrection(db, f.userId, receipt2.id)).rejects.toMatchObject({ status: 409 })
  expect((await db.transaction.findUniqueOrThrow({ where: { id: second.id } })).workspaceId).toBe(f.oak.id)
})

it('allows an explicit no-project batch only for personal mode and never offers business roles there', async () => {
  const { userId, reviewId, base, scope, checking } = await owner('personal')
  const project = await db.workspace.create({ data: { userId, type: 'OTHER', name: 'Side', slug: 'side' } })
  await db.workspace.create({ data: { userId, type: 'PROPERTY', name: 'House', slug: 'house' } })
  const choices = await assignmentBatchChoices(db, userId, reviewId)
  expect(choices.choices.map(c => c.projectId).sort()).toEqual([project.id, null].sort())
  const row = await db.transaction.create({ data: { ...base, accountId: checking.id, amount: -12, workspaceId: project.id,
    date: new Date('2026-12-02'), description: 'Coffee', duplicateHash: randomUUID() } })
  const preview = await previewAssignmentBatch(db, userId, reviewId, { transactionIds: [row.id], projectId: null })
  expect(preview).toMatchObject({ targetProjectId: null, targetName: 'No project', eligibleCount: 1 })
  const receipt = await commitAssignmentBatch(db, userId, reviewId, { transactionIds: [row.id], projectId: null,
    previewVersion: preview.previewVersion, expectedVersions: preview.expectedVersions, idempotencyKey: randomUUID() })
  expect((await db.transaction.findUniqueOrThrow({ where: { id: row.id } })).workspaceId).toBeNull()
  const { previewVersion } = await previewCorrection(db, userId, receipt.id)
  await reverseReviewReceipt(db, userId, receipt.id, { previewVersion, reason: 'Back to side', idempotencyKey: randomUUID() })
  expect((await db.transaction.findUniqueOrThrow({ where: { id: row.id } })).workspaceId).toBe(project.id)
  expect(scope.accountIds).toEqual([checking.id])
})
