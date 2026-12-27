import { randomUUID } from 'node:crypto'
import { afterAll, afterEach, expect, it, vi } from 'vitest'
import { db, owner, rental } from './postgres-fixture'
import { ReviewDetailSchema, ReviewListSchema, RentPreviewSchema, ScopePreviewSchema } from './review-schemas'
import { createReview, linkReviewImport, listReviews, patchReview, previewScope, reviewDetail, reviewImportedRows, setReviewItem } from './review-service'
import { assertActiveAccount } from '@/lib/accounts'
import { commitCategoryGroup, previewCategoryGroup } from './category-batch'
import { previewCorrection, reverseReviewReceipt } from './corrections'
import { commitRentDecision, previewRentDecision } from './rent-deposit-commit'
import { acquirePeriodLockGate } from '@/lib/period-locks/guard'

afterAll(() => db.$disconnect())
afterEach(() => vi.unstubAllEnvs())

async function groupFixture() {
  const { base, userId, reviewId, checking } = await owner('freelance')
  const client = await db.project.create({ data: { userId, name: 'Personal', type: 'CLIENT', slug: 'client' } })
  const group = await db.categoryGroup.create({ data: { name: 'Expenses', userId } })
  const category = await db.category.create({ data: { userId, groupId: group.id, name: 'Cleaning' } })
  const rows = await db.transaction.createManyAndReturn({ data: Array.from({ length: 24 }, (_, i) => ({
    ...base, duplicateHash: randomUUID(), projectId: client.id, description: `Bright Cleaning ${10000 + i}`, amount: -60,
  })) })
  const select = { transactionIds: rows.slice(2).map(r => r.id), targetCategoryId: category.id }
  const preview = await previewCategoryGroup(db, userId, reviewId, select)
  const input = { ...select, previewVersion: preview.previewVersion, expectedVersions: preview.expectedVersions, idempotencyKey: randomUUID() }
  return { preview, rows, userId, reviewId, category, client, checking, commit: () => commitCategoryGroup(db, userId, reviewId, input) }
}

async function statementReviewFixture() {
  const f = await owner('personal')
  const scope = { accountIds: [f.checking.id], periodStart: '2026-11-01', periodEnd: '2026-11-30', periodLabel: 'November 2026' }
  await db.financialReview.update({ where: { id: f.reviewId }, data: {
    periodStart: new Date(scope.periodStart), periodEnd: new Date(scope.periodEnd), periodLabel: scope.periodLabel,
  } })
  return { ...f, scope, period: '2026-11' }
}

async function categorizedPersonalRow(accountId: string, userId: string, date: string) {
  const group = await db.categoryGroup.create({ data: { name: 'Expenses', userId } })
  const category = await db.category.create({ data: { userId, groupId: group.id, name: 'Groceries' } })
  return db.transaction.create({ data: { accountId, date: new Date(date), rawData: {}, description: 'Groceries',
    amount: '-20.00', categoryId: category.id, category: 'Groceries', projectId: null, duplicateHash: randomUUID() } })
}

async function createStatementPeriod(userId: string, accountId: string, period: string, status: 'RECONCILED' | 'MISMATCHED') {
  const close = await db.taxClose.create({ data: { userId, taxYear: 2026, accountIds: [accountId] } })
  return db.statementPeriod.create({ data: { userId, closeId: close.id, accountId, period,
    currency: 'USD', openingBalance: '0.00', closingBalance: '0.00', status } })
}

it('recalculates exclusions, applies one currency and category once, then restores exactly those rows', async () => {
  const { preview, userId, reviewId, category, rows, client, checking, commit } = await groupFixture()
  expect(preview).toMatchObject({ eligibleCount: 22, excludedCount: 2, totalAmount: '-1320.00', currency: 'USD' })
  const receipt = await commit()
  expect((await commit()).id).toBe(receipt.id)
  const where = { accountId: checking.id, projectId: client.id, categoryId: category.id }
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
  const finish = async () => patchReview(db, userId, id, { status: 'COMPLETED', preparedVersion: (await read()).preparedVersion })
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
  // Flag off: every tier is undefined, so all three accounts are unverified.
  expect(await read()).toMatchObject({ deferred: 3, openItems: 3, gapCount: 3, dismissed: 0, status: 'COMPLETED_WITH_OPEN_ITEMS' })
  expect((await read()).coverage.every(c => c.evidence === 'unverified')).toBe(true)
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
  vi.stubEnv('STATEMENT_INTERVAL_COVERAGE_ENABLED', '1')
  const { userId, reviewId, invoice, row, base, project, checking } = await rental()
  const batch = await db.importBatch.create({ data: { accountId: checking.id, filename: 'December.csv', rowCount: 1 } })
  await db.importStatementHeader.create({ data: { importBatchId: batch.id, accountId: checking.id,
    periodStart: new Date('2026-12-01'), periodEnd: new Date('2026-12-31'), currency: 'USD', source: 'csv' } })
  const input = { purpose: 'RENT' as const, transactionId: row.id, invoiceId: invoice.id }
  const { expectedVersion, previewVersion } = RentPreviewSchema.parse(await previewRentDecision(db, userId, reviewId, input))
  const read = () => reviewDetail(db, userId, reviewId)
  const { itemKey, itemType, version } = ReviewDetailSchema.parse(JSON.parse(JSON.stringify(await read()))).queue.exceptions[0]
  await setReviewItem(db, userId, reviewId, { itemKey, itemType, version, disposition: 'DEFERRED' })
  await expect(commitRentDecision(db, userId, reviewId, { ...input, expectedVersion, previewVersion, idempotencyKey: randomUUID() })).rejects.toMatchObject({ status: 409 })
  expect(await db.invoicePayment.count({ where: { invoiceId: invoice.id } })).toBe(0)
  const state = (await read()).queue.exceptions[0]
  await setReviewItem(db, userId, reviewId, { itemKey, itemType, version: state.version, disposition: 'DISMISSED' })
  await db.transaction.create({ data: { ...base, projectId: project.id, amount: -35, category: 'Fees', date: new Date('2026-12-31'), duplicateHash: randomUUID() } })
  // DISMISSED never blocks a clean finish; full source-declared evidence covers the scope.
  expect(await read()).toMatchObject({ dismissed: 1, openItems: 0, gapCount: 0, canComplete: true })
  expect((await read()).coverage[0].evidence).toBe('full')
  expect((await patchReview(db, userId, reviewId, { status: 'COMPLETED', preparedVersion: (await read()).preparedVersion })).status).toBe('COMPLETED')
  await db.invoiceLineItem.create({ data: { invoiceId: invoice.id, description: 'Fee', unitPrice: 1, quantity: 1, chargeType: 'OTHER' } })
  expect(await read()).toMatchObject({ status: 'IN_PROGRESS', openItems: 1 })
})

