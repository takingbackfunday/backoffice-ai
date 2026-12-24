import { randomUUID } from 'node:crypto'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import type { z } from 'zod/v4'
import { prisma } from '@/lib/prisma'
import { receiptNeedsCorrection } from '@/components/review/format'
import { isBusiness } from '@/lib/assignments'
import { resolveTarget } from '@/lib/domain/broad-batch'
import { commitCategoryGroup, previewCategoryGroup } from '@/lib/domain/category-batch'
import { DomainError, missing } from '@/lib/domain/errors'
import {
  simulateReviewDecision,
  type PrepareRow,
  type ReviewPrepareSnapshot,
} from '@/lib/domain/review-prepare'
import { assignmentUndecided, prepareReview } from '@/lib/domain/review-grouping'
import { reviewRulesEnabled } from '@/lib/domain/review-pilot'
import { checkReviewRules } from '@/lib/domain/review-rules'
import {
  applyReviewDecision,
  approveReviewConfirmation,
  rejectReviewConfirmation,
  requestReviewConfirmation,
  REVIEW_CONFIRMATION_TTL_MS,
  type ReviewApplyBuild,
  type ReviewApplyDecisionInput,
  type ReviewApplyOptions,
  type ReviewApplyRowFact,
} from '@/lib/domain/review-apply'
import { CategoryPreviewSchema } from '@/lib/domain/review-schemas'
import { reviewDetail, reviewReadSnapshot, setReviewItem } from '@/lib/domain/review-service'
import { version as rowVersion, type Tx } from '@/lib/domain/scope'
import { getReviewStatusTool } from './review-reads'
import {
  getReviewStatusOutputSchema, getReviewStatusSchema,
} from './review-read-schemas'
import { getReviewReceiptsSchema, getReviewReceiptsTool } from './review-tools'
import { getReviewReceiptsOutputSchema } from './output-schemas'
import { reviewHandoff } from './review-handoff'
import {
  applyReviewCategorizeOutputSchema,
  applyReviewDecisionOutputSchema,
  applyReviewDecisionSchema,
  applyReviewDispositionOutputSchema,
  requestReviewConfirmationCategorizeOutputSchema,
  requestReviewConfirmationDispositionOutputSchema,
  requestReviewConfirmationOutputSchema,
  requestReviewConfirmationSchema,
} from './review-apply-schemas'

// M4 review act (SDD: sdd-m4-review-act §5) — Postgres integration over the
// domain contract in `src/lib/domain/review-apply.ts`, with inputs/outputs
// parsed through `review-apply-schemas.ts`. The suite deliberately does not
// import the MCP handler module: it exercises request → attended approval →
// apply at the domain layer, plus the existing M2/M3 read tools and the web
// domain oracles (`setReviewItem` / `commitCategoryGroup`) as twin fixtures.
// `buildApplySnapshot` below is the enriched builder the domain contract
// consumes: it mirrors the M3 preview assembly (shared read snapshot +
// enrichment merged by row ID from `prepareReview` on the same transaction),
// except enrichment — and therefore real per-row version facts — is collected
// for SET_DISPOSITION too, exactly as the SDD bindings require.
//
// The dedicated review-apply-postgres config validates this URL before
// loading the test. Query-event logging is enabled here (and only here) so
// the refused-path tests can prove no INSERT/UPDATE/DELETE statement is
// issued; only verbs and counts are retained, never SQL text or parameters.
vi.mock('@/lib/prisma', async () => {
  const { PrismaClient } = await import('@/generated/prisma/client')
  const { PrismaPg } = await import('@prisma/adapter-pg')
  return { prisma: new PrismaClient({
    adapter: new PrismaPg({ connectionString: process.env.REVIEW_APPLY_TEST_DATABASE_URL! }),
    log: [{ emit: 'event', level: 'query' }],
  }) }
})

const CURSOR_SECRET = randomUUID()
const CLIENT_ID = 'oauth-client-alpha'
const OTHER_CLIENT_ID = 'oauth-client-beta'
const CLIENT_NAME = 'Apply Test Client'
const SEEDED_NOTE = 'Seeded drawer note'

let measuring = false
let queryCount = 0
let insertCount = 0
let updateCount = 0
let deleteCount = 0

beforeAll(() => {
  const listen = prisma as unknown as {
    $on(event: 'query', callback: (event: { query: string }) => void): void
  }
  listen.$on('query', event => {
    if (!measuring) return
    queryCount++
    const verb = event.query.trimStart().split(/\s+/)[0]?.toUpperCase()
    if (verb === 'INSERT') insertCount++
    else if (verb === 'UPDATE') updateCount++
    else if (verb === 'DELETE') deleteCount++
  })
})
beforeEach(() => {
  vi.stubEnv('ENCRYPTION_SECRET', CURSOR_SECRET)
  vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://backoffice.example.test')
  vi.stubEnv('REVIEW_PILOT_ENABLED', '1')
  vi.stubEnv('MCP_REVIEW_APPLY_ENABLED', '1')
  vi.stubEnv('REVIEW_RULES_ENABLED', '0')
  vi.stubEnv('STATEMENT_INTERVAL_COVERAGE_ENABLED', '')
})
afterEach(() => vi.unstubAllEnvs())
afterAll(() => prisma.$disconnect())

// ── Measurement: query/verb counts + latency + RPC size evidence ────────────
function rpcBytes(result: unknown): number {
  const text = JSON.stringify(result)
  return Buffer.byteLength(JSON.stringify({ content: [{ type: 'text', text }], structuredContent: result }), 'utf8')
}

function resetMeasure() {
  queryCount = 0
  insertCount = 0
  updateCount = 0
  deleteCount = 0
}

async function measured<T>(label: string, run: () => Promise<T>) {
  resetMeasure()
  measuring = true
  const started = performance.now()
  try {
    const value = await run()
    const ms = performance.now() - started
    const bytes = value !== null && typeof value === 'object' ? rpcBytes(value) : 0
    console.info(JSON.stringify({
      event: 'review-apply-cost', label, queries: queryCount,
      durationMs: Math.round(ms), bytes, inserts: insertCount, updates: updateCount, deletes: deleteCount,
    }))
    return { value, queries: queryCount, inserts: insertCount, updates: updateCount, deletes: deleteCount, ms, bytes }
  } finally {
    measuring = false
  }
}

async function measureRefusal(label: string, run: () => Promise<unknown>, matcher: string | RegExp) {
  resetMeasure()
  measuring = true
  const started = performance.now()
  try {
    await expect(run()).rejects.toThrow(matcher)
    const ms = performance.now() - started
    console.info(JSON.stringify({
      event: 'review-apply-cost', label, queries: queryCount,
      durationMs: Math.round(ms), inserts: insertCount, updates: updateCount, deletes: deleteCount,
    }))
    return { queries: queryCount, inserts: insertCount, updates: updateCount, deletes: deleteCount, ms }
  } finally {
    measuring = false
  }
}

