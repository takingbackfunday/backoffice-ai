import { randomUUID } from 'node:crypto'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import type { z } from 'zod/v4'
import { prisma } from '@/lib/prisma'
import { commitCategoryGroup, previewCategoryGroup } from '@/lib/domain/category-batch'
import { normalizeGroupKey } from '@/lib/domain/review-grouping'
import { reviewDetail, setReviewItem } from '@/lib/domain/review-service'
import { fingerprint } from '@/lib/domain/scope'
import { CategoryPreviewSchema } from '@/lib/domain/review-schemas'
import { getReviewStatusTool, listReviewItemsTool } from './review-reads'
import {
  getReviewStatusOutputSchema, getReviewStatusSchema,
  listReviewItemsOutputSchema, listReviewItemsSchema,
} from './review-read-schemas'
import { previewReviewDecisionTool } from './review-prepare'
import {
  previewReviewCategorizeOutputSchema, previewReviewDecisionOutputSchema,
  previewReviewDecisionSchema, previewReviewDispositionOutputSchema,
} from './review-prepare-schemas'

// The dedicated review-prepare-postgres config validates this URL before
// loading the test. Query-event logging is enabled here (and only here) so
// the cost / zero-write tests can count the statements one handler call
// issues and prove none of them is a write; only verbs and counts are
// retained, never SQL text or parameters.
vi.mock('@/lib/prisma', async () => {
  const { PrismaClient } = await import('@/generated/prisma/client')
  const { PrismaPg } = await import('@prisma/adapter-pg')
  return { prisma: new PrismaClient({
    adapter: new PrismaPg({ connectionString: process.env.REVIEW_PREPARE_TEST_DATABASE_URL! }),
    log: [{ emit: 'event', level: 'query' }],
  }) }
})

const CURSOR_SECRET = randomUUID()
let measuring = false
let queryCount = 0
let writeVerbs = new Set<string>()

beforeAll(() => {
  const listen = prisma as unknown as {
    $on(event: 'query', callback: (event: { query: string }) => void): void
  }
  listen.$on('query', event => {
    if (!measuring) return
    queryCount++
    const verb = event.query.trimStart().split(/\s+/)[0]?.toUpperCase()
    if (verb === 'INSERT' || verb === 'UPDATE' || verb === 'DELETE') writeVerbs.add(verb)
  })
})
beforeEach(() => {
  vi.stubEnv('ENCRYPTION_SECRET', CURSOR_SECRET)
  vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://backoffice.example.test')
  vi.stubEnv('REVIEW_PILOT_ENABLED', '1')
  vi.stubEnv('REVIEW_RULES_ENABLED', '0')
  vi.stubEnv('STATEMENT_INTERVAL_COVERAGE_ENABLED', '')
})
afterEach(() => vi.unstubAllEnvs())
afterAll(() => prisma.$disconnect())

// ── Handler wrappers: inputs are schema-parsed and outputs are
// JSON-round-tripped through the strict output contracts. ──
type PreviewInput = Parameters<typeof previewReviewDecisionTool>[1]
type DispositionPreview = z.infer<typeof previewReviewDispositionOutputSchema>
type CategorizePreview = z.infer<typeof previewReviewCategorizeOutputSchema>
type Preview = z.infer<typeof previewReviewDecisionOutputSchema>

const previewOf = async (userId: string, input: PreviewInput): Promise<Preview> =>
  previewReviewDecisionOutputSchema.parse(JSON.parse(JSON.stringify(
    await previewReviewDecisionTool(userId, previewReviewDecisionSchema.parse(input)))))

async function previewDisposition(userId: string, input: PreviewInput): Promise<DispositionPreview> {
  const result = await previewOf(userId, input)
  if (result.action.kind !== 'SET_DISPOSITION') throw new Error('expected a disposition preview')
  return result as DispositionPreview
}

async function previewCategorize(userId: string, input: PreviewInput): Promise<CategorizePreview> {
  const result = await previewOf(userId, input)
  if (result.action.kind !== 'CATEGORIZE') throw new Error('expected a categorize preview')
  return result as CategorizePreview
}

const statusOf = async (userId: string, reviewId: string) => getReviewStatusOutputSchema.parse(
  JSON.parse(JSON.stringify(await getReviewStatusTool(userId, getReviewStatusSchema.parse({ reviewId })))))

const itemsOf = async (userId: string, input: { reviewId: string; disposition?: 'OPEN' | 'DEFERRED' | 'DISMISSED'; limit?: number }) =>
  listReviewItemsOutputSchema.parse(JSON.parse(JSON.stringify(
    await listReviewItemsTool(userId, listReviewItemsSchema.parse(input)))))

/** Approximate the full RPC result size (JSON text content + structuredContent,
 * envelope/framing excluded), as in SDD §5 cost evidence. */
function rpcBytes(result: unknown): number {
  const text = JSON.stringify(result)
  return Buffer.byteLength(JSON.stringify({ content: [{ type: 'text', text }], structuredContent: result }), 'utf8')
}

async function measured<T>(label: string, run: () => Promise<T>) {
  queryCount = 0
  writeVerbs = new Set()
  measuring = true
  const started = performance.now()
  try {
    const value = await run()
    const ms = performance.now() - started
    const bytes = value !== null && typeof value === 'object' ? rpcBytes(value) : 0
    // SDD §5 cost evidence is recorded in the run log (action + counts only).
    console.info(JSON.stringify({
      event: 'review-prepare-cost', label, queries: queryCount,
      durationMs: Math.round(ms), bytes, writes: [...writeVerbs],
    }))
    return { value, queries: queryCount, ms, bytes, writeVerbs: [...writeVerbs] }
  } finally {
    measuring = false
  }
}

// ── DB-level zero-write proof ───────────────────────────────────────────────
async function dbState(userId: string, reviewId: string, rowIds: string[]) {
  const review = await prisma.financialReview.findUniqueOrThrow({
    where: { id: reviewId }, select: { updatedAt: true, status: true },
  })
  const rows = await prisma.transaction.findMany({
    where: { id: { in: rowIds } },
    select: { id: true, updatedAt: true, categoryId: true, projectId: true },
    orderBy: { id: 'asc' },
  })
  return {
    itemStates: await prisma.reviewItemState.count({ where: { reviewId } }),
    receipts: await prisma.reviewReceipt.count({ where: { userId } }),
    savedRuleReceipts: await prisma.savedRuleChangeReceipt.count({ where: { userId } }),
    rules: await prisma.categorizationRule.count({ where: { userId } }),
    ruleSuggestions: await prisma.ruleSuggestion.count({ where: { userId } }),
    review: { updatedAt: review.updatedAt.toISOString(), status: review.status },
    rows: rows.map(row => ({
      id: row.id, updatedAt: row.updatedAt.toISOString(), categoryId: row.categoryId, projectId: row.projectId,
    })),
  }
}

async function expectZeroWrites<T>(userId: string, reviewId: string, rowIds: string[], run: () => Promise<T>) {
  const before = await dbState(userId, reviewId, rowIds)
  const value = await run()
  expect(await dbState(userId, reviewId, rowIds)).toEqual(before)
  return value
}

// ── Fixtures ────────────────────────────────────────────────────────────────
async function makeOwner(businessType: 'personal' | 'freelance' | 'property') {
  const userId = randomUUID()
  await prisma.userPreference.create({ data: { userId, businessType } })
  const bank = await prisma.institutionSchema.create({ data: { name: `Bank ${userId.slice(-6)}`, country: 'US', csvMapping: {} } })
  const account = (name: string, currency = 'USD') => prisma.account.create({
    data: { userId, name, currency, type: 'CHECKING', institutionSchemaId: bank.id },
  })
  const checking = await account('Checking')
  return { userId, bank, checking, account }
}

async function makeReview(userId: string, accountIds: string[], periodStart = '2026-12-01', periodEnd = '2026-12-31',
  extra: { periodLabel?: string } = {}) {
  return prisma.financialReview.create({ data: {
    userId, accountIds, periodStart: new Date(periodStart), periodEnd: new Date(periodEnd),
    periodLabel: extra.periodLabel ?? 'December 2026',
  } })
}