it('keeps categorized business rows with no or UNATTRIBUTED assignment open as undecided work until resolved', async () => {
  const { userId, base, reviewId, scope } = await owner('freelance')
  const legacy = await db.project.create({ data: { userId, name: 'Business', type: 'OTHER', slug: 'business', accountingRole: 'UNATTRIBUTED' } })
  const client = await db.project.create({ data: { userId, name: 'Client', type: 'CLIENT', slug: 'client' } })
  const group = await db.categoryGroup.create({ data: { name: 'Expenses', userId } })
  const category = await db.category.create({ data: { userId, groupId: group.id, name: 'Cleaning' } })
  const nullRow = await db.transaction.create({ data: { ...base, accountId: scope.accountIds[0], categoryId: category.id, category: 'Cleaning',
    amount: -60, projectId: null, date: new Date('2026-12-02'), duplicateHash: randomUUID(), rawData: {} } })
  const legacyRow = await db.transaction.create({ data: { ...base, accountId: scope.accountIds[0], categoryId: category.id, category: 'Cleaning',
    amount: -40, projectId: legacy.id, date: new Date('2026-12-03'), duplicateHash: randomUUID(), rawData: {} } })
  const read = () => reviewDetail(db, userId, reviewId)
  const finish = async () => patchReview(db, userId, reviewId, { status: 'COMPLETED', preparedVersion: (await read()).preparedVersion })
  const initial = await read()
  // Both rows share one merchant group: a single grouped undecided item.
  expect(initial.queue.undecided).toHaveLength(1)
  expect(initial.queue.undecided[0].itemKey).toMatch(/^undecided_group:/)
  expect(initial.queue.undecided[0].rows.map(item => item.id).sort()).toEqual([nullRow.id, legacyRow.id].sort())
  expect(initial.queue.alreadyCategorized).toHaveLength(0)
  expect(initial).toMatchObject({ openItems: 1, canComplete: false })
  expect((await finish()).status).toBe('COMPLETED_WITH_OPEN_ITEMS')

  const first = initial.queue.undecided[0]
  await setReviewItem(db, userId, reviewId, { itemKey: first.itemKey, itemType: first.itemType,
    version: first.version, disposition: 'DEFERRED' })
  expect((await read()).queue.undecided.find(item => item.itemKey === first.itemKey)).toMatchObject({ disposition: 'DEFERRED' })

  await db.transaction.update({ where: { id: nullRow.id }, data: { projectId: client.id } })
  const afterAssign = await read()
  expect(afterAssign.queue.undecided.map(item => item.rows[0].id)).toEqual([legacyRow.id])
  expect(afterAssign.queue.undecided[0].itemKey).toBe(`undecided:${legacyRow.id}`)
  expect(afterAssign).toMatchObject({ openItems: 1 })
  expect(afterAssign.queue.undecided.every(item => item.disposition === 'OPEN')).toBe(true)

  await db.transaction.update({ where: { id: legacyRow.id }, data: { projectId: client.id } })
  const cleared = await read()
  expect(cleared.queue.undecided).toHaveLength(0)
  expect(cleared.queue.alreadyCategorized).toHaveLength(2)
  expect(cleared).toMatchObject({ openItems: 0 })
  expect(cleared.canComplete).toBe(cleared.gapCount === 0)
  expect((await finish()).status).toBe(cleared.gapCount === 0 ? 'COMPLETED' : 'COMPLETED_WITH_OPEN_ITEMS')
})

it('never prompts personal-mode rows for an assignment', async () => {
  const { userId, base, scope, reviewId } = await owner('personal')
  const group = await db.categoryGroup.create({ data: { name: 'Expenses', userId } })
  const category = await db.category.create({ data: { userId, groupId: group.id, name: 'Groceries' } })
  await db.transaction.create({ data: { ...base, accountId: scope.accountIds[0], categoryId: category.id, category: 'Groceries',
    amount: -20, projectId: null, date: new Date('2026-12-02'), duplicateHash: randomUUID(), rawData: {} } })
  const detail = await reviewDetail(db, userId, reviewId)
  expect(detail.queue.undecided).toHaveLength(0)
  expect(detail.queue.alreadyCategorized).toHaveLength(1)
  expect(detail).toMatchObject({ openItems: 0 })
  expect(detail.canComplete).toBe(detail.gapCount === 0)
})

it('forces open-item completion for a statement mismatch without absorbing a trailing gap', async () => {
  vi.stubEnv('STATEMENT_INTERVAL_COVERAGE_ENABLED', '1')
  const { userId, checking, reviewId, period } = await statementReviewFixture()
  const row = await categorizedPersonalRow(checking.id, userId, '2026-11-30')
  await createStatementPeriod(userId, checking.id, period, 'MISMATCHED')

  const initial = await reviewDetail(db, userId, reviewId)
  expect(initial).toMatchObject({ openItems: 0, gapCount: 0, statementMismatchCount: 1, canComplete: false })
  expect(initial.coverage[0]).toMatchObject({ statementIntervalTier: 'mismatched', hasTrailingGap: false })
  expect((await patchReview(db, userId, reviewId, {
    status: 'COMPLETED', preparedVersion: initial.preparedVersion,
  })).status).toBe('COMPLETED_WITH_OPEN_ITEMS')

  await db.transaction.update({ where: { id: row.id }, data: { date: new Date('2026-11-10') } })
  const trailing = await reviewDetail(db, userId, reviewId)
  // Mismatched evidence is its own count, never an unverified gap.
  expect(trailing).toMatchObject({ openItems: 0, gapCount: 0, statementMismatchCount: 1, canComplete: false })
  expect(trailing.coverage[0]).toMatchObject({ statementIntervalTier: 'mismatched', evidence: 'mismatched', hasTrailingGap: true })
})

