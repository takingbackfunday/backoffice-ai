import { randomUUID } from 'node:crypto'
import { afterAll, afterEach, expect, it, vi } from 'vitest'
import { db, owner } from './postgres-fixture'
import { AssignmentBatchChoicesSchema, AssignmentBatchPreviewSchema } from './review-schemas'
import { assignmentBatchChoices, commitAssignmentBatch, previewAssignmentBatch } from './broad-batch'
import { previewCorrection, reverseReviewReceipt } from './corrections'
import { reviewDetail, setReviewItem } from './review-service'

afterAll(() => db.$disconnect())
afterEach(() => vi.unstubAllEnvs())

async function batchFixture() {
  const { userId, base, reviewId, scope, checking, lock } = await owner('property')
  const [oak, elm] = await Promise.all(['Oak', 'Elm'].map(name =>
    db.project.create({ data: { userId, type: 'PROPERTY', name, slug: name.toLowerCase() } })))
  const personal = await db.project.create({ data: { userId, type: 'PROPERTY', name: 'Personal', slug: 'personal', accountingRole: 'PERSONAL' } })
  const legacy = await db.project.create({ data: { userId, type: 'PROPERTY', name: 'Business', slug: 'business', accountingRole: 'UNATTRIBUTED' } })
  const row = (amount: number, date: string, extra: Record<string, unknown> = {}) => db.transaction.create({ data: {
    ...base, accountId: checking.id, amount, date: new Date(date), duplicateHash: randomUUID(), ...extra,
  } })
  const unassigned = await row(-60, '2026-12-02', { description: 'Cleaning one', category: 'Cleaning' })
  const legacyRow = await row(-40, '2026-12-03', { description: 'Cleaning two', category: 'Cleaning', projectId: legacy.id })
  const alreadyOak = await row(-30, '2026-12-04', { description: 'Repairs', category: 'Repairs', projectId: oak.id })
  const split = await row(-30, '2026-12-05', { description: 'Split row', splits: { create: [
    { userId, projectId: oak.id, amount: -20 }, { userId, projectId: personal.id, amount: -10, sortOrder: 1 },
  ] } })
  const close = await db.taxClose.create({ data: { userId, taxYear: 2026, accountIds: scope.accountIds } })
  const allocated = await row(-25, '2026-12-06', { description: 'Allocated', category: 'Cleaning', projectId: legacy.id })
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
  vi.stubEnv('REVIEW_BROAD_BATCH_ENABLED', '1')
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
  const foreign = await db.project.create({ data: { userId: randomUUID(), type: 'PROPERTY', name: 'Foreign', slug: 'foreign' } })
  await expect(previewAssignmentBatch(db, f.userId, f.reviewId, { ...select, projectId: foreign.id })).rejects.toMatchObject({ status: 404 })
  await expect(previewAssignmentBatch(db, f.userId, f.reviewId, { ...select, transactionIds: [f.unassigned.id, foreign.id] })).rejects.toMatchObject({ status: 404 })
  await expect(commitAssignmentBatch(db, f.userId, f.reviewId, { ...input, previewVersion: 'stale' })).rejects.toMatchObject({ status: 409 })

  const [a, b] = await Promise.all([commitAssignmentBatch(db, f.userId, f.reviewId, input), commitAssignmentBatch(db, f.userId, f.reviewId, input)])
  expect(a.id).toBe(b.id)
  expect(a.actionType).toBe('ASSIGNMENT_BATCH_APPLY')
  expect(a.summary).toContain('→ Oak')
  expect(await db.reviewReceipt.count({ where: { userId: f.userId } })).toBe(1)
  expect((await db.transaction.findUniqueOrThrow({ where: { id: f.unassigned.id } })).projectId).toBe(f.oak.id)
  expect((await db.transaction.findUniqueOrThrow({ where: { id: f.legacyRow.id } })).projectId).toBe(f.oak.id)
  await expect(commitAssignmentBatch(db, f.userId, f.reviewId, { ...input, projectId: f.elm.id })).rejects.toMatchObject({ status: 409 })
  const detail = await reviewDetail(db, f.userId, f.reviewId)
  expect(detail.queue.undecided.map(item => item.rows[0].id)).toEqual([f.allocated.id])

  const { previewVersion } = await previewCorrection(db, f.userId, a.id)
  const reversed = await reverseReviewReceipt(db, f.userId, a.id, { previewVersion, reason: 'Wrong property', idempotencyKey: randomUUID() })
  expect(reversed.actionType).toBe('ASSIGNMENT_BATCH_REVERSE')
  expect((await db.transaction.findUniqueOrThrow({ where: { id: f.unassigned.id } })).projectId).toBeNull()
  expect((await db.transaction.findUniqueOrThrow({ where: { id: f.legacyRow.id } })).projectId).toBe(f.legacy.id)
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
  expect((await db.transaction.findUniqueOrThrow({ where: { id: f.allocated.id } })).projectId).toBe(f.legacy.id)
})

