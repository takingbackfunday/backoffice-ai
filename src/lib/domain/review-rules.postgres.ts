import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { db, owner } from './postgres-fixture'
import { prisma } from '@/lib/prisma'
import { commitCategoryGroup, previewCategoryGroup } from './category-batch'
import { previewCorrection, reverseReviewReceipt } from './corrections'
import { reviewDetail } from './review-service'
import {
  applyRuleOffer, checkReviewRules, declineRuleOffer, previewRuleOffer, reviewRuleUuid,
} from './review-rules'
import { applyRuleChange, previewRuleChange } from '@/lib/mcp/saved-rule-service'
import { FinanceInputError } from '@/lib/mcp/finance-data'
import { previewAssignmentBatch, commitAssignmentBatch } from './broad-batch'
import { loadUserRules } from '@/lib/rules/user-rules'
import { categorizeRows } from '@/lib/rules/categorize-batch'
import { RuleCheckSchema, RuleOfferApplyBodySchema, RuleOfferPreviewBodySchema, RuleOfferPreviewSchema, RuleOfferResultSchema } from './review-schemas'

vi.mock('@/lib/prisma', async () => {
  const { PrismaPg } = await import('@prisma/adapter-pg')
  const { PrismaClient } = await import('@/generated/prisma/client')
  return { prisma: new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.SPLITS_TEST_DATABASE_URL! }) }) }
})

beforeAll(() => {
  vi.stubEnv('ENCRYPTION_SECRET', randomUUID())
  vi.stubEnv('REVIEW_RULES_ENABLED', '1')
})
afterAll(async () => {
  vi.unstubAllEnvs()
  await db.$disconnect()
  await prisma.$disconnect()
})

async function fixture() {
  const { userId, base, reviewId, checking } = await owner('freelance')
  const group = await db.categoryGroup.create({ data: { name: 'Expenses', userId } })
  const category = await db.category.create({ data: { userId, groupId: group.id, name: 'Cleaning & maintenance' } })
  const other = await db.category.create({ data: { userId, groupId: group.id, name: 'Repairs' } })
  const client = await db.project.create({ data: { userId, name: 'Client', type: 'CLIENT', slug: 'client' } })
  const payee = await db.payee.create({ data: { userId, name: 'Bright Payee' } })
  const make = (description: string, extra: Record<string, unknown> = {}) => db.transaction.create({
    data: { ...base, accountId: checking.id, description, amount: -60, duplicateHash: randomUUID(), ...extra },
  })
  return { userId, base, reviewId, checking, category, other, client, payee, make }
}

type Fixture = Awaited<ReturnType<typeof fixture>>

async function applyCategory(f: Fixture, ids: string[], keyword?: string, excludedIds?: string[], projectId?: string) {
  const preview = await previewCategoryGroup(db, f.userId, f.reviewId,
    { transactionIds: ids, targetCategoryId: f.category.id, ...(projectId ? { projectId } : {}) })
  return commitCategoryGroup(db, f.userId, f.reviewId, {
    transactionIds: ids, targetCategoryId: f.category.id, ...(projectId ? { projectId } : {}),
    previewVersion: preview.previewVersion, expectedVersions: preview.expectedVersions,
    idempotencyKey: randomUUID(),
    ...(keyword ? { offerRule: { keyword, ...(excludedIds ? { excludedIds } : {}) } } : {}),
  })
}

async function setOfferState(receiptId: string, patch: Record<string, unknown>) {
  const stored = await db.reviewReceipt.findUniqueOrThrow({ where: { id: receiptId } })
  const after = stored.afterState as { ruleOffer?: Record<string, unknown> }
  await db.reviewReceipt.update({ where: { id: receiptId }, data: {
    afterState: JSON.parse(JSON.stringify(
      { ...(stored.afterState as object), ruleOffer: { ...after.ruleOffer, ...patch } })),
  } })
}

async function saveBrightOffer(f: Fixture) {
  const rows = await brightGroup(f)
  const receipt = await applyCategory(f, [rows[0].id, rows[1].id], 'Bright Cleaning', [rows[2].id])
  const preview = await previewRuleOffer(db, f.userId, f.reviewId, receipt.id, { keyword: 'Bright Cleaning' })
  if (preview.status !== 'ready') throw new Error(`expected ready preview, got ${preview.status}`)
  const saved = await applyRuleOffer(db, f.userId, f.reviewId, receipt.id, {
    keyword: 'Bright Cleaning', priority: preview.priority, previewVersion: preview.previewVersion,
    previewHash: preview.previewHash, expiresAt: preview.expiresAt, acknowledgeExcluded: true,
  })
  if (saved.status !== 'saved') throw new Error(`expected saved, got ${saved.status}`)
  return { rows, receipt, preview, saved }
}

async function brightGroup(f: Fixture) {
  return Promise.all([
    f.make('Bright Cleaning 20001'),
    f.make('Bright Cleaning 20002'),
    f.make('Bright Cleaning 20003'),
  ])
}

it('saves one reviewed OR rule for future imports with the required assignment and explicit Payee', async () => {
  const f = await fixture()
  const [a, b, excluded] = await categorizedBrightGroup(f)
  const receipt = await applyAssignment(f, [a.id, b.id], { keyword: 'Bright Cleaning' })
  const args = [db, f.userId, f.reviewId, receipt.id] as const
  const body = RuleOfferPreviewBodySchema.parse({ payeeId: f.payee.id, variants: [' Bright Cleaning ', 'BC*Services'] })
  await expect(previewRuleOffer(...args, { ...body, includeProject: false })).rejects.toMatchObject({ status: 400 })
  const before = await db.transaction.findMany({ where: { accountId: f.checking.id }, orderBy: { id: 'asc' } })
  const preview = RuleOfferPreviewSchema.parse(await previewRuleOffer(...args, body))
  if (preview.status !== 'ready') throw new Error('expected preview')
  expect(preview).toMatchObject({
    payee: { payeeId: f.payee.id, name: f.payee.name, variants: ['Bright Cleaning', 'BC*Services'] },
    selectedCount: 2, matchedSelectedCount: 2, excludedMatches: [{ id: excluded.id }],
    impact: { evaluatedCount: 3, matches: 3, wins: 3 }, projectName: f.client.name,
  })
  const save = RuleOfferApplyBodySchema.parse({ ...body, previewHash: preview.previewHash,
    previewVersion: preview.previewVersion, expiresAt: preview.expiresAt, acknowledgeExcluded: true })
  await expect(applyRuleOffer(...args, { ...save, acknowledgeExcluded: false })).rejects.toMatchObject({ status: 409 })
  const saved = await applyRuleOffer(...args, save)
  expect(saved).toMatchObject({ status: 'saved', differs: false })
  expect(await applyRuleOffer(...args, save)).toEqual(saved)
  expect(await db.savedRuleChangeReceipt.count({ where: { userId: f.userId } })).toBe(1)
  expect(await db.transaction.findMany({ where: { accountId: f.checking.id }, orderBy: { id: 'asc' } })).toEqual(before)
  const rules = await loadUserRules(f.userId, db)
  expect(rules).toHaveLength(1)
  const descriptions = ['Bright Cleaning 7777', 'DEBIT bc*services 7']
  const next = categorizeRows(descriptions.map(description => ({
    description, accountName: 'Another bank', date: '2027-01-02T00:00:00Z', amount: -55, duplicateHash: randomUUID(),
  })), rules)
  next.forEach((row, i) => expect(row).toMatchObject({
    description: descriptions[i], suggestedCategoryId: f.category.id, suggestedPayeeId: f.payee.id, suggestedProjectId: f.client.id,
  }))
})

it('rejects stale or foreign Payee offers and compares all variants, project and Payee for equivalence', async () => {
  const f = await fixture()
  const [a, b, c] = await brightGroup(f)
  const receipt = await applyCategory(f, [a.id, b.id], 'Bright Cleaning', [c.id], f.client.id)
  const args = [db, f.userId, f.reviewId, receipt.id] as const
  const draft = { payeeId: f.payee.id, variants: ['Bright Cleaning', 'BC*Services'] }
  const foreign = (await fixture()).payee
  await expect(previewRuleOffer(...args, { ...draft, payeeId: foreign.id })).rejects.toMatchObject({ status: 404 })
  await expect(previewRuleOffer(...args, { ...draft, variants: ['Bright Cleaning', 'POS Purchase'] }))
    .rejects.toMatchObject({ status: 400 })
  const twin = await db.categorizationRule.create({ data: {
    userId: f.userId, name: 'Other assignment', priority: 55, categoryId: f.category.id, categoryName: f.category.name,
    payeeId: f.payee.id, conditions: { any: ['bc*services', 'BRIGHT CLEANING'].map(value => ({
      field: 'description', operator: 'contains', value,
    })) },
  } })
  expect(await previewRuleOffer(...args, { ...draft, includeProject: false })).toMatchObject({ status: 'equivalent', ruleId: twin.id })
  const preview = await previewRuleOffer(...args, draft)
  if (preview.status !== 'ready') throw new Error('expected preview')
  expect(preview.displaced).toMatchObject([{ payeeName: f.payee.name, priority: 55, count: 3 }])
  const save = { ...draft, previewVersion: preview.previewVersion, previewHash: preview.previewHash,
    expiresAt: preview.expiresAt, acknowledgeExcluded: true }
  await expect(applyRuleOffer(...args, { ...save, variants: ['Bright Cleaning'] })).rejects.toMatchObject({ status: 409 })
  await db.transaction.update({ where: { id: c.id }, data: { description: 'New description' } })
  await expect(applyRuleOffer(...args, save)).rejects.toMatchObject({ status: 409 })
  await db.categorizationRule.update({ where: { id: twin.id }, data: { payeeId: null, projectId: f.client.id, priority: 5 } })
  expect(await previewRuleOffer(...args, draft)).toMatchObject({
    status: 'ready', impact: { matches: 2, wins: 0 }, competing: [{ priority: 5, count: 2 }],
  })
  expect(await db.savedRuleChangeReceipt.count({ where: { userId: f.userId } })).toBe(0)
  expect(await offerStatus(receipt.id)).toBe('pending')
})

