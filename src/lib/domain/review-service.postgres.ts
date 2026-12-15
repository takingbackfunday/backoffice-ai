import { randomUUID } from 'node:crypto'
import { afterAll, expect, it } from 'vitest'
import { db, owner, rental } from './postgres-fixture'
import { ReviewDetailSchema, ReviewListSchema, RentPreviewSchema } from './review-schemas'
import { createReview, linkReviewImport, listReviews, patchReview, reviewDetail, setReviewItem } from './review-service'
import { commitCategoryGroup, previewCategoryGroup } from './category-batch'
import { previewCorrection, reverseReviewReceipt } from './corrections'
import { commitRentDecision, previewRentDecision } from './rent-deposit-commit'

afterAll(() => db.$disconnect())

async function groupFixture() {
  const { base, userId, reviewId, checking } = await owner('freelance')
  const client = await db.workspace.create({ data: { userId, name: 'Personal', type: 'CLIENT', slug: 'client' } })
  const group = await db.categoryGroup.create({ data: { name: 'Expenses', userId } })
  const category = await db.category.create({ data: { userId, groupId: group.id, name: 'Cleaning' } })
  const rows = await db.transaction.createManyAndReturn({ data: Array.from({ length: 24 }, (_, i) => ({
    ...base, duplicateHash: randomUUID(), workspaceId: client.id, description: `Bright Cleaning ${10000 + i}`, amount: -60,
  })) })
  const select = { transactionIds: rows.slice(2).map(r => r.id), targetCategoryId: category.id }
  const preview = await previewCategoryGroup(db, userId, reviewId, select)
  const input = { ...select, previewVersion: preview.previewVersion, expectedVersions: preview.expectedVersions, idempotencyKey: randomUUID() }
  return { preview, rows, userId, reviewId, category, client, checking, commit: () => commitCategoryGroup(db, userId, reviewId, input) }
}

it('recalculates exclusions, applies one currency and category once, then restores exactly those rows', async () => {
  const { preview, userId, reviewId, category, rows, client, checking, commit } = await groupFixture()
  expect(preview).toMatchObject({ eligibleCount: 22, excludedCount: 2, totalAmount: '-1320.00', currency: 'USD' })
  const receipt = await commit()
  expect((await commit()).id).toBe(receipt.id)
  const where = { accountId: checking.id, workspaceId: client.id, categoryId: category.id }
  expect(await db.transaction.count({ where })).toBe(22)
  expect((await reviewDetail(db, userId, reviewId)).queue.groups[0].rows.map(r => r.id).sort()).toEqual(rows.slice(0, 2).map(r => r.id).sort())
  const { previewVersion } = await previewCorrection(db, userId, receipt.id)
  await reverseReviewReceipt(db, userId, receipt.id, { previewVersion, reason: 'Different category', idempotencyKey: randomUUID() })
  expect(await db.transaction.count({ where })).toBe(0)
  expect((await reviewDetail(db, userId, reviewId)).queue.groups[0].rowCount).toBe(24)
})

it('rejects the entire batch on a one-row edit or a changed post-commit row', async () => {
  const f = await groupFixture()
  await db.transaction.update({ where: { id: f.rows[3].id }, data: { notes: 'Changed' } })
  await expect(f.commit()).rejects.toMatchObject({ status: 409 })
  expect(await db.transaction.count({ where: { categoryId: f.category.id } })).toBe(0)
  const other = await groupFixture()
  const receipt = await other.commit()
  await db.transaction.update({ where: { id: other.rows[5].id }, data: { notes: 'Changed' } })
  await expect(previewCorrection(db, other.userId, receipt.id)).rejects.toMatchObject({ status: 409 })
  expect(await db.transaction.count({ where: { categoryId: other.category.id } })).toBe(22)
})