// ── Enriched snapshot builder (the domain contract's `buildSnapshot`) ────────
async function buildApplySnapshot(
  tx: Tx, userId: string, input: ReviewApplyDecisionInput,
): Promise<ReviewApplyBuild> {
  const evaluatedAt = new Date().toISOString()
  const snapshot = await reviewReadSnapshot(tx, userId, input.reviewId, evaluatedAt)
  const snapItem = snapshot.items.find(
    candidate => candidate.itemType === input.itemType && candidate.itemKey === input.itemKey,
  )
  if (!snapItem) throw missing()
  if (snapItem.itemVersion !== input.itemVersion) {
    throw new DomainError('This decision changed. Call list_review_items again.')
  }

  // Always enrich (both branches): the binding consumes real category /
  // project / version facts for every row, disposition included.
  const prepared = await prepareReview(tx, userId, input.reviewId)
  const businessType = prepared.businessType
  const recordsById = new Map(prepared.rows.map(record => [record.id, record]))
  const domainItem = [...prepared.queue.groups, ...prepared.queue.exceptions, ...prepared.queue.undecided]
    .find(candidate => candidate.itemType === input.itemType && candidate.itemKey === input.itemKey)
  const displayById = new Map((domainItem?.rows ?? []).map(row => [row.id, row]))

  const rows: PrepareRow[] = snapItem.rows.map(row => {
    const record = recordsById.get(row.id)
    const display = displayById.get(row.id)
    return {
      id: row.id,
      date: row.date,
      amount: row.amount,
      currency: row.currency,
      categoryId: record?.categoryId ?? null,
      categoryName: record?.categoryRef?.name ?? record?.category ?? row.category,
      projectId: record?.projectId ?? null,
      projectRole: record?.project?.accountingRole ?? null,
      assignmentUndecided: record ? assignmentUndecided(record, businessType) : false,
      personalLines: display?.personalLines ?? 0,
      locked: row.locked,
      split: row.split,
      linked: row.linked,
      hasPendingSuggestion: record ? record.invoicePaymentSuggestions.length > 0 : false,
      accountId: record?.accountId ?? row.accountId,
    }
  })

  const rowFacts: ReviewApplyRowFact[] = snapItem.rows.map(row => {
    const record = recordsById.get(row.id)
    const factVersion = record ? rowVersion(record) : row.version
    return {
      id: row.id,
      updatedAt: factVersion.updatedAt,
      splitRevision: factVersion.splitRevision,
      amount: row.amount,
      currency: row.currency,
      categoryId: record?.categoryId ?? null,
      projectId: record?.projectId ?? null,
      accountId: record?.accountId ?? row.accountId,
      locked: row.locked,
      split: row.split,
      linked: row.linked,
      personalLines: displayById.get(row.id)?.personalLines ?? 0,
    }
  })

  const { action } = input
  let targets: ReviewPrepareSnapshot['targets'] = { category: null, project: null }
  let activeAllocationRowIds: string[] = []
  let closes: ReviewPrepareSnapshot['closes'] = []
  let ruleWinners: ReviewPrepareSnapshot['ruleWinners'] = null
  let activeRuleCount: number | null = null

  if (action.kind === 'CATEGORIZE') {
    const category = await tx.category.findFirst({
      where: { id: action.targetCategoryId, userId },
      select: { id: true, name: true },
    })
    if (!category) throw missing()
    let targetProject: ReviewPrepareSnapshot['targets']['project'] = null
    if (action.projectId !== undefined) {
      if (!isBusiness(businessType)) {
        throw new DomainError('Only property and freelance accounts can assign a project with a category.')
      }
      const target = await resolveTarget(tx, userId, businessType, action.projectId)
      targetProject = {
        projectId: target.projectId!,
        name: target.name,
        role: target.role as 'STANDARD' | 'PERSONAL' | 'SHARED_OVERHEAD',
      }
    }
    targets = { category: { id: category.id, name: category.name }, project: targetProject }

    const allocations = await tx.allocationSet.findMany({
      where: { userId, transactionId: { in: rows.map(row => row.id) }, isActive: true },
      select: { transactionId: true },
    })
    activeAllocationRowIds = allocations.map(allocation => allocation.transactionId)
    const allCloses = await tx.taxClose.findMany({
      where: { userId },
      select: { id: true, taxYear: true, accountIds: true, status: true },
    })
    closes = allCloses
      .filter(close => rows.some(row =>
        close.accountIds.includes(row.accountId) && close.taxYear === Number(row.date.slice(0, 4))))
      .map(close => ({
        closeId: close.id, taxYear: close.taxYear, accountIds: close.accountIds, status: close.status,
      }))

    const categorizable = input.itemType === 'CATEGORY_GROUP' || input.itemType === 'OUTLIER_TX'
    if (reviewRulesEnabled() && categorizable && !snapshot.truncated &&
        snapItem.entryCount >= 1 && snapItem.entryCount <= 500) {
      const check = await checkReviewRules(tx, userId, input.reviewId, rows.map(row => row.id))
      ruleWinners = check.winners
      activeRuleCount = check.activeRuleCount
    }
  }

  const prepareSnapshot: ReviewPrepareSnapshot = {
    reviewId: snapshot.reviewId,
    preparedVersion: snapshot.preparedVersion,
    readVersion: snapshot.readVersion,
    truncated: snapshot.truncated,
    warning: snapshot.warning,
    storedStatus: snapshot.storedStatus,
    liveStatus: snapshot.liveStatus,
    canComplete: snapshot.canComplete,
    gapCount: snapshot.gapCount,
    mismatchCount: snapshot.mismatchCount,
    decisionCounts: snapshot.decisionCounts,
    item: {
      itemType: snapItem.itemType,
      itemKey: snapItem.itemKey,
      itemVersion: snapItem.itemVersion,
      disposition: snapItem.disposition,
      entryCount: snapItem.entryCount,
      totalAmount: snapItem.totalAmount,
      currency: snapItem.currency,
      rows,
    },
    targets,
    businessType,
    activeAllocationRowIds,
    closes,
    ruleWinners,
    activeRuleCount,
  }
  const result = action.kind === 'SET_DISPOSITION'
    ? simulateReviewDecision(prepareSnapshot, action)
    : simulateReviewDecision(prepareSnapshot, action)

  return {
    view: {
      reviewId: snapshot.reviewId,
      preparedVersion: snapshot.preparedVersion,
      readVersion: snapshot.readVersion,
      evaluatedAt: snapshot.evaluatedAt,
      truncated: snapshot.truncated,
      warning: snapshot.warning,
    },
    item: {
      itemType: snapItem.itemType,
      itemKey: snapItem.itemKey,
      itemVersion: snapItem.itemVersion,
      label: snapItem.label,
      reason: snapItem.reason,
      disposition: snapItem.disposition,
      entryCount: snapItem.entryCount,
      totalAmount: snapItem.totalAmount,
      currency: snapItem.currency,
      handoff: reviewHandoff(snapshot.reviewId, snapItem.itemKey),
    },
    snapshot: prepareSnapshot,
    result,
    rowFacts,
  }
}

function optsFor(over: Partial<ReviewApplyOptions> = {}): ReviewApplyOptions {
  return {
    oauthClientId: CLIENT_ID,
    clientName: CLIENT_NAME,
    buildSnapshot: buildApplySnapshot,
    ...over,
  }
}

// ── Domain wrappers: inputs schema-parsed, outputs JSON-round-tripped ───────
type RequestInput = z.infer<typeof requestReviewConfirmationSchema>
type ApplyInput = z.infer<typeof applyReviewDecisionSchema>
type RefInput = Pick<RequestInput, 'reviewId' | 'itemType' | 'itemKey' | 'itemVersion'>
type DispositionRequest = z.infer<typeof requestReviewConfirmationDispositionOutputSchema>
type CategorizeRequest = z.infer<typeof requestReviewConfirmationCategorizeOutputSchema>
type DispositionApply = z.infer<typeof applyReviewDispositionOutputSchema>
type CategorizeApply = z.infer<typeof applyReviewCategorizeOutputSchema>

async function requestOf(userId: string, input: RequestInput, over: Partial<ReviewApplyOptions> = {}) {
  const parsed = requestReviewConfirmationSchema.parse(input)
  const built = await requestReviewConfirmation(prisma, userId, parsed, optsFor(over))
  const payload = { ...built.view, ...built.result, item: built.item, confirmation: built.confirmation }
  return requestReviewConfirmationOutputSchema.parse(JSON.parse(JSON.stringify(payload)))
}

async function requestDisposition(userId: string, input: RequestInput, over: Partial<ReviewApplyOptions> = {}): Promise<DispositionRequest> {
  const result = await requestOf(userId, input, over)
  if (result.action.kind !== 'SET_DISPOSITION') throw new Error('expected a disposition request')
  return result as DispositionRequest
}

async function requestCategorize(userId: string, input: RequestInput, over: Partial<ReviewApplyOptions> = {}): Promise<CategorizeRequest> {
  const result = await requestOf(userId, input, over)
  if (result.action.kind !== 'CATEGORIZE') throw new Error('expected a categorize request')
  return result as CategorizeRequest
}

async function applyOf(userId: string, input: ApplyInput, over: Partial<ReviewApplyOptions> = {}) {
  const parsed = applyReviewDecisionSchema.parse(input)
  const payload = await applyReviewDecision(prisma, userId, parsed, optsFor(over))
  return applyReviewDecisionOutputSchema.parse(JSON.parse(JSON.stringify(payload)))
}

async function applyDisposition(userId: string, input: ApplyInput, over: Partial<ReviewApplyOptions> = {}): Promise<DispositionApply> {
  const result = await applyOf(userId, input, over)
  if (result.action.kind !== 'SET_DISPOSITION') throw new Error('expected a disposition apply')
  return result as DispositionApply
}

async function applyCategorize(userId: string, input: ApplyInput, over: Partial<ReviewApplyOptions> = {}): Promise<CategorizeApply> {
  const result = await applyOf(userId, input, over)
  if (result.action.kind !== 'CATEGORIZE') throw new Error('expected a categorize apply')
  return result as CategorizeApply
}

const approveOf = async (userId: string, confirmationId: string, over: Partial<ReviewApplyOptions> = {}) =>
  approveReviewConfirmation(prisma, userId, confirmationId, optsFor(over))

const rejectOf = async (userId: string, confirmationId: string) =>
  rejectReviewConfirmation(prisma, userId, confirmationId)

const statusOf = async (userId: string, reviewId: string) => getReviewStatusOutputSchema.parse(
  JSON.parse(JSON.stringify(await getReviewStatusTool(userId, getReviewStatusSchema.parse({ reviewId })))))

const receiptsOf = async (userId: string, reviewId: string) => getReviewReceiptsOutputSchema.parse(
  JSON.parse(JSON.stringify(await getReviewReceiptsTool(userId, getReviewReceiptsSchema.parse({ reviewId })))))

const applyInputFor = (
  ref: RefInput, action: ApplyInput['action'], confirmationId: string,
  idempotencyKey: ApplyInput['idempotencyKey'] = randomUUID() as ApplyInput['idempotencyKey'],
): ApplyInput => ({ ...ref, action, confirmationId, idempotencyKey })

// ── DB-level state proofs ────────────────────────────────────────────────────
async function dbState(userId: string, reviewId: string, rowIds: string[]) {
  const review = await prisma.financialReview.findUniqueOrThrow({
    where: { id: reviewId }, select: { updatedAt: true, status: true },
  })
  const rows = await prisma.transaction.findMany({
    where: { id: { in: rowIds } },
    select: { id: true, updatedAt: true, splitRevision: true, categoryId: true, category: true, projectId: true },
    orderBy: { id: 'asc' },
  })
  const itemStates = await prisma.reviewItemState.findMany({
    where: { reviewId }, orderBy: { itemKey: 'asc' },
    select: { itemKey: true, itemType: true, disposition: true, note: true, factsVersion: true, updatedAt: true },
  })
  const confirmations = await prisma.reviewConfirmation.findMany({
    where: { userId }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: {
      id: true, status: true, receiptId: true, expiresAt: true, approvedAt: true, consumedAt: true,
      bindingHash: true, previewHash: true,
    },
  })
  return {
    receipts: await prisma.reviewReceipt.count({ where: { userId } }),
    savedRuleReceipts: await prisma.savedRuleChangeReceipt.count({ where: { userId } }),
    rules: await prisma.categorizationRule.count({ where: { userId } }),
    ruleSuggestions: await prisma.ruleSuggestion.count({ where: { userId } }),
    review: { updatedAt: review.updatedAt.toISOString(), status: review.status },
    rows: rows.map(row => ({
      id: row.id, updatedAt: row.updatedAt.toISOString(), splitRevision: row.splitRevision,
      categoryId: row.categoryId, category: row.category, projectId: row.projectId,
    })),
    itemStates: itemStates.map(state => ({
      itemKey: state.itemKey, itemType: state.itemType, disposition: state.disposition,
      note: state.note, factsVersion: state.factsVersion, updatedAt: state.updatedAt.toISOString(),
    })),
    confirmations: confirmations.map(row => ({
      id: row.id, status: row.status, receiptId: row.receiptId,
      expiresAt: row.expiresAt.toISOString(),
      approvedAt: row.approvedAt?.toISOString() ?? null,
      consumedAt: row.consumedAt?.toISOString() ?? null,
      bindingHash: row.bindingHash, previewHash: row.previewHash,
    })),
  }
}