it('checks existing rules per winner with import-equivalent facts and masked projects', async () => {
  const f = await fixture()
  const [r1, r2, r3] = await Promise.all([
    f.make('Bright Cleaning 20001', { payeeId: f.payee.id, notes: 'routine' }),
    f.make('Bright Cleaning 20002'),
    f.make('Harbor Repairs 30001'),
  ])
  // Legacy categoryName-only rule pointing at another owner's project:
  // the action is reported, but the project name stays masked.
  const foreignProject = await db.project.create({ data: {
    userId: randomUUID(), name: 'Someone Else Project', type: 'PROPERTY', slug: `foreign-${randomUUID()}`,
  } })
  await db.categorizationRule.create({ data: { userId: f.userId, name: 'Harbor', priority: 20,
    conditions: { all: [{ field: 'description', operator: 'contains', value: 'Harbor' }] },
    categoryName: 'Repairs', categoryId: null, projectId: foreignProject.id } })
  await db.categorizationRule.create({ data: { userId: f.userId, name: 'Bright', priority: 10,
    conditions: { all: [{ field: 'description', operator: 'contains', value: 'Bright' }] },
    categoryName: 'Cleaning & maintenance', categoryId: f.category.id } })
  // A payee-name rule must NOT match: import rows carry no payee name.
  await db.categorizationRule.create({ data: { userId: f.userId, name: 'PayeeRule', priority: 1,
    conditions: { all: [{ field: 'payeeName', operator: 'contains', value: 'Bright Payee' }] },
    categoryName: 'Repairs', categoryId: f.other.id } })
  // Blank stored label resolves from the owned category; an owned assignable
  // project is named.
  const r4 = await f.make('Oakland Supplies 50001')
  await db.categorizationRule.create({ data: { userId: f.userId, name: 'Oakland', priority: 15,
    conditions: { all: [{ field: 'description', operator: 'contains', value: 'Oakland' }] },
    categoryName: '', categoryId: f.other.id, projectId: f.client.id } })
  const result = RuleCheckSchema.parse(
    await checkReviewRules(db, f.userId, f.reviewId, [r1.id, r2.id, r3.id, r4.id]))
  expect(result.activeRuleCount).toBe(4)
  expect(result.evaluatedIds).toEqual([r1.id, r2.id, r3.id, r4.id])
  expect(result.suggestedKeyword).toBeNull()
  const bright = result.winners.find(w => w.ruleName === 'Bright')!
  expect(bright.transactionIds.sort()).toEqual([r1.id, r2.id].sort())
  expect(bright.categoryId).toBe(f.category.id)
  const harbor = result.winners.find(w => w.ruleName === 'Harbor')!
  expect(harbor.transactionIds).toEqual([r3.id])
  // Legacy name-only category resolves to the owned category id.
  expect(harbor.categoryId).toBe(f.other.id)
  expect(harbor.categoryName).toBe('Repairs')
  // A project import would not apply (another owner's) is not reported:
  // setsProject follows import's assignable-destination gate.
  expect(harbor.setsProject).toBe(false)
  expect(harbor.projectName).toBeNull()
  const oakland = result.winners.find(w => w.ruleName === 'Oakland')!
  expect(oakland.transactionIds).toEqual([r4.id])
  expect(oakland.categoryName).toBe('Repairs')
  expect(oakland.setsProject).toBe(true)
  expect(oakland.projectName).toBe('Client')
  expect(result.winners.some(w => w.ruleName === 'PayeeRule')).toBe(false)
})

it('suggests a keyword only with no winners and recurring rows, null for mixed merchants', async () => {
  const f = await fixture()
  const [a, b] = await Promise.all([f.make('Bright Cleaning 20001'), f.make('Bright Cleaning 20002')])
  const first = await checkReviewRules(db, f.userId, f.reviewId, [a.id, b.id])
  expect(first.winners).toEqual([])
  expect(first.suggestedKeyword).toBe('Bright Cleaning')

  const g = await fixture()
  const [c, d] = await Promise.all([g.make('Bright Cleaning 20001'), g.make('Harbor Repairs 30001')])
  const mixed = await checkReviewRules(db, g.userId, g.reviewId, [c.id, d.id])
  expect(mixed.suggestedKeyword).toBeNull()
})

it('saves an opted-in rule after excluding one row, requiring acknowledgement, without duplicates on retry', async () => {
  const f = await fixture()
  const rows = await brightGroup(f)
  const receipt = await applyCategory(f, [rows[0].id, rows[1].id], 'Bright Cleaning', [rows[2].id])
  const after = receipt.afterState as { ruleOffer?: { status: string; excludedIds: string[] }; requestHash?: string }
  expect(after.ruleOffer?.status).toBe('pending')
  expect(after.ruleOffer?.excludedIds).toEqual([rows[2].id])
  expect(after.requestHash).toBeTruthy()

  // The pending offer survives a reload (review detail).
  const detail = await reviewDetail(db, f.userId, f.reviewId)
  expect(detail.features.rules).toBe(true)
  expect(detail.ruleOffers).toEqual([{
    receiptId: receipt.id, keyword: 'Bright Cleaning', projectName: null, requiresProject: false,
    summary: 'When description contains "Bright Cleaning", set category to Cleaning & maintenance',
  }])

  const preview = RuleOfferPreviewSchema.parse(
    await previewRuleOffer(db, f.userId, f.reviewId, receipt.id, { keyword: 'Bright Cleaning' }))
  if (preview.status !== 'ready') throw new Error(`expected ready preview, got ${preview.status}`)
  expect(preview).toMatchObject({ selectedCount: 2, matchedSelectedCount: 2, priority: 40,
    categoryName: 'Cleaning & maintenance' })
  expect(preview.excludedMatches.map(r => r.id)).toEqual([rows[2].id])

  const applyInput = {
    keyword: 'Bright Cleaning', priority: preview.priority, previewVersion: preview.previewVersion,
    previewHash: preview.previewHash, expiresAt: preview.expiresAt, acknowledgeExcluded: false,
  }
  await expect(applyRuleOffer(db, f.userId, f.reviewId, receipt.id, applyInput))
    .rejects.toMatchObject({ status: 409 })

  const saved = RuleOfferResultSchema.parse(
    await applyRuleOffer(db, f.userId, f.reviewId, receipt.id, { ...applyInput, acknowledgeExcluded: true }))
  if (saved.status !== 'saved') throw new Error('expected saved')
  const rules = await db.categorizationRule.findMany({ where: { userId: f.userId } })
  expect(rules).toHaveLength(1)
  expect(rules[0]).toMatchObject({ id: saved.ruleId, categoryId: f.category.id, isActive: true })
  expect(rules[0].conditions).toEqual({ all: [{ field: 'description', operator: 'contains', value: 'Bright Cleaning' }] })
  const changeReceipts = await db.savedRuleChangeReceipt.findMany({ where: { userId: f.userId } })
  expect(changeReceipts).toHaveLength(1)
  expect(changeReceipts[0].approvalChannel).toBe('review')

  // Retry and re-preview return the same saved rule; nothing duplicates.
  const retry = await applyRuleOffer(db, f.userId, f.reviewId, receipt.id, { ...applyInput, acknowledgeExcluded: true })
  expect(retry).toEqual({ status: 'saved', ruleId: saved.ruleId, isActive: true, keyword: 'Bright Cleaning', differs: false })
  expect(await previewRuleOffer(db, f.userId, f.reviewId, receipt.id, { keyword: 'Bright Cleaning' }))
    .toEqual({ status: 'saved', ruleId: saved.ruleId, isActive: true, keyword: 'Bright Cleaning', differs: false })
  expect(await db.categorizationRule.count({ where: { userId: f.userId } })).toBe(1)
  expect(await db.savedRuleChangeReceipt.count({ where: { userId: f.userId } })).toBe(1)
  const excludedRow = await db.transaction.findUnique({ where: { id: rows[2].id } })
  expect(excludedRow?.categoryId).toBeNull()

  // The saved rule categorizes the next matching import.
  const imported = categorizeRows([{
    description: 'Bright Cleaning 99999', notes: null, amount: -60, currency: 'USD',
    accountName: 'Checking', date: '2026-12-05T00:00:00.000Z', duplicateHash: randomUUID(),
  }], await loadUserRules(f.userId, db))
  expect(imported[0]).toMatchObject({ suggestedCategoryId: f.category.id, matchedRuleId: saved.ruleId })

  // Reversing the category receipt leaves the saved rule untouched.
  const { previewVersion } = await previewCorrection(db, f.userId, receipt.id)
  await reverseReviewReceipt(db, f.userId, receipt.id,
    { previewVersion, reason: 'Wrong category', idempotencyKey: randomUUID() })
  expect(await db.transaction.count({ where: { categoryId: f.category.id } })).toBe(0)
  const ruleAfterReverse = await db.categorizationRule.findUnique({ where: { id: saved.ruleId } })
  expect(ruleAfterReverse?.isActive).toBe(true)
})