it('blocks rows in an account/year covered by a non-draft tax close', async () => {
  vi.stubEnv('REVIEW_BROAD_BATCH_ENABLED', '1')
  const { userId, base, reviewId, scope, checking } = await owner('property')
  const oak = await db.project.create({ data: { userId, type: 'PROPERTY', name: 'Oak', slug: 'oak' } })
  const row = await db.transaction.create({ data: { ...base, accountId: checking.id, amount: -20,
    date: new Date('2026-12-02'), description: 'Repair', duplicateHash: randomUUID() } })
  await db.taxClose.create({ data: { userId, taxYear: 2026, accountIds: scope.accountIds, status: 'NEEDS_REVIEW' } })
  const preview = await previewAssignmentBatch(db, userId, reviewId, { transactionIds: [row.id], projectId: oak.id })
  expect(preview.blockedRows).toEqual([{ id: row.id, reason: 'Review the closed period before changing this assignment.', description: 'Repair' }])
})

it('refuses locked periods, out-of-scope rows and reversal after a later edit or deactivated destination', async () => {
  vi.stubEnv('REVIEW_BROAD_BATCH_ENABLED', '1')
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

  const elmRow = await db.transaction.create({ data: { ...f.base, accountId: f.checking.id, amount: -18, projectId: f.elm.id,
    date: new Date('2026-12-08'), description: 'Elm repair', duplicateHash: randomUUID() } })
  const preview = await previewAssignmentBatch(db, f.userId, f.reviewId, { transactionIds: [elmRow.id], projectId: f.oak.id })
  const receipt = await commitAssignmentBatch(db, f.userId, f.reviewId, { transactionIds: [elmRow.id], projectId: f.oak.id,
    previewVersion: preview.previewVersion, expectedVersions: preview.expectedVersions, idempotencyKey: randomUUID() })
  await db.transaction.update({ where: { id: elmRow.id }, data: { notes: 'Later edit' } })
  await expect(previewCorrection(db, f.userId, receipt.id)).rejects.toMatchObject({ status: 409 })

  const second = await db.transaction.create({ data: { ...f.base, accountId: f.checking.id, amount: -19, projectId: f.elm.id,
    date: new Date('2026-12-09'), description: 'Elm second', duplicateHash: randomUUID() } })
  const p2 = await previewAssignmentBatch(db, f.userId, f.reviewId, { transactionIds: [second.id], projectId: f.oak.id })
  const receipt2 = await commitAssignmentBatch(db, f.userId, f.reviewId, { transactionIds: [second.id], projectId: f.oak.id,
    previewVersion: p2.previewVersion, expectedVersions: p2.expectedVersions, idempotencyKey: randomUUID() })
  await db.project.update({ where: { id: f.elm.id }, data: { isActive: false } })
  await expect(previewCorrection(db, f.userId, receipt2.id)).rejects.toMatchObject({ status: 409 })
  expect((await db.transaction.findUniqueOrThrow({ where: { id: second.id } })).projectId).toBe(f.oak.id)
})