const addRow = (accountId: string, date: string, description: string, amount: string,
  extra: { notes?: string; importOverlap?: boolean; projectId?: string; categoryId?: string; category?: string } = {}) =>
  prisma.transaction.create({ data: {
    accountId, date: new Date(date), rawData: {}, description, amount, duplicateHash: randomUUID(), ...extra,
  } })

async function makeCategory(userId: string, name = 'Cleaning & maintenance') {
  const group = await prisma.categoryGroup.create({ data: { name: 'Expenses', userId } })
  return prisma.category.create({ data: { userId, groupId: group.id, name } })
}

type ProjectRole = 'STANDARD' | 'PERSONAL' | 'SHARED_OVERHEAD' | 'UNATTRIBUTED'

async function makeProject(userId: string, name: string, type: 'CLIENT' | 'PROPERTY' | 'OTHER',
  extra: { accountingRole?: ProjectRole; isActive?: boolean } = {}) {
  return prisma.project.create({ data: {
    userId, name, type, slug: name.toLowerCase().replaceAll(' ', '-'), ...extra,
  } })
}

/** Rows in the given (date-ascending) order; descriptions differ only by a
 * 4+-digit suffix so they normalize into one merchant bucket. */
async function seedRows(accountId: string, specs: [string, string, string][]) {
  return Promise.all(specs.map(([date, description, amount]) => addRow(accountId, date, description, amount)))
}

async function bulkRows(accountId: string, count: number, descriptionPrefix: string, date: string, amount: string, firstNumber = 70001) {
  const chunkSize = 1_000
  for (let start = 0; start < count; start += chunkSize) {
    const size = Math.min(chunkSize, count - start)
    await prisma.transaction.createMany({ data: Array.from({ length: size }, (_row, i) => ({
      accountId, date: new Date(date), rawData: {}, amount,
      description: `${descriptionPrefix} ${firstNumber + start + i}`, duplicateHash: randomUUID(),
    })) })
  }
}

async function rowIdsForAccount(accountId: string) {
  const rows = await prisma.transaction.findMany({
    where: { accountId }, select: { id: true }, orderBy: [{ date: 'asc' }, { id: 'asc' }],
  })
  return rows.map(row => row.id)
}

async function queueItems(userId: string, reviewId: string) {
  const detail = await reviewDetail(prisma, userId, reviewId)
  return { detail, items: [...detail.queue.groups, ...detail.queue.exceptions, ...detail.queue.undecided] }
}

type DomainItem = Awaited<ReturnType<typeof queueItems>>['items'][number]

const refOfDomain = (reviewId: string, item: DomainItem) => ({
  reviewId, itemType: item.itemType, itemKey: item.itemKey, itemVersion: item.version,
})

async function domainItemForRow(userId: string, reviewId: string, rowId: string) {
  const { items } = await queueItems(userId, reviewId)
  const item = items.find(candidate => candidate.rows.some(row => row.id === rowId))
  if (!item) throw new Error(`no queue item contains row ${rowId}`)
  return item
}

async function m2RefForItemKey(userId: string, reviewId: string, itemKey: string,
  disposition: 'OPEN' | 'DEFERRED' | 'DISMISSED' = 'OPEN') {
  const page = await itemsOf(userId, { reviewId, disposition, limit: 50 })
  const item = page.items.find(candidate => candidate.itemKey === itemKey)
  if (!item) throw new Error(`M2 list (${disposition}) has no item ${itemKey}`)
  return { reviewId, itemType: item.itemType, itemKey: item.itemKey, itemVersion: item.itemVersion }
}

// ── Parity oracle: preview_review_decision vs the web previewCategoryGroup ──
async function expectCategorizeParity(args: {
  userId: string; reviewId: string; ref: { itemType: PreviewInput['itemType']; itemKey: string; itemVersion: string }
  ids: string[]; targetCategoryId: string; projectId?: string
}) {
  const oracle = CategoryPreviewSchema.parse(await previewCategoryGroup(prisma, args.userId, args.reviewId, {
    transactionIds: args.ids, targetCategoryId: args.targetCategoryId,
    ...(args.projectId ? { projectId: args.projectId } : {}),
  }))
  const preview = await previewCategorize(args.userId, {
    reviewId: args.reviewId, itemType: args.ref.itemType, itemKey: args.ref.itemKey, itemVersion: args.ref.itemVersion,
    action: { kind: 'CATEGORIZE', targetCategoryId: args.targetCategoryId, ...(args.projectId ? { projectId: args.projectId } : {}) },
  })
  expect(preview.eligibleCount).toBe(oracle.eligibleCount)
  expect(preview.blockedRows).toEqual(oracle.blockedRows)
  expect(preview.blockedCount).toBe(oracle.blockedRows.length)
  // The web preview's totalAmount is the eligible-rows sum; M3 splits that
  // into totalAmount (whole item) + eligibleTotalAmount (eligible sum).
  expect(preview.eligibleTotalAmount).toBe(oracle.totalAmount)
  expect(preview.currency).toBe(oracle.currency)
  expect(preview.excludedCount).toBe(0)
  expect(oracle.excludedCount).toBe(0)
  expect(preview.undecidedAssignmentCount).toBe(oracle.undecidedAssignmentCount)
  if (args.projectId) {
    expect(preview.assignment).toMatchObject({
      mode: 'set', projectId: args.projectId, reassignCount: oracle.reassignCount,
      pendingSuggestionCount: oracle.pendingSuggestionCount,
    })
    if (preview.assignment.mode !== 'set') throw new Error('expected a set assignment')
    expect(preview.assignment.closeImpact).toEqual(oracle.impact ?? [])
  } else {
    expect(preview.assignment).toEqual({ mode: 'unchanged' })
  }
  return { oracle, preview }
}

function blockerCodes(preview: Preview) {
  return preview.blockers.map(blocker => blocker.code)
}

function warningCodes(preview: Preview) {
  return preview.warnings.map(warning => warning.code)
}