it('declines an offer while preserving the receipt and removing it from the detail', async () => {
  const f = await fixture()
  const rows = await brightGroup(f)
  const receipt = await applyCategory(f, [rows[0].id, rows[1].id], 'Bright Cleaning')
  const before = receipt.afterState as Record<string, unknown>
  expect(await declineRuleOffer(db, f.userId, f.reviewId, receipt.id)).toEqual({ status: 'declined' })
  const stored = await db.reviewReceipt.findUnique({ where: { id: receipt.id } })
  const after = stored!.afterState as { ruleOffer?: { status: string }; requestHash?: string; targetCategoryId?: string }
  expect(after.ruleOffer?.status).toBe('declined')
  expect(after.requestHash).toBe(before.requestHash)
  expect(after.targetCategoryId).toBe(f.category.id)
  const detail = await reviewDetail(db, f.userId, f.reviewId)
  expect(detail.ruleOffers).toEqual([])
  await expect(previewRuleOffer(db, f.userId, f.reviewId, receipt.id, { keyword: 'Bright Cleaning' }))
    .rejects.toMatchObject({ status: 409 })
  expect(await db.categorizationRule.count({ where: { userId: f.userId } })).toBe(0)
})

it('reports an equivalent existing rule instead of creating a duplicate', async () => {
  // Rules are created after the category commit: a winning rule at commit
  // time suppresses the offer, so equivalence is preview-time coverage.
  const f = await fixture()
  const rows = await brightGroup(f)
  const receipt = await applyCategory(f, [rows[0].id, rows[1].id], 'Bright Cleaning')
  const existing = await db.categorizationRule.create({ data: { userId: f.userId, name: 'Bright existing',
    priority: 30, isActive: true,
    conditions: { all: [{ field: 'description', operator: 'contains', value: 'bright cleaning' }] },
    categoryName: 'Cleaning & maintenance', categoryId: f.category.id } })
  expect(await previewRuleOffer(db, f.userId, f.reviewId, receipt.id, { keyword: 'Bright Cleaning' }))
    .toEqual({ status: 'equivalent', ruleId: existing.id, ruleName: 'Bright existing', isActive: true })

  // Same condition and category but extra actions (or paused) is not equivalent.
  const g = await fixture()
  const grows = await brightGroup(g)
  const greceipt = await applyCategory(g, [grows[0].id, grows[1].id], 'Bright Cleaning')
  await db.categorizationRule.create({ data: { userId: g.userId, name: 'WithPayee', priority: 30, isActive: true,
    conditions: { all: [{ field: 'description', operator: 'contains', value: 'Bright Cleaning' }] },
    categoryName: 'Cleaning & maintenance', categoryId: g.category.id, payeeId: g.payee.id } })
  const gpreview = await previewRuleOffer(db, g.userId, g.reviewId, greceipt.id, { keyword: 'Bright Cleaning' })
  expect(gpreview.status).toBe('ready')

  const h = await fixture()
  const hrows = await brightGroup(h)
  const hreceipt = await applyCategory(h, [hrows[0].id, hrows[1].id], 'Bright Cleaning')
  await db.categorizationRule.create({ data: { userId: h.userId, name: 'PausedTwin', priority: 30, isActive: false,
    conditions: { all: [{ field: 'description', operator: 'contains', value: 'Bright Cleaning' }] },
    categoryName: 'Cleaning & maintenance', categoryId: h.category.id } })
  const hpreview = await previewRuleOffer(db, h.userId, h.reviewId, hreceipt.id, { keyword: 'Bright Cleaning' })
  expect(hpreview.status).toBe('ready')
})

it('rejects a stale preview after the rules change', async () => {
  const f = await fixture()
  const rows = await brightGroup(f)
  const receipt = await applyCategory(f, [rows[0].id, rows[1].id], 'Bright Cleaning')
  const preview = await previewRuleOffer(db, f.userId, f.reviewId, receipt.id, { keyword: 'Bright Cleaning' })
  if (preview.status !== 'ready') throw new Error(`expected ready preview, got ${preview.status}`)
  await db.categorizationRule.create({ data: { userId: f.userId, name: 'Interloper', priority: 1,
    conditions: { all: [{ field: 'description', operator: 'contains', value: 'Bright' }] },
    categoryName: 'Repairs', categoryId: f.other.id } })
  await expect(applyRuleOffer(db, f.userId, f.reviewId, receipt.id, {
    keyword: 'Bright Cleaning', priority: preview.priority, previewVersion: preview.previewVersion,
    previewHash: preview.previewHash, expiresAt: preview.expiresAt, acknowledgeExcluded: true,
  })).rejects.toMatchObject({ status: 409, message: 'The rules or entries changed. Check the preview again.' })
  expect(await db.categorizationRule.count({ where: { userId: f.userId, name: { contains: 'Bright Cleaning' } } })).toBe(0)
})

it('reports displaced owned actions and competing winners in the offer preview', async () => {
  const f = await fixture()
  const [r1, r2] = await Promise.all([
    f.make('Bright Cleaning 20001'),
    f.make('Bright Cleaning 20002'),
  ])
  await f.make('Bright Supplies 40001')
  const receipt = await applyCategory(f, [r1.id, r2.id], 'Bright Cleaning')
  // After the commit (a winning Strong at commit time would suppress the offer).
  await db.categorizationRule.create({ data: { userId: f.userId, name: 'Strong', priority: 10,
    conditions: { all: [{ field: 'description', operator: 'contains', value: 'Bright Cleaning' }] },
    categoryName: 'Repairs', categoryId: f.other.id } })
  await db.categorizationRule.create({ data: { userId: f.userId, name: 'Weak', priority: 50,
    conditions: { all: [{ field: 'description', operator: 'contains', value: 'Bright Supplies' }] },
    categoryName: 'Repairs', categoryId: f.other.id, projectId: f.client.id } })
  const preview = await previewRuleOffer(db, f.userId, f.reviewId, receipt.id, { keyword: 'Bright' })
  if (preview.status !== 'ready') throw new Error(`expected ready preview, got ${preview.status}`)
  expect(preview.competing).toEqual([{ ruleName: 'Strong', priority: 10, count: 2 }])
  expect(preview.displaced).toEqual([{ ruleName: 'Weak', categoryName: 'Repairs',
    projectName: 'Client', losesProject: true, count: 1 }])
})

it('returns 404 for another owner', async () => {
  const f = await fixture()
  const rows = await brightGroup(f)
  const receipt = await applyCategory(f, [rows[0].id], 'Bright Cleaning')
  const stranger = randomUUID()
  await expect(checkReviewRules(db, stranger, f.reviewId, [rows[0].id])).rejects.toMatchObject({ status: 404 })
  await expect(previewRuleOffer(db, stranger, f.reviewId, receipt.id, { keyword: 'Bright Cleaning' }))
    .rejects.toMatchObject({ status: 404 })
  await expect(declineRuleOffer(db, stranger, f.reviewId, receipt.id)).rejects.toMatchObject({ status: 404 })
})

it('keeps offers unavailable while the flag is off, without failing the category commit', async () => {
  const f = await fixture()
  const rows = await brightGroup(f)
  vi.stubEnv('REVIEW_RULES_ENABLED', '0')
  try {
    const receipt = await applyCategory(f, [rows[0].id, rows[1].id], 'Bright Cleaning', [rows[2].id])
    const after = receipt.afterState as { ruleOffer?: unknown }
    expect(after.ruleOffer).toBeUndefined()
    expect(await db.transaction.count({ where: { id: { in: [rows[0].id, rows[1].id] }, categoryId: f.category.id } })).toBe(2)
    const detail = await reviewDetail(db, f.userId, f.reviewId)
    expect(detail.features.rules).toBe(false)
    expect(detail.ruleOffers).toEqual([])
  } finally {
    vi.stubEnv('REVIEW_RULES_ENABLED', '1')
  }
})