it('allows an explicit no-project batch only for personal mode and never offers business roles there', async () => {
  vi.stubEnv('REVIEW_BROAD_BATCH_ENABLED', '1')
  const { userId, reviewId, base, scope, checking } = await owner('personal')
  const project = await db.project.create({ data: { userId, type: 'OTHER', name: 'Side', slug: 'side' } })
  await db.project.create({ data: { userId, type: 'PROPERTY', name: 'House', slug: 'house' } })
  const choices = await assignmentBatchChoices(db, userId, reviewId)
  expect(choices.choices.map(c => c.projectId).sort()).toEqual([project.id, null].sort())
  const row = await db.transaction.create({ data: { ...base, accountId: checking.id, amount: -12, projectId: project.id,
    date: new Date('2026-12-02'), description: 'Coffee', duplicateHash: randomUUID() } })
  const preview = await previewAssignmentBatch(db, userId, reviewId, { transactionIds: [row.id], projectId: null })
  expect(preview).toMatchObject({ targetProjectId: null, targetName: 'No project', eligibleCount: 1 })
  const receipt = await commitAssignmentBatch(db, userId, reviewId, { transactionIds: [row.id], projectId: null,
    previewVersion: preview.previewVersion, expectedVersions: preview.expectedVersions, idempotencyKey: randomUUID() })
  expect((await db.transaction.findUniqueOrThrow({ where: { id: row.id } })).projectId).toBeNull()
  const { previewVersion } = await previewCorrection(db, userId, receipt.id)
  await reverseReviewReceipt(db, userId, receipt.id, { previewVersion, reason: 'Back to side', idempotencyKey: randomUUID() })
  expect((await db.transaction.findUniqueOrThrow({ where: { id: row.id } })).projectId).toBe(project.id)
  expect(scope.accountIds).toEqual([checking.id])
})

async function undecidedGroupFixture(businessType: 'property' | 'freelance' = 'property') {
  const { userId, base, reviewId, checking } = await owner(businessType)
  const oak = await db.project.create({ data: { userId,
    type: businessType === 'freelance' ? 'CLIENT' : 'PROPERTY', name: 'Oak',
    slug: businessType === 'freelance' ? 'client' : 'oak' } })
  const group = await db.categoryGroup.create({ data: { name: 'Expenses', userId } })
  const category = await db.category.create({ data: { userId, groupId: group.id, name: 'Cleaning' } })
  const make = (description: string, extra: Record<string, unknown> = {}) => db.transaction.create({ data: {
    ...base, accountId: checking.id, amount: -60, date: new Date('2026-12-02'), description,
    duplicateHash: randomUUID(), categoryId: category.id, category: 'Cleaning', ...extra,
  } })
  const bright = await Promise.all([make('Bright Cleaning 20001'), make('Bright Cleaning 20002'), make('Bright Cleaning 20003')])
  const harbor = await Promise.all([make('Harbor Repairs 30001'), make('Harbor Repairs 30002')])
  const solo = await make('Solo Supplies 40001')
  const assigned = await make('Bright Cleaning 20009', { projectId: oak.id })
  return { userId, reviewId, checking, oak, category, bright, harbor, solo, assigned }
}

it('groups undecided assignments by merchant and gates flag-off batches to one group', async () => {
  const f = await undecidedGroupFixture()
  const detail = await reviewDetail(db, f.userId, f.reviewId)
  const grouped = detail.queue.undecided.filter(i => i.itemKey.startsWith('undecided_group:'))
  expect(grouped.map(i => i.rowCount).sort()).toEqual([2, 3])
  expect(grouped.every(i => i.reason === 'Same payee or similar description — assignment still undecided.')).toBe(true)
  expect(detail.queue.undecided.find(i => i.itemKey === `undecided:${f.solo.id}`)).toMatchObject({
    rowCount: 1, reason: 'Category set — assignment still undecided.',
  })
  expect(detail.queue.total).toBe(7)

  // Flag off (default): any subset of one undecided item previews; cross-group,
  // group+singleton and non-undecided picks 404.
  const subset = await previewAssignmentBatch(db, f.userId, f.reviewId, { transactionIds: [f.bright[0].id], projectId: f.oak.id })
  expect(subset).toMatchObject({ eligibleCount: 1, blockedRows: [] })
  await expect(previewAssignmentBatch(db, f.userId, f.reviewId, {
    transactionIds: [f.bright[0].id, f.harbor[0].id], projectId: f.oak.id,
  })).rejects.toMatchObject({ status: 404 })
  await expect(previewAssignmentBatch(db, f.userId, f.reviewId, {
    transactionIds: [f.bright[0].id, f.solo.id], projectId: f.oak.id,
  })).rejects.toMatchObject({ status: 404 })
  await expect(previewAssignmentBatch(db, f.userId, f.reviewId, {
    transactionIds: [f.assigned.id], projectId: f.oak.id,
  })).rejects.toMatchObject({ status: 404 })

  // Flag on: cross-group picks preview as before.
  vi.stubEnv('REVIEW_BROAD_BATCH_ENABLED', '1')
  const cross = await previewAssignmentBatch(db, f.userId, f.reviewId, {
    transactionIds: [f.bright[0].id, f.harbor[0].id], projectId: f.oak.id,
  })
  expect(cross).toMatchObject({ eligibleCount: 2 })
  vi.unstubAllEnvs()

  // Deferring the grouped item defers the whole group as one decision.
  const item = (await reviewDetail(db, f.userId, f.reviewId)).queue.undecided
    .find(i => i.rows.some(r => r.id === f.bright[0].id))!
  await setReviewItem(db, f.userId, f.reviewId, {
    itemKey: item.itemKey, itemType: item.itemType, version: item.version, disposition: 'DEFERRED',
  })
  const after = await reviewDetail(db, f.userId, f.reviewId)
  expect(after.queue.undecided.find(i => i.itemKey === item.itemKey)).toMatchObject({ disposition: 'DEFERRED', rowCount: 3 })
  expect(after.queue.total).toBe(7)
  expect(after).toMatchObject({ deferred: 1 })
})

