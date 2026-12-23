import { randomUUID } from 'node:crypto'
import { afterAll, expect, it } from 'vitest'
import { db, rental, property } from './postgres-fixture'
import { commitRentDecision, previewRentDecision } from './rent-deposit-commit'
import { previewCorrection, reverseReviewReceipt } from './corrections'
import { getRentStatusAndCandidates } from './rent-status'
import { getPerCurrencySummary } from './currency-summary'
import type { RentCommit } from './review-schemas'

afterAll(() => db.$disconnect())
type Fixture = Awaited<ReturnType<typeof rental>>
async function prepare(f: Fixture, rent = true) {
  const choice = rent
    ? { purpose: 'RENT' as const, transactionId: f.row.id, invoiceId: f.invoice.id }
    : { purpose: 'REFUNDABLE_DEPOSIT' as const, transactionId: f.row.id, leaseId: f.lease.id, confirmedRefundable: true as const }
  const p = await previewRentDecision(db, f.userId, f.reviewId, choice)
  const input = { ...choice, expectedVersion: p.expectedVersion, previewVersion: p.previewVersion, idempotencyKey: randomUUID() }
  return { p, input, commit: (payload: RentCommit = input) => commitRentDecision(db, f.userId, f.reviewId, payload) }
}
const status = (f: Fixture) => getRentStatusAndCandidates(db, f.userId, { reviewId: f.reviewId, periodMonth: '2026-12' })

it.each([true, false])('records exactly one attended decision (rent=%s), preserves bank evidence and releases it on correction', async rent => {
  const f = await rental()
  const { p, input, commit } = await prepare(f, rent)
  expect(p).toMatchObject({ beforeBalance: '0.00', afterBalance: rent ? '0.00' : '1200.00',
    rentBefore: rent ? '1200.00' : null, rentAfter: rent ? '0.00' : null,
    warnings: rent ? [] : ['ADVANCE_RENT_AS_DEPOSIT'], conflicts: ['MEMO_SUGGESTS_DEPOSIT'] })
  expect(await db.reviewReceipt.count({ where: { userId: f.userId } })).toBe(0)
  const [a, b] = await Promise.all([commit(), commit()])
  expect(a.id).toBe(b.id)
  expect((await commit()).id).toBe(a.id)
  await expect(commit({ ...input, previewVersion: 'different' })).rejects.toMatchObject({ status: 409 })
  expect((await status(f)).candidates).toHaveLength(0)
  expect((await status(f)).units[0].charges[0].outstanding).toBe(rent ? '0.00' : '1200.00')
  expect(await db.invoicePayment.count({ where: { invoiceId: f.invoice.id } })).toBe(rent ? 1 : 0)
  expect(await db.securityDepositEvent.count({ where: { leaseId: f.lease.id } })).toBe(rent ? 0 : 1)
  expect((await getPerCurrencySummary(db, f.userId, f.scope)).totals[0]).toMatchObject({
    inflow: '1200.00', assignedInflow: rent ? '1200.00' : '0.00',
  })
  await expect(previewCorrection(db, 'foreign', a.id)).rejects.toMatchObject({ status: 404 })
  const { previewVersion } = await previewCorrection(db, f.userId, a.id)
  const reverse = { reason: 'Wrong purpose', idempotencyKey: randomUUID(), previewVersion }
  const undo = () => reverseReviewReceipt(db, f.userId, a.id, reverse)
  const correction = await undo()
  expect(correction.reversesReceiptId).toBe(a.id)
  expect((await undo()).id).toBe(correction.id)
  await expect(previewCorrection(db, f.userId, a.id)).rejects.toMatchObject({ status: 409 })
  expect(await db.reviewReceipt.count({ where: { userId: f.userId } })).toBe(2)
  expect(await db.transaction.findUnique({ where: { id: f.row.id } })).toEqual(f.row)
  const where = { id: a.targetIds[1] }
  const event = rent ? await db.invoicePayment.findUnique({ where }) : await db.securityDepositEvent.findUnique({ where })
  expect(event).toMatchObject({ transactionId: null, reversedTransactionId: f.row.id,
    ...(rent ? { voidReason: reverse.reason, voidedAt: expect.any(Date) } : { reversalReason: reverse.reason, reversedAt: expect.any(Date) }) })
  expect((await status(f)).units[0].charges[0].outstanding).toBe('1200.00')
  expect((await status(f)).candidates).toHaveLength(1)
  await expect(commit({ ...input, idempotencyKey: randomUUID() })).rejects.toMatchObject({ status: 409 })
  await (await prepare(f, !rent)).commit()
})

it('allows just one of two concurrent competing payment/deposit decisions', async () => {
  const f = await rental()
  const [rent, deposit] = await Promise.all([prepare(f), prepare(f, false)])
  const results = await Promise.allSettled([rent.commit(), deposit.commit()])
  expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1)
  expect(results.find(r => r.status === 'rejected')).toMatchObject({ reason: { status: 409 } })
  const where = { transactionId: f.row.id }
  expect(await db.invoicePayment.count({ where }) + await db.securityDepositEvent.count({ where })).toBe(1)
  expect(await db.reviewReceipt.count({ where: { userId: f.userId } })).toBe(1)
})