it('applies the category and stores no offer for invalid keywords or unverifiable excluded ids', async () => {
  for (const offerRule of [
    { keyword: 'Harbor' },
    { keyword: 'POS Purchase' },
    { keyword: 'Bright Cleaning', excludedIds: [randomUUID()] },
  ]) {
    const f = await fixture()
    const rows = await brightGroup(f)
    const preview = await previewCategoryGroup(db, f.userId, f.reviewId,
      { transactionIds: [rows[0].id, rows[1].id], targetCategoryId: f.category.id })
    const receipt = await commitCategoryGroup(db, f.userId, f.reviewId, {
      transactionIds: [rows[0].id, rows[1].id], targetCategoryId: f.category.id,
      previewVersion: preview.previewVersion, expectedVersions: preview.expectedVersions,
      idempotencyKey: randomUUID(), offerRule,
    })
    expect((receipt.afterState as { ruleOffer?: unknown }).ruleOffer).toBeUndefined()
    expect(await db.transaction.count({ where: { id: { in: [rows[0].id, rows[1].id] }, categoryId: f.category.id } })).toBe(2)
  }
})

it('derives excluded ids server-side from the touched item minus the selection', async () => {
  const f = await fixture()
  const rows = await brightGroup(f)
  const receipt = await applyCategory(f, [rows[0].id, rows[1].id], 'Bright Cleaning')
  const after = receipt.afterState as { ruleOffer?: { excludedIds: string[] } }
  expect(after.ruleOffer?.excludedIds).toEqual([rows[2].id])
  const preview = await previewRuleOffer(db, f.userId, f.reviewId, receipt.id, { keyword: 'Bright Cleaning' })
  if (preview.status !== 'ready') throw new Error(`expected ready preview, got ${preview.status}`)
  expect(preview.excludedMatches.map(r => r.id)).toEqual([rows[2].id])
})

it('requires the previewed keyword to be specific and match every selected entry', async () => {
  const f = await fixture()
  const rows = await brightGroup(f)
  const receipt = await applyCategory(f, [rows[0].id, rows[1].id], 'Bright Cleaning', [rows[2].id])
  await expect(previewRuleOffer(db, f.userId, f.reviewId, receipt.id, { keyword: 'Bright Cleaning 20001' }))
    .rejects.toMatchObject({ status: 400 })
  await expect(previewRuleOffer(db, f.userId, f.reviewId, receipt.id, { keyword: 'POS Purchase' }))
    .rejects.toMatchObject({ status: 400 })
  await expect(previewRuleOffer(db, f.userId, f.reviewId, receipt.id, { keyword: 'Br' }))
    .rejects.toMatchObject({ status: 400 })
  const preview = await previewRuleOffer(db, f.userId, f.reviewId, receipt.id, { keyword: 'Bright Cleaning' })
  if (preview.status !== 'ready') throw new Error(`expected ready preview, got ${preview.status}`)
  await expect(applyRuleOffer(db, f.userId, f.reviewId, receipt.id, {
    keyword: 'Bright Cleaning 20001', priority: preview.priority, previewVersion: preview.previewVersion,
    previewHash: preview.previewHash, expiresAt: preview.expiresAt, acknowledgeExcluded: true,
  })).rejects.toMatchObject({ status: 400 })
  expect(await db.categorizationRule.count({ where: { userId: f.userId } })).toBe(0)
})

it('simulates displaced vs competing with the proposed rule id at equal priority', async () => {
  // 'aaa-…' sorts before the proposed 'mcp-…' id, so the existing rule wins the tie.
  // Created after the commit (a winner at commit time would suppress the offer).
  const f = await fixture()
  const rows = await brightGroup(f)
  const receipt = await applyCategory(f, [rows[0].id, rows[1].id], 'Bright Cleaning')
  await db.categorizationRule.create({ data: { id: `aaa-tie-${randomUUID()}`, userId: f.userId, name: 'TieBefore',
    priority: 40, conditions: { all: [{ field: 'description', operator: 'contains', value: 'Bright Cleaning' }] },
    categoryName: 'Repairs', categoryId: f.other.id } })
  const preview = await previewRuleOffer(db, f.userId, f.reviewId, receipt.id, { keyword: 'Bright Cleaning' })
  if (preview.status !== 'ready') throw new Error(`expected ready preview, got ${preview.status}`)
  // All three group rows in scope match, selected or not.
  expect(preview.competing).toEqual([{ ruleName: 'TieBefore', priority: 40, count: 3 }])
  expect(preview.displaced).toEqual([])

  // 'zzz-…' sorts after it, so the proposed rule displaces it.
  const g = await fixture()
  const grows = await brightGroup(g)
  const greceipt = await applyCategory(g, [grows[0].id, grows[1].id], 'Bright Cleaning')
  await db.categorizationRule.create({ data: { id: `zzz-tie-${randomUUID()}`, userId: g.userId, name: 'TieAfter',
    priority: 40, conditions: { all: [{ field: 'description', operator: 'contains', value: 'Bright Cleaning' }] },
    categoryName: 'Repairs', categoryId: g.other.id } })
  const gpreview = await previewRuleOffer(db, g.userId, g.reviewId, greceipt.id, { keyword: 'Bright Cleaning' })
  if (gpreview.status !== 'ready') throw new Error(`expected ready preview, got ${gpreview.status}`)
  expect(gpreview.displaced).toEqual([{ ruleName: 'TieAfter', categoryName: 'Repairs',
    projectName: null, losesProject: false, count: 3 }])
  expect(gpreview.competing).toEqual([])
})

it('requires a refreshed Review offer when the same competing winner changes priority', async () => {
  const f = await fixture()
  const rows = await brightGroup(f)
  const receipt = await applyCategory(f, [rows[0].id, rows[1].id], 'Bright Cleaning')
  const competitor = await db.categorizationRule.create({ data: {
    userId: f.userId, name: 'Other cleaning', priority: 10, categoryName: f.other.name, categoryId: f.other.id,
    conditions: { all: [{ field: 'description', operator: 'contains', value: 'Bright Cleaning' }] },
  } })
  const preview = async () => {
    const result = await previewRuleOffer(db, f.userId, f.reviewId, receipt.id, { keyword: 'Bright Cleaning' })
    if (result.status !== 'ready') throw new Error(`Expected ready, got ${result.status}`)
    return result
  }
  const first = await preview()
  await db.categorizationRule.update({ where: { id: competitor.id }, data: { priority: 15 } })
  const fresh = await preview()
  expect(fresh.competing).toEqual([{ ruleName: 'Other cleaning', priority: 15, count: 3 }])
  expect(fresh.previewVersion).not.toBe(first.previewVersion)
  await expect(applyRuleOffer(db, f.userId, f.reviewId, receipt.id, {
    keyword: first.keyword, priority: first.priority, previewVersion: first.previewVersion,
    previewHash: first.previewHash, expiresAt: first.expiresAt, acknowledgeExcluded: true,
  })).rejects.toMatchObject({ status: 409 })
  expect(await db.categorizationRule.count({ where: { userId: f.userId } })).toBe(1)
})

it('reports saved truthfully when the rule is paused, differs, or deleted', async () => {
  const f = await fixture()
  const { receipt, saved } = await saveBrightOffer(f)
  const savedShape = { status: 'saved', ruleId: saved.ruleId, isActive: true, keyword: 'Bright Cleaning', differs: false }
  expect(await previewRuleOffer(db, f.userId, f.reviewId, receipt.id, { keyword: 'Bright Cleaning' }))
    .toEqual(savedShape)
  expect(await previewRuleOffer(db, f.userId, f.reviewId, receipt.id, { keyword: 'Bright Cleaning', priority: 41 }))
    .toEqual({ ...savedShape, differs: true })
  expect(await previewRuleOffer(db, f.userId, f.reviewId, receipt.id, { keyword: 'Bright Clean' }))
    .toEqual({ ...savedShape, differs: true })

  await db.categorizationRule.update({ where: { id: saved.ruleId }, data: { isActive: false } })
  expect(await previewRuleOffer(db, f.userId, f.reviewId, receipt.id, { keyword: 'Bright Cleaning' }))
    .toEqual({ ...savedShape, isActive: false })

  await db.categorizationRule.delete({ where: { id: saved.ruleId } })
  expect(await previewRuleOffer(db, f.userId, f.reviewId, receipt.id, { keyword: 'Bright Cleaning' }))
    .toEqual({ status: 'deleted', ruleId: saved.ruleId })
})