async function expectRefusedZeroWrites<T>(
  userId: string, reviewId: string, rowIds: string[],
  run: () => Promise<T>, matcher: string | RegExp,
) {
  const before = await dbState(userId, reviewId, rowIds)
  await expect(run()).rejects.toThrow(matcher)
  expect(await dbState(userId, reviewId, rowIds)).toEqual(before)
}

const confirmationRow = (id: string) => prisma.reviewConfirmation.findUniqueOrThrow({ where: { id } })
const confirmationsFor = (userId: string) => prisma.reviewConfirmation.count({ where: { userId } })

interface BoundState {
  entryCount: number
  currency: string
  totalAmount: string
  countsBefore: unknown
  countsAfter: unknown
  undecidedAssignmentCount: number | null
  warnings: Array<{ code: string }>
  ruleCheck: { conflictCount: number; conflicts: Array<{ ruleId: string }> } | null
  rowFacts: Array<{ id: string }>
  beforeCategories?: unknown
  assignment?: unknown
  before?: unknown
  after?: unknown
}

const boundStateOf = (row: { boundState: unknown }): BoundState =>
  row.boundState as unknown as BoundState

interface ReceiptAfter {
  requestHash?: string
  mcpReceipt?: unknown
  disposition?: string
  factsVersion?: string | null
  targetCategoryId?: string
  targetProjectId?: string
  count?: number
  excludedCount?: number
  undecidedAssignmentCount?: number
  ruleOffer?: unknown
}

const receiptAfterOf = (receipt: { afterState: unknown }): ReceiptAfter =>
  receipt.afterState as unknown as ReceiptAfter

// ── Fixtures (modelled on review-prepare.postgres.ts) ────────────────────────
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

async function seedRows(accountId: string, specs: [string, string, string][]) {
  return Promise.all(specs.map(([date, description, amount]) => addRow(accountId, date, description, amount)))
}

async function queueItems(userId: string, reviewId: string) {
  const detail = await reviewDetail(prisma, userId, reviewId)
  return { detail, items: [...detail.queue.groups, ...detail.queue.exceptions, ...detail.queue.undecided] }
}

type DomainItem = Awaited<ReturnType<typeof queueItems>>['items'][number]

const refOfDomain = (reviewId: string, item: DomainItem): RefInput => ({
  reviewId, itemType: item.itemType as RefInput['itemType'], itemKey: item.itemKey, itemVersion: item.version,
})

async function domainItemForRow(userId: string, reviewId: string, rowId: string) {
  const { items } = await queueItems(userId, reviewId)
  const item = items.find(candidate => candidate.rows.some(row => row.id === rowId))
  if (!item) throw new Error(`no queue item contains row ${rowId}`)
  return item
}

async function refForRow(userId: string, reviewId: string, rowId: string): Promise<RefInput> {
  return refOfDomain(reviewId, await domainItemForRow(userId, reviewId, rowId))
}

/** Seed a drawer note on the item's state row, then re-read the Ref (its
 *  version binds the state row's update stamp). */
async function seedItemNote(userId: string, reviewId: string, rowId: string) {
  const seeded = await domainItemForRow(userId, reviewId, rowId)
  await prisma.reviewItemState.create({ data: {
    reviewId, itemKey: seeded.itemKey, itemType: seeded.itemType, disposition: 'OPEN', note: SEEDED_NOTE,
  } })
  return refForRow(userId, reviewId, rowId)
}

/** Personal 3-row coffee group (USD -33.00) plus a solo outlier, note seeded. */
async function seedDispositionFixture() {
  const owner = await makeOwner('personal')
  const review = await makeReview(owner.userId, [owner.checking.id])
  const rows = await seedRows(owner.checking.id, [
    ['2026-12-02', 'Coffee Shop 10001', '-10.00'],
    ['2026-12-03', 'Coffee Shop 10002', '-11.00'],
    ['2026-12-04', 'Coffee Shop 10003', '-12.00'],
  ])
  const solo = await addRow(owner.checking.id, '2026-12-05', 'Solo Purchase ZZ', '-20.00')
  const ref = await seedItemNote(owner.userId, review.id, rows[0].id)
  return { ...owner, review, rows, solo, ref }
}

/** Freelance Bright Cleaning group: alpha-assigned, legacy UNATTRIBUTED and
 *  unassigned rows, plus a solo outlier; a drawer note is seeded. */
async function seedCategorizeFixture() {
  const owner = await makeOwner('freelance')
  const review = await makeReview(owner.userId, [owner.checking.id])
  const cleaning = await makeCategory(owner.userId, 'Cleaning')
  const repairs = await makeCategory(owner.userId, 'Repairs')
  const alpha = await makeProject(owner.userId, 'Alpha Client', 'CLIENT')
  const beta = await makeProject(owner.userId, 'Beta Client', 'CLIENT')
  const legacy = await makeProject(owner.userId, 'Business', 'CLIENT', { accountingRole: 'UNATTRIBUTED' })
  const rows = await Promise.all([
    addRow(owner.checking.id, '2026-12-02', 'Bright Cleaning 20001', '-60.00', { projectId: alpha.id }),
    addRow(owner.checking.id, '2026-12-03', 'Bright Cleaning 20002', '-60.00', { projectId: legacy.id }),
    addRow(owner.checking.id, '2026-12-04', 'Bright Cleaning 20003', '-60.00'),
  ])
  const solo = await addRow(owner.checking.id, '2026-12-05', 'Solo Bright ZZ', '-5.00')
  const ref = await seedItemNote(owner.userId, review.id, rows[0].id)
  return { ...owner, review, rows, solo, ref, cleaning, repairs, alpha, beta, legacy }
}

async function addConflictingRule(fx: Awaited<ReturnType<typeof seedCategorizeFixture>>) {
  return prisma.categorizationRule.create({ data: {
    userId: fx.userId, name: 'Bright repairs', priority: 10,
    conditions: { all: [{ field: 'description', operator: 'contains', value: 'Bright Cleaning' }] },
    categoryName: 'Repairs', categoryId: fx.repairs.id,
  } })
}

async function approvedDispositionFixture() {
  const fx = await seedDispositionFixture()
  const request = await requestDisposition(fx.userId, {
    ...fx.ref, action: { kind: 'SET_DISPOSITION', disposition: 'DEFERRED' },
  })
  await approveOf(fx.userId, request.confirmation.confirmationId)
  return { ...fx, confirmationId: request.confirmation.confirmationId, request }
}

const deferInput = (
  fx: { ref: RefInput }, confirmationId: string,
  idempotencyKey: ApplyInput['idempotencyKey'] = randomUUID() as ApplyInput['idempotencyKey'],
): ApplyInput =>
  applyInputFor(fx.ref, { kind: 'SET_DISPOSITION', disposition: 'DEFERRED' }, confirmationId, idempotencyKey)

