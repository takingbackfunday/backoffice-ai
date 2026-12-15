import { randomUUID } from 'node:crypto'
import { afterAll, expect, it } from 'vitest'
import { commitAssignment, previewAssignment } from './assignment'
import { getObservedCoverage } from './observed-coverage'
import { getPerCurrencySummary } from './currency-summary'
import { previewCorrection, reverseReviewReceipt } from './corrections'
import { db, owner, rental, property } from './postgres-fixture'
import { liveSuggestions } from '@/lib/invoice-matching'

afterAll(() => db.$disconnect())

it('rechecks pending matches against the current owner, property, currency and role', async () => {
  const { userId, row, invoice, project } = await rental()
  await db.invoicePaymentSuggestion.create({ data: { userId, transactionId: row.id, invoiceId: invoice.id, confidence: 'high', reasoning: 'exact' } })
  const read = () => liveSuggestions(db, userId)
  expect(await read()).toHaveLength(1)
  await db.invoice.update({ where: { id: invoice.id }, data: { currency: 'EUR' } })
  expect(await read()).toHaveLength(0)
  await db.invoice.update({ where: { id: invoice.id }, data: { currency: 'USD' } })
  const other = await property(userId, 'Elm')
  await db.transaction.update({ where: { id: row.id }, data: { workspaceId: other.project.id } })
  expect(await read()).toHaveLength(0)
  await db.transaction.update({ where: { id: row.id }, data: { workspaceId: project.id } })
  await db.workspace.update({ where: { id: project.id }, data: { accountingRole: 'PERSONAL' } })
  expect(await read()).toHaveLength(0)
  expect(await liveSuggestions(db, randomUUID())).toHaveLength(0)
})

it('rechecks assignment facts, preserves bank amounts and issues only one receipt across retries', async () => {
  const userId = randomUUID()
  await db.userPreference.create({ data: { userId, businessType: 'property' } })
  const bank = await db.institutionSchema.create({ data: { name: userId, country: 'US', csvMapping: {} } })
  const [checking, savings] = await Promise.all(['Checking', 'Savings'].map(name =>
    db.account.create({ data: { userId, institutionSchemaId: bank.id, type: 'CHECKING', name, currency: 'USD' } })))
  const personal = await db.workspace.create({ data: { userId, type: 'PROPERTY', name: 'Private', slug: 'private', accountingRole: 'PERSONAL' } })
  const oak = await db.workspace.create({ data: { userId, type: 'PROPERTY', name: 'Oak', slug: 'oak' } })
  const base = { accountId: checking.id, workspaceId: oak.id, date: new Date('2026-12-10'), rawData: {}, description: 'Supplies' }
  const row = await db.transaction.create({ data: { ...base, duplicateHash: randomUUID(), amount: -45 } })
  await db.transaction.create({ data: { ...base, duplicateHash: randomUUID(), amount: 45, workspaceId: personal.id } })
  await db.transaction.create({ data: { ...base, duplicateHash: randomUUID(), amount: -300, splits: { create: [
    { userId, workspaceId: oak.id, amount: -250 }, { userId, workspaceId: personal.id, amount: -50, sortOrder: 1 },
  ] } } })
  const scope = { accountIds: [checking.id, savings.id], periodStart: '2026-12-01', periodEnd: '2026-12-31' }
  expect((await getObservedCoverage(db, userId, scope)).map(a => a.rowCountInPeriod).sort()).toEqual([0, 3])
  const choice = async () => (await previewAssignment(db, userId, row.id)).choices.find(p => p.projectId === personal.id)!.previewVersion
  const input = { projectId: personal.id, previewVersion: await choice(), idempotencyKey: randomUUID() }
  await db.workspace.update({ where: { id: personal.id }, data: { name: 'Family' } })
  await expect(commitAssignment(db, userId, row.id, input)).rejects.toMatchObject({ status: 409 })
  input.previewVersion = await choice()
  const [a, b] = await Promise.all([commitAssignment(db, userId, row.id, input), commitAssignment(db, userId, row.id, input)])
  expect(a.id).toBe(b.id)
  expect(await db.reviewReceipt.count({ where: { userId } })).toBe(1)
  expect((await getPerCurrencySummary(db, userId, scope)).totals).toMatchObject([{
    inflow: '45.00', outflow: '345.00', assignedInflow: '0.00', assignedOutflow: '250.00', transactionCount: 3,
  }])
  const { previewVersion } = await previewCorrection(db, userId, a.id)
  await reverseReviewReceipt(db, userId, a.id, { previewVersion, reason: 'Correct purchase', idempotencyKey: randomUUID() })
  expect((await getPerCurrencySummary(db, userId, scope)).totals).toMatchObject([{
    inflow: '45.00', outflow: '345.00', assignedInflow: '0.00', assignedOutflow: '295.00', transactionCount: 3,
  }])
})

it('binds draft close impact, refuses protected allocations, and restores a legacy destination only by correction', async () => {
  const { userId, base, scope, reviewId, lock } = await owner()
  const legacy = await db.workspace.create({ data: { userId, name: 'Business', slug: 'business', type: 'PROPERTY', accountingRole: 'UNATTRIBUTED' } })
  const personal = await db.workspace.create({ data: { userId, name: 'Family', slug: 'family', type: 'OTHER', accountingRole: 'PERSONAL' } })
  const row = await db.transaction.create({ data: { ...base, workspaceId: legacy.id, duplicateHash: randomUUID() } })
  const read = () => previewAssignment(db, userId, row.id, reviewId)
  const choose = async () => (await read()).choices.find(c => c.projectId === personal.id)!.previewVersion
  const input = { projectId: personal.id, reviewId, previewVersion: await choose(), idempotencyKey: randomUUID() }
  const close = await db.taxClose.create({ data: { userId, taxYear: 2026, accountIds: scope.accountIds } })
  expect((await read()).impact).toMatchObject([{ closeId: close.id }])
  const apply = () => commitAssignment(db, userId, row.id, input)
  await expect(apply()).rejects.toMatchObject({ code: 'STALE_PREVIEW' })
  input.previewVersion = await choose()
  const receipt = await apply()
  const { previewVersion } = await previewCorrection(db, userId, receipt.id)
  await reverseReviewReceipt(db, userId, receipt.id, { previewVersion, reason: 'Wrong choice', idempotencyKey: randomUUID() })
  expect((await read()).current.projectId).toBe(legacy.id)
  expect((await read()).choices.some(c => c.projectId === legacy.id)).toBe(false)
  const allocation = await db.allocationSet.create({ data: { userId, transactionId: row.id, currency: 'USD', sourceAmount: row.amount, closeId: close.id } })
  expect((await read()).blocked).toContain('allocation')
  await lock()
  expect((await read()).blocked).toContain('locked')
  expect(await db.allocationSet.findUnique({ where: { id: allocation.id } })).toEqual(allocation)
})