it('rejects a dependent deposit reversal and a backdated event before the opening balance', async () => {
  const f = await rental()
  const a = await (await prepare(f, false)).commit()
  const data = { userId: f.userId, projectId: f.project.id, leaseId: f.lease.id, date: new Date('2026-12-03'), amount: '10' }
  await db.securityDepositEvent.create({ data: { ...data, kind: 'APPLIED_TO_RENT' } })
  await expect(previewCorrection(db, f.userId, a.id)).rejects.toMatchObject({ code: 'DEPOSIT_TIMELINE' })
  const other = await rental()
  await db.securityDepositEvent.create({ data: { ...data, userId: other.userId, projectId: other.project.id,
    leaseId: other.lease.id, kind: 'OPENING_BALANCE' } })
  await expect(prepare(other, false)).rejects.toMatchObject({ code: 'DEPOSIT_TIMELINE' })
})

it.each(['currency', 'cent', 'mixed', 'draft', 'split', 'bill', 'payment', 'invoice lock', 'lock', 'date', 'wrong property', 'scope', 'lease', 'memo'])(
  'rechecks live %s and makes no partial write', async change => {
    const f = await rental()
    const { userId, row, reviewId, invoice, lease, checking } = f
    const { commit } = await prepare(f, change !== 'memo')
    const where = { id: row.id }
    switch (change) {
      case 'currency': await db.account.update({ where: { id: checking.id }, data: { currency: 'EUR' } }); break
      case 'cent': await db.invoicePayment.create({ data: { invoiceId: invoice.id, amount: '0.01', paidDate: row.date } }); break
      case 'payment': await db.invoicePayment.create({ data: { invoiceId: invoice.id, transactionId: row.id, amount: row.amount, paidDate: row.date } }); break
      case 'mixed': await db.invoiceLineItem.create({ data: { invoiceId: invoice.id, description: 'fee', quantity: 1, unitPrice: 0, chargeType: 'OTHER' } }); break
      case 'draft': await db.lease.update({ where: { id: lease.id }, data: { status: 'DRAFT' } }); break
      case 'split': await db.transaction.update({ where, data: { splits: { create: [{ userId, amount: 600 }, { userId, amount: 600, sortOrder: 1 }] } } }); break
      case 'bill': await db.bill.create({ data: { userId, transactionId: row.id, amount: 1200, issueDate: row.date,
        vendorId: (await db.vendor.create({ data: { userId, name: 'Repair' } })).id } }); break
      case 'lock': await f.lock(); break
      case 'invoice lock': await f.lock('2026-11-30'); break
      case 'wrong property': await db.transaction.update({ where, data: { projectId: (await property(userId, 'Pine')).project.id } }); break
      case 'date': await db.transaction.update({ where, data: { date: new Date('2026-11-30') } }); break
      case 'scope': await db.financialReview.update({ where: { id: reviewId }, data: { accountIds: [(await f.account('Other')).id] } }); break
      case 'lease': await db.lease.update({ where: { id: lease.id }, data: { startDate: new Date('2026-12-02') } }); break
      case 'memo':
        await db.propertyProfile.update({ where: { id: f.profile.id }, data: { requireLastMonth: true } })
        await db.transaction.update({ where, data: { description: 'last month’s rent' } })
    }
    await expect(commit()).rejects.toMatchObject({ status: 409 })
    expect(await db.reviewReceipt.count({ where: { userId } })).toBe(0)
    expect(await db.securityDepositEvent.count({ where: { userId } })).toBe(0)
    expect(await db.invoicePayment.count({ where: { transactionId: row.id } })).toBe(change === 'payment' ? 1 : 0)
  })

it('blocks a deposit decision preview and commit when the bank date is locked', async () => {
  const f = await rental()
  const { commit } = await prepare(f, false)
  await f.lock()
  await expect(previewRentDecision(db, f.userId, f.reviewId, {
    purpose: 'REFUNDABLE_DEPOSIT', transactionId: f.row.id, leaseId: f.lease.id,
  })).rejects.toMatchObject({ status: 409, code: 'PERIOD_LOCKED' })
  await expect(commit()).rejects.toMatchObject({ status: 409, code: 'PERIOD_LOCKED' })
  expect(await db.reviewReceipt.count({ where: { userId: f.userId } })).toBe(0)
  expect(await db.securityDepositEvent.count({ where: { userId: f.userId } })).toBe(0)
})

it.each([true, false])('blocks reversal preview and commit when the bank date is locked (rent=%s)', async rent => {
  const f = await rental()
  const a = await (await prepare(f, rent)).commit()
  const { previewVersion } = await previewCorrection(db, f.userId, a.id)
  await f.lock()
  await expect(previewCorrection(db, f.userId, a.id)).rejects.toMatchObject({ status: 409, code: 'PERIOD_LOCKED' })
  await expect(reverseReviewReceipt(db, f.userId, a.id,
    { reason: 'Wrong purpose', idempotencyKey: randomUUID(), previewVersion }))
    .rejects.toMatchObject({ status: 409, code: 'PERIOD_LOCKED' })
  expect(await db.reviewReceipt.count({ where: { userId: f.userId } })).toBe(1)
  const where = { id: a.targetIds[1] }
  const event = rent ? await db.invoicePayment.findUnique({ where }) : await db.securityDepositEvent.findUnique({ where })
  expect(event).toMatchObject({ transactionId: f.row.id,
    ...(rent ? { voidedAt: null } : { reversedAt: null }) })
})