// ── §5 happy disposition: PENDING → APPROVED → CONSUMED, note preserved ─────
it('runs the disposition lifecycle atomically: one PENDING insert, attended approval, CONSUMED with a DISPOSITION_SET receipt and the seeded note preserved', async () => {
  const fx = await seedDispositionFixture()
  const { userId, review, rows, ref } = fx
  const rowIds = [...rows.map(row => row.id), fx.solo.id]
  const action = { kind: 'SET_DISPOSITION', disposition: 'DEFERRED' } as const

  const statusBefore = await statusOf(userId, review.id)
  const countsAfter = {
    open: statusBefore.decisionCounts.open - 1,
    deferred: statusBefore.decisionCounts.deferred + 1,
    dismissed: statusBefore.decisionCounts.dismissed,
    unresolved: statusBefore.decisionCounts.unresolved,
  }
  const beforeRequest = await dbState(userId, review.id, rowIds)

  // Request: exactly one confirmation INSERT and nothing else; the payload
  // is the M3 disposition preview plus the literal-PENDING block.
  const requested = await measured('request:disposition', () =>
    requestDisposition(userId, { ...ref, action }))
  expect(requested.inserts).toBe(1)
  expect(requested.updates).toBe(0)
  expect(requested.deletes).toBe(0)
  expect(requested.ms).toBeLessThan(30_000)
  expect(requested.bytes).toBeLessThan(8_000)
  const request = requested.value
  expect(request).toMatchObject({
    ready: true, truncated: false,
    before: { disposition: 'OPEN' }, after: { disposition: 'DEFERRED' },
    item: { entryCount: 3, totalAmount: '-33.00', currency: 'USD', disposition: 'OPEN' },
    liveStatusBefore: 'IN_PROGRESS', liveStatusAfter: 'IN_PROGRESS',
  })
  expect(request.decisionCountsBefore).toEqual(statusBefore.decisionCounts)
  expect(request.decisionCountsAfter).toEqual(countsAfter)
  expect(request.previewHash).toMatch(/^[0-9a-f]{64}$/)
  expect(request.confirmation.status).toBe('PENDING')
  expect(request.confirmation.expiresAt).toMatch(/^\d{4}-\d{2}-\d{2}T/)

  const afterRequest = await dbState(userId, review.id, rowIds)
  expect(afterRequest.rows).toEqual(beforeRequest.rows)
  expect(afterRequest.itemStates).toEqual(beforeRequest.itemStates)
  expect(afterRequest.review).toEqual(beforeRequest.review)
  expect(afterRequest.receipts).toBe(0)
  expect(afterRequest.confirmations.map(row => row.id)).toEqual([request.confirmation.confirmationId])

  const pending = await confirmationRow(request.confirmation.confirmationId)
  expect(pending).toMatchObject({
    userId, reviewId: review.id, clientId: CLIENT_ID, clientName: CLIENT_NAME, status: 'PENDING',
    itemType: ref.itemType, itemKey: ref.itemKey, itemVersion: ref.itemVersion,
    actionKind: 'SET_DISPOSITION', disposition: 'DEFERRED',
    targetCategoryId: null, projectId: null, receiptId: null, approvedAt: null, consumedAt: null,
    previewHash: request.previewHash,
    expiresAt: new Date(request.confirmation.expiresAt),
  })
  expect(pending.bindingHash).toMatch(/^[0-9a-f]{64}$/)
  const ttlMs = pending.expiresAt.getTime() - pending.createdAt.getTime()
  expect(ttlMs).toBeGreaterThan(REVIEW_CONFIRMATION_TTL_MS - 60_000)
  expect(ttlMs).toBeLessThan(REVIEW_CONFIRMATION_TTL_MS + 60_000)
  const bound = boundStateOf(pending)
  expect(bound).toMatchObject({
    entryCount: 3, currency: 'USD', totalAmount: '-33.00',
    countsBefore: request.decisionCountsBefore, countsAfter: request.decisionCountsAfter,
    before: { disposition: 'OPEN' }, after: { disposition: 'DEFERRED' },
  })
  expect(bound.rowFacts.map(row => row.id)).toEqual(rows.map(row => row.id))

  // Apply while PENDING refuses with zero write statements and no mutation.
  const pendingInput = deferInput(fx, request.confirmation.confirmationId)
  const refused = await measureRefusal('apply:pending', () =>
    applyDisposition(userId, pendingInput), 'This confirmation has not been approved in Backoffice.')
  expect([refused.inserts, refused.updates, refused.deletes]).toEqual([0, 0, 0])
  expect(await dbState(userId, review.id, rowIds)).toEqual(afterRequest)

  // Attended approval (the app-owner step): only the confirmation row moves.
  const approved = await approveOf(userId, request.confirmation.confirmationId)
  expect(approved.status).toBe('APPROVED')
  expect(approved.approvedAt).not.toBeNull()
  const afterApprove = await dbState(userId, review.id, rowIds)
  expect(afterApprove.rows).toEqual(afterRequest.rows)
  expect(afterApprove.itemStates).toEqual(afterRequest.itemStates)
  expect(afterApprove.receipts).toBe(0)
  expect(afterApprove.confirmations[0]).toMatchObject({ status: 'APPROVED', receiptId: null })

  // Apply: disposition + note, receipt, and consumption land together.
  const applied = await measured('apply:disposition', () =>
    applyDisposition(userId, deferInput(fx, request.confirmation.confirmationId, pendingInput.idempotencyKey)))
  expect(applied.bytes).toBeLessThan(8_000)
  expect(applied.ms).toBeLessThan(30_000)
  const payload = applied.value
  expect(payload).toMatchObject({
    action: { kind: 'SET_DISPOSITION', disposition: 'DEFERRED' },
    before: { disposition: 'OPEN' }, after: { disposition: 'DEFERRED' },
    affectedEntryCount: 3, currency: 'USD', totalAmount: '-33.00',
    liveStatusBefore: 'IN_PROGRESS', liveStatusAfter: 'IN_PROGRESS',
  })
  expect(payload.decisionCountsAfter).toEqual(countsAfter)
  expect(payload.receipt).toMatchObject({
    confirmationId: request.confirmation.confirmationId,
    idempotencyKey: pendingInput.idempotencyKey,
    actionType: 'DISPOSITION_SET', replayed: false,
    summary: 'Disposition set to DEFERRED for 3 entries.',
  })

  const consumed = await confirmationRow(request.confirmation.confirmationId)
  expect(consumed.status).toBe('CONSUMED')
  expect(consumed.consumedAt).not.toBeNull()
  expect(consumed.receiptId).toBe(payload.receipt.receiptId)

  const state = await prisma.reviewItemState.findUniqueOrThrow({
    where: { reviewId_itemKey: { reviewId: review.id, itemKey: ref.itemKey } },
  })
  expect(state).toMatchObject({ disposition: 'DEFERRED', note: SEEDED_NOTE })

  const receipt = await prisma.reviewReceipt.findUniqueOrThrow({ where: { id: payload.receipt.receiptId } })
  expect(receipt).toMatchObject({
    userId, reviewId: review.id, actionType: 'DISPOSITION_SET', summary: payload.receipt.summary,
    idempotencyKey: pendingInput.idempotencyKey,
  })
  expect([...receipt.targetIds].sort()).toEqual(rows.map(row => row.id).sort())
  expect(receipt.beforeState).toEqual({ disposition: 'OPEN', note: SEEDED_NOTE })
  const after = receiptAfterOf(receipt)
  expect(after.disposition).toBe('DEFERRED')
  expect(after.requestHash).toMatch(/^[0-9a-f]{64}$/)
  expect(after.mcpReceipt).toEqual(JSON.parse(JSON.stringify(payload)))
  expect('ruleOffer' in after).toBe(false)

  // No rule surface was touched: no rule, offer receipt or suggestion.
  const final = await dbState(userId, review.id, rowIds)
  expect([final.rules, final.savedRuleReceipts, final.ruleSuggestions]).toEqual([0, 0, 0])
  expect(final.review.status).toBe('IN_PROGRESS')
  expect((await statusOf(userId, review.id)).decisionCounts).toEqual(payload.decisionCountsAfter)

  // The receipt surfaces through the existing receipts read, mcpReceipt
  // intact, and never offers a correction action.
  const surface = await receiptsOf(userId, review.id)
  const surfaced = surface.items.find(item => item.id === receipt.id)
  if (!surfaced) throw new Error('DISPOSITION_SET receipt missing from get_review_receipts')
  expect(receiptAfterOf(surfaced).mcpReceipt).toEqual(JSON.parse(JSON.stringify(payload)))
  expect(receiptNeedsCorrection(surfaced)).toBe(false)
})

// ── §5 twin oracle: MCP disposition vs web setReviewItem ─────────────────────
it('matches the web setReviewItem twin fixture for disposition, note, counts and the reopened review', async () => {
  const mcpFx = await seedDispositionFixture()
  const webFx = await seedDispositionFixture()
  for (const fx of [mcpFx, webFx]) {
    await prisma.financialReview.update({
      where: { id: fx.review.id }, data: { status: 'COMPLETED_WITH_OPEN_ITEMS' },
    })
  }

  const request = await requestDisposition(mcpFx.userId, {
    ...mcpFx.ref, action: { kind: 'SET_DISPOSITION', disposition: 'DEFERRED' },
  })
  await approveOf(mcpFx.userId, request.confirmation.confirmationId)
  const payload = await applyDisposition(mcpFx.userId,
    deferInput(mcpFx, request.confirmation.confirmationId))
  expect(payload.liveStatusBefore).toBe('IN_PROGRESS')
  expect(payload.liveStatusAfter).toBe('IN_PROGRESS')

  await setReviewItem(prisma, webFx.userId, webFx.review.id, {
    itemKey: webFx.ref.itemKey, itemType: webFx.ref.itemType, version: webFx.ref.itemVersion,
    disposition: 'DEFERRED', note: SEEDED_NOTE,
  })

  const loadState = async (fx: typeof mcpFx) => prisma.reviewItemState.findUniqueOrThrow({
    where: { reviewId_itemKey: { reviewId: fx.review.id, itemKey: fx.ref.itemKey } },
  })
  const [mcpState, webState] = await Promise.all([loadState(mcpFx), loadState(webFx)])
  expect(mcpState.disposition).toBe(webState.disposition)
  expect(mcpState.note).toBe(webState.note)
  expect(mcpState).toMatchObject({ disposition: 'DEFERRED', note: SEEDED_NOTE })

  const [mcpStatus, webStatus] = await Promise.all([
    statusOf(mcpFx.userId, mcpFx.review.id), statusOf(webFx.userId, webFx.review.id),
  ])
  expect(mcpStatus.decisionCounts).toEqual(webStatus.decisionCounts)
  expect(payload.decisionCountsAfter).toEqual(webStatus.decisionCounts)
  expect(webStatus.liveStatus).toBe('IN_PROGRESS')

  const [mcpReview, webReview] = await Promise.all([
    prisma.financialReview.findUniqueOrThrow({ where: { id: mcpFx.review.id }, select: { status: true } }),
    prisma.financialReview.findUniqueOrThrow({ where: { id: webFx.review.id }, select: { status: true } }),
  ])
  expect(mcpReview.status).toBe(webReview.status)
  expect(mcpReview.status).toBe('IN_PROGRESS')

  // The one deliberate divergence: M4 stores a receipt; the web core does not.
  expect(await prisma.reviewReceipt.count({ where: { userId: mcpFx.userId } })).toBe(1)
  expect(await prisma.reviewReceipt.count({ where: { userId: webFx.userId } })).toBe(0)
})

