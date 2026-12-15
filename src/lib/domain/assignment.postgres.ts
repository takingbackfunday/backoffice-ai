import { randomUUID } from 'node:crypto'
import { PrismaPg } from '@prisma/adapter-pg'
import { afterAll, expect, it } from 'vitest'
import { PrismaClient } from '@/generated/prisma/client'
import { commitAssignment, previewAssignment } from './assignment'
import { getObservedCoverage } from './observed-coverage'
import { getPerCurrencySummary } from './currency-summary'

const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.SPLITS_TEST_DATABASE_URL }) })
afterAll(() => db.$disconnect())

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
})