// ── §5 parity: disposition countsAfter vs a real setReviewItem apply ────────
it('matches setReviewItem + get_review_status counts for defer and dismiss previews, with zero writes from the previews', async () => {
  const { userId, checking } = await makeOwner('personal')
  const review = await makeReview(userId, [checking.id])
  const groupRows = await seedRows(checking.id, [
    ['2026-12-02', 'Coffee Shop 10001', '-10.00'],
    ['2026-12-03', 'Coffee Shop 10002', '-11.00'],
    ['2026-12-04', 'Coffee Shop 10003', '-12.00'],
  ])
  const solo = await addRow(checking.id, '2026-12-05', 'Solo Purchase ZZ', '-20.00')
  const allIds = [...groupRows.map(row => row.id), solo.id]

  const statusBefore = await statusOf(userId, review.id)
  const groupItem = await domainItemForRow(userId, review.id, groupRows[0].id)
  const ref = await m2RefForItemKey(userId, review.id, groupItem.itemKey)
  expect(ref.itemType).toBe('CATEGORY_GROUP')

  const preview = await expectZeroWrites(userId, review.id, allIds, () =>
    previewDisposition(userId, { ...ref, action: { kind: 'SET_DISPOSITION', disposition: 'DEFERRED' } }))
  expect(preview).toMatchObject({
    ready: true, blockers: [], truncated: false,
    before: { disposition: 'OPEN' }, after: { disposition: 'DEFERRED' },
    item: { entryCount: 3, totalAmount: '-33.00', currency: 'USD', disposition: 'OPEN' },
    liveStatusBefore: 'IN_PROGRESS', liveStatusAfter: 'IN_PROGRESS', canCompleteAfter: false,
  })
  expect(preview.decisionCountsBefore).toEqual(statusBefore.decisionCounts)
  expect(preview.decisionCountsAfter).toEqual({
    open: statusBefore.decisionCounts.open - 1,
    deferred: statusBefore.decisionCounts.deferred + 1,
    dismissed: statusBefore.decisionCounts.dismissed,
    unresolved: statusBefore.decisionCounts.unresolved,
  })
  expect(preview.previewHash).toMatch(/^[0-9a-f]{64}$/)

  // Repeating the identical preview returns the identical hash.
  const repeated = await previewDisposition(userId, { ...ref, action: { kind: 'SET_DISPOSITION', disposition: 'DEFERRED' } })
  expect(repeated.previewHash).toBe(preview.previewHash)

  // The oracle: apply for real, then the status read must describe exactly
  // the previewed after-state.
  await setReviewItem(prisma, userId, review.id, {
    itemKey: ref.itemKey, itemType: ref.itemType, version: ref.itemVersion, disposition: 'DEFERRED',
  })
  const statusAfterDefer = await statusOf(userId, review.id)
  expect(statusAfterDefer.decisionCounts).toEqual(preview.decisionCountsAfter)
  expect(statusAfterDefer.liveStatus).toBe(preview.liveStatusAfter)

  // Dismiss the singleton outlier: unresolved drops by one.
  const soloItem = await domainItemForRow(userId, review.id, solo.id)
  const soloRef = await m2RefForItemKey(userId, review.id, soloItem.itemKey)
  const dismiss = await previewDisposition(userId, { ...soloRef, action: { kind: 'SET_DISPOSITION', disposition: 'DISMISSED' } })
  expect(dismiss).toMatchObject({ ready: true, before: { disposition: 'OPEN' }, after: { disposition: 'DISMISSED' } })
  expect(dismiss.decisionCountsAfter).toEqual({
    open: statusAfterDefer.decisionCounts.open - 1,
    deferred: statusAfterDefer.decisionCounts.deferred,
    dismissed: statusAfterDefer.decisionCounts.dismissed + 1,
    unresolved: statusAfterDefer.decisionCounts.unresolved - 1,
  })
  await setReviewItem(prisma, userId, review.id, {
    itemKey: soloRef.itemKey, itemType: soloRef.itemType, version: soloRef.itemVersion, disposition: 'DISMISSED',
  })
  expect((await statusOf(userId, review.id)).decisionCounts).toEqual(dismiss.decisionCountsAfter)

  // No-change disposition is a structured not-ready preview, counts unmoved.
  const deferredRef = await m2RefForItemKey(userId, review.id, ref.itemKey, 'DEFERRED')
  const noChange = await previewDisposition(userId, { ...deferredRef, action: { kind: 'SET_DISPOSITION', disposition: 'DEFERRED' } })
  expect(noChange.ready).toBe(false)
  expect(blockerCodes(noChange)).toEqual(['NO_DISPOSITION_CHANGE'])
  expect(noChange.decisionCountsAfter).toEqual(noChange.decisionCountsBefore)
})

// ── §5 parity: categorize vs previewCategoryGroup (personal/freelance/property)
it('matches previewCategoryGroup for whole-item categorize: personal category-only, freelance with project, property with a pending suggestion and a draft close', async () => {
  // Personal: category-only on a multi-row group and a singleton outlier.
  const personal = await makeOwner('personal')
  const personalReview = await makeReview(personal.userId, [personal.checking.id])
  const category = await makeCategory(personal.userId, 'Groceries')
  const coffee = await seedRows(personal.checking.id, [
    ['2026-12-02', 'Coffee Shop 10001', '-10.00'],
    ['2026-12-03', 'Coffee Shop 10002', '-11.50'],
    ['2026-12-04', 'Coffee Shop 10003', '-12.25'],
  ])
  const solo = await addRow(personal.checking.id, '2026-12-05', 'Solo Purchase ZZ', '-20.00')
  const personalRef = refOfDomain(personalReview.id, await domainItemForRow(personal.userId, personalReview.id, coffee[0].id))
  const { preview: personalPreview } = await expectCategorizeParity({
    userId: personal.userId, reviewId: personalReview.id, ref: personalRef,
    ids: coffee.map(row => row.id), targetCategoryId: category.id,
  })
  expect(personalPreview).toMatchObject({
    ready: true, entryCount: 3, eligibleCount: 3, totalAmount: '-33.75', eligibleTotalAmount: '-33.75',
    assignment: { mode: 'unchanged' }, undecidedAssignmentCount: 0,
  })
  const soloRef = refOfDomain(personalReview.id, await domainItemForRow(personal.userId, personalReview.id, solo.id))
  expect(soloRef.itemType).toBe('OUTLIER_TX')
  const { preview: soloPreview } = await expectCategorizeParity({
    userId: personal.userId, reviewId: personalReview.id, ref: soloRef,
    ids: [solo.id], targetCategoryId: category.id,
  })
  expect(soloPreview).toMatchObject({ ready: true, entryCount: 1, eligibleCount: 1, totalAmount: '-20.00' })

  // Freelance: alpha-assigned, legacy UNATTRIBUTED and unassigned rows.
  // Only the alpha row is a true reassignment; category-only leaves two
  // rows assignment-undecided.
  const freelance = await makeOwner('freelance')
  const freelanceReview = await makeReview(freelance.userId, [freelance.checking.id])
  const cleaning = await makeCategory(freelance.userId, 'Cleaning')
  const alpha = await makeProject(freelance.userId, 'Alpha Client', 'CLIENT')
  const beta = await makeProject(freelance.userId, 'Beta Client', 'CLIENT')
  const legacy = await makeProject(freelance.userId, 'Business', 'CLIENT', { accountingRole: 'UNATTRIBUTED' })
  const bright = await Promise.all([
    addRow(freelance.checking.id, '2026-12-02', 'Bright Cleaning 20001', '-60.00', { projectId: alpha.id }),
    addRow(freelance.checking.id, '2026-12-03', 'Bright Cleaning 20002', '-60.00', { projectId: legacy.id }),
    addRow(freelance.checking.id, '2026-12-04', 'Bright Cleaning 20003', '-60.00'),
  ])
  const brightRef = refOfDomain(freelanceReview.id, await domainItemForRow(freelance.userId, freelanceReview.id, bright[0].id))
  const plain = await expectCategorizeParity({
    userId: freelance.userId, reviewId: freelanceReview.id, ref: brightRef,
    ids: bright.map(row => row.id), targetCategoryId: cleaning.id,
  })
  expect(plain.preview.undecidedAssignmentCount).toBe(2)
  const withProject = await expectCategorizeParity({
    userId: freelance.userId, reviewId: freelanceReview.id, ref: brightRef,
    ids: bright.map(row => row.id), targetCategoryId: cleaning.id, projectId: beta.id,
  })
  expect(withProject.preview).toMatchObject({
    ready: true, eligibleCount: 3, totalAmount: '-180.00', undecidedAssignmentCount: 0,
    assignment: { mode: 'set', projectId: beta.id, projectName: 'Beta Client', reassignCount: 1, pendingSuggestionCount: 0 },
  })

  // Property: a PENDING invoice-payment suggestion on one eligible row and
  // a DRAFT tax close covering the account (close impact, never a block).
  const property = await makeOwner('property')
  const propertyReview = await makeReview(property.userId, [property.checking.id])
  const repairs = await makeCategory(property.userId, 'Repairs')
  const oak = await makeProject(property.userId, 'Oak', 'PROPERTY')
  const elm = await makeProject(property.userId, 'Elm', 'PROPERTY')
  const propertyLegacy = await makeProject(property.userId, 'Legacy Business', 'PROPERTY', { accountingRole: 'UNATTRIBUTED' })
  const harbor = await Promise.all([
    addRow(property.checking.id, '2026-12-02', 'Harbor Repairs 30001', '-40.00', { projectId: oak.id }),
    addRow(property.checking.id, '2026-12-03', 'Harbor Repairs 30002', '-50.00'),
    addRow(property.checking.id, '2026-12-04', 'Harbor Repairs 30003', '-60.00', { projectId: propertyLegacy.id }),
  ])
  const invoice = await prisma.invoice.create({ data: {
    tenant: { create: { userId: property.userId, name: 'Oak tenant', email: `${randomUUID()}@example.test` } },
    invoiceNumber: `INV-${randomUUID()}`, status: 'SENT', dueDate: new Date('2026-12-31'), period: '2026-12',
  } })
  await prisma.invoicePaymentSuggestion.create({ data: {
    userId: property.userId, transactionId: harbor[1].id, invoiceId: invoice.id, confidence: 'high', reasoning: 'exact',
  } })
  const draftClose = await prisma.taxClose.create({ data: {
    userId: property.userId, taxYear: 2026, accountIds: [property.checking.id],
  } })
  const harborRef = refOfDomain(propertyReview.id, await domainItemForRow(property.userId, propertyReview.id, harbor[0].id))
  const propertyPlain = await expectCategorizeParity({
    userId: property.userId, reviewId: propertyReview.id, ref: harborRef,
    ids: harbor.map(row => row.id), targetCategoryId: repairs.id,
  })
  expect(propertyPlain.preview.undecidedAssignmentCount).toBe(2)
  const propertyProject = await expectCategorizeParity({
    userId: property.userId, reviewId: propertyReview.id, ref: harborRef,
    ids: harbor.map(row => row.id), targetCategoryId: repairs.id, projectId: elm.id,
  })
  expect(propertyProject.preview).toMatchObject({
    ready: true, eligibleCount: 3, totalAmount: '-150.00',
    assignment: {
      mode: 'set', projectId: elm.id, reassignCount: 1, pendingSuggestionCount: 1,
      closeImpact: [{ closeId: draftClose.id, taxYear: 2026 }],
    },
  })
})