// ── §5 twin oracle: MCP categorize+project vs web commitCategoryGroup ────────
it('matches the web commitCategoryGroup twin for categorize+project, binds the rule conflict at request, and stores no rule offer', async () => {
  vi.stubEnv('REVIEW_RULES_ENABLED', '1')

  const fx = await seedCategorizeFixture()
  const rule = await addConflictingRule(fx)
  const ids = fx.rows.map(row => row.id)
  const oracle = CategoryPreviewSchema.parse(await previewCategoryGroup(prisma, fx.userId, fx.review.id, {
    transactionIds: ids, targetCategoryId: fx.cleaning.id, projectId: fx.beta.id,
  }))
  expect(oracle).toMatchObject({
    eligibleCount: 3, excludedCount: 0, totalAmount: '-180.00', currency: 'USD',
    undecidedAssignmentCount: 0, reassignCount: 1, pendingSuggestionCount: 0,
  })

  const request = await requestCategorize(fx.userId, {
    ...fx.ref,
    action: { kind: 'CATEGORIZE', targetCategoryId: fx.cleaning.id, projectId: fx.beta.id },
  })
  expect(request).toMatchObject({
    ready: true, entryCount: 3, eligibleCount: 3, blockedCount: 0, totalAmount: '-180.00',
    assignment: { mode: 'set', projectId: fx.beta.id, reassignCount: 1, pendingSuggestionCount: 0 },
    undecidedAssignmentCount: 0,
  })
  expect(request.ruleCheck).toMatchObject({ status: 'checked', matchedCount: 3, conflictCount: 3 })
  expect(request.warnings.map(warning => warning.code)).toContain('RULE_CONFLICTS_PRESENT')

  const pendingRow = await confirmationRow(request.confirmation.confirmationId)
  expect(pendingRow).toMatchObject({
    status: 'PENDING', actionKind: 'CATEGORIZE',
    targetCategoryId: fx.cleaning.id, projectId: fx.beta.id, disposition: null,
  })
  const bound = boundStateOf(pendingRow)
  expect(bound.ruleCheck?.conflictCount).toBe(3)
  expect(bound.ruleCheck?.conflicts).toEqual([expect.objectContaining({ ruleId: rule.id })])
  expect(bound.warnings.map(warning => warning.code)).toContain('RULE_CONFLICTS_PRESENT')
  expect(bound.undecidedAssignmentCount).toBe(0)

  await approveOf(fx.userId, request.confirmation.confirmationId)
  const payload = await applyCategorize(fx.userId, applyInputFor(fx.ref,
    { kind: 'CATEGORIZE', targetCategoryId: fx.cleaning.id, projectId: fx.beta.id },
    request.confirmation.confirmationId))
  expect(payload).toMatchObject({
    affectedEntryCount: 3, entryCount: 3, currency: 'USD', totalAmount: '-180.00',
    undecidedAssignmentCount: 0,
  })
  if (payload.assignment.mode !== 'set') throw new Error('expected a set assignment')
  expect(payload.assignment).toMatchObject({
    projectId: fx.beta.id, reassignCount: oracle.reassignCount,
    pendingSuggestionCount: oracle.pendingSuggestionCount ?? 0,
  })
  expect(payload.assignment.closeImpact).toEqual(oracle.impact ?? [])
  expect(payload.warnings.map(warning => warning.code)).toContain('RULE_CONFLICTS_PRESENT')
  expect(payload.receipt).toMatchObject({ actionType: 'CATEGORY_BATCH_APPLY', replayed: false })

  // Category and project land atomically; the seeded drawer state resolves
  // with its note cleared exactly as the web commit does.
  for (const row of fx.rows) {
    const saved = await prisma.transaction.findUniqueOrThrow({
      where: { id: row.id }, select: { categoryId: true, category: true, projectId: true },
    })
    expect(saved).toEqual({ categoryId: fx.cleaning.id, category: 'Cleaning', projectId: fx.beta.id })
  }
  const state = await prisma.reviewItemState.findUniqueOrThrow({
    where: { reviewId_itemKey: { reviewId: fx.review.id, itemKey: fx.ref.itemKey } },
  })
  expect(state).toMatchObject({ disposition: 'RESOLVED', note: null })

  const receipt = await prisma.reviewReceipt.findUniqueOrThrow({ where: { id: payload.receipt.receiptId } })
  expect([...receipt.targetIds].sort()).toEqual([...ids].sort())
  const after = receiptAfterOf(receipt)
  expect(after).toMatchObject({
    targetCategoryId: fx.cleaning.id, targetProjectId: fx.beta.id,
    count: 3, excludedCount: 0, undecidedAssignmentCount: 0,
  })
  expect(after.mcpReceipt).toEqual(JSON.parse(JSON.stringify(payload)))
  expect('ruleOffer' in after).toBe(false)
  const consumed = await confirmationRow(request.confirmation.confirmationId)
  expect(consumed).toMatchObject({ status: 'CONSUMED', receiptId: payload.receipt.receiptId })

  // No rule saving of any kind: the seeded rule is the only rule, and no
  // pending-offer receipt or suggestion was created by request or apply.
  expect(await prisma.categorizationRule.count({ where: { userId: fx.userId } })).toBe(1)
  expect(await prisma.savedRuleChangeReceipt.count({ where: { userId: fx.userId } })).toBe(0)
  expect(await prisma.ruleSuggestion.count({ where: { userId: fx.userId } })).toBe(0)

  // Twin: identical fixture committed through the web path, no offerRule.
  const webFx = await seedCategorizeFixture()
  await addConflictingRule(webFx)
  const webOracle = CategoryPreviewSchema.parse(await previewCategoryGroup(prisma, webFx.userId, webFx.review.id, {
    transactionIds: webFx.rows.map(row => row.id), targetCategoryId: webFx.cleaning.id, projectId: webFx.beta.id,
  }))
  expect(webOracle).toMatchObject({
    eligibleCount: oracle.eligibleCount, excludedCount: 0, totalAmount: oracle.totalAmount,
    reassignCount: oracle.reassignCount, pendingSuggestionCount: oracle.pendingSuggestionCount ?? 0,
    undecidedAssignmentCount: oracle.undecidedAssignmentCount,
  })
  expect(webOracle.impact ?? []).toEqual(oracle.impact ?? [])
  const webReceipt = await commitCategoryGroup(prisma, webFx.userId, webFx.review.id, {
    transactionIds: webFx.rows.map(row => row.id), targetCategoryId: webFx.cleaning.id, projectId: webFx.beta.id,
    previewVersion: webOracle.previewVersion, expectedVersions: webOracle.expectedVersions,
    idempotencyKey: randomUUID(),
  })
  expect(webReceipt.summary).toBe(payload.receipt.summary)
  expect([...webReceipt.targetIds].sort()).toEqual(webFx.rows.map(row => row.id).sort())
  const webAfter = receiptAfterOf(webReceipt)
  expect(webAfter).toMatchObject({ targetCategoryId: webFx.cleaning.id, excludedCount: 0 })
  expect('ruleOffer' in webAfter).toBe(false)
  for (const row of webFx.rows) {
    const saved = await prisma.transaction.findUniqueOrThrow({
      where: { id: row.id }, select: { categoryId: true, category: true, projectId: true },
    })
    expect(saved).toEqual({ categoryId: webFx.cleaning.id, category: 'Cleaning', projectId: webFx.beta.id })
  }
  const webState = await prisma.reviewItemState.findUniqueOrThrow({
    where: { reviewId_itemKey: { reviewId: webFx.review.id, itemKey: webFx.ref.itemKey } },
  })
  expect(webState).toMatchObject({ disposition: state.disposition, note: state.note })
  expect([...webReceipt.targetIds].sort()).toHaveLength([...receipt.targetIds].sort().length)
  expect((await statusOf(fx.userId, fx.review.id)).decisionCounts)
    .toEqual((await statusOf(webFx.userId, webFx.review.id)).decisionCounts)
})

// ── §5 happy categorize: personal, category-only (assignment unchanged) ──────
it('applies a personal category-only categorize with assignments unchanged and no rule offer', async () => {
  const { userId, checking } = await makeOwner('personal')
  const review = await makeReview(userId, [checking.id])
  const category = await makeCategory(userId, 'Groceries')
  const rows = await seedRows(checking.id, [
    ['2026-12-02', 'Coffee Shop 10001', '-10.00'],
    ['2026-12-03', 'Coffee Shop 10002', '-11.50'],
  ])
  const ref = await seedItemNote(userId, review.id, rows[0].id)

  const request = await requestCategorize(userId, {
    ...ref, action: { kind: 'CATEGORIZE', targetCategoryId: category.id },
  })
  expect(request).toMatchObject({
    ready: true, entryCount: 2, eligibleCount: 2, totalAmount: '-21.50',
    assignment: { mode: 'unchanged' }, undecidedAssignmentCount: 0, ruleCheck: null,
  })
  expect(request.warnings.map(warning => warning.code)).toEqual(['RULE_CHECK_DISABLED'])

  await approveOf(userId, request.confirmation.confirmationId)
  const payload = await applyCategorize(userId, applyInputFor(ref,
    { kind: 'CATEGORIZE', targetCategoryId: category.id }, request.confirmation.confirmationId))
  expect(payload).toMatchObject({
    affectedEntryCount: 2, entryCount: 2, totalAmount: '-21.50',
    assignment: { mode: 'unchanged' }, undecidedAssignmentCount: 0,
  })
  expect(payload.receipt).toMatchObject({ actionType: 'CATEGORY_BATCH_APPLY', replayed: false })

  for (const row of rows) {
    const saved = await prisma.transaction.findUniqueOrThrow({
      where: { id: row.id }, select: { categoryId: true, category: true, projectId: true },
    })
    expect(saved).toEqual({ categoryId: category.id, category: 'Groceries', projectId: null })
  }
  const state = await prisma.reviewItemState.findUniqueOrThrow({
    where: { reviewId_itemKey: { reviewId: review.id, itemKey: ref.itemKey } },
  })
  expect(state).toMatchObject({ disposition: 'RESOLVED', note: null })
  const receipt = await prisma.reviewReceipt.findUniqueOrThrow({ where: { id: payload.receipt.receiptId } })
  const after = receiptAfterOf(receipt)
  expect(after).toMatchObject({ targetCategoryId: category.id, count: 2, excludedCount: 0 })
  expect(after.targetProjectId).toBeUndefined()
  expect('ruleOffer' in after).toBe(false)
  expect(await prisma.savedRuleChangeReceipt.count({ where: { userId } })).toBe(0)
  expect(await prisma.ruleSuggestion.count({ where: { userId } })).toBe(0)
  expect(await confirmationRow(request.confirmation.confirmationId))
    .toMatchObject({ status: 'CONSUMED', receiptId: payload.receipt.receiptId })
})