it('never lets a declined offer save, and recovers a crashed claim', async () => {
  // Declined first: apply refuses and creates nothing.
  const f = await fixture()
  const frows = await brightGroup(f)
  const freceipt = await applyCategory(f, [frows[0].id, frows[1].id], 'Bright Cleaning', [frows[2].id])
  const fpreview = await previewRuleOffer(db, f.userId, f.reviewId, freceipt.id, { keyword: 'Bright Cleaning' })
  if (fpreview.status !== 'ready') throw new Error(`expected ready preview, got ${fpreview.status}`)
  await declineRuleOffer(db, f.userId, f.reviewId, freceipt.id)
  await expect(applyRuleOffer(db, f.userId, f.reviewId, freceipt.id, {
    keyword: 'Bright Cleaning', priority: fpreview.priority, previewVersion: fpreview.previewVersion,
    previewHash: fpreview.previewHash, expiresAt: fpreview.expiresAt, acknowledgeExcluded: true,
  })).rejects.toMatchObject({ status: 409 })
  expect(await db.categorizationRule.count({ where: { userId: f.userId } })).toBe(0)

  // Concurrent decline + apply: exactly one outcome, never both.
  const g = await fixture()
  const grows = await brightGroup(g)
  const greceipt = await applyCategory(g, [grows[0].id, grows[1].id], 'Bright Cleaning', [grows[2].id])
  const gpreview = await previewRuleOffer(db, g.userId, g.reviewId, greceipt.id, { keyword: 'Bright Cleaning' })
  if (gpreview.status !== 'ready') throw new Error(`expected ready preview, got ${gpreview.status}`)
  const settle = <T,>(p: Promise<T>) => p.then(v => ({ ok: true as const, v }), (e: { status?: number }) => ({ ok: false as const, status: e.status }))
  const [declined, applied] = await Promise.all([
    settle(declineRuleOffer(db, g.userId, g.reviewId, greceipt.id)),
    settle(applyRuleOffer(db, g.userId, g.reviewId, greceipt.id, {
      keyword: 'Bright Cleaning', priority: gpreview.priority, previewVersion: gpreview.previewVersion,
      previewHash: gpreview.previewHash, expiresAt: gpreview.expiresAt, acknowledgeExcluded: true,
    })),
  ])
  const ruleCount = await db.categorizationRule.count({ where: { userId: g.userId } })
  const finalOffer = ((await db.reviewReceipt.findUniqueOrThrow({ where: { id: greceipt.id } }))
    .afterState as { ruleOffer?: { status: string } }).ruleOffer
  if (finalOffer?.status === 'declined') {
    expect(ruleCount).toBe(0)
    expect(applied.ok).toBe(false)
  } else {
    expect(finalOffer?.status).toBe('saved')
    expect(ruleCount).toBe(1)
    expect(declined.ok).toBe(false)
  }

  // A fresh claim blocks both apply and decline; a stale (crashed) claim is
  // reclaimable by apply and by decline.
  const h = await fixture()
  const hrows = await brightGroup(h)
  const hreceipt = await applyCategory(h, [hrows[0].id, hrows[1].id], 'Bright Cleaning', [hrows[2].id])
  const hpreview = await previewRuleOffer(db, h.userId, h.reviewId, hreceipt.id, { keyword: 'Bright Cleaning' })
  if (hpreview.status !== 'ready') throw new Error(`expected ready preview, got ${hpreview.status}`)
  const applyH = () => applyRuleOffer(db, h.userId, h.reviewId, hreceipt.id, {
    keyword: 'Bright Cleaning', priority: hpreview.priority, previewVersion: hpreview.previewVersion,
    previewHash: hpreview.previewHash, expiresAt: hpreview.expiresAt, acknowledgeExcluded: true,
  })
  await setOfferState(hreceipt.id, { status: 'claiming', claimId: 'fresh-claim', claimedAt: new Date().toISOString() })
  await expect(applyH()).rejects.toMatchObject({ status: 409 })
  await expect(declineRuleOffer(db, h.userId, h.reviewId, hreceipt.id)).rejects.toMatchObject({ status: 409 })
  await setOfferState(hreceipt.id, { status: 'claiming', claimId: 'stale-claim',
    claimedAt: new Date(Date.now() - 5 * 60_000).toISOString() })
  expect((await applyH()).status).toBe('saved')
  expect(await db.categorizationRule.count({ where: { userId: h.userId } })).toBe(1)
})

it('uses the category current name in the preview and fingerprints renames', async () => {
  const f = await fixture()
  const rows = await brightGroup(f)
  const receipt = await applyCategory(f, [rows[0].id, rows[1].id], 'Bright Cleaning', [rows[2].id])
  const preview = await previewRuleOffer(db, f.userId, f.reviewId, receipt.id, { keyword: 'Bright Cleaning' })
  if (preview.status !== 'ready') throw new Error(`expected ready preview, got ${preview.status}`)
  await db.category.update({ where: { id: f.category.id }, data: { name: 'Cleaning Pro' } })
  await expect(applyRuleOffer(db, f.userId, f.reviewId, receipt.id, {
    keyword: 'Bright Cleaning', priority: preview.priority, previewVersion: preview.previewVersion,
    previewHash: preview.previewHash, expiresAt: preview.expiresAt, acknowledgeExcluded: true,
  })).rejects.toMatchObject({ status: 409, message: 'The rules or entries changed. Check the preview again.' })
  const fresh = await previewRuleOffer(db, f.userId, f.reviewId, receipt.id, { keyword: 'Bright Cleaning' })
  if (fresh.status !== 'ready') throw new Error(`expected ready preview, got ${fresh.status}`)
  expect(fresh.categoryName).toBe('Cleaning Pro')
})

it('saves a rule carrying the receipt project, assigns it on imports, and reports it in winners and summaries', async () => {
  const f = await fixture()
  const rows = await brightGroup(f)
  const receipt = await applyCategory(f, [rows[0].id, rows[1].id], 'Bright Cleaning', undefined, f.client.id)
  expect(receipt.afterState).toMatchObject({ targetProjectId: f.client.id, targetProjectName: 'Client' })
  expect(receipt.summary).toContain('· Client')

  const detail = await reviewDetail(db, f.userId, f.reviewId)
  expect(detail.ruleOffers).toEqual([{
    receiptId: receipt.id, keyword: 'Bright Cleaning', projectName: 'Client', requiresProject: false,
    summary: 'When description contains "Bright Cleaning", set category to Cleaning & maintenance',
  }])

  const preview = RuleOfferPreviewSchema.parse(
    await previewRuleOffer(db, f.userId, f.reviewId, receipt.id, { keyword: 'Bright Cleaning' }))
  if (preview.status !== 'ready') throw new Error(`expected ready preview, got ${preview.status}`)
  expect(preview).toMatchObject({ projectName: 'Client', receiptProjectName: 'Client' })

  const saved = RuleOfferResultSchema.parse(await applyRuleOffer(db, f.userId, f.reviewId, receipt.id, {
    keyword: 'Bright Cleaning', priority: preview.priority, previewVersion: preview.previewVersion,
    previewHash: preview.previewHash, expiresAt: preview.expiresAt, acknowledgeExcluded: true,
  }))
  if (saved.status !== 'saved') throw new Error('expected saved')
  const rule = await db.categorizationRule.findUniqueOrThrow({ where: { id: saved.ruleId } })
  expect(rule.projectId).toBe(f.client.id)

  // The saved rule assigns the project on the next matching import fact.
  const imported = categorizeRows([{
    description: 'Bright Cleaning 99999', notes: null, amount: -60, currency: 'USD',
    accountName: 'Checking', date: '2026-12-05T00:00:00.000Z', duplicateHash: randomUUID(),
  }], await loadUserRules(f.userId, db))
  expect(imported[0]).toMatchObject({ suggestedCategoryId: f.category.id, suggestedProjectId: f.client.id,
    matchedRuleId: saved.ruleId })

  // The existing-rule check exposes the winner's project.
  const next = await f.make('Bright Cleaning 60001')
  const check = RuleCheckSchema.parse(await checkReviewRules(db, f.userId, f.reviewId, [next.id]))
  expect(check.winners).toEqual([expect.objectContaining({
    ruleId: saved.ruleId, setsProject: true, projectId: f.client.id, projectName: 'Client',
  })])

  // Saved truth differs when the project is left out.
  expect(await previewRuleOffer(db, f.userId, f.reviewId, receipt.id, { keyword: 'Bright Cleaning' }))
    .toEqual({ status: 'saved', ruleId: saved.ruleId, isActive: true, keyword: 'Bright Cleaning', differs: false })
  expect(await previewRuleOffer(db, f.userId, f.reviewId, receipt.id, { keyword: 'Bright Cleaning', includeProject: false }))
    .toEqual({ status: 'saved', ruleId: saved.ruleId, isActive: true, keyword: 'Bright Cleaning', differs: true })
})

