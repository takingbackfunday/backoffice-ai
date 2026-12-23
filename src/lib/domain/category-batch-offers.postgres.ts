import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { db, owner } from './postgres-fixture'
import { commitCategoryGroup, previewCategoryGroup } from './category-batch'
import { previewCorrection, reverseReviewReceipt } from './corrections'
import { CategoryPreviewSchema } from './review-schemas'

/**
 * Category-batch-specific coverage (kept separate from the shared
 * review-rules suite): server-derived offer exclusions, winning-rule
 * suppression at commit, dry-run project masking, and reversal after a
 * pure category display rename.
 */

beforeAll(() => {
  vi.stubEnv('REVIEW_RULES_ENABLED', '1')
})
afterAll(async () => {
  vi.unstubAllEnvs()
  await db.$disconnect()
})

async function fixture() {
  const { userId, base, reviewId, checking } = await owner('freelance')
  const group = await db.categoryGroup.create({ data: { name: 'Expenses', userId } })
  const category = await db.category.create({ data: { userId, groupId: group.id, name: 'Cleaning' } })
  const other = await db.category.create({ data: { userId, groupId: group.id, name: 'Repairs' } })
  const client = await db.project.create({ data: { userId, name: 'Client', type: 'CLIENT', slug: 'client' } })
  const foreign = await db.project.create({ data: {
    userId: randomUUID(), name: 'Someone Else Project', type: 'CLIENT', slug: `foreign-${randomUUID()}`,
  } })
  const bright = await Promise.all([20001, 20002, 20003, 20004].map(suffix => db.transaction.create({
    data: { ...base, accountId: checking.id, description: `Bright Cleaning ${suffix}`, amount: -60,
      duplicateHash: randomUUID() },
  })))
  return { userId, base, reviewId, checking, category, other, client, foreign, bright }
}

type Fixture = Awaited<ReturnType<typeof fixture>>

async function applyCategory(f: Fixture, ids: string[],
  offerRule?: { keyword: string; excludedIds?: string[] }) {
  const preview = await previewCategoryGroup(db, f.userId, f.reviewId,
    { transactionIds: ids, targetCategoryId: f.category.id })
  return commitCategoryGroup(db, f.userId, f.reviewId, {
    transactionIds: ids, targetCategoryId: f.category.id,
    previewVersion: preview.previewVersion, expectedVersions: preview.expectedVersions,
    idempotencyKey: randomUUID(), ...(offerRule ? { offerRule } : {}),
  })
}

function offerOf(receipt: Awaited<ReturnType<typeof applyCategory>>) {
  return (receipt.afterState as { ruleOffer?: { keyword: string; status: string; excludedIds: string[] } }).ruleOffer
}

it('derives all excluded ids server-side from the touched group, verifying client exclusions as a subset', async () => {
  const f = await fixture()
  // The client reports only one of the two unselected group rows; the stored
  // offer must carry the full server-derived touched-minus-selected set.
  const receipt = await applyCategory(f, [f.bright[0].id, f.bright[1].id],
    { keyword: 'Bright Cleaning', excludedIds: [f.bright[2].id] })
  expect(offerOf(receipt)).toEqual({
    keyword: 'Bright Cleaning', status: 'pending',
    excludedIds: expect.arrayContaining([f.bright[2].id, f.bright[3].id]),
  })
  expect(offerOf(receipt)?.excludedIds).toHaveLength(2)
  expect(await db.transaction.count({ where: { id: { in: [f.bright[0].id, f.bright[1].id] }, categoryId: f.category.id } })).toBe(2)
  expect(await db.transaction.count({ where: { id: { in: [f.bright[2].id, f.bright[3].id] }, categoryId: f.category.id } })).toBe(0)
})

it('stores no offer for unverifiable client exclusions but keeps the manual category apply', async () => {
  const f = await fixture()
  const receipt = await applyCategory(f, [f.bright[0].id, f.bright[1].id],
    { keyword: 'Bright Cleaning', excludedIds: [randomUUID()] })
  expect(offerOf(receipt)).toBeUndefined()
  expect(await db.transaction.count({ where: { id: { in: [f.bright[0].id, f.bright[1].id] }, categoryId: f.category.id } })).toBe(2)
})

