import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { prisma } from '@/lib/prisma'
import { GET as receipts } from '@/app/api/receipts/route'
import { GET as suggestions } from '@/app/api/rules/suggestions/route'
import { GET as rules } from '@/app/api/rules/route'
import { createFinancialStatementsService } from '@/lib/financial-statements/service'
import { createFixedAssetService } from '@/lib/fixed-assets/service'
import { createMileageService } from '@/lib/mileage/service'

vi.mock('@clerk/nextjs/server', () => ({ auth: async () => ({ userId }) }))
vi.mock('@/lib/prisma', async () => {
  const { PrismaPg } = await import('@prisma/adapter-pg')
  const { PrismaClient } = await import('@/generated/prisma/client')
  return { prisma: new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.SPLITS_TEST_DATABASE_URL! }) }) }
})

const userId = randomUUID()
const owned = randomUUID()
const foreign = randomUUID()
const secret = `other-owner-${randomUUID()}`
const statements = createFinancialStatementsService(prisma)
const mileage = createMileageService(prisma)
const assets = createFixedAssetService(prisma)

// Seed through Prisma, bypassing application writers to simulate legacy cross-owner links.
beforeAll(async () => {
  const date = new Date('2025-03-01T00:00:00Z')
  for (const projectId of [owned, foreign]) {
    const name = projectId === owned ? 'Owned' : secret
    await prisma.project.create({ data: {
      id: projectId, userId: projectId === owned ? userId : randomUUID(), slug: randomUUID(), name, type: 'PROPERTY',
    } })
    const ref = { userId, projectId }
    const rule = { ...ref, conditions: {}, categoryName: 'Travel' }
    await prisma.categorizationRule.create({ data: { ...rule, name: 'Travel rule' } })
    await prisma.ruleSuggestion.create({ data: {
      ...rule, workspaceName: name, confidence: 'high', impact: 'low', reasoning: 'fixture', sourceEdits: [],
    } })
    await prisma.receipt.create({ data: { ...ref, originalHash: randomUUID(), originalSizeKb: 2, mimeType: 'image/png' } })
    await prisma.debt.create({ data: { ...ref, creditor: 'Bank', kind: 'MORTGAGE' } })
    await prisma.balanceItem.create({ data: { ...ref, kind: 'OTHER_ASSET', label: 'Item', amount: 100, date } })
    await prisma.fixedAsset.create({ data: {
      ...ref, name: 'Lot', assetClass: 'LAND', method: 'NONE', convention: 'NONE',
      placedInServiceDate: date, costBasis: 100, provenance: 'APP',
    } })
  }
  for (const projectId of [owned, foreign, null]) {
    await prisma.mileageTrip.create({ data: {
      userId, projectId, date, origin: 'A', destination: 'B', purpose: 'Inspection',
      miles: 10, vehicleLabel: 'Car', recordedAs: 'CONTEMPORANEOUS', provenance: 'APP',
    } })
  }
  await prisma.financialStatementSet.create({ data: {
    userId, entityName: 'Fixture', fiscalYear: 2025, asOfDate: date, currency: 'USD',
    accountIds: [], personalProjectIds: [owned, foreign], comparatives: [],
  } })
})
afterAll(() => prisma.$disconnect())

function checkProjection(data: unknown) {
  const json = JSON.stringify(data)
  expect(json).toContain(owned)
  expect(json).not.toContain(foreign)
  expect(json).not.toContain(secret)
}

it.each([
  ['rules', rules],
  ['suggestions', suggestions],
  ['receipts', () => receipts(new Request('http://localhost/api/receipts'))],
] as const)('keeps both %s rows but hides the other owner’s assignment', async (_, load) => {
  const response = await load()
  expect(response.status).toBe(200)
  const { data } = await response.json()
  expect(data).toHaveLength(2)
  checkProjection(data)
  expect(data).toContainEqual(expect.objectContaining({ projectId: null }))
})

it.each([
  ['assets', () => assets.listFixedAssets(userId), 2],
  ['trips', () => mileage.listMileageTrips(userId), 3],
  ['debts', () => statements.listDebts(userId), 2],
  ['balance items', () => statements.listItems(userId), 2],
  ['statement sets', () => statements.listSets(userId), 1],
] as const)('projects owned IDs only in live %s', async (_, load, count) => {
  const rows = await load()
  expect(rows).toHaveLength(count)
  checkProjection(rows)
})

it('keeps foreign and unassigned mileage buckets distinct at the same rate', async () => {
  const summary = await mileage.getMileageSummary(userId, { year: 2025 })
  expect(summary.tripCount).toBe(3)
  expect(summary.periods).toHaveLength(3)
  checkProjection(summary)
})

it('rejects a foreign inherited asset project atomically and accepts a repaired source', async () => {
  const bank = await prisma.institutionSchema.create({ data: { name: 'Asset bank', country: 'US', csvMapping: {} } })
  const account = await prisma.account.create({ data: {
    userId, institutionSchemaId: bank.id, name: 'Checking', type: 'CHECKING', currency: 'USD',
  } })
  const group = await prisma.categoryGroup.create({ data: { userId, name: 'Assets' } })
  const category = await prisma.category.create({ data: {
    userId, groupId: group.id, name: 'Land', statementRole: 'CAPITAL_PURCHASE',
  } })
  const source = await prisma.transaction.create({ data: {
    accountId: account.id, date: new Date('2025-01-10'), amount: '-500', description: 'Purchase',
    projectId: foreign, duplicateHash: randomUUID(), rawData: {}, tags: [],
  } })
  const promote = () => assets.promoteLinesToFixedAsset(userId, {
    lines: [{ transactionId: source.id }], capitalPurchaseCategoryId: category.id,
    asset: { name: 'New lot', assetClass: 'LAND' },
  })
  await expect(promote()).rejects.toMatchObject({ status: 404 })
  expect(await prisma.fixedAsset.count({ where: { userId, name: 'New lot' } })).toBe(0)
  expect(await prisma.transaction.findUniqueOrThrow({ where: { id: source.id } })).toMatchObject({
    categoryId: null, projectId: foreign, splitRevision: source.splitRevision,
  })
  await prisma.transaction.update({ where: { id: source.id }, data: { projectId: owned } })
  const { asset } = await promote()
  expect(await prisma.fixedAsset.findUniqueOrThrow({ where: { id: asset.id } })).toMatchObject({ projectId: owned })
})