it('commits and reverses a flag-off grouped subset through the receipt', async () => {
  const f = await undecidedGroupFixture()
  const select = { transactionIds: [f.bright[0].id, f.bright[1].id], projectId: f.oak.id }
  const preview = await previewAssignmentBatch(db, f.userId, f.reviewId, select)
  const receipt = await commitAssignmentBatch(db, f.userId, f.reviewId, {
    ...select, previewVersion: preview.previewVersion, expectedVersions: preview.expectedVersions,
    idempotencyKey: randomUUID(),
  })
  expect((await db.transaction.findUniqueOrThrow({ where: { id: f.bright[0].id } })).projectId).toBe(f.oak.id)
  expect((await db.transaction.findUniqueOrThrow({ where: { id: f.bright[2].id } })).projectId).toBeNull()
  const { previewVersion } = await previewCorrection(db, f.userId, receipt.id)
  await reverseReviewReceipt(db, f.userId, receipt.id, { previewVersion, reason: 'Wrong property', idempotencyKey: randomUUID() })
  expect((await db.transaction.findUniqueOrThrow({ where: { id: f.bright[0].id } })).projectId).toBeNull()
  expect((await db.transaction.findUniqueOrThrow({ where: { id: f.bright[1].id } })).projectId).toBeNull()
})

async function commitAssignmentWithOffer(userId: string, reviewId: string, ids: string[], projectId: string | null,
  offerRule?: { keyword: string; excludedIds?: string[] }) {
  const preview = await previewAssignmentBatch(db, userId, reviewId, { transactionIds: ids, projectId })
  return commitAssignmentBatch(db, userId, reviewId, {
    transactionIds: ids, projectId, previewVersion: preview.previewVersion,
    expectedVersions: preview.expectedVersions, idempotencyKey: randomUUID(),
    ...(offerRule ? { offerRule } : {}),
  })
}

function offerOf(receipt: Awaited<ReturnType<typeof commitAssignmentWithOffer>>) {
  const after = receipt.afterState as { ruleOffer?: unknown; targetCategoryId?: unknown; targetProjectId?: unknown }
  return after
}

it('stores a pending assignment rule offer for a grouped STANDARD property destination', async () => {
  vi.stubEnv('REVIEW_RULES_ENABLED', '1')
  const f = await undecidedGroupFixture()
  const receipt = await commitAssignmentWithOffer(f.userId, f.reviewId,
    [f.bright[0].id, f.bright[1].id], f.oak.id,
    { keyword: 'Bright Cleaning', excludedIds: [f.bright[2].id] })
  expect(offerOf(receipt)).toMatchObject({
    targetProjectId: f.oak.id, targetCategoryId: f.category.id,
    ruleOffer: { keyword: 'Bright Cleaning', status: 'pending', excludedIds: [f.bright[2].id] },
  })
  expect((await db.transaction.findUniqueOrThrow({ where: { id: f.bright[0].id } })).projectId).toBe(f.oak.id)
  expect(await db.categorizationRule.count({ where: { userId: f.userId } })).toBe(0)
})

it('stores a pending assignment rule offer for a grouped STANDARD client destination', async () => {
  vi.stubEnv('REVIEW_RULES_ENABLED', '1')
  const f = await undecidedGroupFixture('freelance')
  const receipt = await commitAssignmentWithOffer(f.userId, f.reviewId,
    [f.bright[0].id, f.bright[1].id], f.oak.id,
    { keyword: 'Bright Cleaning', excludedIds: [f.bright[2].id] })
  expect(offerOf(receipt)).toMatchObject({
    targetProjectId: f.oak.id, targetCategoryId: f.category.id,
    ruleOffer: { keyword: 'Bright Cleaning', status: 'pending', excludedIds: [f.bright[2].id] },
  })
  expect((await db.transaction.findUniqueOrThrow({ where: { id: f.bright[0].id } })).projectId).toBe(f.oak.id)
})