it('absorbs trailing gaps with source-declared and reconciled statement coverage', async () => {
  vi.stubEnv('STATEMENT_INTERVAL_COVERAGE_ENABLED', '1')
  const { userId, checking, reviewId, period } = await statementReviewFixture()
  await categorizedPersonalRow(checking.id, userId, '2026-11-10')
  const batch = await db.importBatch.create({ data: { accountId: checking.id, filename: 'November.csv', rowCount: 1 } })
  await db.importStatementHeader.create({ data: { importBatchId: batch.id, accountId: checking.id,
    periodStart: new Date('2026-11-01'), periodEnd: new Date('2026-11-30'), currency: 'USD', source: 'csv' } })

  const declared = await reviewDetail(db, userId, reviewId)
  expect(declared).toMatchObject({ openItems: 0, gapCount: 0, statementMismatchCount: 0, canComplete: true })
  expect(declared.coverage[0]).toMatchObject({ statementIntervalTier: 'source-declared', evidence: 'full', hasTrailingGap: true })

  await createStatementPeriod(userId, checking.id, period, 'RECONCILED')
  const reconciled = await reviewDetail(db, userId, reviewId)
  expect(reconciled).toMatchObject({ openItems: 0, gapCount: 0, statementMismatchCount: 0, canComplete: true })
  expect(reconciled.coverage[0]).toMatchObject({ statementIntervalTier: 'reconciled', hasTrailingGap: true })
  expect((await patchReview(db, userId, reviewId, {
    status: 'COMPLETED', preparedVersion: reconciled.preparedVersion,
  })).status).toBe('COMPLETED')
})

it('keeps a completed review for a basis-only change but reopens on a new overlapping close', async () => {
  vi.stubEnv('STATEMENT_INTERVAL_COVERAGE_ENABLED', '1')
  const { userId, checking, reviewId, period } = await statementReviewFixture()
  await categorizedPersonalRow(checking.id, userId, '2026-11-30')
  const statement = await createStatementPeriod(userId, checking.id, period, 'RECONCILED')
  const { preparedVersion } = await reviewDetail(db, userId, reviewId)
  await patchReview(db, userId, reviewId, { status: 'COMPLETED', preparedVersion })
  await db.statementPeriod.update({ where: { id: statement.id }, data: { status: 'OWNER_ATTESTED' } })
  const attested = await reviewDetail(db, userId, reviewId)
  expect(attested).toMatchObject({ preparedVersion, status: 'COMPLETED', canComplete: true, gapCount: 0 })
  expect(attested.coverage[0].statementEvidence).toMatchObject({ bankReconciled: 0, ownerAttested: 1 })

  await createStatementPeriod(userId, checking.id, period, 'RECONCILED')
  const overlap = await reviewDetail(db, userId, reviewId)
  expect(overlap.preparedVersion).not.toBe(preparedVersion)
  expect(overlap.status).toBe('IN_PROGRESS')
  expect(overlap.coverage[0].overlappingCloses).toHaveLength(2)
})

it('invalidates a completed review when reconciled statement evidence becomes mismatched', async () => {
  vi.stubEnv('STATEMENT_INTERVAL_COVERAGE_ENABLED', '1')
  const { userId, checking, reviewId, period } = await statementReviewFixture()
  await categorizedPersonalRow(checking.id, userId, '2026-11-30')
  const statement = await createStatementPeriod(userId, checking.id, period, 'RECONCILED')

  const initial = await reviewDetail(db, userId, reviewId)
  expect(initial).toMatchObject({ openItems: 0, gapCount: 0, statementMismatchCount: 0, canComplete: true })
  expect((await patchReview(db, userId, reviewId, {
    status: 'COMPLETED', preparedVersion: initial.preparedVersion,
  })).status).toBe('COMPLETED')

  await db.statementPeriod.update({ where: { id: statement.id }, data: { status: 'MISMATCHED' } })
  const changed = await reviewDetail(db, userId, reviewId)
  expect(changed.preparedVersion).not.toBe(initial.preparedVersion)
  expect(changed).toMatchObject({ status: 'IN_PROGRESS', statementMismatchCount: 1, canComplete: false })
  await expect(patchReview(db, userId, reviewId, {
    status: 'COMPLETED', preparedVersion: initial.preparedVersion,
  })).rejects.toMatchObject({ status: 409, code: 'STALE_PREVIEW' })
})

it('keeps archived accounts in review scope and prior-year suggestions', async () => {
  const { userId, checking, account, scope } = await owner('personal')
  const archived = await account('Old Checking')
  await db.account.update({ where: { id: archived.id }, data: { archivedAt: new Date() } })
  const { id } = await createReview(db, userId, { ...scope, accountIds: [checking.id, archived.id] })
  expect((await reviewDetail(db, userId, id)).accountIds).toEqual(expect.arrayContaining([archived.id]))
  const finished = await patchReview(db, userId, id, { status: 'COMPLETED', preparedVersion: (await reviewDetail(db, userId, id)).preparedVersion })
  const finishedVersion = (await db.financialReview.findUnique({ where: { id }, select: { preparedVersion: true } }))?.preparedVersion
  const listed = await listReviews(db, userId)
  expect(listed.accounts.map(a => a.id)).toContain(archived.id)
  expect(listed.accounts.find(a => a.id === archived.id)).toMatchObject({ archived: true, type: 'CHECKING',
    institution: expect.any(String) })
  expect(listed.accounts.find(a => a.id === archived.id)?.name).toContain('· Archived')
  expect(listed.suggested).not.toHaveProperty('accountIds')
  const narrowed = await patchReview(db, userId, id, { accountIds: [checking.id] })
  expect(narrowed.accountIds).toEqual([checking.id])
  // Reopening by scope change preserves the last reviewed date and preparedVersion.
  expect(narrowed.status).toBe('IN_PROGRESS')
  expect((await db.financialReview.findUnique({ where: { id }, select: { preparedVersion: true } }))?.preparedVersion).toBe(finishedVersion)
  expect(narrowed.completedAt?.getTime()).toBe(finished.completedAt?.getTime())
})

