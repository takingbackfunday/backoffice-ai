import { randomUUID } from 'node:crypto'
import { afterAll, expect, it } from 'vitest'
import { db, owner } from './postgres-fixture'
import { assembleBridge, readinessFor, getTaxCloseReviewBridge } from './tax-close-bridge'

afterAll(() => db.$disconnect())

it('maps statement statuses and review coverage without conflating them', async () => {
  expect(readinessFor('RECONCILED', [])).toBe('bank_reconciled')
  expect(readinessFor('OWNER_ATTESTED', [])).toBe('owner_attested')
  expect(readinessFor('NEEDS_REVIEW', ['r1'])).toBe('bank_needs_review')
  expect(readinessFor('MISMATCHED', [])).toBe('bank_mismatched')
  expect(readinessFor('UNVERIFIED', ['r1'])).toBe('unverified_reviewed')
  expect(readinessFor('UNVERIFIED', [])).toBe('unverified_unreviewed')

  const bridge = assembleBridge({
    close: { id: 'close-1', taxYear: 2026, status: 'DRAFT', workspaceId: null, accountIds: ['acc-1'] },
    periods: [
      { id: 'p1', accountId: 'acc-1', period: '2026-01', currency: 'USD', status: 'RECONCILED' },
      { id: 'p2', accountId: 'acc-1', period: '2026-02', currency: 'USD', status: 'UNVERIFIED' },
      { id: 'p3', accountId: 'acc-1', period: '2026-03', currency: 'USD', status: 'UNVERIFIED' },
    ],
    reviews: [{
      id: 'review-1', status: 'COMPLETED',
      periodStart: new Date('2026-01-01'), periodEnd: new Date('2026-02-28'), accountIds: ['acc-1'],
      receiptCount: 2, receiptActionTypes: {}, reversedReceiptCount: 0,
    }],
    coverage: [{ accountId: 'acc-1', rowCountInPeriod: 10, hasZeroRowsInPeriod: false, hasTrailingGap: false, latestTxDateInPeriod: '2026-03-31' }],
  })
  expect(bridge.periods.map(p => p.readiness)).toEqual(['bank_reconciled', 'unverified_reviewed', 'unverified_unreviewed'])
  expect(bridge.periods[1].coveredByCompletedReviewIds).toEqual(['review-1'])
  expect(bridge.periods[2].coveredByCompletedReviewIds).toEqual([])
  expect(bridge.summary).toMatchObject({ bankReconciled: 1, unverifiedReviewed: 1, unverifiedUnreviewed: 1, completedReviews: 1 })
})

it('links completed reviews, receipts and observed coverage into a read-only close bridge', async () => {
  const { userId, checking, account, reviewId: fixtureReviewId } = await owner('property')
  const otherAccount = await account('Other')
  const close = await db.taxClose.create({ data: { userId, taxYear: 2026, accountIds: [checking.id] } })
  const months = ['2026-01', '2026-02', '2026-03', '2026-04', '2026-05']
  for (const [index, period] of months.entries()) {
    await db.statementPeriod.create({ data: { userId, closeId: close.id, accountId: checking.id, period,
      currency: 'USD', openingBalance: '0.00', closingBalance: '0.00',
      status: index === 0 ? 'RECONCILED' : index === 1 ? 'OWNER_ATTESTED' : 'UNVERIFIED' } })
  }
  // Ledger rows only in Jan->Mar, so April/May stay unverified with a trailing gap.
  for (const date of ['2026-01-10', '2026-02-10', '2026-03-10']) {
    await db.transaction.create({ data: { accountId: checking.id, amount: -10, date: new Date(date),
      description: `Bridge ${date}`, duplicateHash: randomUUID(), rawData: {} } })
  }
  const completed = await db.financialReview.create({ data: { userId, periodStart: new Date('2026-01-01'),
    periodEnd: new Date('2026-03-31'), periodLabel: 'Q1 2026', accountIds: [checking.id], status: 'COMPLETED',
    completedAt: new Date('2026-04-01') } })
  const inProgress = await db.financialReview.create({ data: { userId, periodStart: new Date('2026-04-01'),
    periodEnd: new Date('2026-06-30'), periodLabel: 'Q2 2026', accountIds: [checking.id], status: 'IN_PROGRESS' } })
  await db.financialReview.create({ data: { userId, periodStart: new Date('2026-01-01'), periodEnd: new Date('2026-03-31'),
    periodLabel: 'Other account', accountIds: [otherAccount.id], status: 'COMPLETED' } })
  const original = await db.reviewReceipt.create({ data: { userId, reviewId: completed.id, idempotencyKey: randomUUID(),
    actionType: 'ASSIGNMENT_BATCH_APPLY', summary: '1 entry → Oak', targetIds: [], beforeState: {}, afterState: {} } })
  await db.reviewReceipt.create({ data: { userId, reviewId: completed.id, idempotencyKey: randomUUID(),
    actionType: 'ASSIGNMENT_BATCH_REVERSE', summary: 'Restore 1 entry', targetIds: [],
    beforeState: {}, afterState: {}, reversesReceiptId: original.id } })

  const receiptsBefore = await db.reviewReceipt.count({ where: { userId } })
  const bridge = await getTaxCloseReviewBridge(db, userId, close.id)
  expect(bridge).toMatchObject({ closeId: close.id, taxYear: 2026, closeStatus: 'DRAFT', accountIds: [checking.id] })
  expect(bridge.note).toContain('does not reconcile')
  const byPeriod = Object.fromEntries(bridge.periods.map(p => [p.period, p]))
  expect(byPeriod['2026-01']).toMatchObject({ statementStatus: 'RECONCILED', readiness: 'bank_reconciled',
    coveredByCompletedReviewIds: [completed.id] })
  expect(byPeriod['2026-02']).toMatchObject({ statementStatus: 'OWNER_ATTESTED', readiness: 'owner_attested' })
  expect(byPeriod['2026-03']).toMatchObject({ statementStatus: 'UNVERIFIED', readiness: 'unverified_reviewed' })
  expect(byPeriod['2026-04']).toMatchObject({ statementStatus: 'UNVERIFIED', readiness: 'unverified_unreviewed',
    coveredByReviewIds: [inProgress.id], coveredByCompletedReviewIds: [] })
  expect(bridge.summary).toMatchObject({ bankReconciled: 1, ownerAttested: 1, unverifiedReviewed: 1,
    unverifiedUnreviewed: 2, completedReviews: 1, totalReceipts: 2 })
  expect(bridge.reviews.find(r => r.id === completed.id)).toMatchObject({ receiptCount: 2, reversedReceiptCount: 1,
    receiptActionTypes: { ASSIGNMENT_BATCH_APPLY: 1, ASSIGNMENT_BATCH_REVERSE: 1 } })
  expect(bridge.reviews.map(r => r.id).sort()).toEqual([completed.id, inProgress.id, fixtureReviewId].sort())
  // The fixture review (Dec 2026, IN_PROGRESS, no receipts) is in scope but
  // covers none of the Jan–May statement months asserted above.
  expect(bridge.reviews.find(r => r.id === fixtureReviewId)).toMatchObject({ status: 'IN_PROGRESS', receiptCount: 0 })
  // Read-only: nothing was written.
  expect(await db.reviewReceipt.count({ where: { userId } })).toBe(receiptsBefore)

  const foreign = await owner('property')
  await expect(getTaxCloseReviewBridge(db, foreign.userId, close.id)).rejects.toMatchObject({ status: 404 })
  await expect(getTaxCloseReviewBridge(db, userId, randomUUID())).rejects.toMatchObject({ status: 404 })
})