// ── §5 approval gate: every refusal writes nothing ───────────────────────────
it('refuses PENDING, REJECTED, expired, cross-client, foreign, consumed and tampered applies with zero writes', async () => {
  // PENDING → REJECTED (idempotent reject), each apply refused verbatim.
  const fx = await seedDispositionFixture()
  const declineRequest = await requestDisposition(fx.userId, {
    ...fx.ref, action: { kind: 'SET_DISPOSITION', disposition: 'DEFERRED' },
  })
  const rowIds = [...fx.rows.map(row => row.id), fx.solo.id]
  await expectRefusedZeroWrites(fx.userId, fx.review.id, rowIds, () =>
    applyDisposition(fx.userId, deferInput(fx, declineRequest.confirmation.confirmationId)),
    'This confirmation has not been approved in Backoffice.')

  const rejected = await rejectOf(fx.userId, declineRequest.confirmation.confirmationId)
  expect(rejected.status).toBe('REJECTED')
  expect((await rejectOf(fx.userId, declineRequest.confirmation.confirmationId)).status).toBe('REJECTED')
  await expectRefusedZeroWrites(fx.userId, fx.review.id, rowIds, () =>
    applyDisposition(fx.userId, deferInput(fx, declineRequest.confirmation.confirmationId)),
    'This confirmation was declined in Backoffice.')
  expect((await confirmationRow(declineRequest.confirmation.confirmationId)).status).toBe('REJECTED')

  // Expiry by backdated expiresAt: approval refused while PENDING, then the
  // EXPIRED enum status refuses apply the same way.
  const expFx = await seedDispositionFixture()
  const expRequest = await requestDisposition(expFx.userId, {
    ...expFx.ref, action: { kind: 'SET_DISPOSITION', disposition: 'DEFERRED' },
  })
  await prisma.reviewConfirmation.update({
    where: { id: expRequest.confirmation.confirmationId },
    data: { expiresAt: new Date(Date.now() - 60_000) },
  })
  const expRowIds = [...expFx.rows.map(row => row.id), expFx.solo.id]
  await expectRefusedZeroWrites(expFx.userId, expFx.review.id, expRowIds, () =>
    approveOf(expFx.userId, expRequest.confirmation.confirmationId),
    'This confirmation expired. Preview and request it again.')
  expect((await confirmationRow(expRequest.confirmation.confirmationId)).status).toBe('PENDING')
  await prisma.reviewConfirmation.update({
    where: { id: expRequest.confirmation.confirmationId }, data: { status: 'EXPIRED' },
  })
  await expectRefusedZeroWrites(expFx.userId, expFx.review.id, expRowIds, () =>
    applyDisposition(expFx.userId, deferInput(expFx, expRequest.confirmation.confirmationId)),
    'This confirmation expired. Preview and request it again.')
  expect((await confirmationRow(expRequest.confirmation.confirmationId)).status).toBe('EXPIRED')

  // Approved fixture: cross-client, foreign confirmation id, foreign owner,
  // and unverifiable client all refuse before any write.
  const approvedFx = await approvedDispositionFixture()
  const approvedRowIds = [...approvedFx.rows.map(row => row.id), approvedFx.solo.id]
  const approvedInput = deferInput(approvedFx, approvedFx.confirmationId)
  await expectRefusedZeroWrites(approvedFx.userId, approvedFx.review.id, approvedRowIds, () =>
    applyDisposition(approvedFx.userId, approvedInput, { oauthClientId: OTHER_CLIENT_ID }),
    'This confirmation was issued to a different client. Request it again from this client.')
  await expectRefusedZeroWrites(approvedFx.userId, approvedFx.review.id, approvedRowIds, () =>
    applyDisposition(approvedFx.userId, deferInput(approvedFx, randomUUID())),
    'Record not found.')
  const foreignOwner = await makeOwner('personal')
  await expectRefusedZeroWrites(approvedFx.userId, approvedFx.review.id, approvedRowIds, () =>
    applyDisposition(foreignOwner.userId, approvedInput),
    'Record not found.')
  await expectRefusedZeroWrites(approvedFx.userId, approvedFx.review.id, approvedRowIds, () =>
    applyDisposition(approvedFx.userId, approvedInput, { oauthClientId: '  ' }),
    'Could not verify the connecting client. Reconnect and try again.')
  await expectRefusedZeroWrites(approvedFx.userId, approvedFx.review.id, approvedRowIds, () =>
    approveOf(foreignOwner.userId, approvedFx.confirmationId),
    'Record not found.')
  expect((await confirmationRow(approvedFx.confirmationId)).status).toBe('APPROVED')

  // CONSUMED under a different key (and reject-after-consume) refuse.
  const applied = await applyDisposition(approvedFx.userId, { ...approvedInput, idempotencyKey: randomUUID() })
  expect(applied.receipt.replayed).toBe(false)
  await expectRefusedZeroWrites(approvedFx.userId, approvedFx.review.id, approvedRowIds, () =>
    applyDisposition(approvedFx.userId, deferInput(approvedFx, approvedFx.confirmationId)),
    'This confirmation has already been used.')
  await expectRefusedZeroWrites(approvedFx.userId, approvedFx.review.id, approvedRowIds, () =>
    rejectOf(approvedFx.userId, approvedFx.confirmationId),
    'This confirmation has already been used.')
  expect(await prisma.reviewReceipt.count({ where: { userId: approvedFx.userId } })).toBe(1)

  // Tampered inputs against an APPROVED categorize confirmation.
  const catFx = await seedCategorizeFixture()
  const catRequest = await requestCategorize(catFx.userId, {
    ...catFx.ref, action: { kind: 'CATEGORIZE', targetCategoryId: catFx.cleaning.id },
  })
  await approveOf(catFx.userId, catRequest.confirmation.confirmationId)
  const catRowIds = [...catFx.rows.map(row => row.id), catFx.solo.id]
  const soloRef = await refForRow(catFx.userId, catFx.review.id, catFx.solo.id)
  const secondReview = await makeReview(catFx.userId, [catFx.checking.id])
  const mismatch = 'This confirmation does not match the requested change. Preview and request it again.'
  const tampers: ApplyInput[] = [
    // Different target category.
    applyInputFor(catFx.ref, { kind: 'CATEGORIZE', targetCategoryId: catFx.repairs.id }, catRequest.confirmation.confirmationId),
    // Added project the approved preview did not have.
    applyInputFor(catFx.ref,
      { kind: 'CATEGORIZE', targetCategoryId: catFx.cleaning.id, projectId: catFx.beta.id },
      catRequest.confirmation.confirmationId),
    // Different action kind entirely.
    applyInputFor(catFx.ref, { kind: 'SET_DISPOSITION', disposition: 'DEFERRED' }, catRequest.confirmation.confirmationId),
    // Different item (the solo outlier) in the same review.
    applyInputFor(soloRef, { kind: 'CATEGORIZE', targetCategoryId: catFx.cleaning.id }, catRequest.confirmation.confirmationId),
    // Different review with the same Ref fields.
    applyInputFor({ ...catFx.ref, reviewId: secondReview.id },
      { kind: 'CATEGORIZE', targetCategoryId: catFx.cleaning.id }, catRequest.confirmation.confirmationId),
  ]
  for (const tampered of tampers) {
    await expectRefusedZeroWrites(catFx.userId, catFx.review.id, catRowIds, () =>
      applyDisposition(catFx.userId, tampered), mismatch)
  }
  expect((await confirmationRow(catRequest.confirmation.confirmationId)).status).toBe('APPROVED')
  expect(await prisma.reviewReceipt.count({ where: { userId: catFx.userId } })).toBe(0)
})

// ── §5 request refusals write no confirmation ────────────────────────────────
it('writes no confirmation for blocked, no-change, stale, foreign, pilot-off, disabled or unverified-client requests', async () => {
  // Locked-period categorize is blocked at request (zero INSERT statements).
  const locked = await makeOwner('personal')
  const lockedReview = await makeReview(locked.userId, [locked.checking.id])
  const lockedCategory = await makeCategory(locked.userId, 'Groceries')
  const lockedRows = await seedRows(locked.checking.id, [
    ['2026-12-02', 'Locked Merchant 10001', '-10.00'],
    ['2026-12-03', 'Locked Merchant 10002', '-20.00'],
  ])
  await prisma.periodLock.create({ data: {
    userId: locked.userId, lockedThroughDate: new Date('2026-12-31'), reason: 'Fixture lock', source: 'SETTINGS',
  } })
  const lockedRef = await refForRow(locked.userId, lockedReview.id, lockedRows[0].id)
  const lockedMeasured = await measureRefusal('request:locked', () =>
    requestCategorize(locked.userId, { ...lockedRef, action: { kind: 'CATEGORIZE', targetCategoryId: lockedCategory.id } }),
    /2 of 2 entries cannot be categorized: Locked period\./)
  expect([lockedMeasured.inserts, lockedMeasured.updates, lockedMeasured.deletes]).toEqual([0, 0, 0])
  expect(await confirmationsFor(locked.userId)).toBe(0)

  // No-change disposition (already deferred by the web core).
  const deferredFx = await seedDispositionFixture()
  await setReviewItem(prisma, deferredFx.userId, deferredFx.review.id, {
    itemKey: deferredFx.ref.itemKey, itemType: deferredFx.ref.itemType, version: deferredFx.ref.itemVersion,
    disposition: 'DEFERRED', note: SEEDED_NOTE,
  })
  const deferredRef = await refForRow(deferredFx.userId, deferredFx.review.id, deferredFx.rows[0].id)
  await expect(requestDisposition(deferredFx.userId, {
    ...deferredRef, action: { kind: 'SET_DISPOSITION', disposition: 'DEFERRED' },
  })).rejects.toThrow('This decision is already DEFERRED.')
  expect(await confirmationsFor(deferredFx.userId)).toBe(0)

  // Stale version, foreign and missing targets, foreign review.
  const fx = await seedCategorizeFixture()
  const foreign = await makeOwner('freelance')
  const foreignCategory = await makeCategory(foreign.userId, 'Foreign')
  await expect(requestDisposition(fx.userId, {
    ...fx.ref, itemVersion: 'v-stale', action: { kind: 'SET_DISPOSITION', disposition: 'DEFERRED' },
  })).rejects.toThrow('This decision changed. Call list_review_items again.')
  await expect(requestCategorize(fx.userId, {
    ...fx.ref, action: { kind: 'CATEGORIZE', targetCategoryId: foreignCategory.id },
  })).rejects.toThrow('Record not found.')
  await expect(requestCategorize(foreign.userId, {
    ...fx.ref, action: { kind: 'CATEGORIZE', targetCategoryId: fx.cleaning.id },
  })).rejects.toThrow('Record not found.')
  expect(await confirmationsFor(fx.userId)).toBe(0)
  expect(await confirmationsFor(foreign.userId)).toBe(0)

  // Personal + projectId.
  const personal = await makeOwner('personal')
  const personalReview = await makeReview(personal.userId, [personal.checking.id])
  const personalCategory = await makeCategory(personal.userId, 'Groceries')
  const personalProject = await makeProject(personal.userId, 'Side Project', 'OTHER')
  const personalRows = await seedRows(personal.checking.id, [
    ['2026-12-02', 'Mask Merchant 10001', '-10.00'],
    ['2026-12-03', 'Mask Merchant 10002', '-20.00'],
  ])
  const personalRef = await refForRow(personal.userId, personalReview.id, personalRows[0].id)
  await expect(requestCategorize(personal.userId, {
    ...personalRef, action: { kind: 'CATEGORIZE', targetCategoryId: personalCategory.id, projectId: personalProject.id },
  })).rejects.toThrow('Only property and freelance accounts can assign a project with a category.')
  expect(await confirmationsFor(personal.userId)).toBe(0)

  // Pilot off, apply switch off, unverifiable client — all before any insert.
  const gateFx = await seedDispositionFixture()
  const gateInput: RequestInput = {
    ...gateFx.ref, action: { kind: 'SET_DISPOSITION', disposition: 'DEFERRED' },
  }
  vi.stubEnv('REVIEW_PILOT_ENABLED', '0')
  await expect(requestDisposition(gateFx.userId, gateInput))
    .rejects.toThrow('Backoffice Monthly Review approval is unavailable.')
  vi.stubEnv('REVIEW_PILOT_ENABLED', '1')
  vi.stubEnv('MCP_REVIEW_APPLY_ENABLED', '0')
  await expect(requestDisposition(gateFx.userId, gateInput))
    .rejects.toThrow('Monthly Review apply is disabled.')
  vi.stubEnv('MCP_REVIEW_APPLY_ENABLED', '1')
  await expect(requestDisposition(gateFx.userId, gateInput, { oauthClientId: undefined }))
    .rejects.toThrow('Could not verify the connecting client. Reconnect and try again.')
  expect(await confirmationsFor(gateFx.userId)).toBe(0)
})

