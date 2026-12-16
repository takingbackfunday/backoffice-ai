import { randomUUID } from 'node:crypto'
import { afterAll, expect, it } from 'vitest'
import { db, owner } from './postgres-fixture'
import { commitCategoryGroup, previewCategoryGroup } from './category-batch'
import { previewCorrection, reverseReviewReceipt } from './corrections'
import { CategoryPreviewSchema } from './review-schemas'

afterAll(() => db.$disconnect())

async function crossFixture() {
  const { userId, base, reviewId, checking } = await owner('freelance')
  const client = await db.workspace.create({ data: { userId, name: 'Client', type: 'CLIENT', slug: 'client' } })
  const group = await db.categoryGroup.create({ data: { name: 'Expenses', userId } })
  const category = await db.category.create({ data: { userId, groupId: group.id, name: 'Cleaning' } })
  const make = (description: string, amount: number) => db.transaction.create({
    data: { ...base, accountId: checking.id, workspaceId: client.id, description, amount, duplicateHash: randomUUID() },
  })
  // Two multi-row groups (4-digit suffixes normalize identically) + one outlier.
  // Suffix letters would keep the buckets distinct, so use numbers as the
  // existing 24-row fixture does.
  const a = await Promise.all([make('Bright Cleaning 20001', -60), make('Bright Cleaning 20002', -60)])
  const b = await Promise.all([make('Harbor Repairs 30001', -20), make('Harbor Repairs 30002', -20)])
  const outlier = await make('Singleton Supply ZZ', -15)
  return { userId, base, reviewId, checking, client, category, a, b, outlier }
}

it('applies one target category across multiple groups and an outlier, idempotent and reversible', async () => {
  const f = await crossFixture()
  const ids = [...f.a, ...f.b, f.outlier].map(r => r.id)
  const select = { transactionIds: ids, targetCategoryId: f.category.id }
  const preview = CategoryPreviewSchema.parse(await previewCategoryGroup(db, f.userId, f.reviewId, select))
  expect(preview).toMatchObject({ eligibleCount: 5, excludedCount: 0, totalAmount: '-175.00', currency: 'USD' })
  expect(preview.itemKeys?.length).toBe(3)
  expect(preview.itemKey).toBe(preview.itemKeys?.[0])
  const input = { ...select, previewVersion: preview.previewVersion, expectedVersions: preview.expectedVersions,
    idempotencyKey: randomUUID() }
  const [first, retry] = await Promise.all([
    commitCategoryGroup(db, f.userId, f.reviewId, input),
    commitCategoryGroup(db, f.userId, f.reviewId, input),
  ])
  expect(first.id).toBe(retry.id)
  expect(first.actionType).toBe('CATEGORY_BATCH_APPLY')
  expect(await db.transaction.count({ where: { categoryId: f.category.id } })).toBe(5)
  expect(await db.reviewReceipt.count({ where: { userId: f.userId } })).toBe(1)
  const { previewVersion } = await previewCorrection(db, f.userId, first.id)
  await reverseReviewReceipt(db, f.userId, first.id, { previewVersion, reason: 'Wrong category', idempotencyKey: randomUUID() })
  expect(await db.transaction.count({ where: { categoryId: f.category.id } })).toBe(0)
})

it('rejects mixed currencies and out-of-groups selections without writes', async () => {
  const { userId, base, checking, account } = await owner('freelance')
  // Scope spans both accounts so the mixed-currency check (not scope) fires.
  const euro = await account('Card', 'EUR')
  const { id: reviewId } = await db.financialReview.create({ data: { userId, periodStart: new Date('2026-12-01'),
    periodEnd: new Date('2026-12-31'), periodLabel: 'December 2026', accountIds: [checking.id, euro.id] } })
  const group = await db.categoryGroup.create({ data: { name: 'Expenses', userId } })
  const category = await db.category.create({ data: { userId, groupId: group.id, name: 'Cleaning' } })
  const usdRow = await db.transaction.create({ data: { ...base, accountId: checking.id, amount: -60,
    description: 'Cross Currency 40001', duplicateHash: randomUUID() } })
  const euroRow = await db.transaction.create({ data: { ...base, accountId: euro.id, amount: -60,
    description: 'Cross Currency 40002', duplicateHash: randomUUID() } })
  const categorized = await db.transaction.create({ data: { ...base, accountId: checking.id, amount: -10,
    description: 'Already Done', categoryId: category.id, category: 'Cleaning', duplicateHash: randomUUID() } })
  await expect(previewCategoryGroup(db, userId, reviewId, { transactionIds: [usdRow.id, euroRow.id], targetCategoryId: category.id }))
    .rejects.toMatchObject({ status: 400 })
  await expect(previewCategoryGroup(db, userId, reviewId, { transactionIds: [categorized.id], targetCategoryId: category.id }))
    .rejects.toMatchObject({ status: 409 })
  expect(await db.transaction.count({ where: { accountId: checking.id, categoryId: category.id } })).toBe(1)
})

it('dry-runs existing rules read-only and never creates them', async () => {
  const f = await crossFixture()
  const beforeRules = await db.categorizationRule.count({ where: { userId: f.userId } })
  const rule = await db.categorizationRule.create({ data: { userId: f.userId, name: 'Bright', priority: 10,
    conditions: { all: [{ field: 'description', operator: 'contains', value: 'Bright' }] },
    categoryName: 'Cleaning', categoryId: f.category.id } })
  const ids = [...f.a, f.outlier].map(r => r.id)
  const preview = CategoryPreviewSchema.parse(await previewCategoryGroup(db, f.userId, f.reviewId,
    { transactionIds: ids, targetCategoryId: f.category.id, dryRun: true }))
  expect(preview.ruleDryRun).toMatchObject({ activeRuleCount: beforeRules + 1, evaluatedCount: 3, matchedCount: 2, unmatchedCount: 1 })
  expect(preview.ruleDryRun?.samples.map(s => s.id).sort()).toEqual([...f.a.map(r => r.id)].sort())
  expect(preview.ruleDryRun?.samples.every(s => s.ruleId === rule.id && s.categoryName === 'Cleaning')).toBe(true)
  const plain = CategoryPreviewSchema.parse(await previewCategoryGroup(db, f.userId, f.reviewId,
    { transactionIds: ids, targetCategoryId: f.category.id }))
  expect(plain.ruleDryRun).toBeUndefined()
  expect(await db.categorizationRule.count({ where: { userId: f.userId } })).toBe(beforeRules + 1)
  expect(await db.transaction.count({ where: { categoryId: f.category.id } })).toBe(0)
})