it('lets a quiet account with union header evidence finish clean and preserves lastReviewedAt across reopen', async () => {
  vi.stubEnv('STATEMENT_INTERVAL_COVERAGE_ENABLED', '1')
  const { userId, checking, reviewId } = await statementReviewFixture()
  const read = () => reviewDetail(db, userId, reviewId)
  const quiet = await read()
  expect(quiet).toMatchObject({ gapCount: 1, canComplete: false, lastReviewedAt: null, changedSinceReview: false, dismissed: 0 })
  expect(quiet.coverage[0]).toMatchObject({ evidence: 'unverified', hasZeroRowsInPeriod: true })

  for (const [periodStart, periodEnd] of [['2026-11-01', '2026-11-15'], ['2026-11-16', '2026-11-30']] as const) {
    const batch = await db.importBatch.create({ data: { accountId: checking.id, filename: `${periodStart}.csv`, rowCount: 0 } })
    await db.importStatementHeader.create({ data: { importBatchId: batch.id, accountId: checking.id,
      periodStart: new Date(periodStart), periodEnd: new Date(periodEnd), currency: 'USD', source: 'csv' } })
  }
  const covered = await read()
  expect(covered).toMatchObject({ gapCount: 0, canComplete: true })
  expect(covered.coverage[0]).toMatchObject({ evidence: 'full', statementIntervalTier: 'source-declared', rowCountInPeriod: 0,
    statementInterval: { periodStart: '2026-11-01', periodEnd: '2026-11-30' } })
  expect(ReviewDetailSchema.parse(JSON.parse(JSON.stringify(covered)))).toMatchObject({ dismissed: 0, lastReviewedAt: null, changedSinceReview: false })

  const finished = await patchReview(db, userId, reviewId, { status: 'COMPLETED', preparedVersion: covered.preparedVersion })
  expect(finished.status).toBe('COMPLETED')
  const afterFinish = await read()
  expect(afterFinish).toMatchObject({ status: 'COMPLETED', changedSinceReview: false })
  expect(afterFinish.lastReviewedAt).toBe(finished.completedAt?.toISOString())

  await categorizedPersonalRow(checking.id, userId, '2026-11-10')
  const changed = await read()
  expect(changed).toMatchObject({ status: 'IN_PROGRESS', changedSinceReview: true, canComplete: true })
  expect(changed.lastReviewedAt).toBe(finished.completedAt?.toISOString())
})

it('counts dismissed separately, preserves lastReviewedAt on reopen, and still suggests from a once-finished review', async () => {
  vi.stubEnv('STATEMENT_INTERVAL_COVERAGE_ENABLED', '1')
  const { userId, checking, reviewId } = await statementReviewFixture()
  const batch = await db.importBatch.create({ data: { accountId: checking.id, filename: 'November.csv', rowCount: 1 } })
  await db.importStatementHeader.create({ data: { importBatchId: batch.id, accountId: checking.id,
    periodStart: new Date('2026-11-01'), periodEnd: new Date('2026-11-30'), currency: 'USD', source: 'csv' } })
  await db.transaction.create({ data: { accountId: checking.id, date: new Date('2026-11-10'), rawData: {}, description: 'Coffee',
    amount: '-5.00', duplicateHash: randomUUID() } })
  const read = () => reviewDetail(db, userId, reviewId)
  const open = await read()
  expect(open).toMatchObject({ openItems: 1, canComplete: false })
  const finished = await patchReview(db, userId, reviewId, { status: 'COMPLETED', preparedVersion: open.preparedVersion })
  expect(finished.status).toBe('COMPLETED_WITH_OPEN_ITEMS')

  const item = (await read()).queue.exceptions[0]
  await setReviewItem(db, userId, reviewId, { itemKey: item.itemKey, itemType: item.itemType, version: item.version, disposition: 'DISMISSED' })
  const reopenedDetail = await read()
  expect(reopenedDetail).toMatchObject({ status: 'IN_PROGRESS', dismissed: 1, openItems: 0, gapCount: 0, canComplete: true, changedSinceReview: true })
  expect(reopenedDetail.lastReviewedAt).toBe(finished.completedAt?.toISOString())
  expect((await listReviews(db, userId, new Date('2027-01-15T00:00:00Z'))).suggested)
    .toEqual({ periodStart: '2026-12-01', periodEnd: '2026-12-31', periodLabel: 'December 2026' })
  expect((await previewScope(db, userId, { periodStart: '2026-12-01', periodEnd: '2026-12-31' }))
    .accounts.find(a => a.id === checking.id)).toMatchObject({ rowCount: 0, previous: true, suggested: true })
  expect((await patchReview(db, userId, reviewId, { status: 'COMPLETED', preparedVersion: reopenedDetail.preparedVersion })).status).toBe('COMPLETED')
})