// ── §5 changed facts approval → apply (and approval after drift) ─────────────
it('refuses changed facts with the confirmation left APPROVED and zero writes, then recovers with a fresh confirmation', async () => {
  // (a) splitRevision bump after approval, then full recovery on a fresh Ref.
  const fx = await approvedDispositionFixture()
  await prisma.transaction.update({ where: { id: fx.rows[0].id }, data: { splitRevision: { increment: 1 } } })
  const fxRowIds = [...fx.rows.map(row => row.id), fx.solo.id]
  await expectRefusedZeroWrites(fx.userId, fx.review.id, fxRowIds, () =>
    applyDisposition(fx.userId, deferInput(fx, fx.confirmationId)),
    /This decision changed/)
  expect(await confirmationRow(fx.confirmationId)).toMatchObject({ status: 'APPROVED', receiptId: null })

  const freshRef = await refForRow(fx.userId, fx.review.id, fx.rows[0].id)
  const recovered = await requestDisposition(fx.userId, {
    ...freshRef, action: { kind: 'SET_DISPOSITION', disposition: 'DEFERRED' },
  })
  await approveOf(fx.userId, recovered.confirmation.confirmationId)
  const recoveredPayload = await applyDisposition(fx.userId,
    applyInputFor(freshRef, { kind: 'SET_DISPOSITION', disposition: 'DEFERRED' }, recovered.confirmation.confirmationId))
  expect(recoveredPayload.receipt.replayed).toBe(false)
  const recoveredState = await prisma.reviewItemState.findUniqueOrThrow({
    where: { reviewId_itemKey: { reviewId: fx.review.id, itemKey: fx.ref.itemKey } },
  })
  expect(recoveredState).toMatchObject({ disposition: 'DEFERRED', note: SEEDED_NOTE })
  expect(await prisma.reviewReceipt.count({ where: { userId: fx.userId } })).toBe(1)

  // (b) A row's category edited by direct domain write after approval.
  const catEditFx = await approvedDispositionFixture()
  const editedCategory = await makeCategory(catEditFx.userId, 'Edited Category')
  await prisma.transaction.update({
    where: { id: catEditFx.rows[1].id },
    data: { categoryId: editedCategory.id, category: 'Edited Category' },
  })
  await expectRefusedZeroWrites(catEditFx.userId, catEditFx.review.id,
    [...catEditFx.rows.map(row => row.id), catEditFx.solo.id], () =>
      applyDisposition(catEditFx.userId, deferInput(catEditFx, catEditFx.confirmationId)),
    /This decision changed/)
  expect((await confirmationRow(catEditFx.confirmationId)).status).toBe('APPROVED')

  // (c) The same item deferred through the web core after approval.
  const webDeferredFx = await approvedDispositionFixture()
  await setReviewItem(prisma, webDeferredFx.userId, webDeferredFx.review.id, {
    itemKey: webDeferredFx.ref.itemKey, itemType: webDeferredFx.ref.itemType,
    version: webDeferredFx.ref.itemVersion, disposition: 'DEFERRED', note: SEEDED_NOTE,
  })
  await expectRefusedZeroWrites(webDeferredFx.userId, webDeferredFx.review.id,
    [...webDeferredFx.rows.map(row => row.id), webDeferredFx.solo.id], () =>
      applyDisposition(webDeferredFx.userId, deferInput(webDeferredFx, webDeferredFx.confirmationId)),
    /This decision changed|already DEFERRED/)
  expect((await confirmationRow(webDeferredFx.confirmationId)).status).toBe('APPROVED')
  expect(await prisma.reviewReceipt.count({ where: { userId: webDeferredFx.userId } })).toBe(0)

  // (d) A period lock lands on the rows after a categorize approval.
  const lockFx = await seedCategorizeFixture()
  const lockRequest = await requestCategorize(lockFx.userId, {
    ...lockFx.ref, action: { kind: 'CATEGORIZE', targetCategoryId: lockFx.cleaning.id },
  })
  await approveOf(lockFx.userId, lockRequest.confirmation.confirmationId)
  await prisma.periodLock.create({ data: {
    userId: lockFx.userId, lockedThroughDate: new Date('2026-12-31'), reason: 'Drift lock', source: 'SETTINGS',
  } })
  await expectRefusedZeroWrites(lockFx.userId, lockFx.review.id,
    [...lockFx.rows.map(row => row.id), lockFx.solo.id], () =>
      applyCategorize(lockFx.userId, applyInputFor(lockFx.ref,
        { kind: 'CATEGORIZE', targetCategoryId: lockFx.cleaning.id }, lockRequest.confirmation.confirmationId)),
    /This decision changed|Locked period/)
  expect((await confirmationRow(lockRequest.confirmation.confirmationId)).status).toBe('APPROVED')
  expect(await prisma.reviewReceipt.count({ where: { userId: lockFx.userId } })).toBe(0)

  // (f) A row's project reassigned after a category-only approval.
  const projectFx = await seedCategorizeFixture()
  const projectRequest = await requestCategorize(projectFx.userId, {
    ...projectFx.ref, action: { kind: 'CATEGORIZE', targetCategoryId: projectFx.cleaning.id },
  })
  await approveOf(projectFx.userId, projectRequest.confirmation.confirmationId)
  await prisma.transaction.update({ where: { id: projectFx.rows[2].id }, data: { projectId: projectFx.alpha.id } })
  await expectRefusedZeroWrites(projectFx.userId, projectFx.review.id,
    [...projectFx.rows.map(row => row.id), projectFx.solo.id], () =>
      applyCategorize(projectFx.userId, applyInputFor(projectFx.ref,
        { kind: 'CATEGORIZE', targetCategoryId: projectFx.cleaning.id }, projectRequest.confirmation.confirmationId)),
    /This decision changed/)
  expect((await confirmationRow(projectRequest.confirmation.confirmationId)).status).toBe('APPROVED')

  // (e) A winning rule's category edited: row facts and the item Ref are
  // untouched, so this is the pure binding-hash break at apply and at
  // approval — and a fresh request recovers.
  vi.stubEnv('REVIEW_RULES_ENABLED', '1')
  const ruleFx = await seedCategorizeFixture()
  const rule = await addConflictingRule(ruleFx)
  const ruleRequest = await requestCategorize(ruleFx.userId, {
    ...ruleFx.ref, action: { kind: 'CATEGORIZE', targetCategoryId: ruleFx.cleaning.id },
  })
  await approveOf(ruleFx.userId, ruleRequest.confirmation.confirmationId)
  await prisma.categorizationRule.update({
    where: { id: rule.id }, data: { categoryId: ruleFx.cleaning.id, categoryName: 'Cleaning' },
  })
  await expectRefusedZeroWrites(ruleFx.userId, ruleFx.review.id,
    [...ruleFx.rows.map(row => row.id), ruleFx.solo.id], () =>
      applyCategorize(ruleFx.userId, applyInputFor(ruleFx.ref,
        { kind: 'CATEGORIZE', targetCategoryId: ruleFx.cleaning.id }, ruleRequest.confirmation.confirmationId)),
    'This decision changed since you approved it. Preview and request it again.')
  expect((await confirmationRow(ruleRequest.confirmation.confirmationId)).status).toBe('APPROVED')
  expect(await prisma.reviewReceipt.count({ where: { userId: ruleFx.userId } })).toBe(0)

  const approveFx = await seedCategorizeFixture()
  const approveRule = await addConflictingRule(approveFx)
  const approveRequest = await requestCategorize(approveFx.userId, {
    ...approveFx.ref, action: { kind: 'CATEGORIZE', targetCategoryId: approveFx.cleaning.id },
  })
  await prisma.categorizationRule.update({
    where: { id: approveRule.id }, data: { categoryId: approveFx.cleaning.id, categoryName: 'Cleaning' },
  })
  await expectRefusedZeroWrites(approveFx.userId, approveFx.review.id,
    [...approveFx.rows.map(row => row.id), approveFx.solo.id], () =>
      approveOf(approveFx.userId, approveRequest.confirmation.confirmationId),
    'This decision changed since you approved it. Preview and request it again.')
  expect((await confirmationRow(approveRequest.confirmation.confirmationId)).status).toBe('PENDING')

  const freshRequest = await requestCategorize(approveFx.userId, {
    ...approveFx.ref, action: { kind: 'CATEGORIZE', targetCategoryId: approveFx.cleaning.id },
  })
  await approveOf(approveFx.userId, freshRequest.confirmation.confirmationId)
  const freshPayload = await applyCategorize(approveFx.userId, applyInputFor(approveFx.ref,
    { kind: 'CATEGORIZE', targetCategoryId: approveFx.cleaning.id }, freshRequest.confirmation.confirmationId))
  expect(freshPayload.receipt).toMatchObject({ actionType: 'CATEGORY_BATCH_APPLY', replayed: false })
  expect(await prisma.reviewReceipt.count({ where: { userId: approveFx.userId } })).toBe(1)
  vi.stubEnv('REVIEW_RULES_ENABLED', '0')
})