it('resumes only unchanged dispositions across late imports, reports gaps, and never widens scope', async () => {
  const { userId, account, base, checking, scope } = await owner('personal')
  const card = await account('Card', 'EUR'), savings = await account('Savings')
  const other = await owner()
  const selection = { ...scope, accountIds: [checking.id, card.id, savings.id], periodStart: '2026-10-01', periodLabel: 'Q4 2026' }
  await expect(createReview(db, userId, other.scope)).rejects.toMatchObject({ status: 404 })
  const { id } = await createReview(db, userId, selection)
  const read = () => reviewDetail(db, userId, id)
  const finish = () => patchReview(db, userId, id, { status: 'COMPLETED' })
  const credit = { ...base, amount: -20, date: new Date('2026-12-31'), description: 'Cleaning' }
  await db.transaction.createMany({ data: [
    { ...credit, duplicateHash: randomUUID() }, { ...credit, duplicateHash: randomUUID() },
    { ...credit, duplicateHash: randomUUID(), accountId: card.id },
    { ...credit, duplicateHash: randomUUID(), accountId: other.checking.id },
    { ...credit, duplicateHash: randomUUID(), category: 'Legacy' },
    { ...credit, duplicateHash: randomUUID(), importOverlap: true },
    { ...credit, duplicateHash: randomUUID(), date: new Date('2027-01-01') },
  ] })
  const initial = await read()
  expect(initial.queue).toMatchObject({ total: 5, groups: [{ rowCount: 2 }], alreadyCategorized: [{ legacy: true }] })
  expect(initial.coverage.map(c => c.rowCountInPeriod).sort()).toEqual([0, 1, 4])
  expect(initial.queue.exceptions).toHaveLength(2)
  for (const { itemKey, itemType, version } of [...initial.queue.groups, ...initial.queue.exceptions]) {
    await setReviewItem(db, userId, id, { itemKey, itemType, version, disposition: 'DEFERRED' })
  }
  expect((await finish()).status).toBe('COMPLETED_WITH_OPEN_ITEMS')
  expect(await read()).toMatchObject({ deferred: 3, openItems: 3, gapCount: 1, status: 'COMPLETED_WITH_OPEN_ITEMS' })
  const batch = await db.importBatch.create({ data: { accountId: checking.id, filename: 'Late.csv', rowCount: 1 } })
  await db.transaction.create({ data: { ...credit, duplicateHash: randomUUID(), importBatchId: batch.id } })
  await expect(linkReviewImport(db, other.userId, other.reviewId, batch.id)).rejects.toMatchObject({ status: 404 })
  await linkReviewImport(db, userId, id, batch.id)
  await linkReviewImport(db, userId, id, batch.id)
  expect(await read()).toMatchObject({ status: 'IN_PROGRESS', deferred: 2, importBatchIds: [batch.id],
    queue: { total: 6, groups: [{ rowCount: 3, disposition: 'OPEN' }] } })
  expect(ReviewListSchema.parse(JSON.parse(JSON.stringify(await listReviews(db, userId)))).accounts).toHaveLength(3)
})

it('invalidates a pending payment on deferral, and finishes only with current data and known dispositions', async () => {
  const { userId, reviewId, invoice, row, base } = await rental()
  const input = { purpose: 'RENT' as const, transactionId: row.id, invoiceId: invoice.id }
  const { expectedVersion, previewVersion } = RentPreviewSchema.parse(await previewRentDecision(db, userId, reviewId, input))
  const read = () => reviewDetail(db, userId, reviewId)
  const { itemKey, itemType, version } = ReviewDetailSchema.parse(JSON.parse(JSON.stringify(await read()))).queue.exceptions[0]
  await setReviewItem(db, userId, reviewId, { itemKey, itemType, version, disposition: 'DEFERRED' })
  await expect(commitRentDecision(db, userId, reviewId, { ...input, expectedVersion, previewVersion, idempotencyKey: randomUUID() })).rejects.toMatchObject({ status: 409 })
  expect(await db.invoicePayment.count({ where: { invoiceId: invoice.id } })).toBe(0)
  const state = (await read()).queue.exceptions[0]
  await setReviewItem(db, userId, reviewId, { itemKey, itemType, version: state.version, disposition: 'DISMISSED' })
  await db.transaction.create({ data: { ...base, amount: -35, category: 'Fees', date: new Date('2026-12-31'), duplicateHash: randomUUID() } })
  expect((await patchReview(db, userId, reviewId, { status: 'COMPLETED' })).status).toBe('COMPLETED')
  await db.invoiceLineItem.create({ data: { invoiceId: invoice.id, description: 'Fee', unitPrice: 1, quantity: 1, chargeType: 'OTHER' } })
  expect(await read()).toMatchObject({ status: 'IN_PROGRESS', openItems: 1 })
})