it('allows unchanged scope and label-only renames after a receipt, and rejects actual scope changes', async () => {
  const { userId, reviewId, checking, commit } = await groupFixture()
  await commit()
  const finished = await patchReview(db, userId, reviewId, { status: 'COMPLETED', preparedVersion: (await reviewDetail(db, userId, reviewId)).preparedVersion })
  expect(finished.status).toBe('COMPLETED_WITH_OPEN_ITEMS')
  const scope = { periodStart: '2026-12-01', periodEnd: '2026-12-31', accountIds: [checking.id] }
  const storedVersion = (await db.financialReview.findUnique({ where: { id: reviewId }, select: { preparedVersion: true } }))?.preparedVersion
  expect(storedVersion).toBeTruthy()

  const renamed = await patchReview(db, userId, reviewId, { ...scope, periodLabel: 'Renamed December' })
  expect(renamed).toMatchObject({ periodLabel: 'Renamed December', status: 'COMPLETED_WITH_OPEN_ITEMS' })
  expect(renamed.completedAt?.getTime()).toBe(finished.completedAt?.getTime())
  expect((await db.financialReview.findUnique({ where: { id: reviewId }, select: { preparedVersion: true } }))?.preparedVersion)
    .toBe(storedVersion)
  const detail = await reviewDetail(db, userId, reviewId)
  expect(detail).toMatchObject({ periodLabel: 'Renamed December', changedSinceReview: false })
  expect(detail.lastReviewedAt).toBe(finished.completedAt?.toISOString())

  expect((await patchReview(db, userId, reviewId, { periodLabel: 'Again' })).periodLabel).toBe('Again')
  await db.account.update({ where: { id: checking.id }, data: { archivedAt: new Date() } })
  expect((await patchReview(db, userId, reviewId, { ...scope, periodLabel: 'Archived rename' })).periodLabel).toBe('Archived rename')

  const bank = await db.institutionSchema.findFirst({ where: { name: userId } })
  const extra = await db.account.create({ data: { userId, name: 'Extra', currency: 'USD', type: 'CHECKING', institutionSchemaId: bank!.id } })
  await expect(patchReview(db, userId, reviewId, { periodStart: '2026-11-01' })).rejects.toMatchObject({ status: 409 })
  await expect(patchReview(db, userId, reviewId, { periodEnd: '2026-12-30' })).rejects.toMatchObject({ status: 409 })
  await expect(patchReview(db, userId, reviewId, { accountIds: [checking.id, extra.id] })).rejects.toMatchObject({ status: 409 })
  await expect(patchReview(db, userId, reviewId, { accountIds: [extra.id] })).rejects.toMatchObject({ status: 409 })
})

it('preserves completedAt when a receipt reopens a finished review', async () => {
  const f = await groupFixture()
  await f.commit()
  const finished = await patchReview(db, f.userId, f.reviewId, { status: 'COMPLETED', preparedVersion: (await reviewDetail(db, f.userId, f.reviewId)).preparedVersion })
  const finishedVersion = (await db.financialReview.findUnique({ where: { id: f.reviewId }, select: { preparedVersion: true } }))?.preparedVersion
  const remaining = (await reviewDetail(db, f.userId, f.reviewId)).queue.groups[0]
  const select = { transactionIds: remaining.rows.map(r => r.id), targetCategoryId: f.category.id }
  const preview = await previewCategoryGroup(db, f.userId, f.reviewId, select)
  await commitCategoryGroup(db, f.userId, f.reviewId, { ...select, previewVersion: preview.previewVersion,
    expectedVersions: preview.expectedVersions, idempotencyKey: randomUUID() })
  const after = await db.financialReview.findUnique({ where: { id: f.reviewId } })
  expect(after).toMatchObject({ status: 'IN_PROGRESS', preparedVersion: finishedVersion })
  expect(after?.completedAt?.getTime()).toBe(finished.completedAt?.getTime())
})

it('reports no changes since review after a pure reopen, and changes after a new row', async () => {
  vi.stubEnv('STATEMENT_INTERVAL_COVERAGE_ENABLED', '1')
  const { userId, checking, reviewId } = await statementReviewFixture()
  const batch = await db.importBatch.create({ data: { accountId: checking.id, filename: 'November.csv', rowCount: 1 } })
  await db.importStatementHeader.create({ data: { importBatchId: batch.id, accountId: checking.id,
    periodStart: new Date('2026-11-01'), periodEnd: new Date('2026-11-30'), currency: 'USD', source: 'csv' } })
  await categorizedPersonalRow(checking.id, userId, '2026-11-10')
  const read = () => reviewDetail(db, userId, reviewId)
  const finished = await patchReview(db, userId, reviewId, { status: 'COMPLETED', preparedVersion: (await read()).preparedVersion })
  expect(finished.status).toBe('COMPLETED')
  const finishedVersion = (await read()).preparedVersion
  expect(await read()).toMatchObject({ status: 'COMPLETED', changedSinceReview: false })

  const reopened = await patchReview(db, userId, reviewId, { status: 'IN_PROGRESS' })
  expect(reopened.status).toBe('IN_PROGRESS')
  expect(reopened.completedAt?.getTime()).toBe(finished.completedAt?.getTime())
  expect((await db.financialReview.findUnique({ where: { id: reviewId }, select: { preparedVersion: true } }))?.preparedVersion).toBe(finishedVersion)
  const pure = await read()
  expect(pure).toMatchObject({ status: 'IN_PROGRESS', changedSinceReview: false })
  expect(pure.lastReviewedAt).toBe(finished.completedAt?.toISOString())

  // A label-only patch carrying status must reopen (not take the label-only path), still with no data change.
  const refFinished = await patchReview(db, userId, reviewId, { status: 'COMPLETED', preparedVersion: (await read()).preparedVersion })
  expect(refFinished.status).toBe('COMPLETED')
  const labelled = await patchReview(db, userId, reviewId, { periodLabel: 'Renamed November', status: 'IN_PROGRESS' })
  expect(labelled).toMatchObject({ periodLabel: 'Renamed November', status: 'IN_PROGRESS' })
  expect(labelled.completedAt?.getTime()).toBe(refFinished.completedAt?.getTime())
  expect(await read()).toMatchObject({ periodLabel: 'Renamed November', changedSinceReview: false })

  await categorizedPersonalRow(checking.id, userId, '2026-11-20')
  const changed = await read()
  expect(changed).toMatchObject({ changedSinceReview: true, status: 'IN_PROGRESS' })
  expect(changed.lastReviewedAt).toBe(refFinished.completedAt?.toISOString())
})