it('keeps the manual assignment but stores no offer for PERSONAL or SHARED_OVERHEAD destinations', async () => {
  vi.stubEnv('REVIEW_RULES_ENABLED', '1')
  for (const accountingRole of ['PERSONAL', 'SHARED_OVERHEAD'] as const) {
    const f = await undecidedGroupFixture()
    const builtin = await db.project.create({ data: { userId: f.userId, type: 'PROPERTY',
      name: accountingRole === 'PERSONAL' ? 'Personal' : 'Business overhead',
      slug: accountingRole.toLowerCase(), accountingRole } })
    const receipt = await commitAssignmentWithOffer(f.userId, f.reviewId,
      [f.bright[0].id, f.bright[1].id], builtin.id,
      { keyword: 'Bright Cleaning', excludedIds: [f.bright[2].id] })
    expect(offerOf(receipt).ruleOffer).toBeUndefined()
    expect(offerOf(receipt).targetCategoryId).toBeUndefined()
    expect((await db.transaction.findUniqueOrThrow({ where: { id: f.bright[0].id } })).projectId).toBe(builtin.id)
    expect((await db.transaction.findUniqueOrThrow({ where: { id: f.bright[1].id } })).projectId).toBe(builtin.id)
  }
})

it('keeps the manual assignment but stores no offer for a singleton undecided row or an exclusion outside the group', async () => {
  vi.stubEnv('REVIEW_RULES_ENABLED', '1')
  const soloFixture = await undecidedGroupFixture()
  const soloReceipt = await commitAssignmentWithOffer(soloFixture.userId, soloFixture.reviewId,
    [soloFixture.solo.id], soloFixture.oak.id, { keyword: 'Solo Supplies' })
  expect(offerOf(soloReceipt).ruleOffer).toBeUndefined()
  expect(offerOf(soloReceipt).targetCategoryId).toBeUndefined()
  expect((await db.transaction.findUniqueOrThrow({ where: { id: soloFixture.solo.id } })).projectId).toBe(soloFixture.oak.id)

  const f = await undecidedGroupFixture()
  const receipt = await commitAssignmentWithOffer(f.userId, f.reviewId,
    [f.bright[0].id, f.bright[1].id], f.oak.id,
    { keyword: 'Bright Cleaning', excludedIds: [f.harbor[0].id] })
  expect(offerOf(receipt).ruleOffer).toBeUndefined()
  expect(offerOf(receipt).targetCategoryId).toBeUndefined()
  expect((await db.transaction.findUniqueOrThrow({ where: { id: f.bright[0].id } })).projectId).toBe(f.oak.id)
})

it('keeps the manual assignment but stores no offer when an existing rule already wins on a selected row', async () => {
  vi.stubEnv('REVIEW_RULES_ENABLED', '1')
  const f = await undecidedGroupFixture()
  // The existing rule wins on only one of the two selected rows; any winner
  // on the selection must still suppress the offer.
  await db.categorizationRule.create({ data: { userId: f.userId, name: 'Existing Bright 20001', priority: 10,
    conditions: { all: [{ field: 'description', operator: 'contains', value: 'Bright Cleaning 20001' }] },
    categoryName: 'Cleaning', categoryId: f.category.id } })
  const receipt = await commitAssignmentWithOffer(f.userId, f.reviewId,
    [f.bright[0].id, f.bright[1].id], f.oak.id,
    { keyword: 'Bright Cleaning', excludedIds: [f.bright[2].id] })
  expect(offerOf(receipt).ruleOffer).toBeUndefined()
  expect(offerOf(receipt).targetCategoryId).toBeUndefined()
  expect((await db.transaction.findUniqueOrThrow({ where: { id: f.bright[0].id } })).projectId).toBe(f.oak.id)
  expect((await db.transaction.findUniqueOrThrow({ where: { id: f.bright[1].id } })).projectId).toBe(f.oak.id)
  expect(await db.categorizationRule.count({ where: { userId: f.userId } })).toBe(1)
})