// ── §5 blocked fixtures: web-exact reasons, each with the web oracle ────────
it('previews locked, split, allocation-blocked and closed-period rows not-ready with web-exact reasons, and the same rows ready once unblocked', async () => {
  // Locked period: every row in the group is blocked; deleting the lock
  // (the fixture variant) previews the same group ready.
  const locked = await makeOwner('personal')
  const lockedReview = await makeReview(locked.userId, [locked.checking.id])
  const lockedCategory = await makeCategory(locked.userId, 'Groceries')
  const lockedRows = await seedRows(locked.checking.id, [
    ['2026-12-02', 'Locked Merchant 10001', '-10.00'],
    ['2026-12-03', 'Locked Merchant 10002', '-20.00'],
    ['2026-12-04', 'Locked Merchant 10003', '-30.00'],
  ])
  await prisma.periodLock.create({ data: {
    userId: locked.userId, lockedThroughDate: new Date('2026-12-31'), reason: 'Fixture lock', source: 'SETTINGS',
  } })
  const lockedRef = refOfDomain(lockedReview.id, await domainItemForRow(locked.userId, lockedReview.id, lockedRows[0].id))
  const lockedParity = await expectCategorizeParity({
    userId: locked.userId, reviewId: lockedReview.id, ref: lockedRef,
    ids: lockedRows.map(row => row.id), targetCategoryId: lockedCategory.id,
  })
  expect(lockedParity.preview).toMatchObject({
    ready: false, eligibleCount: 0, blockedCount: 3, totalAmount: '-60.00', eligibleTotalAmount: '0.00',
  })
  expect(lockedParity.preview.blockedRows.map(row => row.reason)).toEqual(['Locked period', 'Locked period', 'Locked period'])
  expect(blockerCodes(lockedParity.preview)).toContain('BLOCKED_ROWS')
  expect(lockedParity.preview.decisionCountsAfter).toEqual(lockedParity.preview.decisionCountsBefore)

  await prisma.periodLock.deleteMany({ where: { userId: locked.userId } })
  const unlockedRef = refOfDomain(lockedReview.id, await domainItemForRow(locked.userId, lockedReview.id, lockedRows[0].id))
  const unlocked = await expectCategorizeParity({
    userId: locked.userId, reviewId: lockedReview.id, ref: unlockedRef,
    ids: lockedRows.map(row => row.id), targetCategoryId: lockedCategory.id,
  })
  expect(unlocked.preview).toMatchObject({ ready: true, eligibleCount: 3, blockedCount: 0 })

  // Split row with a PERSONAL line and a bill link: first-match precedence
  // reports 'Split transaction' (over Linked/Personal), exactly as the web.
  const splitOwner = await makeOwner('freelance')
  const splitReview = await makeReview(splitOwner.userId, [splitOwner.checking.id])
  const splitCategory = await makeCategory(splitOwner.userId, 'Cleaning')
  const personalProject = await makeProject(splitOwner.userId, 'Personal Lines', 'CLIENT', { accountingRole: 'PERSONAL' })
  const clientProject = await makeProject(splitOwner.userId, 'Split Client', 'CLIENT')
  const splitRow = await prisma.transaction.create({ data: {
    accountId: splitOwner.checking.id, date: new Date('2026-12-05'), rawData: {}, description: 'Split Merchant',
    amount: '-30.00', duplicateHash: randomUUID(),
    splits: { create: [
      { userId: splitOwner.userId, projectId: personalProject.id, amount: '-10.00', sortOrder: 0 },
      { userId: splitOwner.userId, projectId: clientProject.id, amount: '-20.00', sortOrder: 1 },
    ] },
  } })
  const vendor = await prisma.vendor.create({ data: { userId: splitOwner.userId, name: 'Linked Vendor' } })
  await prisma.bill.create({ data: {
    userId: splitOwner.userId, vendorId: vendor.id, billNumber: `B-${randomUUID()}`, amount: '-30.00',
    source: 'MANUAL', issueDate: new Date('2026-12-05'), transactionId: splitRow.id,
  } })
  const splitRef = refOfDomain(splitReview.id, await domainItemForRow(splitOwner.userId, splitReview.id, splitRow.id))
  expect(splitRef.itemType).toBe('OUTLIER_TX')
  const splitParity = await expectCategorizeParity({
    userId: splitOwner.userId, reviewId: splitReview.id, ref: splitRef,
    ids: [splitRow.id], targetCategoryId: splitCategory.id,
  })
  expect(splitParity.preview.blockedRows).toEqual([{ id: splitRow.id, reason: 'Split transaction' }])
  expect(splitParity.preview.ready).toBe(false)

  // Active tax allocation on one row of a group: that row alone is blocked.
  const allocated = await makeOwner('freelance')
  const allocatedReview = await makeReview(allocated.userId, [allocated.checking.id])
  const allocatedCategory = await makeCategory(allocated.userId, 'Cleaning')
  const allocatedRows = await seedRows(allocated.checking.id, [
    ['2026-12-02', 'Allocated Merchant 10001', '-10.00'],
    ['2026-12-03', 'Allocated Merchant 10002', '-20.00'],
    ['2026-12-04', 'Allocated Merchant 10003', '-30.00'],
  ])
  const allocationClose = await prisma.taxClose.create({ data: {
    userId: allocated.userId, taxYear: 2026, accountIds: [allocated.checking.id],
  } })
  await prisma.allocationSet.create({ data: {
    userId: allocated.userId, transactionId: allocatedRows[1].id, currency: 'USD',
    sourceAmount: allocatedRows[1].amount, closeId: allocationClose.id,
  } })
  const allocatedRef = refOfDomain(allocatedReview.id, await domainItemForRow(allocated.userId, allocatedReview.id, allocatedRows[0].id))
  const allocatedParity = await expectCategorizeParity({
    userId: allocated.userId, reviewId: allocatedReview.id, ref: allocatedRef,
    ids: allocatedRows.map(row => row.id), targetCategoryId: allocatedCategory.id,
  })
  expect(allocatedParity.preview).toMatchObject({
    ready: false, eligibleCount: 2, blockedCount: 1, totalAmount: '-60.00', eligibleTotalAmount: '-40.00',
    blockedRows: [{ id: allocatedRows[1].id, reason: 'Active tax allocation' }],
  })

  // Non-draft close covering the account/year blocks only with a project
  // target; category-only on the same fixture stays ready (web parity).
  const closed = await makeOwner('freelance')
  const closedReview = await makeReview(closed.userId, [closed.checking.id])
  const closedCategory = await makeCategory(closed.userId, 'Cleaning')
  const closedBeta = await makeProject(closed.userId, 'Closed Beta', 'CLIENT')
  const closedRows = await seedRows(closed.checking.id, [
    ['2026-12-02', 'Closed Merchant 10001', '-10.00'],
    ['2026-12-03', 'Closed Merchant 10002', '-20.00'],
  ])
  await prisma.taxClose.create({ data: {
    userId: closed.userId, taxYear: 2026, accountIds: [closed.checking.id], status: 'NEEDS_REVIEW',
  } })
  const closedRef = refOfDomain(closedReview.id, await domainItemForRow(closed.userId, closedReview.id, closedRows[0].id))
  const closedParity = await expectCategorizeParity({
    userId: closed.userId, reviewId: closedReview.id, ref: closedRef,
    ids: closedRows.map(row => row.id), targetCategoryId: closedCategory.id, projectId: closedBeta.id,
  })
  expect(closedParity.preview.ready).toBe(false)
  expect(closedParity.preview.blockedRows.map(row => row.reason)).toEqual([
    'Review the closed period before changing this assignment.',
    'Review the closed period before changing this assignment.',
  ])
  const closedPlain = await expectCategorizeParity({
    userId: closed.userId, reviewId: closedReview.id, ref: closedRef,
    ids: closedRows.map(row => row.id), targetCategoryId: closedCategory.id,
  })
  expect(closedPlain.preview).toMatchObject({ ready: true, eligibleCount: 2, blockedCount: 0 })
})