it('previews scope without creating a review and suggests a silent archived previous account', async () => {
  const { userId, checking, account, base, reviewId } = await owner('personal')
  await db.financialReview.delete({ where: { id: reviewId } })
  const archived = await account('Old Checking')
  const silent = await account('Quiet Savings')
  await db.account.update({ where: { id: archived.id }, data: { archivedAt: new Date() } })
  await db.financialReview.create({ data: { userId, periodStart: new Date('2026-11-01'), periodEnd: new Date('2026-11-30'),
    periodLabel: 'November 2026', accountIds: [checking.id, archived.id, silent.id] } })
  await db.transaction.create({ data: { ...base, date: new Date('2026-12-05'), duplicateHash: randomUUID() } })
  const before = await db.financialReview.count({ where: { userId } })
  const preview = ScopePreviewSchema.parse(await previewScope(db, userId, { periodStart: '2026-12-01', periodEnd: '2026-12-31' }))
  expect(preview.accounts).toHaveLength(3)
  expect(preview.accounts.find(a => a.id === archived.id)).toEqual({ id: archived.id, rowCount: 0, previous: true, suggested: true })
  expect(preview.accounts.find(a => a.id === silent.id)).toMatchObject({ rowCount: 0, previous: true, suggested: true })
  expect(preview.accounts.find(a => a.id === checking.id)).toMatchObject({ rowCount: 1, previous: true, suggested: true })
  expect(await db.financialReview.count({ where: { userId } })).toBe(before)
  await expect(previewScope(db, userId, { periodStart: '2026-12-31', periodEnd: '2026-12-01' })).rejects.toMatchObject({ status: 400 })
  await expect(previewScope(db, userId, { periodStart: '2026-13-01', periodEnd: '2026-12-31' })).rejects.toMatchObject({ status: 400 })
})

it('treats a full-month review for the previewed period itself as comparable', async () => {
  const { userId, checking, account, reviewId } = await owner('personal')
  await db.financialReview.delete({ where: { id: reviewId } })
  const archived = await account('Old Checking')
  await db.account.update({ where: { id: archived.id }, data: { archivedAt: new Date() } })
  const onlyNov = await account('November Only')
  await db.financialReview.create({ data: { userId, periodStart: new Date('2026-11-01'), periodEnd: new Date('2026-11-30'),
    periodLabel: 'November 2026', accountIds: [checking.id, onlyNov.id] } })
  await db.financialReview.create({ data: { userId, periodStart: new Date('2026-12-01'), periodEnd: new Date('2026-12-31'),
    periodLabel: 'December 2026', accountIds: [checking.id, archived.id] } })
  const preview = await previewScope(db, userId, { periodStart: '2026-12-01', periodEnd: '2026-12-31' })
  expect(preview.accounts.find(a => a.id === archived.id)).toEqual({ id: archived.id, rowCount: 0, previous: true, suggested: true })
  expect(preview.accounts.find(a => a.id === onlyNov.id)).toMatchObject({ rowCount: 0, previous: false, suggested: false })
  expect(preview.accounts.find(a => a.id === checking.id)).toMatchObject({ previous: true })
})

it('keeps the suggested month on the previous calendar month after a custom review', async () => {
  const { userId, checking, account, reviewId } = await owner('personal')
  await db.financialReview.delete({ where: { id: reviewId } })
  const prev = await account('Previous')
  await db.financialReview.create({ data: { userId, periodStart: new Date('2026-09-01'), periodEnd: new Date('2026-09-30'),
    periodLabel: 'September 2026', accountIds: [prev.id] } })
  await db.financialReview.create({ data: { userId, periodStart: new Date('2026-10-15'), periodEnd: new Date('2026-11-14'),
    periodLabel: 'Custom', accountIds: [checking.id] } })
  const listed = await listReviews(db, userId, new Date('2026-12-15T00:00:00Z'))
  expect(listed.suggested).toEqual({ periodStart: '2026-11-01', periodEnd: '2026-11-30', periodLabel: 'November 2026' })
  const preview = await previewScope(db, userId, { periodStart: '2026-12-01', periodEnd: '2026-12-31' })
  expect(preview.accounts.find(a => a.id === prev.id)).toMatchObject({ previous: true, suggested: true })
  expect(preview.accounts.find(a => a.id === checking.id)).toMatchObject({ previous: false })
})

it('reuses the most recently updated review with the exact same scope', async () => {
  const { userId, checking, account, scope } = await owner('personal')
  const extra = await account('Extra')
  const input = { ...scope, accountIds: [checking.id, extra.id] }
  const first = await createReview(db, userId, input)
  await new Promise(resolve => setTimeout(resolve, 5))
  const second = await db.financialReview.create({ data: { userId, periodStart: new Date(input.periodStart),
    periodEnd: new Date(input.periodEnd), periodLabel: 'Second', accountIds: [extra.id, checking.id],
    status: 'COMPLETED_WITH_OPEN_ITEMS' } })
  const before = await db.financialReview.count({ where: { userId } })
  const reused = await createReview(db, userId, { ...input, accountIds: [extra.id, checking.id], periodLabel: 'Third' })
  expect(reused).toMatchObject({ id: second.id, periodLabel: 'Second', status: 'COMPLETED_WITH_OPEN_ITEMS' })
  expect(await db.financialReview.count({ where: { userId } })).toBe(before)
  const other = await createReview(db, userId, { ...input, accountIds: [extra.id] })
  expect(other.id).not.toBe(first.id)
  expect(other.id).not.toBe(second.id)
})

