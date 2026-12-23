import { randomUUID } from 'node:crypto'
import { afterAll, expect, it } from 'vitest'
import { db, owner } from './postgres-fixture'
import { commitCategoryGroup, previewCategoryGroup } from './category-batch'
import { previewCorrection, reverseReviewReceipt } from './corrections'
import { reviewDetail } from './review-service'
import { CategoryPreviewSchema } from './review-schemas'

afterAll(() => db.$disconnect())

async function crossFixture() {
  const { userId, base, reviewId, checking } = await owner('freelance')
  const client = await db.project.create({ data: { userId, name: 'Client', type: 'CLIENT', slug: 'client' } })
  const group = await db.categoryGroup.create({ data: { name: 'Expenses', userId } })
  const category = await db.category.create({ data: { userId, groupId: group.id, name: 'Cleaning' } })
  const make = (description: string, amount: number) => db.transaction.create({
    data: { ...base, accountId: checking.id, projectId: client.id, description, amount, duplicateHash: randomUUID() },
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

async function projectFixture() {
  const { userId, base, reviewId, checking, scope } = await owner('freelance')
  const [alpha, beta] = await Promise.all(['Alpha Client', 'Beta Client'].map(name =>
    db.project.create({ data: { userId, name, type: 'CLIENT', slug: name.toLowerCase().replaceAll(' ', '-') } })))
  const legacy = await db.project.create({ data: { userId, name: 'Business', type: 'CLIENT', slug: 'business', accountingRole: 'UNATTRIBUTED' } })
  const group = await db.categoryGroup.create({ data: { name: 'Expenses', userId } })
  const category = await db.category.create({ data: { userId, groupId: group.id, name: 'Cleaning' } })
  const make = (description: string, extra: Record<string, unknown> = {}) => db.transaction.create({
    data: { ...base, accountId: checking.id, description, amount: -60, duplicateHash: randomUUID(), ...extra },
  })
  const [r1, r2, r3] = await Promise.all([
    make('Bright Cleaning 20001', { projectId: alpha.id }),
    make('Bright Cleaning 20002', { projectId: legacy.id }),
    make('Bright Cleaning 20003'),
  ])
  return { userId, base, reviewId, checking, scope, alpha, beta, legacy, category, rows: [r1, r2, r3] }
}

it('applies category and project atomically, counts only true reassignments, and undo restores both', async () => {
  const f = await projectFixture()
  const ids = f.rows.map(r => r.id)
  const select = { transactionIds: ids, targetCategoryId: f.category.id }
  const plain = CategoryPreviewSchema.parse(await previewCategoryGroup(db, f.userId, f.reviewId, select))
  expect(plain).toMatchObject({ eligibleCount: 3, undecidedAssignmentCount: 2 })
  expect(plain.targetProjectId).toBeUndefined()
  expect(plain.reassignCount).toBeUndefined()
  expect(plain.impact).toBeUndefined()

  const withProject = CategoryPreviewSchema.parse(await previewCategoryGroup(db, f.userId, f.reviewId,
    { ...select, projectId: f.beta.id }))
  // Only the Alpha row is a true reassignment: the legacy UNATTRIBUTED row and
  // the unassigned row do not count.
  expect(withProject).toMatchObject({ eligibleCount: 3, undecidedAssignmentCount: 0,
    targetProjectId: f.beta.id, targetProjectName: 'Beta Client', reassignCount: 1,
    impact: [], pendingSuggestionCount: 0 })

  const receipt = await commitCategoryGroup(db, f.userId, f.reviewId, {
    ...select, projectId: f.beta.id, previewVersion: withProject.previewVersion,
    expectedVersions: withProject.expectedVersions, idempotencyKey: randomUUID(),
  })
  expect(receipt.summary).toBe('3 entries · USD -180.00 → Cleaning · Beta Client')
  expect(receipt.afterState).toMatchObject({ targetProjectId: f.beta.id, targetProjectName: 'Beta Client' })
  const beforeRows = (receipt.beforeState as { rows: { id: string; projectId: string | null }[] }).rows
  expect(Object.fromEntries(beforeRows.map(r => [r.id, r.projectId]))).toEqual({
    [f.rows[0].id]: f.alpha.id, [f.rows[1].id]: f.legacy.id, [f.rows[2].id]: null,
  })
  for (const row of f.rows) {
    expect(await db.transaction.findUnique({ where: { id: row.id }, select: { categoryId: true, projectId: true } }))
      .toEqual({ categoryId: f.category.id, projectId: f.beta.id })
  }

  const { previewVersion, effect } = await previewCorrection(db, f.userId, receipt.id)
  expect(effect).toContain('restore the previous assignments')
  await reverseReviewReceipt(db, f.userId, receipt.id,
    { previewVersion, reason: 'Wrong client', idempotencyKey: randomUUID() })
  expect(await db.transaction.findUnique({ where: { id: f.rows[0].id }, select: { categoryId: true, projectId: true } }))
    .toEqual({ categoryId: null, projectId: f.alpha.id })
  expect(await db.transaction.findUnique({ where: { id: f.rows[1].id }, select: { categoryId: true, projectId: true } }))
    .toEqual({ categoryId: null, projectId: f.legacy.id })
  expect(await db.transaction.findUnique({ where: { id: f.rows[2].id }, select: { categoryId: true, projectId: true } }))
    .toEqual({ categoryId: null, projectId: null })
})

it('binds the project into the preview version and idempotency, and blocks closed years only with a project', async () => {
  const f = await projectFixture()
  const ids = f.rows.map(r => r.id)
  const select = { transactionIds: ids, targetCategoryId: f.category.id, projectId: f.beta.id }
  const preview = await previewCategoryGroup(db, f.userId, f.reviewId, select)
  const input = { ...select, previewVersion: preview.previewVersion,
    expectedVersions: preview.expectedVersions, idempotencyKey: randomUUID() }
  // Same preview, different project: stale.
  await expect(commitCategoryGroup(db, f.userId, f.reviewId, { ...input, projectId: f.alpha.id, idempotencyKey: randomUUID() }))
    .rejects.toMatchObject({ status: 409 })
  const [first, retry] = await Promise.all([
    commitCategoryGroup(db, f.userId, f.reviewId, input),
    commitCategoryGroup(db, f.userId, f.reviewId, input),
  ])
  expect(first.id).toBe(retry.id)
  // Same key, different project: stale, no second receipt.
  await expect(commitCategoryGroup(db, f.userId, f.reviewId, { ...input, projectId: f.alpha.id }))
    .rejects.toMatchObject({ status: 409 })
  expect(await db.reviewReceipt.count({ where: { userId: f.userId } })).toBe(1)

  const g = await projectFixture()
  const gids = g.rows.map(r => r.id)
  await db.taxClose.create({ data: { userId: g.userId, taxYear: 2026, accountIds: g.scope.accountIds, status: 'NEEDS_REVIEW' } })
  const categoryOnly = CategoryPreviewSchema.parse(await previewCategoryGroup(db, g.userId, g.reviewId,
    { transactionIds: gids, targetCategoryId: g.category.id }))
  expect(categoryOnly.blockedRows).toEqual([])
  expect(categoryOnly.eligibleCount).toBe(3)
  const withProject = CategoryPreviewSchema.parse(await previewCategoryGroup(db, g.userId, g.reviewId,
    { transactionIds: gids, targetCategoryId: g.category.id, projectId: g.beta.id }))
  expect(withProject.eligibleCount).toBe(0)
  expect(withProject.blockedRows.map(b => b.reason)).toEqual([
    'Review the closed period before changing this assignment.',
    'Review the closed period before changing this assignment.',
    'Review the closed period before changing this assignment.',
  ])

  const h = await projectFixture()
  const draft = await db.taxClose.create({ data: { userId: h.userId, taxYear: 2026, accountIds: h.scope.accountIds } })
  const draftPreview = CategoryPreviewSchema.parse(await previewCategoryGroup(db, h.userId, h.reviewId,
    { transactionIds: h.rows.map(r => r.id), targetCategoryId: h.category.id, projectId: h.beta.id }))
  expect(draftPreview.blockedRows).toEqual([])
  expect(draftPreview.impact).toEqual([{ closeId: draft.id, taxYear: 2026 }])
})

it('rejects personal, foreign, inactive, wrong-type and legacy projects without writes', async () => {
  const personal = await owner('personal')
  const own = await db.project.create({ data: { userId: personal.userId, name: 'Mine', type: 'OTHER', slug: 'mine' } })
  const group = await db.categoryGroup.create({ data: { name: 'Expenses', userId: personal.userId } })
  const category = await db.category.create({ data: { userId: personal.userId, groupId: group.id, name: 'Cleaning' } })
  const rows = await Promise.all(['Bright Cleaning 20001', 'Bright Cleaning 20002'].map(description =>
    db.transaction.create({ data: { ...personal.base, accountId: personal.checking.id, description, amount: -60, duplicateHash: randomUUID() } })))
  await expect(previewCategoryGroup(db, personal.userId, personal.reviewId,
    { transactionIds: rows.map(r => r.id), targetCategoryId: category.id, projectId: own.id }))
    .rejects.toMatchObject({ status: 400 })
  const plain = CategoryPreviewSchema.parse(await previewCategoryGroup(db, personal.userId, personal.reviewId,
    { transactionIds: rows.map(r => r.id), targetCategoryId: category.id }))
  expect(plain.eligibleCount).toBe(2)
  expect('projectChoices' in await reviewDetail(db, personal.userId, personal.reviewId)).toBe(false)

  const f = await projectFixture()
  const ids = f.rows.map(r => r.id)
  const select = { transactionIds: ids, targetCategoryId: f.category.id }
  const foreign = await db.project.create({ data: { userId: randomUUID(), name: 'Foreign', type: 'CLIENT', slug: 'foreign' } })
  await expect(previewCategoryGroup(db, f.userId, f.reviewId, { ...select, projectId: foreign.id }))
    .rejects.toMatchObject({ status: 404 })
  const inactive = await db.project.create({ data: { userId: f.userId, name: 'Gone', type: 'CLIENT', slug: 'gone', isActive: false } })
  await expect(previewCategoryGroup(db, f.userId, f.reviewId, { ...select, projectId: inactive.id }))
    .rejects.toMatchObject({ status: 404 })
  const wrongType = await db.project.create({ data: { userId: f.userId, name: 'House', type: 'PROPERTY', slug: 'house' } })
  await expect(previewCategoryGroup(db, f.userId, f.reviewId, { ...select, projectId: wrongType.id }))
    .rejects.toMatchObject({ status: 400 })
  await expect(previewCategoryGroup(db, f.userId, f.reviewId, { ...select, projectId: f.legacy.id }))
    .rejects.toMatchObject({ status: 400 })

  const detail = await reviewDetail(db, f.userId, f.reviewId)
  expect(detail.projectChoices).toEqual([
    { projectId: f.alpha.id, name: 'Alpha Client', role: 'STANDARD' },
    { projectId: f.beta.id, name: 'Beta Client', role: 'STANDARD' },
  ])
  expect(await db.transaction.count({ where: { categoryId: f.category.id } })).toBe(0)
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

it('goes stale when a new draft tax close changes the preview impact after preview', async () => {
  const f = await projectFixture()
  const ids = f.rows.map(r => r.id)
  const select = { transactionIds: ids, targetCategoryId: f.category.id, projectId: f.beta.id }
  const preview = CategoryPreviewSchema.parse(await previewCategoryGroup(db, f.userId, f.reviewId, select))
  expect(preview.impact).toEqual([])
  const input = { ...select, previewVersion: preview.previewVersion,
    expectedVersions: preview.expectedVersions, idempotencyKey: randomUUID() }

  const draft = await db.taxClose.create({ data: { userId: f.userId, taxYear: 2026, accountIds: f.scope.accountIds } })
  const fresh = CategoryPreviewSchema.parse(await previewCategoryGroup(db, f.userId, f.reviewId, select))
  expect(fresh.impact).toEqual([{ closeId: draft.id, taxYear: 2026 }])
  expect(fresh.previewVersion).not.toBe(preview.previewVersion)

  await expect(commitCategoryGroup(db, f.userId, f.reviewId, input)).rejects.toMatchObject({ status: 409 })
  expect(await db.transaction.count({ where: { id: { in: ids }, categoryId: f.category.id } })).toBe(0)
  expect(await db.transaction.count({ where: { id: { in: ids }, projectId: f.beta.id } })).toBe(0)
  expect(await db.reviewReceipt.count({ where: { userId: f.userId } })).toBe(0)

  // A category-only commit is unaffected by the draft close appearing.
  const plainPreview = CategoryPreviewSchema.parse(await previewCategoryGroup(db, f.userId, f.reviewId,
    { transactionIds: ids, targetCategoryId: f.category.id }))
  const plainReceipt = await commitCategoryGroup(db, f.userId, f.reviewId, {
    transactionIds: ids, targetCategoryId: f.category.id, previewVersion: plainPreview.previewVersion,
    expectedVersions: plainPreview.expectedVersions, idempotencyKey: randomUUID(),
  })
  expect(plainReceipt.actionType).toBe('CATEGORY_BATCH_APPLY')
})