// ── §5 rules: on/off on the same fixture, aligned / category / payee / project
it('summarizes existing-rule winners when REVIEW_RULES_ENABLED=1 and reports the check as unavailable when it is 0, without creating anything', async () => {
  vi.stubEnv('REVIEW_RULES_ENABLED', '1')

  async function ruleFixture() {
    const owner = await makeOwner('freelance')
    const review = await makeReview(owner.userId, [owner.checking.id])
    const target = await makeCategory(owner.userId, 'Cleaning & maintenance')
    const other = await makeCategory(owner.userId, 'Repairs')
    const clientA = await makeProject(owner.userId, 'Rule Client A', 'CLIENT')
    const clientB = await makeProject(owner.userId, 'Rule Client B', 'CLIENT')
    const payee = await prisma.payee.create({ data: { userId: owner.userId, name: 'Bright Payee' } })
    const rows = await seedRows(owner.checking.id, [
      ['2026-12-02', 'Bright Cleaning 20001', '-60.00'],
      ['2026-12-03', 'Bright Cleaning 20002', '-60.00'],
      ['2026-12-04', 'Bright Cleaning 20003', '-60.00'],
    ])
    const ref = refOfDomain(review.id, await domainItemForRow(owner.userId, review.id, rows[0].id))
    const categorize = (projectId?: string) => previewCategorize(owner.userId, {
      ...ref, action: { kind: 'CATEGORIZE', targetCategoryId: target.id, ...(projectId ? { projectId } : {}) },
    })
    const addRule = (data: Record<string, unknown>) => prisma.categorizationRule.create({ data: {
      userId: owner.userId, priority: 10,
      conditions: { all: [{ field: 'description', operator: 'contains', value: 'Bright Cleaning' }] },
      categoryName: 'Cleaning & maintenance', ...data,
    } as never })
    return { owner, review, target, other, clientA, clientB, payee, rows, ref, categorize, addRule }
  }

  // Rules on, no rules seeded: a checked-but-unmatched summary, distinct
  // from the disabled null.
  const unchecked = await ruleFixture()
  const noRules = await unchecked.categorize()
  expect(noRules.ruleCheck).toMatchObject({ status: 'checked', activeRuleCount: 0, evaluatedCount: 3, matchedCount: 0 })
  expect(warningCodes(noRules)).toEqual([])

  // Aligned winner: same category, so matched rows are aligned, no warning.
  const aligned = await ruleFixture()
  await aligned.addRule({ name: 'Bright aligned', categoryId: aligned.target.id })
  const alignedPreview = await aligned.categorize()
  expect(alignedPreview.ruleCheck).toMatchObject({
    status: 'checked', activeRuleCount: 1, evaluatedCount: 3, matchedCount: 3, alignedCount: 3, conflictCount: 0, conflicts: [],
  })
  expect(warningCodes(alignedPreview)).toEqual([])
  expect(alignedPreview.ready).toBe(true)

  // Conflicting category: a warning with the rule named, never a blocker.
  const conflict = await ruleFixture()
  const conflictRule = await conflict.addRule({ name: 'Bright repairs', categoryId: conflict.other.id, categoryName: 'Repairs' })
  const rulesBefore = await prisma.categorizationRule.count({ where: { userId: conflict.owner.userId } })
  const conflictPreview = await conflict.categorize()
  expect(conflictPreview.ready).toBe(true)
  expect(conflictPreview.ruleCheck).toMatchObject({ matchedCount: 3, alignedCount: 0, conflictCount: 3 })
  expect(conflictPreview.ruleCheck?.conflicts).toEqual([expect.objectContaining({
    ruleId: conflictRule.id, ruleName: 'Bright repairs', categoryId: conflict.other.id,
    categoryName: 'Repairs', setsProject: false, setsPayee: false, count: 3, conflictKinds: ['category'],
  })])
  expect(warningCodes(conflictPreview)).toEqual(['RULE_CONFLICTS_PRESENT'])
  expect(conflictPreview.warnings[0].message).toContain('Bright repairs')

  // Same fixture, rules off: null check plus the disabled warning — the
  // absence of conflicts is not established.
  vi.stubEnv('REVIEW_RULES_ENABLED', '0')
  const disabledPreview = await conflict.categorize()
  expect(disabledPreview.ruleCheck).toBeNull()
  expect(warningCodes(disabledPreview)).toEqual(['RULE_CHECK_DISABLED'])
  expect(disabledPreview.ready).toBe(true)
  vi.stubEnv('REVIEW_RULES_ENABLED', '1')
  const reEnabled = await conflict.categorize()
  expect(reEnabled.ruleCheck).toMatchObject({ status: 'checked', conflictCount: 3 })
  expect(reEnabled.previewHash).toBe(conflictPreview.previewHash)
  // No preview created a rule, offer or receipt.
  expect(await prisma.categorizationRule.count({ where: { userId: conflict.owner.userId } })).toBe(rulesBefore)
  expect(await prisma.savedRuleChangeReceipt.count({ where: { userId: conflict.owner.userId } })).toBe(0)
  expect(await prisma.reviewReceipt.count({ where: { userId: conflict.owner.userId } })).toBe(0)
  expect(await prisma.ruleSuggestion.count({ where: { userId: conflict.owner.userId } })).toBe(0)

  // Payee-setting winner aligned on category: the payee alone conflicts,
  // because this preview never applies a payee.
  const payeeFixture = await ruleFixture()
  await payeeFixture.addRule({ name: 'Bright payee', categoryId: payeeFixture.target.id, payeeId: payeeFixture.payee.id })
  const payeePreview = await payeeFixture.categorize()
  expect(payeePreview.ruleCheck?.conflicts).toEqual([expect.objectContaining({
    setsPayee: true, count: 3, conflictKinds: ['payee'],
  })])
  expect(warningCodes(payeePreview)).toEqual(['RULE_CONFLICTS_PRESENT'])

  // Project-setting winner: aligned category-only (future imports only),
  // conflicting against a different project target, aligned against its own.
  const projectFixture = await ruleFixture()
  await projectFixture.addRule({
    name: 'Bright project', categoryId: projectFixture.target.id, projectId: projectFixture.clientA.id,
  })
  const categoryOnly = await projectFixture.categorize()
  expect(categoryOnly.ruleCheck).toMatchObject({ matchedCount: 3, alignedCount: 3, conflictCount: 0 })
  const wrongProject = await projectFixture.categorize(projectFixture.clientB.id)
  expect(wrongProject.ruleCheck?.conflicts).toEqual([expect.objectContaining({
    setsProject: true, projectId: projectFixture.clientA.id, projectName: 'Rule Client A',
    count: 3, conflictKinds: ['project'],
  })])
  const rightProject = await projectFixture.categorize(projectFixture.clientA.id)
  expect(rightProject.ruleCheck).toMatchObject({ matchedCount: 3, alignedCount: 3, conflictCount: 0 })
  expect(warningCodes(rightProject)).toEqual([])
})

