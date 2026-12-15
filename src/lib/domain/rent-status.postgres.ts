import { randomUUID } from 'node:crypto'
import { afterAll, expect, it } from 'vitest'
import { db, rental, property } from './postgres-fixture'
import { getRentStatusAndCandidates } from './rent-status'

afterAll(() => db.$disconnect())
const month = { periodMonth: '2026-12' }

it('asks for property and account scope; limits evidence to selected accounts and one item per bank row', async () => {
  const { userId, reviewId, base, account, row, project } = await rental()
  const pine = await property(userId, 'Pine')
  const unassigned = await db.transaction.create({ data: { ...base, duplicateHash: randomUUID() } })
  await db.transaction.createMany({ data: [
    { ...base, duplicateHash: randomUUID(), accountId: (await account('Excluded')).id },
    { ...base, duplicateHash: randomUUID(), date: new Date('2026-11-30') },
    { ...base, duplicateHash: randomUUID(), workspaceId: pine.project.id },
  ] })
  const read = (extra = {}) => getRentStatusAndCandidates(db, userId, { ...month, reviewId, ...extra })
  expect(await read({ unitLabel: 'Apartment 2' })).toMatchObject({ status: 'AMBIGUOUS_UNIT', candidates: [], unitChoices: [{}, {}] })
  expect(await read({ reviewId: undefined })).toMatchObject({ status: 'SELECT_ACCOUNTS', candidates: [] })
  const result = await read()
  expect(result.candidates).toHaveLength(3)
  expect(result.candidates.find(c => c.transactionId === row.id)?.options).toMatchObject([{ projectId: project.id }])
  const undecided = result.candidates.find(c => c.transactionId === unassigned.id)!
  expect(undecided.status).toBe('NEEDS_ASSIGNMENT')
  expect(undecided.options).toHaveLength(2)
  expect(undecided.options.every(o => !o.eligibleForDeposit && !o.charges[0].eligibleForRent)).toBe(true)
  await db.lease.update({ where: { id: pine.lease.id }, data: { status: 'DRAFT' } })
  expect((await read({ unitLabel: 'Apartment 2' })).status).toBe('AMBIGUOUS_UNIT')
  await expect(read({ scope: { accountIds: ['foreign'], periodStart: '2026-12-01', periodEnd: '2026-12-31' }, reviewId: undefined })).rejects.toMatchObject({ status: 404 })
})

it('checks exact outstanding cents, records without a bank link, duplicates, mixed fees and missing periods', async () => {
  const { userId, reviewId, base, invoice, project, row } = await rental()
  const read = () => getRentStatusAndCandidates(db, userId, { ...month, reviewId })
  await db.transaction.create({ data: { ...base, duplicateHash: randomUUID(), workspaceId: project.id } })
  expect((await read()).candidates[0].options[0].charges[0]).toMatchObject({ exactRentMatch: true, eligibleForRent: true,
    conflicts: expect.arrayContaining(['MEMO_SUGGESTS_DEPOSIT', 'MULTIPLE_EQUAL_CREDITS']) })
  await db.invoicePayment.create({ data: { invoiceId: invoice.id, amount: '0.01', paidDate: row.date } })
  expect((await read()).candidates[0].options[0].charges[0]).toMatchObject({
    status: 'PARTIAL', outstanding: '1199.99', manualPayment: true, eligibleForRent: false,
  })
  await db.transaction.update({ where: { id: row.id }, data: { amount: '1199.99' } })
  expect((await read()).candidates.find(c => c.transactionId === row.id)?.options[0].charges[0].eligibleForRent).toBe(true)
  await db.invoice.update({ where: { id: invoice.id }, data: { currency: 'EUR' } })
  expect((await read()).candidates[0].options[0].charges[0]).toMatchObject({ eligibleForRent: false, conflicts: expect.arrayContaining(['CURRENCY_MISMATCH']) })
  await db.invoiceLineItem.create({ data: { invoiceId: invoice.id, description: 'Fee', unitPrice: 1, quantity: 1, chargeType: 'OTHER' } })
  expect((await read()).status).toBe('MIXED_CHARGE_LINES')
  await db.invoice.update({ where: { id: invoice.id }, data: { period: null } })
  expect((await read()).status).toBe('NO_CHARGE_RECORDED')
})