it('disambiguates same-name accounts in list and detail labels', async () => {
  const { userId, checking, base } = await owner('personal')
  const bank = await db.institutionSchema.create({ data: { name: 'Bank B', country: 'US', csvMapping: {} } })
  const dup = await db.account.create({ data: { userId, name: 'Checking', currency: 'EUR', type: 'SAVINGS',
    institutionSchemaId: bank.id } })
  const { id } = await createReview(db, userId, { periodStart: '2026-12-01', periodEnd: '2026-12-31',
    periodLabel: 'December 2026', accountIds: [checking.id, dup.id] })
  await db.transaction.createMany({ data: [
    { ...base, duplicateHash: randomUUID(), date: new Date('2026-12-03'), description: 'Alpha' },
    { ...base, accountId: dup.id, duplicateHash: randomUUID(), date: new Date('2026-12-04'), description: 'Beta' },
  ] })
  const byId = new Map((await listReviews(db, userId)).accounts.map(a => [a.id, a]))
  expect(byId.get(checking.id)?.name).toBe(`Checking · ${userId} · Checking · USD · ref ${checking.id.slice(-6)}`)
  expect(byId.get(dup.id)).toMatchObject({ institution: 'Bank B', type: 'SAVINGS', currency: 'EUR', archived: false })
  expect(byId.get(dup.id)?.name).toBe(`Checking · Bank B · Savings · EUR · ref ${dup.id.slice(-6)}`)
  const detail = await reviewDetail(db, userId, id)
  const expected = [byId.get(checking.id)!.name, byId.get(dup.id)!.name].sort()
  expect(detail.coverage.map(c => c.accountName).sort()).toEqual(expected)
  const rows = [...detail.queue.exceptions, ...detail.queue.groups].flatMap(item => item.rows)
  expect(rows.map(r => r.account).sort()).toEqual(expected)
  expect((await reviewDetail(db, userId, id)).preparedVersion).toBe(detail.preparedVersion)
})

it('labels imported-row reviews as limited and rejects archived import destinations', async () => {
  const f = await owner('personal')
  const batch = await db.importBatch.create({ data: { accountId: f.checking.id, filename: 'Nov.csv', rowCount: 2 } })
  await db.transaction.createMany({ data: [
    { ...f.base, importBatchId: batch.id, date: new Date('2026-11-01'), duplicateHash: randomUUID() },
    { ...f.base, importBatchId: batch.id, date: new Date('2026-11-30'), duplicateHash: randomUUID() },
  ] })
  const { id } = await reviewImportedRows(db, f.userId, [batch.id])
  const stored = await db.financialReview.findUnique({ where: { id }, select: { periodLabel: true, accountIds: true } })
  expect(stored).toMatchObject({ periodLabel: 'Imported · November 2026', accountIds: [f.checking.id] })
  const archived = await db.account.update({ where: { id: f.checking.id }, data: { archivedAt: new Date() } })
  let caught: unknown
  try { assertActiveAccount(archived) } catch (err) { caught = err }
  expect(caught).toMatchObject({ status: 409, code: 'ACCOUNT_ARCHIVED' })
})

it('renaming an account keeps deferred and dismissed items and a finished review finished', async () => {
  const { userId, base, reviewId, checking } = await owner('personal')
  await db.transaction.createMany({ data: [
    { ...base, accountId: checking.id, date: new Date('2026-12-02'), description: 'Coffee Shop 10001', amount: '-20.00', duplicateHash: randomUUID() },
    { ...base, accountId: checking.id, date: new Date('2026-12-03'), description: 'Coffee Shop 10002', amount: '-20.00', duplicateHash: randomUUID() },
    { ...base, accountId: checking.id, date: new Date('2026-12-04'), description: 'Solo Purchase 20001', amount: '-20.00', duplicateHash: randomUUID() },
  ] })
  const read = () => reviewDetail(db, userId, reviewId)
  const initial = await read()
  const group = initial.queue.groups[0]
  const solo = initial.queue.exceptions[0]
  await setReviewItem(db, userId, reviewId, { itemKey: group.itemKey, itemType: group.itemType, version: group.version, disposition: 'DEFERRED' })
  await setReviewItem(db, userId, reviewId, { itemKey: solo.itemKey, itemType: solo.itemType, version: solo.version, disposition: 'DISMISSED' })
  const finished = await patchReview(db, userId, reviewId, { status: 'COMPLETED', preparedVersion: (await read()).preparedVersion })
  const before = await read()
  expect(before).toMatchObject({ status: finished.status, deferred: 1, dismissed: 1, changedSinceReview: false })

  await db.account.update({ where: { id: checking.id }, data: { name: 'Renamed Checking' } })
  const after = await read()
  expect(after).toMatchObject({ status: finished.status, deferred: 1, dismissed: 1, changedSinceReview: false })
  expect(after.status).not.toBe('IN_PROGRESS')
  expect(after.preparedVersion).toBe(before.preparedVersion)
  expect(after.queue.groups[0]).toMatchObject({ disposition: 'DEFERRED' })
  expect(after.queue.exceptions[0]).toMatchObject({ disposition: 'DISMISSED' })
  expect(after.queue.groups[0].rows.every(r => r.account === 'Renamed Checking')).toBe(true)
})

it('renaming an account keeps a dismissed rent candidate and a COMPLETED review', async () => {
  vi.stubEnv('STATEMENT_INTERVAL_COVERAGE_ENABLED', '1')
  const { userId, reviewId, row, base, project, checking } = await rental()
  const batch = await db.importBatch.create({ data: { accountId: checking.id, filename: 'December.csv', rowCount: 1 } })
  await db.importStatementHeader.create({ data: { importBatchId: batch.id, accountId: checking.id,
    periodStart: new Date('2026-12-01'), periodEnd: new Date('2026-12-31'), currency: 'USD', source: 'csv' } })
  const read = () => reviewDetail(db, userId, reviewId)
  const item = (await read()).queue.exceptions[0]
  expect(item.itemType).toBe('RENT_CREDIT_EXCEPTION')
  await setReviewItem(db, userId, reviewId, { itemKey: item.itemKey, itemType: item.itemType, version: item.version, disposition: 'DISMISSED' })
  await db.transaction.create({ data: { ...base, projectId: project.id, amount: -35, category: 'Fees', date: new Date('2026-12-31'), duplicateHash: randomUUID() } })
  expect((await patchReview(db, userId, reviewId, { status: 'COMPLETED', preparedVersion: (await read()).preparedVersion })).status).toBe('COMPLETED')
  const before = await read()
  expect(before).toMatchObject({ status: 'COMPLETED', dismissed: 1, changedSinceReview: false })

  await db.account.update({ where: { id: checking.id }, data: { name: 'Renamed Bank' } })
  const after = await read()
  expect(after).toMatchObject({ status: 'COMPLETED', dismissed: 1, changedSinceReview: false })
  expect(after.preparedVersion).toBe(before.preparedVersion)
  expect(after.queue.exceptions[0]).toMatchObject({ disposition: 'DISMISSED', itemKey: item.itemKey })
  expect(after.queue.exceptions[0].rows[0].account).toBe('Renamed Bank')
  expect(after.queue.exceptions[0].candidate).toMatchObject({ account: 'Renamed Bank' })
  expect(after.queue.exceptions[0].rows[0].id).toBe(row.id)
})