it('binds includeProject into the offer preview, so previews cannot cross-apply, and saves without the project when opted out', async () => {
  const f = await fixture()
  const rows = await brightGroup(f)
  const receipt = await applyCategory(f, [rows[0].id, rows[1].id], 'Bright Cleaning', undefined, f.client.id)

  const withProject = await previewRuleOffer(db, f.userId, f.reviewId, receipt.id, { keyword: 'Bright Cleaning' })
  if (withProject.status !== 'ready') throw new Error(`expected ready preview, got ${withProject.status}`)
  expect(withProject.projectName).toBe('Client')
  await expect(applyRuleOffer(db, f.userId, f.reviewId, receipt.id, {
    keyword: 'Bright Cleaning', priority: withProject.priority, previewVersion: withProject.previewVersion,
    previewHash: withProject.previewHash, expiresAt: withProject.expiresAt, acknowledgeExcluded: true,
    includeProject: false,
  })).rejects.toMatchObject({ status: 409, message: 'The rules or entries changed. Check the preview again.' })
  expect(await db.categorizationRule.count({ where: { userId: f.userId } })).toBe(0)

  const withoutProject = await previewRuleOffer(db, f.userId, f.reviewId, receipt.id,
    { keyword: 'Bright Cleaning', includeProject: false })
  if (withoutProject.status !== 'ready') throw new Error(`expected ready preview, got ${withoutProject.status}`)
  expect(withoutProject).toMatchObject({ projectName: null, receiptProjectName: 'Client' })
  await expect(applyRuleOffer(db, f.userId, f.reviewId, receipt.id, {
    keyword: 'Bright Cleaning', priority: withoutProject.priority, previewVersion: withoutProject.previewVersion,
    previewHash: withoutProject.previewHash, expiresAt: withoutProject.expiresAt, acknowledgeExcluded: true,
    includeProject: true,
  })).rejects.toMatchObject({ status: 409 })
  expect(await db.categorizationRule.count({ where: { userId: f.userId } })).toBe(0)

  const saved = await applyRuleOffer(db, f.userId, f.reviewId, receipt.id, {
    keyword: 'Bright Cleaning', priority: withoutProject.priority, previewVersion: withoutProject.previewVersion,
    previewHash: withoutProject.previewHash, expiresAt: withoutProject.expiresAt, acknowledgeExcluded: true,
    includeProject: false,
  })
  if (saved.status !== 'saved') throw new Error('expected saved')
  const rule = await db.categorizationRule.findUniqueOrThrow({ where: { id: saved.ruleId } })
  expect(rule.projectId).toBeNull()
})

it('treats an existing rule as equivalent only when its project matches the proposed one', async () => {
  // Rules created after the commit (a winner then would suppress the offer).
  const f = await fixture()
  const rows = await brightGroup(f)
  const receipt = await applyCategory(f, [rows[0].id, rows[1].id], 'Bright Cleaning', undefined, f.client.id)
  const existing = await db.categorizationRule.create({ data: { userId: f.userId, name: 'Bright with client',
    priority: 30, isActive: true,
    conditions: { all: [{ field: 'description', operator: 'contains', value: 'bright cleaning' }] },
    categoryName: 'Cleaning & maintenance', categoryId: f.category.id, projectId: f.client.id } })
  expect(await previewRuleOffer(db, f.userId, f.reviewId, receipt.id, { keyword: 'Bright Cleaning' }))
    .toEqual({ status: 'equivalent', ruleId: existing.id, ruleName: 'Bright with client', isActive: true })

  // A project-less twin is not equivalent to a proposed rule that sets one.
  const g = await fixture()
  const grows = await brightGroup(g)
  const greceipt = await applyCategory(g, [grows[0].id, grows[1].id], 'Bright Cleaning', undefined, g.client.id)
  await db.categorizationRule.create({ data: { userId: g.userId, name: 'Bright plain',
    priority: 30, isActive: true,
    conditions: { all: [{ field: 'description', operator: 'contains', value: 'Bright Cleaning' }] },
    categoryName: 'Cleaning & maintenance', categoryId: g.category.id } })
  const gpreview = await previewRuleOffer(db, g.userId, g.reviewId, greceipt.id, { keyword: 'Bright Cleaning' })
  expect(gpreview.status).toBe('ready')
})

it('reports changesProject for displaced rules and losesProject only when the proposed rule sets none', async () => {
  const f = await fixture()
  const alpha = await db.project.create({ data: { userId: f.userId, name: 'Alpha Client', type: 'CLIENT', slug: 'alpha-client' } })
  const beta = await db.project.create({ data: { userId: f.userId, name: 'Beta Client', type: 'CLIENT', slug: 'beta-client' } })
  const [r1, r2] = await Promise.all([
    f.make('Bright Cleaning 20001'),
    f.make('Bright Cleaning 20002'),
  ])
  await f.make('Bright Supplies 40001')
  await db.categorizationRule.create({ data: { userId: f.userId, name: 'Weak', priority: 50,
    conditions: { all: [{ field: 'description', operator: 'contains', value: 'Bright Supplies' }] },
    categoryName: 'Repairs', categoryId: f.other.id, projectId: alpha.id } })
  const receipt = await applyCategory(f, [r1.id, r2.id], 'Bright Cleaning', undefined, beta.id)

  const withProject = await previewRuleOffer(db, f.userId, f.reviewId, receipt.id, { keyword: 'Bright' })
  if (withProject.status !== 'ready') throw new Error(`expected ready preview, got ${withProject.status}`)
  expect(withProject.displaced).toEqual([{ ruleName: 'Weak', categoryName: 'Repairs',
    projectName: 'Alpha Client', losesProject: false, changesProject: true, count: 1 }])

  const withoutProject = await previewRuleOffer(db, f.userId, f.reviewId, receipt.id, { keyword: 'Bright', includeProject: false })
  if (withoutProject.status !== 'ready') throw new Error(`expected ready preview, got ${withoutProject.status}`)
  expect(withoutProject.displaced).toEqual([{ ruleName: 'Weak', categoryName: 'Repairs',
    projectName: 'Alpha Client', losesProject: true, count: 1 }])
})

it('fails clearly when the receipt project is no longer assignable, while opting out still works', async () => {
  const f = await fixture()
  const rows = await brightGroup(f)
  const receipt = await applyCategory(f, [rows[0].id, rows[1].id], 'Bright Cleaning', undefined, f.client.id)
  await db.project.update({ where: { id: f.client.id }, data: { isActive: false } })
  await expect(previewRuleOffer(db, f.userId, f.reviewId, receipt.id, { keyword: 'Bright Cleaning' }))
    .rejects.toMatchObject({ status: 400, message: expect.stringContaining('no longer available') })
  const preview = await previewRuleOffer(db, f.userId, f.reviewId, receipt.id,
    { keyword: 'Bright Cleaning', includeProject: false })
  if (preview.status !== 'ready') throw new Error(`expected ready preview, got ${preview.status}`)
  expect(preview).toMatchObject({ projectName: null, receiptProjectName: 'Client' })
})

it('goes stale when a displaced rule\'s project is deactivated or renamed after preview', async () => {
  // Deactivation changes the disclosed displaced action: losesProject/projectName no longer match the preview.
  const f = await fixture()
  const [r1, r2] = await Promise.all([
    f.make('Bright Cleaning 20001'),
    f.make('Bright Cleaning 20002'),
  ])
  await f.make('Bright Supplies 40001')
  await db.categorizationRule.create({ data: { userId: f.userId, name: 'Weak', priority: 50,
    conditions: { all: [{ field: 'description', operator: 'contains', value: 'Bright Supplies' }] },
    categoryName: 'Repairs', categoryId: f.other.id, projectId: f.client.id } })
  const receipt = await applyCategory(f, [r1.id, r2.id], 'Bright Cleaning')
  const preview = await previewRuleOffer(db, f.userId, f.reviewId, receipt.id, { keyword: 'Bright' })
  if (preview.status !== 'ready') throw new Error(`expected ready preview, got ${preview.status}`)
  expect(preview.displaced).toEqual([{ ruleName: 'Weak', categoryName: 'Repairs',
    projectName: 'Client', losesProject: true, count: 1 }])
  const applyInput = {
    keyword: 'Bright', priority: preview.priority, previewVersion: preview.previewVersion,
    previewHash: preview.previewHash, expiresAt: preview.expiresAt, acknowledgeExcluded: true,
  }
  await db.project.update({ where: { id: f.client.id }, data: { isActive: false } })
  await expect(applyRuleOffer(db, f.userId, f.reviewId, receipt.id, applyInput))
    .rejects.toMatchObject({ status: 409, message: 'The rules or entries changed. Check the preview again.' })
  expect(await db.categorizationRule.count({ where: { userId: f.userId } })).toBe(1)

  // A rename changes the disclosed projectName, so the preview is stale too.
  const g = await fixture()
  const [g1, g2] = await Promise.all([
    g.make('Bright Cleaning 20001'),
    g.make('Bright Cleaning 20002'),
  ])
  await g.make('Bright Supplies 40001')
  await db.categorizationRule.create({ data: { userId: g.userId, name: 'Weak', priority: 50,
    conditions: { all: [{ field: 'description', operator: 'contains', value: 'Bright Supplies' }] },
    categoryName: 'Repairs', categoryId: g.other.id, projectId: g.client.id } })
  const greceipt = await applyCategory(g, [g1.id, g2.id], 'Bright Cleaning')
  const gpreview = await previewRuleOffer(db, g.userId, g.reviewId, greceipt.id, { keyword: 'Bright' })
  if (gpreview.status !== 'ready') throw new Error(`expected ready preview, got ${gpreview.status}`)
  expect(gpreview.displaced).toEqual([{ ruleName: 'Weak', categoryName: 'Repairs',
    projectName: 'Client', losesProject: true, count: 1 }])
  await db.project.update({ where: { id: g.client.id }, data: { name: 'Renamed Client' } })
  await expect(applyRuleOffer(db, g.userId, g.reviewId, greceipt.id, {
    keyword: 'Bright', priority: gpreview.priority, previewVersion: gpreview.previewVersion,
    previewHash: gpreview.previewHash, expiresAt: gpreview.expiresAt, acknowledgeExcluded: true,
  })).rejects.toMatchObject({ status: 409, message: 'The rules or entries changed. Check the preview again.' })
  expect(await db.categorizationRule.count({ where: { userId: g.userId } })).toBe(1)
})