it('stores no offer when an existing rule already wins on a selected row, keeping the manual apply', async () => {
  const f = await fixture()
  await db.categorizationRule.create({ data: { userId: f.userId, name: 'Existing Bright 20001', priority: 10,
    isActive: true,
    conditions: { all: [{ field: 'description', operator: 'contains', value: 'Bright Cleaning 20001' }] },
    categoryName: 'Cleaning', categoryId: f.category.id } })
  const receipt = await applyCategory(f, [f.bright[0].id, f.bright[1].id],
    { keyword: 'Bright Cleaning', excludedIds: [f.bright[2].id, f.bright[3].id] })
  expect(offerOf(receipt)).toBeUndefined()
  expect(await db.transaction.count({ where: { id: { in: [f.bright[0].id, f.bright[1].id] }, categoryId: f.category.id } })).toBe(2)
  expect(await db.categorizationRule.count({ where: { userId: f.userId } })).toBe(1)
})

it('masks unowned project ids in dry-run samples while keeping owned ones', async () => {
  const f = await fixture()
  await db.categorizationRule.create({ data: { userId: f.userId, name: 'Foreign Project Rule', priority: 10,
    isActive: true,
    conditions: { all: [{ field: 'description', operator: 'contains', value: '20001' }] },
    categoryName: 'Cleaning', categoryId: f.category.id, projectId: f.foreign.id } })
  await db.categorizationRule.create({ data: { userId: f.userId, name: 'Owned Project Rule', priority: 11,
    isActive: true,
    conditions: { all: [{ field: 'description', operator: 'contains', value: '20002' }] },
    categoryName: 'Cleaning', categoryId: f.category.id, projectId: f.client.id } })
  const preview = CategoryPreviewSchema.parse(await previewCategoryGroup(db, f.userId, f.reviewId,
    { transactionIds: [f.bright[0].id, f.bright[1].id], targetCategoryId: f.category.id, dryRun: true }))
  expect(preview.ruleDryRun).toMatchObject({ activeRuleCount: 2, evaluatedCount: 2, matchedCount: 2, unmatchedCount: 0 })
  const byId = new Map((preview.ruleDryRun?.samples ?? []).map(s => [s.id, s.projectId]))
  expect(byId.get(f.bright[0].id)).toBeNull()
  expect(byId.get(f.bright[1].id)).toBe(f.client.id)
})

it('reverses after a pure category display rename', async () => {
  const f = await fixture()
  const receipt = await applyCategory(f, [f.bright[0].id, f.bright[1].id])
  // The categories PATCH path renames only the Category row.
  await db.category.update({ where: { id: f.category.id }, data: { name: 'Cleaning Pro' } })
  const { previewVersion } = await previewCorrection(db, f.userId, receipt.id)
  await reverseReviewReceipt(db, f.userId, receipt.id,
    { previewVersion, reason: 'Wrong category', idempotencyKey: randomUUID() })
  expect(await db.transaction.count({ where: { id: { in: [f.bright[0].id, f.bright[1].id] }, categoryId: f.category.id } })).toBe(0)
})

it('still rejects reversal when a row now points at a different category id after a rename', async () => {
  const f = await fixture()
  const receipt = await applyCategory(f, [f.bright[0].id, f.bright[1].id])
  await db.category.update({ where: { id: f.category.id }, data: { name: 'Cleaning Pro' } })
  // Repoint one row at another owned category without touching its version
  // (raw SQL bypasses Prisma's @updatedAt), so only the id guard can reject.
  await db.$executeRaw`UPDATE "Transaction" SET "categoryId" = ${f.other.id}, "category" = 'Repairs' WHERE id = ${f.bright[0].id}`
  await expect(previewCorrection(db, f.userId, receipt.id)).rejects.toMatchObject({ status: 409 })
  expect(await db.transaction.findUniqueOrThrow({ where: { id: f.bright[0].id }, select: { categoryId: true } }))
    .toEqual({ categoryId: f.other.id })
  expect(await db.transaction.findUniqueOrThrow({ where: { id: f.bright[1].id }, select: { categoryId: true } }))
    .toEqual({ categoryId: f.category.id })
})