// ── §5 zero writes: counts, row fields and the query-event log ──────────────
it('writes nothing at the DB level across disposition and categorize previews (rules on and off) and repeats the same hash', async () => {
  vi.stubEnv('REVIEW_RULES_ENABLED', '1')
  const { userId, checking } = await makeOwner('freelance')
  const review = await makeReview(userId, [checking.id])
  const category = await makeCategory(userId, 'Cleaning')
  const rows = await seedRows(checking.id, [
    ['2026-12-02', 'Bright Cleaning 20001', '-60.00'],
    ['2026-12-03', 'Bright Cleaning 20002', '-60.00'],
  ])
  await prisma.categorizationRule.create({ data: {
    userId, name: 'Bright', priority: 10,
    conditions: { all: [{ field: 'description', operator: 'contains', value: 'Bright Cleaning' }] },
    categoryName: 'Cleaning', categoryId: category.id,
  } })
  const ref = refOfDomain(review.id, await domainItemForRow(userId, review.id, rows[0].id))
  const rowIds = rows.map(row => row.id)

  const first = await measured('categorize:rules-on', () => expectZeroWrites(userId, review.id, rowIds, () =>
    previewCategorize(userId, { ...ref, action: { kind: 'CATEGORIZE', targetCategoryId: category.id } })))
  expect(first.writeVerbs).toEqual([])
  expect(first.value.previewHash).toMatch(/^[0-9a-f]{64}$/)

  vi.stubEnv('REVIEW_RULES_ENABLED', '0')
  const off = await measured('categorize:rules-off', () => expectZeroWrites(userId, review.id, rowIds, () =>
    previewCategorize(userId, { ...ref, action: { kind: 'CATEGORIZE', targetCategoryId: category.id } })))
  expect(off.writeVerbs).toEqual([])
  expect(off.value.ruleCheck).toBeNull()

  vi.stubEnv('REVIEW_RULES_ENABLED', '1')
  const disposition = await measured('disposition', () => expectZeroWrites(userId, review.id, rowIds, () =>
    previewDisposition(userId, { ...ref, action: { kind: 'SET_DISPOSITION', disposition: 'DEFERRED' } })))
  expect(disposition.writeVerbs).toEqual([])

  const repeat = await previewCategorize(userId, { ...ref, action: { kind: 'CATEGORIZE', targetCategoryId: category.id } })
  expect(repeat.previewHash).toBe(first.value.previewHash)
  expect(repeat.preparedVersion).toBe(first.value.preparedVersion)
  expect(repeat.readVersion).toBe(first.value.readVersion)
})

// ── §5 cost: one snapshot transaction per call, second grouping only where
// enrichment/rules require it, latency inside the 15 s timeout. ──
it('records per-action query count and latency: disposition cheapest, rules-on categorize the most, all inside the snapshot timeout', async () => {
  const { userId, checking } = await makeOwner('freelance')
  const review = await makeReview(userId, [checking.id])
  const category = await makeCategory(userId, 'Cleaning')
  const rows = await seedRows(checking.id, [
    ['2026-12-02', 'Bright Cleaning 20001', '-60.00'],
    ['2026-12-03', 'Bright Cleaning 20002', '-60.00'],
    ['2026-12-04', 'Bright Cleaning 20003', '-60.00'],
  ])
  await prisma.categorizationRule.create({ data: {
    userId, name: 'Bright', priority: 10,
    conditions: { all: [{ field: 'description', operator: 'contains', value: 'Bright Cleaning' }] },
    categoryName: 'Cleaning', categoryId: category.id,
  } })
  const ref = refOfDomain(review.id, await domainItemForRow(userId, review.id, rows[0].id))

  // Warm the pool/engine so the measured calls are not charged setup.
  await previewDisposition(userId, { ...ref, action: { kind: 'SET_DISPOSITION', disposition: 'DEFERRED' } })

  const disposition = await measured('disposition', () =>
    previewDisposition(userId, { ...ref, action: { kind: 'SET_DISPOSITION', disposition: 'DEFERRED' } }))
  vi.stubEnv('REVIEW_RULES_ENABLED', '0')
  const categorizeOff = await measured('categorize:rules-off', () =>
    previewCategorize(userId, { ...ref, action: { kind: 'CATEGORIZE', targetCategoryId: category.id } }))
  vi.stubEnv('REVIEW_RULES_ENABLED', '1')
  const categorizeOn = await measured('categorize:rules-on', () =>
    previewCategorize(userId, { ...ref, action: { kind: 'CATEGORIZE', targetCategoryId: category.id } }))

  for (const call of [disposition, categorizeOff, categorizeOn]) {
    expect(call.queries).toBeGreaterThan(0)
    expect(call.queries).toBeLessThanOrEqual(100)
    expect(call.writeVerbs).toEqual([])
    expect(call.ms).toBeLessThan(15_000)
    expect(call.bytes).toBeGreaterThan(0)
    expect(call.bytes).toBeLessThan(8_000)
  }
  // Disposition skips enrichment entirely; the rules-on categorize pays for
  // the winners-only grouping on top of the categorize enrichment.
  expect(disposition.queries).toBeLessThan(categorizeOff.queries)
  expect(categorizeOff.queries).toBeLessThanOrEqual(categorizeOn.queries)
  expect(categorizeOn.value.ruleCheck).toMatchObject({ status: 'checked', matchedCount: 3, alignedCount: 3 })
})