async function categorizedBrightGroup(f: Fixture, extra: Record<string, unknown> = {}) {
  return Promise.all([
    f.make('Bright Cleaning 20001', { categoryId: f.category.id, category: 'Cleaning & maintenance', ...extra }),
    f.make('Bright Cleaning 20002', { categoryId: f.category.id, category: 'Cleaning & maintenance', ...extra }),
    f.make('Bright Cleaning 20003', { categoryId: f.category.id, category: 'Cleaning & maintenance', ...extra }),
  ])
}

async function applyAssignment(f: Fixture, ids: string[], offerRule?: { keyword: string; excludedIds?: string[] },
  projectId: string | null = f.client.id) {
  const select = { transactionIds: ids, projectId }
  const preview = await previewAssignmentBatch(db, f.userId, f.reviewId, select)
  return commitAssignmentBatch(db, f.userId, f.reviewId, {
    ...select, previewVersion: preview.previewVersion, expectedVersions: preview.expectedVersions,
    idempotencyKey: randomUUID(), ...(offerRule ? { offerRule } : {}),
  })
}

it('stores a rule offer on a grouped assignment and saves a category+project rule for the next import', async () => {
  const f = await fixture()
  const rows = await categorizedBrightGroup(f)
  // The existing-rule check works for undecided (already categorized) rows and
  // suggests a keyword from the grouped undecided item.
  const check = RuleCheckSchema.parse(await checkReviewRules(db, f.userId, f.reviewId, [rows[0].id]))
  expect(check.winners).toEqual([])
  expect(check.suggestedKeyword).toBe('Bright Cleaning')

  const receipt = await applyAssignment(f, [rows[0].id, rows[1].id], { keyword: 'Bright Cleaning', excludedIds: [rows[2].id] })
  const after = receipt.afterState as { ruleOffer?: { status: string; excludedIds: string[] } }
  expect(receipt.actionType).toBe('ASSIGNMENT_BATCH_APPLY')
  expect(receipt.afterState).toMatchObject({
    targetProjectId: f.client.id, targetProjectName: 'Client',
    targetCategoryId: f.category.id, targetCategoryName: 'Cleaning & maintenance',
  })
  expect(after.ruleOffer).toEqual({ keyword: 'Bright Cleaning', status: 'pending', excludedIds: [rows[2].id] })

  const detail = await reviewDetail(db, f.userId, f.reviewId)
  expect(detail.ruleOffers).toEqual([{
    receiptId: receipt.id, keyword: 'Bright Cleaning', projectName: 'Client', requiresProject: true,
    summary: 'When description contains "Bright Cleaning", set category to Cleaning & maintenance',
  }])

  // Assignment offers always carry the project: opting out is invalid and saves nothing.
  await expect(previewRuleOffer(db, f.userId, f.reviewId, receipt.id, { keyword: 'Bright Cleaning', includeProject: false }))
    .rejects.toMatchObject({ status: 400 })
  const preview = RuleOfferPreviewSchema.parse(
    await previewRuleOffer(db, f.userId, f.reviewId, receipt.id, { keyword: 'Bright Cleaning' }))
  if (preview.status !== 'ready') throw new Error(`expected ready preview, got ${preview.status}`)
  expect(preview).toMatchObject({ projectName: 'Client', receiptProjectName: 'Client', categoryName: 'Cleaning & maintenance' })
  await expect(applyRuleOffer(db, f.userId, f.reviewId, receipt.id, {
    keyword: 'Bright Cleaning', priority: preview.priority, previewVersion: preview.previewVersion,
    previewHash: preview.previewHash, expiresAt: preview.expiresAt, acknowledgeExcluded: true, includeProject: false,
  })).rejects.toMatchObject({ status: 400 })
  expect(await db.categorizationRule.count({ where: { userId: f.userId } })).toBe(0)

  const saved = RuleOfferResultSchema.parse(await applyRuleOffer(db, f.userId, f.reviewId, receipt.id, {
    keyword: 'Bright Cleaning', priority: preview.priority, previewVersion: preview.previewVersion,
    previewHash: preview.previewHash, expiresAt: preview.expiresAt, acknowledgeExcluded: true,
  }))
  if (saved.status !== 'saved') throw new Error('expected saved')
  const rule = await db.categorizationRule.findUniqueOrThrow({ where: { id: saved.ruleId } })
  expect(rule).toMatchObject({ categoryId: f.category.id, projectId: f.client.id, isActive: true })

  const imported = categorizeRows([{
    description: 'Bright Cleaning 99999', notes: null, amount: -60, currency: 'USD',
    accountName: 'Checking', date: '2026-12-05T00:00:00.000Z', duplicateHash: randomUUID(),
  }], await loadUserRules(f.userId, db))
  expect(imported[0]).toMatchObject({ suggestedCategoryId: f.category.id, suggestedProjectId: f.client.id,
    matchedRuleId: saved.ruleId })
})

it('reversal of a grouped assignment kills its pending rule offer, and decline works', async () => {
  const f = await fixture()
  const rows = await categorizedBrightGroup(f)
  const receipt = await applyAssignment(f, [rows[0].id, rows[1].id], { keyword: 'Bright Cleaning', excludedIds: [rows[2].id] })
  const { previewVersion } = await previewCorrection(db, f.userId, receipt.id)
  await reverseReviewReceipt(db, f.userId, receipt.id, { previewVersion, reason: 'Wrong property', idempotencyKey: randomUUID() })
  expect((await reviewDetail(db, f.userId, f.reviewId)).ruleOffers).toEqual([])
  await expect(previewRuleOffer(db, f.userId, f.reviewId, receipt.id, { keyword: 'Bright Cleaning' }))
    .rejects.toMatchObject({ status: 409 })
  expect(await db.categorizationRule.count({ where: { userId: f.userId } })).toBe(0)

  const g = await fixture()
  const grows = await categorizedBrightGroup(g)
  const greceipt = await applyAssignment(g, [grows[0].id, grows[1].id], { keyword: 'Bright Cleaning' })
  expect(await declineRuleOffer(db, g.userId, g.reviewId, greceipt.id)).toEqual({ status: 'declined' })
  await expect(previewRuleOffer(db, g.userId, g.reviewId, greceipt.id, { keyword: 'Bright Cleaning' }))
    .rejects.toMatchObject({ status: 409 })
})

it('does not store an assignment rule offer for invalid keywords, mixed categories, unverifiable exclusions or the flag off', async () => {
  const cases: { keyword: string; excludedIds?: string[] }[] = [
    { keyword: 'POS Purchase' },
    { keyword: 'Bright Cleaning 20001' },
    { keyword: 'Bright Cleaning', excludedIds: [randomUUID()] },
  ]
  for (const offerRule of cases) {
    const f = await fixture()
    const rows = await categorizedBrightGroup(f)
    const receipt = await applyAssignment(f, [rows[0].id, rows[1].id], offerRule)
    expect((receipt.afterState as { ruleOffer?: unknown }).ruleOffer).toBeUndefined()
    expect((receipt.afterState as { targetCategoryId?: unknown }).targetCategoryId).toBeUndefined()
    expect((await db.transaction.findUniqueOrThrow({ where: { id: rows[0].id } })).projectId).toBe(f.client.id)
  }

  // Excluded ids must be disjoint from the selection.
  const f = await fixture()
  const rows = await categorizedBrightGroup(f)
  const overlap = await applyAssignment(f, [rows[0].id, rows[1].id],
    { keyword: 'Bright Cleaning', excludedIds: [rows[1].id] })
  expect((overlap.afterState as { ruleOffer?: unknown }).ruleOffer).toBeUndefined()

  // Mixed categories across the selection store no offer.
  const g = await fixture()
  const [g1, g2] = await Promise.all([
    g.make('Bright Cleaning 20001', { categoryId: g.category.id, category: 'Cleaning & maintenance' }),
    g.make('Bright Cleaning 20002', { categoryId: g.other.id, category: 'Repairs' }),
  ])
  const mixed = await applyAssignment(g, [g1.id, g2.id], { keyword: 'Bright Cleaning' })
  expect((mixed.afterState as { ruleOffer?: unknown }).ruleOffer).toBeUndefined()
  expect((await db.transaction.findUniqueOrThrow({ where: { id: g1.id } })).projectId).toBe(g.client.id)

  // Rules flag off: the assignment still applies, no offer is stored.
  const h = await fixture()
  const hrows = await categorizedBrightGroup(h)
  vi.stubEnv('REVIEW_RULES_ENABLED', '0')
  try {
    const off = await applyAssignment(h, [hrows[0].id, hrows[1].id], { keyword: 'Bright Cleaning' })
    expect((off.afterState as { ruleOffer?: unknown }).ruleOffer).toBeUndefined()
    expect((await db.transaction.findUniqueOrThrow({ where: { id: hrows[0].id } })).projectId).toBe(h.client.id)
  } finally {
    vi.stubEnv('REVIEW_RULES_ENABLED', '1')
  }
})