it('rejects missing or stale preparedVersion on both finish statuses, but not on reopen', async () => {
  const { userId, reviewId } = await owner('personal')
  const detail = await reviewDetail(db, userId, reviewId)
  for (const status of ['COMPLETED', 'COMPLETED_WITH_OPEN_ITEMS'] as const) {
    await expect(patchReview(db, userId, reviewId, { status })).rejects.toMatchObject({ status: 409, code: 'STALE_PREVIEW' })
    await expect(patchReview(db, userId, reviewId, { status, preparedVersion: 'not-the-live-version' }))
      .rejects.toMatchObject({ status: 409, code: 'STALE_PREVIEW' })
  }
  expect((await db.financialReview.findUnique({ where: { id: reviewId }, select: { status: true } }))?.status).toBe('IN_PROGRESS')
  // Reopen binds no version.
  expect((await patchReview(db, userId, reviewId, { status: 'IN_PROGRESS' })).status).toBe('IN_PROGRESS')
  expect((await patchReview(db, userId, reviewId, { status: 'COMPLETED', preparedVersion: detail.preparedVersion })).status)
    .toBe(detail.canComplete ? 'COMPLETED' : 'COMPLETED_WITH_OPEN_ITEMS')
})

async function expectFinishRefusedUnderGate(exclusive: boolean) {
  const { userId, reviewId } = await owner('personal')
  const detail = await reviewDetail(db, userId, reviewId)
  let release!: () => void
  let acquired!: () => void
  const releaseGate = new Promise<void>(resolve => { release = resolve })
  const gateLocked = new Promise<void>(resolve => { acquired = resolve })
  const holder = db.$transaction(async tx => {
    await acquirePeriodLockGate(tx, userId, exclusive)
    acquired()
    await releaseGate
  }, { timeout: 30_000 })
  await gateLocked
  try {
    // The finish's exclusive try-lock is its first statement and must refuse
    // without waiting, whichever mode the holder took.
    await expect(patchReview(db, userId, reviewId, { status: 'COMPLETED', preparedVersion: detail.preparedVersion }))
      .rejects.toMatchObject({ status: 409, code: 'STALE_PREVIEW' })
    expect((await db.financialReview.findUnique({ where: { id: reviewId }, select: { status: true } }))?.status).toBe('IN_PROGRESS')
  } finally {
    release()
  }
  await holder
  // The advisory holder wrote nothing, so the same version finishes afterwards.
  expect((await patchReview(db, userId, reviewId, { status: 'COMPLETED', preparedVersion: detail.preparedVersion })).status)
    .toBe(detail.canComplete ? 'COMPLETED' : 'COMPLETED_WITH_OPEN_ITEMS')
}

it('refuses to finish under a shared-only period-gate holder (dated edits and guard triggers)', async () => {
  // Shared is what transaction/split edits take via the period-lock-guard
  // triggers (and what imports/manual creates/receipt commits take in-app).
  await expectFinishRefusedUnderGate(false)
})

it('refuses to finish under an exclusive period-gate holder, without waiting', async () => {
  await expectFinishRefusedUnderGate(true)
})

it('serializes finish against an account-only writer instead of finishing on a stale snapshot', async () => {
  const { userId, reviewId, checking, base } = await owner('personal')
  const read = () => reviewDetail(db, userId, reviewId)
  const detail = await read()
  // Account row FOR UPDATE held open with no period gate at all: the
  // finish's exclusive gate passes, so the account NOWAIT lock must fail
  // as stale (55P03).
  let release!: () => void
  let acquired!: () => void
  const releaseWriter = new Promise<void>(resolve => { release = resolve })
  const writerLocked = new Promise<void>(resolve => { acquired = resolve })
  const writer = db.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "Account" WHERE "userId" = ${userId} AND id = ${checking.id} FOR UPDATE`
    acquired()
    await releaseWriter
    await tx.transaction.create({ data: { ...base, accountId: checking.id, date: new Date('2026-12-05'),
      description: 'Late manual entry', duplicateHash: randomUUID() } })
  }, { isolationLevel: 'Serializable', timeout: 30_000 })
  await writerLocked
  try {
    await expect(patchReview(db, userId, reviewId, { status: 'COMPLETED', preparedVersion: detail.preparedVersion }))
      .rejects.toMatchObject({ status: 409, code: 'STALE_PREVIEW' })
    expect((await db.financialReview.findUnique({ where: { id: reviewId }, select: { status: true } }))?.status).toBe('IN_PROGRESS')
  } finally {
    release()
  }
  await writer
  // The writer committed a new row: the old version is stale without any contention.
  await expect(patchReview(db, userId, reviewId, { status: 'COMPLETED', preparedVersion: detail.preparedVersion }))
    .rejects.toMatchObject({ status: 409, code: 'STALE_PREVIEW' })
  const fresh = await read()
  expect(fresh.preparedVersion).not.toBe(detail.preparedVersion)
  expect((await patchReview(db, userId, reviewId, { status: 'COMPLETED', preparedVersion: fresh.preparedVersion })).status)
    .toBe(fresh.canComplete ? 'COMPLETED' : 'COMPLETED_WITH_OPEN_ITEMS')
})