// ── §5 staleness / masking ───────────────────────────────────────────────────
it('rejects stale refs after a defer and after regrouping to a singleton, and masks foreign or ineligible targets as Record not found.', async () => {
  const { userId, checking } = await makeOwner('personal')
  const review = await makeReview(userId, [checking.id])
  const category = await makeCategory(userId, 'Groceries')
  const rows = await seedRows(checking.id, [
    ['2026-12-02', 'Regroup Merchant 20001', '-10.00'],
    ['2026-12-03', 'Regroup Merchant 20002', '-20.00'],
  ])
  const ref = refOfDomain(review.id, await domainItemForRow(userId, review.id, rows[0].id))

  // A real defer invalidates the old Ref for every action.
  await setReviewItem(prisma, userId, review.id, {
    itemKey: ref.itemKey, itemType: ref.itemType, version: ref.itemVersion, disposition: 'DEFERRED',
  })
  await expect(previewDisposition(userId, { ...ref, action: { kind: 'SET_DISPOSITION', disposition: 'DISMISSED' } }))
    .rejects.toThrow('This decision changed. Call list_review_items again.')
  await expect(previewCategorize(userId, { ...ref, action: { kind: 'CATEGORIZE', targetCategoryId: category.id } }))
    .rejects.toThrow('This decision changed. Call list_review_items again.')

  // Regroup-to-singleton: categorizing one row of a fresh 2-row group for
  // real leaves a singleton OUTLIER. The old group Ref resolves to nothing
  // (never a substituted replacement); the fresh singleton Ref previews.
  const regroupOwner = await makeOwner('personal')
  const regroupReview = await makeReview(regroupOwner.userId, [regroupOwner.checking.id])
  const regroupCategory = await makeCategory(regroupOwner.userId, 'Groceries')
  const regroupRows = await seedRows(regroupOwner.checking.id, [
    ['2026-12-02', 'Regroup Merchant 20001', '-10.00'],
    ['2026-12-03', 'Regroup Merchant 20002', '-20.00'],
  ])
  const groupRef = refOfDomain(regroupReview.id, await domainItemForRow(regroupOwner.userId, regroupReview.id, regroupRows[0].id))
  const oracle = CategoryPreviewSchema.parse(await previewCategoryGroup(prisma, regroupOwner.userId, regroupReview.id, {
    transactionIds: [regroupRows[0].id], targetCategoryId: regroupCategory.id,
  }))
  await commitCategoryGroup(prisma, regroupOwner.userId, regroupReview.id, {
    transactionIds: [regroupRows[0].id], targetCategoryId: regroupCategory.id,
    previewVersion: oracle.previewVersion, expectedVersions: oracle.expectedVersions, idempotencyKey: randomUUID(),
  })
  await expect(previewCategorize(regroupOwner.userId, { ...groupRef, action: { kind: 'CATEGORIZE', targetCategoryId: regroupCategory.id } }))
    .rejects.toThrow('Record not found.')
  const singletonRef = refOfDomain(regroupReview.id, await domainItemForRow(regroupOwner.userId, regroupReview.id, regroupRows[1].id))
  expect(singletonRef.itemType).toBe('OUTLIER_TX')
  const singleton = await previewCategorize(regroupOwner.userId, {
    ...singletonRef, action: { kind: 'CATEGORIZE', targetCategoryId: regroupCategory.id },
  })
  expect(singleton).toMatchObject({ ready: true, entryCount: 1, eligibleCount: 1 })

  // Masking: foreign review, wrong-review Ref, absent item, foreign and
  // missing targets are all indistinguishable from missing records.
  const foreign = await makeOwner('personal')
  const foreignCategory = await makeCategory(foreign.userId, 'Foreign')
  const liveRef = refOfDomain(review.id, await domainItemForRow(userId, review.id, rows[0].id))
  await expect(previewDisposition(foreign.userId, { ...liveRef, action: { kind: 'SET_DISPOSITION', disposition: 'OPEN' } }))
    .rejects.toThrow('Record not found.')
  const november = await makeReview(userId, [checking.id], '2026-11-01', '2026-11-30', { periodLabel: 'November 2026' })
  await expect(previewDisposition(userId, { ...liveRef, reviewId: november.id, action: { kind: 'SET_DISPOSITION', disposition: 'OPEN' } }))
    .rejects.toThrow('Record not found.')
  await expect(previewDisposition(userId, {
    reviewId: review.id, itemType: 'CATEGORY_GROUP', itemKey: 'group:nope', itemVersion: 'v-nope',
    action: { kind: 'SET_DISPOSITION', disposition: 'DEFERRED' },
  })).rejects.toThrow('Record not found.')
  const freshGroupRef = refOfDomain(regroupReview.id, await domainItemForRow(regroupOwner.userId, regroupReview.id, regroupRows[1].id))
  await expect(previewCategorize(regroupOwner.userId, { ...freshGroupRef, action: { kind: 'CATEGORIZE', targetCategoryId: foreignCategory.id } }))
    .rejects.toThrow('Record not found.')
  await expect(previewCategorize(regroupOwner.userId, { ...freshGroupRef, action: { kind: 'CATEGORIZE', targetCategoryId: randomUUID() } }))
    .rejects.toThrow('Record not found.')

  // Project masking / eligibility on a freelance fixture.
  const biz = await makeOwner('freelance')
  const bizReview = await makeReview(biz.userId, [biz.checking.id])
  const bizCategory = await makeCategory(biz.userId, 'Cleaning')
  const bizRows = await seedRows(biz.checking.id, [
    ['2026-12-02', 'Mask Merchant 10001', '-10.00'],
    ['2026-12-03', 'Mask Merchant 10002', '-20.00'],
  ])
  const goodProject = await makeProject(biz.userId, 'Good Client', 'CLIENT')
  const foreignProject = await makeProject(foreign.userId, 'Foreign Project', 'CLIENT')
  const inactiveProject = await makeProject(biz.userId, 'Gone Client', 'CLIENT', { isActive: false })
  const wrongTypeProject = await makeProject(biz.userId, 'Wrong House', 'PROPERTY')
  const legacyProject = await makeProject(biz.userId, 'Legacy Biz', 'CLIENT', { accountingRole: 'UNATTRIBUTED' })
  const bizRef = refOfDomain(bizReview.id, await domainItemForRow(biz.userId, bizReview.id, bizRows[0].id))
  const categorizeWithProject = (projectId: string) => previewCategorize(biz.userId, {
    ...bizRef, action: { kind: 'CATEGORIZE', targetCategoryId: bizCategory.id, projectId },
  })
  await expect(categorizeWithProject(foreignProject.id)).rejects.toThrow('Record not found.')
  await expect(categorizeWithProject(inactiveProject.id)).rejects.toThrow('Record not found.')
  await expect(categorizeWithProject(wrongTypeProject.id)).rejects.toThrow('Choose an active destination for this business type.')
  await expect(categorizeWithProject(legacyProject.id)).rejects.toThrow('Choose an active destination for this business type.')
  const goodPreview = await categorizeWithProject(goodProject.id)
  expect(goodPreview).toMatchObject({
    ready: true, assignment: { mode: 'set', projectId: goodProject.id, reassignCount: 0 },
  })

  // Personal + projectId is invalid before any target resolution.
  const personalProject = await makeProject(regroupOwner.userId, 'Personal Side Project', 'OTHER')
  await expect(previewCategorize(regroupOwner.userId, {
    ...freshGroupRef, action: { kind: 'CATEGORIZE', targetCategoryId: regroupCategory.id, projectId: personalProject.id },
  })).rejects.toThrow('Only property and freelance accounts can assign a project with a category.')
})

// ── Ineligible item types and the disposition path on the same items ────────
it('returns ITEM_TYPE_NOT_CATEGORIZABLE for undecided-assignment and overlap items while disposition stays previewable', async () => {
  vi.stubEnv('REVIEW_RULES_ENABLED', '1')

  // Undecided assignment group: categorized rows, no destination (freelance).
  const biz = await makeOwner('freelance')
  const bizReview = await makeReview(biz.userId, [biz.checking.id])
  const category = await makeCategory(biz.userId, 'Cleaning')
  const undecidedRows = await Promise.all([
    addRow(biz.checking.id, '2026-12-02', 'Undecided Merchant 10001', '-60.00', { categoryId: category.id, category: 'Cleaning' }),
    addRow(biz.checking.id, '2026-12-03', 'Undecided Merchant 10002', '-60.00', { categoryId: category.id, category: 'Cleaning' }),
  ])
  const undecidedRef = refOfDomain(bizReview.id, await domainItemForRow(biz.userId, bizReview.id, undecidedRows[0].id))
  expect(undecidedRef.itemType).toBe('UNDECIDED_ASSIGNMENT')
  const notCategorizable = await previewCategorize(biz.userId, {
    ...undecidedRef, action: { kind: 'CATEGORIZE', targetCategoryId: category.id },
  })
  expect(notCategorizable).toMatchObject({ ready: false, eligibleCount: 0, blockedCount: 0, ruleCheck: null })
  expect(blockerCodes(notCategorizable)).toEqual(['ITEM_TYPE_NOT_CATEGORIZABLE'])
  expect(notCategorizable.warnings).toEqual([])
  const deferUndecided = await previewDisposition(biz.userId, {
    ...undecidedRef, action: { kind: 'SET_DISPOSITION', disposition: 'DEFERRED' },
  })
  expect(deferUndecided).toMatchObject({ ready: true, after: { disposition: 'DEFERRED' } })

  // Overlap-ambiguous singleton (personal).
  const personal = await makeOwner('personal')
  const personalReview = await makeReview(personal.userId, [personal.checking.id])
  const personalCategory = await makeCategory(personal.userId, 'Groceries')
  const overlapRow = await addRow(personal.checking.id, '2026-12-07', 'Overlap Merchant', '-15.00', { importOverlap: true })
  const overlapRef = refOfDomain(personalReview.id, await domainItemForRow(personal.userId, personalReview.id, overlapRow.id))
  expect(overlapRef.itemType).toBe('OVERLAP_AMBIGUOUS')
  const overlapCategorize = await previewCategorize(personal.userId, {
    ...overlapRef, action: { kind: 'CATEGORIZE', targetCategoryId: personalCategory.id },
  })
  expect(blockerCodes(overlapCategorize)).toEqual(['ITEM_TYPE_NOT_CATEGORIZABLE'])
  expect(overlapCategorize.ruleCheck).toBeNull()
  const overlapDefer = await previewDisposition(personal.userId, {
    ...overlapRef, action: { kind: 'SET_DISPOSITION', disposition: 'DISMISSED' },
  })
  expect(overlapDefer.ready).toBe(true)
})