async function offerStatus(receiptId: string) {
  const stored = await db.reviewReceipt.findUniqueOrThrow({ where: { id: receiptId } })
  return (stored.afterState as { ruleOffer?: { status: string } }).ruleOffer?.status
}

it('rejects decline and apply on a reversed receipt, leaving the marker untouched', async () => {
  const f = await fixture()
  const rows = await brightGroup(f)
  const receipt = await applyCategory(f, [rows[0].id, rows[1].id], 'Bright Cleaning')
  const preview = await previewRuleOffer(db, f.userId, f.reviewId, receipt.id, { keyword: 'Bright Cleaning' })
  if (preview.status !== 'ready') throw new Error(`expected ready preview, got ${preview.status}`)
  const { previewVersion } = await previewCorrection(db, f.userId, receipt.id)
  await reverseReviewReceipt(db, f.userId, receipt.id,
    { previewVersion, reason: 'Wrong category', idempotencyKey: randomUUID() })

  await expect(declineRuleOffer(db, f.userId, f.reviewId, receipt.id)).rejects.toMatchObject({ status: 409 })
  expect(await offerStatus(receipt.id)).toBe('pending')
  await expect(applyRuleOffer(db, f.userId, f.reviewId, receipt.id, {
    keyword: 'Bright Cleaning', priority: preview.priority, previewVersion: preview.previewVersion,
    previewHash: preview.previewHash, expiresAt: preview.expiresAt, acknowledgeExcluded: true,
  })).rejects.toMatchObject({ status: 409 })
  expect(await db.categorizationRule.count({ where: { userId: f.userId } })).toBe(0)
  expect(await db.savedRuleChangeReceipt.count({ where: { userId: f.userId } })).toBe(0)
  expect(await offerStatus(receipt.id)).not.toBe('saved')

  // A stale claim on the reversed receipt never resurfaces as pending.
  await setOfferState(receipt.id, { status: 'claiming', claimId: 'dead-claim',
    claimedAt: new Date(Date.now() - 5 * 60_000).toISOString() })
  expect((await reviewDetail(db, f.userId, f.reviewId)).ruleOffers).toEqual([])
})

it('recovers a crashed stale claim in the pending list, but hides fresh claims and saved offers', async () => {
  const f = await fixture()
  const rows = await brightGroup(f)
  const receipt = await applyCategory(f, [rows[0].id, rows[1].id], 'Bright Cleaning')
  const listed = async () => (await reviewDetail(db, f.userId, f.reviewId)).ruleOffers.map(o => o.receiptId)

  await setOfferState(receipt.id, { status: 'claiming', claimId: 'crashed-claim',
    claimedAt: new Date(Date.now() - 5 * 60_000).toISOString() })
  expect(await listed()).toContain(receipt.id)

  await setOfferState(receipt.id, { status: 'claiming', claimId: 'live-claim',
    claimedAt: new Date().toISOString() })
  expect(await listed()).not.toContain(receipt.id)

  // Legacy lag: saved-rule receipt committed but marker still claiming.
  // The offer stays out of the pending list, decline cannot overwrite it,
  // and a retry reports (and repairs) the saved rule.
  const g = await fixture()
  const { receipt: greceipt, preview: gpreview, saved: gsaved } = await saveBrightOffer(g)
  await setOfferState(greceipt.id, { status: 'claiming', claimId: 'legacy-claim',
    claimedAt: new Date(Date.now() - 5 * 60_000).toISOString() })
  expect((await reviewDetail(db, g.userId, g.reviewId)).ruleOffers).toEqual([])
  await expect(declineRuleOffer(db, g.userId, g.reviewId, greceipt.id)).rejects.toMatchObject({ status: 409 })
  expect(await offerStatus(greceipt.id)).toBe('claiming')
  const retried = await applyRuleOffer(db, g.userId, g.reviewId, greceipt.id, {
    keyword: 'Bright Cleaning', priority: gpreview.priority, previewVersion: gpreview.previewVersion,
    previewHash: gpreview.previewHash, expiresAt: gpreview.expiresAt, acknowledgeExcluded: true,
  })
  expect(retried).toEqual({ status: 'saved', ruleId: gsaved.ruleId, isActive: true, keyword: 'Bright Cleaning', differs: false })
  expect(await offerStatus(greceipt.id)).toBe('saved')
})

it('aborts the saved-rule write atomically when the internal fence throws, and skips the fence on replay', async () => {
  const f = await fixture()
  const rows = await brightGroup(f)
  const receipt = await applyCategory(f, [rows[0].id, rows[1].id], 'Bright Cleaning')
  const change = {
    op: 'create' as const,
    draftId: reviewRuleUuid(f.userId, receipt.id),
    definition: {
      name: 'Bright Cleaning → Cleaning & maintenance', priority: 40, isActive: true,
      conditions: { op: 'and' as const, defs: [{ field: 'description' as const, operator: 'contains' as const, value: 'Bright Cleaning' }] },
      categoryId: f.category.id, payeeId: null, projectId: null, setNotes: null, addTags: [],
    },
  }
  const preview = await previewRuleChange(f.userId, { change })
  const input = {
    change, previewHash: preview.previewHash, expiresAt: preview.expiresAt,
    requestId: reviewRuleUuid(f.userId, receipt.id),
  }
  let fenceCalls = 0
  let fencedRuleId: string | undefined
  await expect(applyRuleChange(f.userId, input, 'review', {
    applyPrecondition: async (_tx, context) => {
      fenceCalls += 1
      fencedRuleId = context.ruleId
      throw new FinanceInputError('rule_offer_reversed: This change was reversed.')
    },
  })).rejects.toThrow(/rule_offer_reversed/)
  expect(fenceCalls).toBe(1)
  expect(fencedRuleId).toBe(preview.ruleId)
  expect(await db.categorizationRule.count({ where: { userId: f.userId } })).toBe(0)
  expect(await db.savedRuleChangeReceipt.count({ where: { userId: f.userId } })).toBe(0)

  const applied = await applyRuleChange(f.userId, input, 'review', {
    applyPrecondition: async () => { fenceCalls += 1 },
  })
  expect(applied.replayed).toBe(false)
  expect(fenceCalls).toBe(2)
  const replayed = await applyRuleChange(f.userId, input, 'review', {
    applyPrecondition: async () => { fenceCalls += 1 },
  })
  expect(replayed.replayed).toBe(true)
  expect(replayed.ruleId).toBe(applied.ruleId)
  expect(fenceCalls).toBe(2)
  expect(await db.categorizationRule.count({ where: { userId: f.userId } })).toBe(1)
  expect(await db.savedRuleChangeReceipt.count({ where: { userId: f.userId } })).toBe(1)
})

it('linearizes a concurrent reversal against a rule-offer save', async () => {
  const f = await fixture()
  const rows = await brightGroup(f)
  const receipt = await applyCategory(f, [rows[0].id, rows[1].id], 'Bright Cleaning', [rows[2].id])
  const preview = await previewRuleOffer(db, f.userId, f.reviewId, receipt.id, { keyword: 'Bright Cleaning' })
  if (preview.status !== 'ready') throw new Error(`expected ready preview, got ${preview.status}`)
  const { previewVersion } = await previewCorrection(db, f.userId, receipt.id)
  const settle = <T,>(p: Promise<T>) => p.then(v => ({ ok: true as const, v }), (e: { status?: number }) => ({ ok: false as const, status: e.status }))
  const [reversed, applied] = await Promise.all([
    settle(reverseReviewReceipt(db, f.userId, receipt.id,
      { previewVersion, reason: 'Wrong category', idempotencyKey: randomUUID() })),
    settle(applyRuleOffer(db, f.userId, f.reviewId, receipt.id, {
      keyword: 'Bright Cleaning', priority: preview.priority, previewVersion: preview.previewVersion,
      previewHash: preview.previewHash, expiresAt: preview.expiresAt, acknowledgeExcluded: true,
    })),
  ])
  const ruleCount = await db.categorizationRule.count({ where: { userId: f.userId } })
  const savedReceipts = await db.savedRuleChangeReceipt.count({ where: { userId: f.userId } })
  const marker = await offerStatus(receipt.id)
  if (applied.ok) {
    // Save linearized first: rule, saved receipt and marker agree; the
    // reversal may still land afterwards and leaves the rule untouched.
    expect(ruleCount).toBe(1)
    expect(savedReceipts).toBe(1)
    expect(marker).toBe('saved')
  } else {
    // Reversal linearized first: the fence refused the write atomically.
    expect(applied.status).toBe(409)
    expect(ruleCount).toBe(0)
    expect(savedReceipts).toBe(0)
    expect(marker).not.toBe('saved')
    expect(reversed.ok).toBe(true)
  }
})