// ── §5 idempotency: replay before expiry/facts, same-key conflicts ───────────
it('replays identical retries with replayed:true (even after expiry and fact changes) and conflicts the same key for a different change', async () => {
  const fx = await approvedDispositionFixture()
  const rowIds = [...fx.rows.map(row => row.id), fx.solo.id]
  const idempotencyKey = randomUUID()
  const input = deferInput(fx, fx.confirmationId, idempotencyKey)

  const first = await applyDisposition(fx.userId, input)
  expect(first.receipt).toMatchObject({ idempotencyKey, replayed: false })

  const beforeReplay = await dbState(fx.userId, fx.review.id, rowIds)
  const replayed = await applyDisposition(fx.userId, input)
  expect(replayed).toEqual({ ...first, receipt: { ...first.receipt, replayed: true } })
  expect(await dbState(fx.userId, fx.review.id, rowIds)).toEqual(beforeReplay)

  // Simulated lost response + later expiry + later fact changes: the replay
  // check precedes confirmation status and any snapshot rebuild.
  await prisma.reviewConfirmation.update({
    where: { id: fx.confirmationId }, data: { expiresAt: new Date(Date.now() - 60_000) },
  })
  await prisma.transaction.update({ where: { id: fx.rows[0].id }, data: { splitRevision: { increment: 1 } } })
  const beforeLateReplay = await dbState(fx.userId, fx.review.id, rowIds)
  const lateReplay = await applyDisposition(fx.userId, input)
  expect(lateReplay).toEqual({ ...first, receipt: { ...first.receipt, replayed: true } })
  expect(await dbState(fx.userId, fx.review.id, rowIds)).toEqual(beforeLateReplay)

  // Same key, different change — in the action, the client, the
  // confirmation, or the Ref — conflicts and writes nothing.
  const conflict = 'This idempotency key was already used for a different change.'
  await expectRefusedZeroWrites(fx.userId, fx.review.id, rowIds, () =>
    applyDisposition(fx.userId, {
      ...input, action: { kind: 'SET_DISPOSITION', disposition: 'DISMISSED' },
    }), conflict)
  await expectRefusedZeroWrites(fx.userId, fx.review.id, rowIds, () =>
    applyDisposition(fx.userId, input, { oauthClientId: OTHER_CLIENT_ID }), conflict)
  await expectRefusedZeroWrites(fx.userId, fx.review.id, rowIds, () =>
    applyDisposition(fx.userId, { ...input, confirmationId: randomUUID() }), conflict)
  await expectRefusedZeroWrites(fx.userId, fx.review.id, rowIds, () =>
    applyDisposition(fx.userId, { ...input, itemVersion: 'v-other' }), conflict)
  expect(await prisma.reviewReceipt.count({ where: { userId: fx.userId } })).toBe(1)
})

// ── §5 concurrency: exactly one commit under parallel duplicate applies ──────
it('concurrently applying duplicates commits exactly once: same-key losers replay, different-key losers are already used', async () => {
  // Same key + same confirmation raced.
  const fx = await approvedDispositionFixture()
  const input = deferInput(fx, fx.confirmationId)
  const results = await Promise.allSettled([
    applyDisposition(fx.userId, input), applyDisposition(fx.userId, input),
  ])
  const fulfilled = results.filter(
    (result): result is PromiseFulfilledResult<DispositionApply> => result.status === 'fulfilled',
  )
  // Exactly one caller performs the apply; the loser either returns the
  // replayed receipt straight away or surfaces one serialization conflict.
  const winners = fulfilled.filter(result => !result.value.receipt.replayed)
  expect(winners).toHaveLength(1)
  const winner = winners[0].value
  const rejected = results.filter(result => result.status === 'rejected')
  if (rejected.length === 1) {
    expect((rejected[0].reason as Error).message).toMatch(/Concurrent update\./)
  } else {
    expect(rejected).toHaveLength(0)
    expect(fulfilled).toHaveLength(2)
    const replayLoser = fulfilled.find(result => result.value.receipt.replayed)
    if (!replayLoser) throw new Error('expected the losing apply to return the replayed receipt')
    expect(replayLoser.value.receipt.receiptId).toBe(winner.receipt.receiptId)
  }
  expect(await prisma.reviewReceipt.count({ where: { userId: fx.userId } })).toBe(1)
  expect(await confirmationRow(fx.confirmationId))
    .toMatchObject({ status: 'CONSUMED', receiptId: winner.receipt.receiptId })

  const stateBeforeRetry = await prisma.reviewItemState.findUniqueOrThrow({
    where: { reviewId_itemKey: { reviewId: fx.review.id, itemKey: fx.ref.itemKey } },
    select: { updatedAt: true },
  })
  const retry = await applyDisposition(fx.userId, input)
  expect(retry.receipt).toMatchObject({ receiptId: winner.receipt.receiptId, replayed: true })
  const stateAfterRetry = await prisma.reviewItemState.findUniqueOrThrow({
    where: { reviewId_itemKey: { reviewId: fx.review.id, itemKey: fx.ref.itemKey } },
    select: { updatedAt: true },
  })
  expect(stateAfterRetry.updatedAt.toISOString()).toBe(stateBeforeRetry.updatedAt.toISOString())
  expect(await prisma.reviewReceipt.count({ where: { userId: fx.userId } })).toBe(1)

  // Two different keys raced on one confirmation: one success, one receipt.
  const raceFx = await approvedDispositionFixture()
  const inputA = deferInput(raceFx, raceFx.confirmationId)
  const inputB = deferInput(raceFx, raceFx.confirmationId)
  const raceResults = await Promise.allSettled([
    applyDisposition(raceFx.userId, inputA), applyDisposition(raceFx.userId, inputB),
  ])
  const raceFulfilled = raceResults.filter(
    (result): result is PromiseFulfilledResult<DispositionApply> => result.status === 'fulfilled',
  )
  expect(raceFulfilled).toHaveLength(1)
  const raceWinner = raceFulfilled[0].value
  expect(raceWinner.receipt.replayed).toBe(false)
  const raceLoser = raceResults.find(result => result.status === 'rejected')
  if (!raceLoser || raceLoser.status !== 'rejected') throw new Error('expected the losing apply to reject')
  const loserInput = raceResults[0].status === 'fulfilled' ? inputB : inputA
  const loserMessage = (raceLoser.reason as Error).message
  if (/Concurrent update\./.test(loserMessage)) {
    await expect(applyDisposition(raceFx.userId, loserInput))
      .rejects.toThrow('This confirmation has already been used.')
  } else {
    expect(loserMessage).toBe('This confirmation has already been used.')
  }
  expect(await prisma.reviewReceipt.count({ where: { userId: raceFx.userId } })).toBe(1)
  expect(await confirmationRow(raceFx.confirmationId))
    .toMatchObject({ status: 'CONSUMED', receiptId: raceWinner.receipt.receiptId })
  const raceState = await prisma.reviewItemState.findUniqueOrThrow({
    where: { reviewId_itemKey: { reviewId: raceFx.review.id, itemKey: raceFx.ref.itemKey } },
  })
  expect(raceState).toMatchObject({ disposition: 'DEFERRED', note: SEEDED_NOTE })
})

// ── §5 secret independence: no cursor is minted, no secret is needed ─────────
it('completes request → approve → apply with ENCRYPTION_SECRET unset', async () => {
  const fx = await seedDispositionFixture()
  vi.stubEnv('ENCRYPTION_SECRET', '')
  delete process.env.ENCRYPTION_SECRET

  const request = await requestDisposition(fx.userId, {
    ...fx.ref, action: { kind: 'SET_DISPOSITION', disposition: 'DEFERRED' },
  })
  await approveOf(fx.userId, request.confirmation.confirmationId)
  const payload = await applyDisposition(fx.userId,
    deferInput(fx, request.confirmation.confirmationId))
  expect(payload.receipt).toMatchObject({ actionType: 'DISPOSITION_SET', replayed: false })
  expect(await confirmationRow(request.confirmation.confirmationId))
    .toMatchObject({ status: 'CONSUMED', receiptId: payload.receipt.receiptId })
  const state = await prisma.reviewItemState.findUniqueOrThrow({
    where: { reviewId_itemKey: { reviewId: fx.review.id, itemKey: fx.ref.itemKey } },
  })
  expect(state).toMatchObject({ disposition: 'DEFERRED', note: SEEDED_NOTE })
})