// ── §5 whole-item limit: 500 previews ready, 501 is structured over-limit ───
it('previews a 500-row group ready with rules on, and a 501-row group structured over-limit with a bounded RPC size and no rule check over 500 IDs', async () => {
  vi.stubEnv('REVIEW_RULES_ENABLED', '1')

  const boundary = await makeOwner('personal')
  const boundaryReview = await makeReview(boundary.userId, [boundary.checking.id])
  const boundaryCategory = await makeCategory(boundary.userId, 'Groceries')
  await bulkRows(boundary.checking.id, 500, 'Boundary Merchant', '2026-12-10', '-1.00', 71001)
  const boundaryIds = await rowIdsForAccount(boundary.checking.id)
  const boundaryItem = await domainItemForRow(boundary.userId, boundaryReview.id, boundaryIds[0])
  const boundaryParity = await expectCategorizeParity({
    userId: boundary.userId, reviewId: boundaryReview.id,
    ref: refOfDomain(boundaryReview.id, boundaryItem), ids: boundaryIds, targetCategoryId: boundaryCategory.id,
  })
  expect(boundaryParity.preview).toMatchObject({
    ready: true, entryCount: 500, eligibleCount: 500, totalAmount: '-500.00',
    ruleCheck: { status: 'checked', activeRuleCount: 0, evaluatedCount: 500, matchedCount: 0 },
  })

  const bulk = await makeOwner('personal')
  const bulkReview = await makeReview(bulk.userId, [bulk.checking.id])
  const bulkCategory = await makeCategory(bulk.userId, 'Groceries')
  await bulkRows(bulk.checking.id, 501, 'Bulk Merchant', '2026-12-10', '-1.00', 70001)
  const bulkIds = await rowIdsForAccount(bulk.checking.id)
  const bulkItem = await domainItemForRow(bulk.userId, bulkReview.id, bulkIds[0])
  // The web preview refuses a >500 selection outright; M3 must surface the
  // same limit as a structured blocker instead (and never call
  // checkReviewRules with >500 IDs, which would throw here).
  await expect(previewCategoryGroup(prisma, bulk.userId, bulkReview.id, {
    transactionIds: bulkIds, targetCategoryId: bulkCategory.id,
  })).rejects.toMatchObject({ status: 400 })

  const bulkPreview = await previewCategorize(bulk.userId, {
    ...refOfDomain(bulkReview.id, bulkItem), action: { kind: 'CATEGORIZE', targetCategoryId: bulkCategory.id },
  })
  expect(bulkPreview).toMatchObject({
    ready: false, entryCount: 501, eligibleCount: 501, blockedCount: 0,
    excludedCount: 0, totalAmount: '-501.00', eligibleTotalAmount: '-501.00', ruleCheck: null,
  })
  expect(blockerCodes(bulkPreview)).toContain('ENTRY_COUNT_OVER_LIMIT')
  expect(warningCodes(bulkPreview)).toEqual(['RULE_CHECK_SKIPPED_TOO_LARGE'])
  expect(bulkPreview.decisionCountsAfter).toEqual(bulkPreview.decisionCountsBefore)
  const bytes = rpcBytes(bulkPreview)
  console.info(JSON.stringify({ event: 'review-prepare-size', fixture: '501-row', bytes }))
  expect(bytes).toBeLessThan(8_000)
})

// ── §5 truncation: 10,001-row fixture (bulk-seeded, distinct-date layout) ───
it('previews an item inside the 10,000-row prefix as structured TRUNCATED not-ready, an item wholly beyond it as Record not found., and never claims a clean finish', async () => {
  const { userId, checking } = await makeOwner('personal')
  const review = await makeReview(userId, [checking.id])
  const category = await makeCategory(userId, 'Groceries')

  const prefixRows = await seedRows(checking.id, [
    ['2026-12-01', 'Trunc Prefix 80001', '-10.00'],
    ['2026-12-01', 'Trunc Prefix 80002', '-20.00'],
  ])
  // 9,998 filler rows fill the checked prefix (2 + 9,998 = 10,000) exactly.
  await bulkRows(checking.id, 9_998, 'Trunc Filler', '2026-12-15', '-1.00', 72001)
  const beyondRows = await seedRows(checking.id, [
    ['2026-12-31', 'Trunc Beyond 81001', '-5.00'],
    ['2026-12-31', 'Trunc Beyond 81002', '-6.00'],
  ])
  expect(await prisma.transaction.count({ where: { accountId: checking.id } })).toBe(10_002)

  const prefixRef = refOfDomain(review.id, await domainItemForRow(userId, review.id, prefixRows[0].id))
  expect(prefixRef.itemType).toBe('CATEGORY_GROUP')

  // The web preview throws the truncation warning; M3 deliberately returns
  // a structured not-ready preview instead.
  await expect(previewCategoryGroup(prisma, userId, review.id, {
    transactionIds: prefixRows.map(row => row.id), targetCategoryId: category.id,
  })).rejects.toThrow(/10,000/)

  const categorize = await previewCategorize(userId, {
    ...prefixRef, action: { kind: 'CATEGORIZE', targetCategoryId: category.id },
  })
  expect(categorize).toMatchObject({
    ready: false, truncated: true, entryCount: 2, eligibleCount: 2, blockedCount: 0,
    totalAmount: '-30.00', eligibleTotalAmount: '-30.00', ruleCheck: null, canCompleteAfter: false,
  })
  expect(categorize.warning).toMatch(/10,000/)
  expect(blockerCodes(categorize)).toContain('TRUNCATED')
  expect(categorize.warnings).toEqual([])
  expect(categorize.decisionCountsAfter).toEqual(categorize.decisionCountsBefore)
  expect(categorize.liveStatusAfter).toBe(categorize.liveStatusBefore)
  const bytes = rpcBytes(categorize)
  console.info(JSON.stringify({ event: 'review-prepare-size', fixture: 'truncated-10001', bytes }))
  expect(bytes).toBeLessThan(8_000)

  const disposition = await previewDisposition(userId, {
    ...prefixRef, action: { kind: 'SET_DISPOSITION', disposition: 'DEFERRED' },
  })
  expect(disposition.ready).toBe(false)
  expect(blockerCodes(disposition)).toContain('TRUNCATED')
  expect(disposition.after).toEqual({ disposition: 'DEFERRED' })
  expect(disposition.decisionCountsAfter).toEqual(disposition.decisionCountsBefore)
  expect(disposition.canCompleteAfter).toBe(false)

  // The beyond-prefix group never reaches a snapshot: its exact bucket key
  // (derived with the grouping helpers) is indistinguishable from missing.
  const beyondItemKey = `group:USD:${fingerprint(normalizeGroupKey({ payeeId: null, description: beyondRows[0].description }))}`
  await expect(previewCategorize(userId, {
    reviewId: review.id, itemType: 'CATEGORY_GROUP', itemKey: beyondItemKey, itemVersion: 'v-beyond',
    action: { kind: 'CATEGORIZE', targetCategoryId: category.id },
  })).rejects.toThrow('Record not found.')
  await expect(previewDisposition(userId, {
    reviewId: review.id, itemType: 'CATEGORY_GROUP', itemKey: beyondItemKey, itemVersion: 'v-beyond',
    action: { kind: 'SET_DISPOSITION', disposition: 'DEFERRED' },
  })).rejects.toThrow('Record not found.')
})

// ── §5 secret independence: no cursors, so no ENCRYPTION_SECRET needed ──────
it('previews disposition and categorize with ENCRYPTION_SECRET unset', async () => {
  const { userId, checking } = await makeOwner('freelance')
  const review = await makeReview(userId, [checking.id])
  const category = await makeCategory(userId, 'Cleaning')
  const rows = await seedRows(checking.id, [
    ['2026-12-02', 'Secret Merchant 10001', '-10.00'],
    ['2026-12-03', 'Secret Merchant 10002', '-20.00'],
  ])
  const ref = refOfDomain(review.id, await domainItemForRow(userId, review.id, rows[0].id))

  vi.stubEnv('ENCRYPTION_SECRET', '')
  delete process.env.ENCRYPTION_SECRET
  const disposition = await previewDisposition(userId, {
    ...ref, action: { kind: 'SET_DISPOSITION', disposition: 'DEFERRED' },
  })
  expect(disposition.ready).toBe(true)
  const categorize = await previewCategorize(userId, {
    ...ref, action: { kind: 'CATEGORIZE', targetCategoryId: category.id },
  })
  expect(categorize).toMatchObject({ ready: true, eligibleCount: 2, ruleCheck: null })
  expect(warningCodes(categorize)).toEqual(['RULE_CHECK_DISABLED'])
})
