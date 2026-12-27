import { randomUUID } from 'node:crypto'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { prisma } from '@/lib/prisma'
import { patchReview, previewScope, reviewDetail, setReviewItem } from '@/lib/domain/review-service'
import {
  getReviewItemOutputSchema, getReviewItemSchema, getReviewStatusOutputSchema, getReviewStatusSchema,
  listReviewItemsOutputSchema, listReviewItemsSchema, scopedListReviewsOutputSchema, scopedListReviewsSchema,
} from './review-read-schemas'
import { getReviewItemTool, getReviewStatusTool, listReviewItemsTool } from './review-reads'
import { scopedListReviewsTool } from './review-discovery'

// The dedicated review-reads-postgres config validates this URL before loading
// the test. Query-event logging is enabled here (and only here) so the cost
// test can count the Prisma statements one handler call issues; only counts
// and table-name presence are retained, never SQL text or parameters.
vi.mock('@/lib/prisma', async () => {
  const { PrismaClient } = await import('@/generated/prisma/client')
  const { PrismaPg } = await import('@prisma/adapter-pg')
  return { prisma: new PrismaClient({
    adapter: new PrismaPg({ connectionString: process.env.REVIEW_READS_TEST_DATABASE_URL! }),
    log: [{ emit: 'event', level: 'query' }],
  }) }
})

const CURSOR_SECRET = randomUUID()
const FORBIDDEN_TABLES = ['"ReviewReceipt"', '"CategorizationRule"', '"SavedRuleChangeReceipt"'] as const
let measuring = false
let queryCount = 0
let hitTables = new Set<string>()

beforeAll(() => {
  const listen = prisma as unknown as {
    $on(event: 'query', callback: (event: { query: string }) => void): void
  }
  listen.$on('query', event => {
    if (!measuring) return
    queryCount++
    for (const table of FORBIDDEN_TABLES) if (event.query.includes(table)) hitTables.add(table)
  })
})
beforeEach(() => {
  vi.stubEnv('ENCRYPTION_SECRET', CURSOR_SECRET)
  vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://backoffice.example.test')
  vi.stubEnv('REVIEW_PILOT_ENABLED', '1')
  vi.stubEnv('STATEMENT_INTERVAL_COVERAGE_ENABLED', '')
})
afterEach(() => vi.unstubAllEnvs())
afterAll(() => prisma.$disconnect())

// ── Handler wrappers: inputs are schema-parsed (defaults already supplied)
// and outputs are JSON-round-tripped through the strict output contracts. ──
const statusOf = async (userId: string, reviewId: string) => getReviewStatusOutputSchema.parse(
  JSON.parse(JSON.stringify(await getReviewStatusTool(userId, getReviewStatusSchema.parse({ reviewId })))))

const itemsOf = async (userId: string, input: { reviewId: string; disposition?: 'OPEN' | 'DEFERRED' | 'DISMISSED'; cursor?: string; limit?: number }) =>
  listReviewItemsOutputSchema.parse(JSON.parse(JSON.stringify(
    await listReviewItemsTool(userId, listReviewItemsSchema.parse(input)))))

const itemOf = async (userId: string, input: { reviewId: string; itemType: string; itemKey: string; itemVersion: string; cursor?: string; limit?: number }) =>
  getReviewItemOutputSchema.parse(JSON.parse(JSON.stringify(
    await getReviewItemTool(userId, getReviewItemSchema.parse(input)))))

const scopedOf = async (userId: string, input: { periodStart: string; periodEnd: string; cursor?: string; limit?: number }) =>
  scopedListReviewsOutputSchema.parse(JSON.parse(JSON.stringify(
    await scopedListReviewsTool(userId, scopedListReviewsSchema.parse(input)))))

async function measured<T>(label: string, run: () => Promise<T>) {
  queryCount = 0
  hitTables = new Set()
  measuring = true
  const started = performance.now()
  try {
    const value = await run()
    const ms = performance.now() - started
    // SDD §6 cost evidence is recorded in the run log (tool + page only).
    console.info(JSON.stringify({ event: 'review-reads-cost', label, queries: queryCount, durationMs: Math.round(ms) }))
    return { value, queries: queryCount, ms, hitTables: [...hitTables] }
  } finally {
    measuring = false
  }
}

// ── Fixtures ────────────────────────────────────────────────────────────────
async function makeOwner(businessType: 'personal' | 'freelance' = 'personal') {
  const userId = randomUUID()
  await prisma.userPreference.create({ data: { userId, businessType } })
  const bank = await prisma.institutionSchema.create({ data: { name: `Bank ${userId.slice(-6)}`, country: 'US', csvMapping: {} } })
  const account = (name: string, currency = 'USD', institutionSchemaId = bank.id) => prisma.account.create({
    data: { userId, name, currency, type: 'CHECKING', institutionSchemaId },
  })
  const checking = await account('Checking')
  return { userId, bank, checking, account }
}

async function makeReview(userId: string, accountIds: string[], periodStart = '2026-12-01', periodEnd = '2026-12-31',
  extra: { periodLabel?: string; status?: 'IN_PROGRESS' | 'COMPLETED' | 'COMPLETED_WITH_OPEN_ITEMS'; completedAt?: Date } = {}) {
  return prisma.financialReview.create({ data: {
    userId, accountIds, periodStart: new Date(periodStart), periodEnd: new Date(periodEnd),
    periodLabel: extra.periodLabel ?? 'December 2026', ...(extra.status ? { status: extra.status } : {}),
    ...(extra.completedAt ? { completedAt: extra.completedAt } : {}),
  } })
}

const addRow = (accountId: string, date: string, description: string, amount: string, extra: { notes?: string } = {}) =>
  prisma.transaction.create({ data: {
    accountId, date: new Date(date), rawData: {}, description, amount, duplicateHash: randomUUID(), ...extra,
  } })

async function categorizedRow(userId: string, accountId: string, date: string, amount = '-20.00') {
  const group = await prisma.categoryGroup.create({ data: { name: 'Expenses', userId } })
  const category = await prisma.category.create({ data: { userId, groupId: group.id, name: 'Groceries' } })
  return prisma.transaction.create({ data: {
    accountId, date: new Date(date), rawData: {}, description: 'Groceries', amount,
    categoryId: category.id, category: 'Groceries', duplicateHash: randomUUID(),
  } })
}

/** Personal queue: one 5-row Coffee group, four singleton outliers, two categorized rows. */
async function queueFixture() {
  const { userId, checking } = await makeOwner('personal')
  const review = await makeReview(userId, [checking.id])
  const groupRows = await Promise.all(['2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06']
    .map((date, i) => addRow(checking.id, date, 'Coffee Shop', `-${10 + i}.00`)))
  const outliers = await Promise.all([
    ['2026-12-07', 'Alpha Bakery'], ['2026-12-08', 'Beta Books'], ['2026-12-09', 'Gamma Games'], ['2026-12-10', 'Delta Deli'],
  ].map(([date, description]) => addRow(checking.id, date!, description!, '-15.00')))
  await categorizedRow(userId, checking.id, '2026-12-11')
  await categorizedRow(userId, checking.id, '2026-12-12', '-5.00')
  return { userId, checking, reviewId: review.id, groupRows, outliers }
}

async function finishReview(userId: string, reviewId: string) {
  const detail = await reviewDetail(prisma, userId, reviewId)
  return patchReview(prisma, userId, reviewId, { status: 'COMPLETED', preparedVersion: detail.preparedVersion })
}

async function queueItems(userId: string, reviewId: string) {
  const detail = await reviewDetail(prisma, userId, reviewId)
  return { detail, items: [...detail.queue.groups, ...detail.queue.exceptions, ...detail.queue.undecided] }
}

async function setDisposition(userId: string, reviewId: string, itemKey: string, itemType: string, version: string, disposition: 'DEFERRED' | 'DISMISSED') {
  await setReviewItem(prisma, userId, reviewId, { itemKey, itemType: itemType as never, version, disposition })
}

async function statementPeriod(userId: string, closeId: string, accountId: string, status: 'RECONCILED' | 'OWNER_ATTESTED' | 'MISMATCHED') {
  return prisma.statementPeriod.create({ data: {
    userId, closeId, accountId, period: '2026-12', currency: 'USD',
    openingBalance: '0.00', closingBalance: '0.00', status,
  } })
}

const refOf = (item: { itemType: string; itemKey: string; itemVersion: string }) => ({
  itemType: item.itemType, itemKey: item.itemKey, itemVersion: item.itemVersion,
})

// ── §6 evidence: parallel snapshots straddling a change (CAP-8, Journey 4) ──
it('combines parallel status/items on one readVersion, detects a reopen straddle, and rejects pre-change cursors', async () => {
  const { userId, checking, reviewId } = await queueFixture()
  const finished = await finishReview(userId, reviewId)
  expect(finished.status).toBe('COMPLETED_WITH_OPEN_ITEMS')

  // Independent reads launched together, with no intervening change, describe
  // the same snapshot: same readVersion/preparedVersion, web-parity counts.
  const [status, items] = await Promise.all([
    statusOf(userId, reviewId),
    itemsOf(userId, { reviewId, limit: 2 }),
  ])
  const detail = await reviewDetail(prisma, userId, reviewId)
  expect(items.readVersion).toBe(status.readVersion)
  expect(items.preparedVersion).toBe(status.preparedVersion)
  expect(status).toMatchObject({
    storedStatus: 'COMPLETED_WITH_OPEN_ITEMS', liveStatus: detail.status, changedSinceReview: false,
    lastReviewedAt: finished.completedAt!.toISOString(), queueTotal: detail.queue.total,
  })
  expect(status.decisionCounts).toEqual({
    open: detail.openItems - detail.deferred, deferred: detail.deferred,
    dismissed: detail.dismissed ?? 0, unresolved: detail.openItems,
  })
  expect(items.nextCursor).toBeTruthy()

  // Straddle: launch the same pair racing a pure reopen. Each call still runs
  // in its own RepeatableRead snapshot, so every result must be internally
  // coherent and its readVersion must be exactly the pre- or post-reopen one —
  // never a torn mix. preparedVersion cannot see a pure reopen; readVersion must.
  const [raceStatus, raceItems] = await Promise.all([
    statusOf(userId, reviewId),
    itemsOf(userId, { reviewId, limit: 2 }),
    patchReview(prisma, userId, reviewId, { status: 'IN_PROGRESS' }),
  ]) as unknown as Awaited<ReturnType<typeof statusOf>>[]
  const after = await statusOf(userId, reviewId)
  expect(after.readVersion).not.toBe(status.readVersion)
  expect(after.preparedVersion).toBe(status.preparedVersion)
  for (const raced of [raceStatus, raceItems]) {
    expect([status.readVersion, after.readVersion]).toContain(raced.readVersion)
    expect(raced.preparedVersion).toBe(status.preparedVersion)
  }
  expect(raceStatus.storedStatus).toBe(
    raceStatus.readVersion === status.readVersion ? 'COMPLETED_WITH_OPEN_ITEMS' : 'IN_PROGRESS')
  if (raceStatus.readVersion === status.readVersion) {
    expect(raceStatus).toMatchObject({ liveStatus: 'COMPLETED_WITH_OPEN_ITEMS', changedSinceReview: false })
  } else {
    expect(raceStatus).toMatchObject({ liveStatus: 'IN_PROGRESS', changedSinceReview: false })
  }

  // The pre-change cursor is bound to the old readVersion: paging on with it
  // after the reopen must restart instead of returning a shifted page.
  await expect(itemsOf(userId, { reviewId, limit: 2, cursor: items.nextCursor! }))
    .rejects.toThrow('Restart this read without the cursor.')

  // A refresh without the cursor lands on the new version and recombines.
  const refreshed = await itemsOf(userId, { reviewId, limit: 2 })
  expect(refreshed.readVersion).toBe(after.readVersion)
  expect(after.storedStatus).toBe('IN_PROGRESS')

  // Renaming an account changes labels (hence readVersion) but not the
  // prepared fingerprint — same detection, no fact change.
  await prisma.account.update({ where: { id: checking.id }, data: { name: 'Renamed Checking' } })
  const renamed = await statusOf(userId, reviewId)
  expect(renamed.preparedVersion).toBe(after.preparedVersion)
  expect(renamed.readVersion).not.toBe(after.readVersion)
  await expect(itemsOf(userId, { reviewId, limit: 2, cursor: refreshed.nextCursor! }))
    .rejects.toThrow('Restart this read without the cursor.')
})

// ── §6 evidence: query counts + latency, first vs subsequent pages ─────────
it('records query count and latency per page: each page recomputes one snapshot and never touches history/editor tables', async () => {
  const { userId, checking, reviewId } = await queueFixture()
  await makeReview(userId, [checking.id], '2026-11-01', '2026-11-30', { periodLabel: 'November 2026' })
  const { items } = await queueItems(userId, reviewId)
  const group = items.find(item => item.itemType === 'CATEGORY_GROUP')!
  const groupRef = { reviewId, itemType: group.itemType, itemKey: group.itemKey, itemVersion: group.version }

  // Warm the pool/engine so page 1 is not charged connection setup.
  await itemsOf(userId, { reviewId, limit: 2 })

  const firstItems = await measured('list_review_items:first', () => itemsOf(userId, { reviewId, limit: 2 }))
  const secondItems = await measured('list_review_items:subsequent', () =>
    itemsOf(userId, { reviewId, limit: 2, cursor: firstItems.value.nextCursor! }))
  const firstRows = await measured('get_review_item:first', () => itemOf(userId, { ...groupRef, limit: 2 }))
  const secondRows = await measured('get_review_item:subsequent', () =>
    itemOf(userId, { ...groupRef, limit: 2, cursor: firstRows.value.nextCursor! }))
  const range = { periodStart: '2026-11-01', periodEnd: '2026-12-31' }
  const firstScoped = await measured('list_reviews_scoped:first', () => scopedOf(userId, { ...range, limit: 1 }))
  const secondScoped = await measured('list_reviews_scoped:subsequent', () =>
    scopedOf(userId, { ...range, limit: 1, cursor: firstScoped.value.discovery!.nextCursor! }))

  for (const page of [firstItems, secondItems, firstRows, secondRows, firstScoped, secondScoped]) {
    // One domain snapshot per read (SDD §6 cost gate): bounded statement
    // count, no receipts/rule-history/editor-choice tables, and latency
    // inside the 15 s snapshot timeout. A subsequent page still queries —
    // there is no cross-request cache — hence queries > 0 on every page.
    expect(page.queries).toBeGreaterThan(0)
    expect(page.queries).toBeLessThanOrEqual(40)
    expect(page.hitTables).toEqual([])
    expect(page.ms).toBeLessThan(15_000)
  }
  // Recomputing the same snapshot for page 2 issues the same statements.
  expect(secondItems.queries).toBe(firstItems.queries)
  expect(secondRows.queries).toBe(firstRows.queries)
  expect(secondScoped.queries).toBe(firstScoped.queries)
  // Scoped discovery pages saved headers only: far cheaper than a live queue.
  expect(firstScoped.queries).toBeLessThan(firstItems.queries)
})

// ── §6 evidence: scope/status — stored vs live, stale completion, reopen ───
it('distinguishes stored from live status across finish, deferred-only queue, pure reopen and a later row', async () => {
  const { userId, checking } = await makeOwner('personal')
  const review = await makeReview(userId, [checking.id])
  await Promise.all([
    addRow(checking.id, '2026-12-02', 'Coffee Shop', '-10.00'),
    addRow(checking.id, '2026-12-03', 'Coffee Shop', '-11.00'),
    addRow(checking.id, '2026-12-04', 'Coffee Shop', '-12.00'),
    addRow(checking.id, '2026-12-05', 'Solo Purchase', '-20.00'),
  ])

  // Never completed: no lastReviewedAt, nothing "changed since" a review that
  // never happened, and the next decision is the first OPEN queue item.
  const initial = await statusOf(userId, review.id)
  expect(initial).toMatchObject({
    storedStatus: 'IN_PROGRESS', liveStatus: 'IN_PROGRESS', lastReviewedAt: null, changedSinceReview: false,
  })
  const firstOpen = (await itemsOf(userId, { reviewId: review.id })).items[0]
  expect(refOf(initial.nextDecision!)).toEqual(refOf(firstOpen))

  // Defer everything, then finish: a deferred-only queue still finishes as
  // COMPLETED_WITH_OPEN_ITEMS, and nextDecision falls back to DEFERRED while
  // "open" (what is left) is zero; unresolved still counts the deferred.
  const { items } = await queueItems(userId, review.id)
  for (const item of items) await setDisposition(userId, review.id, item.itemKey, item.itemType, item.version, 'DEFERRED')
  const finished = await finishReview(userId, review.id)
  expect(finished.status).toBe('COMPLETED_WITH_OPEN_ITEMS')

  const deferredStatus = await statusOf(userId, review.id)
  expect(deferredStatus).toMatchObject({
    storedStatus: 'COMPLETED_WITH_OPEN_ITEMS', liveStatus: 'COMPLETED_WITH_OPEN_ITEMS',
    changedSinceReview: false, lastReviewedAt: finished.completedAt!.toISOString(),
    canComplete: false,
  })
  expect(deferredStatus.decisionCounts).toEqual({ open: 0, deferred: items.length, dismissed: 0, unresolved: items.length })
  const firstDeferred = (await itemsOf(userId, { reviewId: review.id, disposition: 'DEFERRED' })).items[0]
  expect(refOf(deferredStatus.nextDecision!)).toEqual(refOf(firstDeferred))
  expect(deferredStatus.nextDecision!.disposition).toBe('DEFERRED')
  expect((await itemsOf(userId, { reviewId: review.id })).items).toEqual([])

  // Pure reopen: stored status flips, lastReviewedAt and the prepared
  // fingerprint survive, changedSinceReview stays false — but readVersion
  // moves, so results cannot be recombined across the reopen.
  await patchReview(prisma, userId, review.id, { status: 'IN_PROGRESS' })
  const reopened = await statusOf(userId, review.id)
  expect(reopened).toMatchObject({
    storedStatus: 'IN_PROGRESS', liveStatus: 'IN_PROGRESS', changedSinceReview: false,
    lastReviewedAt: finished.completedAt!.toISOString(),
  })
  expect(reopened.preparedVersion).toBe(deferredStatus.preparedVersion)
  expect(reopened.readVersion).not.toBe(deferredStatus.readVersion)

  // A new row after completion: live facts move, stored completion is
  // historical, and changedSinceReview becomes true without a diff claim.
  await addRow(checking.id, '2026-12-06', 'Late Arrival', '-7.00')
  const changed = await statusOf(userId, review.id)
  const detail = await reviewDetail(prisma, userId, review.id)
  expect(changed).toMatchObject({
    storedStatus: 'IN_PROGRESS', liveStatus: detail.status, changedSinceReview: true,
    lastReviewedAt: finished.completedAt!.toISOString(),
    preparedVersion: detail.preparedVersion,
  })
  expect(changed.preparedVersion).not.toBe(reopened.preparedVersion)
  expect(changed.decisionCounts).toMatchObject({ open: 1, deferred: items.length, unresolved: items.length + 1 })
  // Web parity: the MCP counts are the detail counts, re-expressed.
  expect(changed.decisionCounts.unresolved).toBe(detail.openItems)
  expect(changed.decisionCounts.open).toBe(detail.openItems - detail.deferred)
  expect(changed.queueTotal).toBe(detail.queue.total)
  expect(changed.canComplete).toBe(detail.canComplete)
})

// ── §6 evidence: coverage — off, attested, mismatched, empty scope ─────────
it('reports coverage evidence honestly: unavailable when off, attestation without a reconciliation claim, mismatch first, empty never verified', async () => {
  // Flag off (the beforeEach default): every account unverified, tier fields
  // absent, and the note says the check is unavailable — missing evidence
  // has not been established, so canComplete stays false.
  const off = await makeOwner('personal')
  const offReview = await makeReview(off.userId, [off.checking.id])
  await categorizedRow(off.userId, off.checking.id, '2026-12-10')
  const offStatus = await statusOf(off.userId, offReview.id)
  expect(offStatus.coverage[0]).toMatchObject({ accountId: off.checking.id, evidence: 'unverified', rowCountInPeriod: 1 })
  expect(offStatus.coverage[0]).not.toHaveProperty('statementIntervalTier')
  expect(offStatus.coverage[0].evidenceBasisUnavailable).toBe(true)
  expect(offStatus.coverage[0]).not.toHaveProperty('statementEvidence')
  expect(offStatus.coverage[0]).not.toHaveProperty('statementIntervalUnknown')
  expect(offStatus).toMatchObject({ gapCount: 1, mismatchCount: 0, canComplete: false })
  expect(offStatus.nextAction.kind).toBe('COVERAGE_UNAVAILABLE')
  expect(offStatus.coverageNote).toMatch(/unavailable/i)

  vi.stubEnv('STATEMENT_INTERVAL_COVERAGE_ENABLED', '1')

  // One attested account (full, reconciled tier) beside a mismatched one:
  // mismatch wins the next action and neither account is a "gap".
  const mixed = await makeOwner('personal')
  const savings = await mixed.account('Savings')
  const mixedReview = await makeReview(mixed.userId, [mixed.checking.id, savings.id])
  const mixedClose = await prisma.taxClose.create({ data: { userId: mixed.userId, taxYear: 2026, accountIds: [mixed.checking.id, savings.id] } })
  await statementPeriod(mixed.userId, mixedClose.id, mixed.checking.id, 'OWNER_ATTESTED')
  await statementPeriod(mixed.userId, mixedClose.id, savings.id, 'MISMATCHED')
  await categorizedRow(mixed.userId, mixed.checking.id, '2026-12-10')
  await categorizedRow(mixed.userId, savings.id, '2026-12-10')
  const mixedStatus = await statusOf(mixed.userId, mixedReview.id)
  const coverageById = new Map(mixedStatus.coverage.map(c => [c.accountId, c]))
  expect(coverageById.get(mixed.checking.id)).toMatchObject({ evidence: 'full', statementIntervalTier: 'reconciled' })
  expect(coverageById.get(savings.id)).toMatchObject({ evidence: 'mismatched', statementIntervalTier: 'mismatched' })
  expect(mixedStatus).toMatchObject({ gapCount: 0, mismatchCount: 1, canComplete: false, nextDecision: null })
  expect(mixedStatus.nextAction.kind).toBe('RESOLVE_STATEMENT_MISMATCH')
  expect(mixedStatus.coverageNote).toMatch(/mismatch/i)

  // Attestation alone reaches full coverage and a clean-finish recommendation,
  // but the note must not upgrade attestation to bank reconciliation.
  const attested = await makeOwner('personal')
  const attestedReview = await makeReview(attested.userId, [attested.checking.id])
  const attestedClose = await prisma.taxClose.create({ data: { userId: attested.userId, taxYear: 2026, accountIds: [attested.checking.id] } })
  await statementPeriod(attested.userId, attestedClose.id, attested.checking.id, 'OWNER_ATTESTED')
  await categorizedRow(attested.userId, attested.checking.id, '2026-12-10', '-20.00')
  const attestedStatus = await statusOf(attested.userId, attestedReview.id)
  expect(attestedStatus.coverage[0]).toMatchObject({ evidence: 'full', statementIntervalTier: 'reconciled' })
  expect(attestedStatus.coverage[0].statementEvidence).toMatchObject({ bankReconciled: 0, ownerAttested: 1 })
  expect(attestedStatus).toMatchObject({ gapCount: 0, mismatchCount: 0, canComplete: true, nextDecision: null })
  expect(attestedStatus.nextAction.kind).toBe('FINISH_IN_APP')
  expect(attestedStatus.coverageNote).toMatch(/owner attestation/i)
  expect(attestedStatus.coverageNote).toMatch(/only an explicit RECONCILED period/i)
  expect(attestedStatus.totals).toEqual([expect.objectContaining({
    currency: 'USD', transactionCount: 1, inflow: '0.00', outflow: '20.00', net: '-20.00',
  })])

  // Empty scope: silence is not verified inactivity — zero rows stay
  // unverified with null bounds and an evidence request, never "full".
  const empty = await makeOwner('personal')
  const emptyReview = await makeReview(empty.userId, [empty.checking.id])
  const emptyStatus = await statusOf(empty.userId, emptyReview.id)
  expect(emptyStatus).toMatchObject({ queueTotal: 0, canComplete: false, nextDecision: null })
  expect(emptyStatus.decisionCounts).toEqual({ open: 0, deferred: 0, dismissed: 0, unresolved: 0 })
  expect(emptyStatus.coverage[0]).toMatchObject({
    evidence: 'unverified', statementIntervalTier: 'observed', statementIntervalUnknown: true,
    rowCountInPeriod: 0, earliestTxDateInPeriod: null, latestTxDateInPeriod: null,
  })
  expect(emptyStatus.nextAction.kind).toBe('ADD_EVIDENCE')
  expect(emptyStatus.coverageNote).toContain('No bank records were found')
})

// ── §6 evidence: scoped discovery scope (CAP-4) ────────────────────────────
it('scopes discovery by overlap with duplicate/archived labels and page-stable counts, excludes foreign and unowned references, and invalidates cursors on rename', async () => {
  const { userId, checking, account } = await makeOwner('personal')
  const bankB = await prisma.institutionSchema.create({ data: { name: 'Bank B', country: 'US', csvMapping: {} } })
  const duplicate = await prisma.account.create({ data: {
    userId, name: 'Checking', currency: 'USD', type: 'CHECKING', institutionSchemaId: bankB.id,
  } })
  const archived = await account('Old Checking', 'EUR')
  await prisma.account.update({ where: { id: archived.id }, data: { archivedAt: new Date() } })

  const foreign = await makeOwner('personal')
  const foreignReview = await makeReview(foreign.userId, [foreign.checking.id])

  await addRow(checking.id, '2026-12-03', 'Alpha', '-1.00')
  await addRow(checking.id, '2026-12-04', 'Beta', '-2.00')
  await addRow(archived.id, '2026-12-05', 'Gamma', '-3.00')

  await makeReview(userId, [checking.id], '2026-11-01', '2026-11-30', { periodLabel: 'November 2026' })
  const partial = await makeReview(userId, [checking.id, duplicate.id, archived.id], '2026-11-15', '2026-12-15', { periodLabel: 'Mid Nov–Dec' })
  const exactWide = await makeReview(userId, [checking.id, duplicate.id], '2026-12-01', '2026-12-31',
    { status: 'COMPLETED_WITH_OPEN_ITEMS', completedAt: new Date('2026-12-28T10:00:00Z') })
  const exactNarrow = await makeReview(userId, [checking.id])
  await makeReview(userId, [checking.id], '2027-01-01', '2027-01-31', { periodLabel: 'January 2027' })
  // Overlapping header referencing a foreign account must never be exposed.
  const unownedRef = await makeReview(userId, [checking.id, foreign.checking.id])

  const range = { periodStart: '2026-12-01', periodEnd: '2026-12-31' }
  const page1 = await scopedOf(userId, { ...range, limit: 2 })
  const page2 = await scopedOf(userId, { ...range, limit: 2, cursor: page1.discovery!.nextCursor! })

  expect(page1.discovery!.matchCount).toBe(3)
  expect(page2.discovery!.matchCount).toBe(3)
  expect(page1.reviews).toHaveLength(2)
  expect(page1.discovery!.nextCursor).toBeTruthy()
  expect(page2.reviews).toHaveLength(1)
  expect(page2.discovery!.nextCursor).toBeNull()

  const all = [...page1.reviews, ...page2.reviews]
  expect(new Set(all.map(r => r.id))).toEqual(new Set([partial.id, exactWide.id, exactNarrow.id]))
  const byId = new Map(all.map(r => [r.id, r]))
  expect(byId.get(exactWide.id)).toMatchObject({
    overlap: 'exact', storedStatus: 'COMPLETED_WITH_OPEN_ITEMS', statusSource: 'stored',
    periodStart: '2026-12-01', periodEnd: '2026-12-31',
  })
  expect(byId.get(exactNarrow.id)).toMatchObject({ overlap: 'exact', storedStatus: 'IN_PROGRESS', statusSource: 'stored' })
  expect(byId.get(partial.id)).toMatchObject({ overlap: 'partial', storedStatus: 'IN_PROGRESS' })
  // Two exact periods are different scopes — never answer for one as the other.
  expect(byId.get(exactWide.id)!.accountIds).toEqual(expect.arrayContaining([duplicate.id]))
  expect(byId.get(exactNarrow.id)!.accountIds).not.toContain(duplicate.id)

  const serialized = JSON.stringify({ page1, page2 })
  expect(serialized).not.toContain(foreignReview.id)
  expect(serialized).not.toContain(unownedRef.id)
  expect(serialized).not.toContain(foreign.checking.id)
  expect(serialized).not.toContain('Foreign Checking')

  // Accounts are complete on every page, ordered by name then ID, with
  // duplicate names disambiguated and the archived account still present.
  for (const page of [page1, page2]) {
    expect(page.accounts.map(a => a.id)).toHaveLength(3)
    const sorted = [...page.accounts].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
    expect(page.accounts.map(a => a.id)).toEqual(sorted.map(a => a.id))
  }
  const scopedAccounts = new Map(page1.accounts.map(a => [a.id, a]))
  const scopedAccount = (id: string) => scopedAccounts.get(id) as {
    id: string; name: string; label: string; archived: boolean; currency: string
    rowCount: number; previous: boolean; suggested: boolean
  }
  expect(scopedAccount(checking.id)).toMatchObject({ name: 'Checking', archived: false, currency: 'USD', rowCount: 2 })
  expect(scopedAccount(checking.id).label).toContain('Checking')
  expect(scopedAccount(duplicate.id).label).toContain('Bank B')
  expect(scopedAccount(duplicate.id).label).not.toBe(scopedAccount(checking.id).label)
  expect(scopedAccount(archived.id)).toMatchObject({ archived: true, currency: 'EUR', rowCount: 1 })
  expect(scopedAccount(archived.id).label).toContain('Archived')

  // Suggestion evidence reuses previewScope for the requested range.
  const preview = await previewScope(prisma, userId, range, true)
  const previewById = new Map(preview.accounts.map(a => [a.id, a]))
  for (const scoped of page1.accounts) {
    if (!('label' in scoped)) throw new Error('scoped accounts must include labels')
    expect(scoped).toMatchObject({
      rowCount: previewById.get(scoped.id)?.rowCount,
      previous: previewById.get(scoped.id)?.previous,
      suggested: previewById.get(scoped.id)?.suggested,
    })
  }
  expect(page1.suggested).toMatchObject({
    periodStart: '2026-12-01', periodEnd: '2026-12-31', periodLabel: 'December 2026',
    accountIds: page1.accounts.flatMap(a => ('suggested' in a && a.suggested ? [a.id] : [])),
  })
  expect(page1.statusNote).toContain('get_review_status')
  expect(page1.discovery!.startHandoff).toMatchObject({ available: true, reviewPath: '/review?start=1' })

  // A foreign caller sees none of this scope.
  const foreignPage = await scopedOf(foreign.userId, { ...range, limit: 20 })
  expect(foreignPage.reviews.map(r => r.id)).toEqual([foreignReview.id])
  expect(JSON.stringify(foreignPage)).not.toContain(checking.id)

  // Zero matches is valid and still carries the requested suggestion dates.
  const empty = await scopedOf(userId, { periodStart: '2028-02-01', periodEnd: '2028-02-29', limit: 20 })
  expect(empty.reviews).toEqual([])
  expect(empty.discovery).toMatchObject({ matchCount: 0, nextCursor: null })
  expect(empty.suggested).toMatchObject({ periodStart: '2028-02-01', periodEnd: '2028-02-29', periodLabel: 'February 2028' })

  // Malformed scopes are rejected by the handler itself.
  await expect(scopedListReviewsTool(userId, { periodStart: '2026-13-01', periodEnd: '2026-12-31', limit: 20 }))
    .rejects.toThrow(/valid date range/)
  await expect(scopedListReviewsTool(userId, { periodStart: '2026-12-31', periodEnd: '2026-12-01', limit: 20 }))
    .rejects.toThrow(/on or after/)

  // Renaming an account changes the scoped digest, so a pre-rename cursor
  // restarts instead of paging a view that no longer exists.
  const fresh = await scopedOf(userId, { ...range, limit: 2 })
  await prisma.account.update({ where: { id: checking.id }, data: { name: 'Renamed Checking' } })
  await expect(scopedOf(userId, { ...range, limit: 2, cursor: fresh.discovery!.nextCursor! }))
    .rejects.toThrow('Restart this read without the cursor.')
})

// ── §6 evidence: exact rows, split/linked/locked, stale and foreign refs ───
it('returns exact group rows across pages with full totals, projects split/linked/locked flags without private fields, and refuses stale or foreign refs', async () => {
  const { userId, checking } = await makeOwner('personal')
  const review = await makeReview(userId, [checking.id])
  const groupRows = await Promise.all(['2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06']
    .map((date, i) => addRow(checking.id, date, 'Coffee Shop', `-${10 + i}.00`,
      i === 0 ? { notes: 'SECRET-NOTE-XYZ' } : {})))
  const splitRow = await prisma.transaction.create({ data: {
    accountId: checking.id, date: new Date('2026-12-07'), rawData: {}, description: 'Split Merchant',
    amount: '-30.00', duplicateHash: randomUUID(),
    splits: { create: [
      { userId, amount: '-20.00', sortOrder: 0 },
      { userId, amount: '-10.00', sortOrder: 1 },
    ] },
  } })
  const vendor = await prisma.vendor.create({ data: { userId, name: 'Linked Vendor' } })
  await prisma.bill.create({ data: {
    userId, vendorId: vendor.id, billNumber: 'B-LINKED', amount: '-30.00', source: 'MANUAL',
    issueDate: new Date('2026-12-07'), transactionId: splitRow.id,
  } })
  const lockedRow = await addRow(checking.id, '2026-12-09', 'Locked Merchant', '-50.00')
  await categorizedRow(userId, checking.id, '2026-12-10')

  const { items } = await queueItems(userId, review.id)
  const group = items.find(item => item.itemType === 'CATEGORY_GROUP')!
  const groupRef = { itemType: group.itemType, itemKey: group.itemKey, itemVersion: group.version }

  // Row pages carry the group's full entry count and signed total on every
  // page — never a page subtotal — in date-then-id order with no duplicates.
  const pages = []
  let cursor: string | undefined
  for (let page = 0; page < 3; page++) {
    const result = await itemOf(userId, { reviewId: review.id, ...groupRef, cursor, limit: 2 })
    pages.push(result)
    cursor = result.nextCursor ?? undefined
    expect(result.item).toMatchObject({ entryCount: 5, totalAmount: '-60.00', currency: 'USD', disposition: 'OPEN' })
    expect(result.item.handoff.available).toBe(true)
  }
  expect(pages.map(p => p.rows.length)).toEqual([2, 2, 1])
  expect(pages[2].nextCursor).toBeNull()
  expect(pages.flatMap(p => p.rows.map(r => r.id))).toEqual(groupRows.map(r => r.id))
  expect(pages[0].rows[0]).toMatchObject({
    date: '2026-12-02', description: 'Coffee Shop', amount: '-10.00', currency: 'USD',
    accountId: checking.id, accountLabel: 'Checking', category: null,
    locked: false, split: false, linked: false,
  })
  // The strict output schema already ran in itemOf; private bank text must
  // additionally never appear anywhere in the payload.
  expect(JSON.stringify(pages)).not.toContain('SECRET-NOTE-XYZ')
  expect(JSON.stringify(pages)).not.toContain('duplicateHash')

  // Split row shows its parent amount (never parent + children), and the
  // bill link surfaces as a flag only.
  const splitItem = items.find(item => item.rows.some(r => r.id === splitRow.id))!
  const splitDetail = await itemOf(userId, { reviewId: review.id, ...refOf({
    itemType: splitItem.itemType, itemKey: splitItem.itemKey, itemVersion: splitItem.version,
  }), limit: 25 })
  expect(splitDetail.rows).toHaveLength(1)
  expect(splitDetail.rows[0]).toMatchObject({
    id: splitRow.id, amount: '-30.00', split: true, linked: true, assignment: 'Split (2)',
  })
  expect(splitDetail.item.totalAmount).toBe('-30.00')

  // Locking the period (after every fixture write above) flips the locked
  // flag on fresh reads and invalidates the pre-lock item reference.
  await prisma.periodLock.create({ data: {
    userId, lockedThroughDate: new Date('2026-12-31'), reason: 'Fixture lock', source: 'SETTINGS',
  } })
  const afterLock = await itemsOf(userId, { reviewId: review.id, limit: 50 })
  const lockedItem = afterLock.items.find(item => item.label.includes('Locked Merchant'))!
  const lockedDetail = await itemOf(userId, { reviewId: review.id, ...refOf(lockedItem), limit: 25 })
  expect(lockedDetail.rows[0]).toMatchObject({ id: lockedRow.id, locked: true })
  await expect(itemOf(userId, { reviewId: review.id, ...groupRef, limit: 2 }))
    .rejects.toThrow(/This decision changed/)

  // Deferring with the current version mints a new Ref; the old one stays
  // stale and the new one resolves with the new disposition.
  const fresh = (await queueItems(userId, review.id)).items.find(item => item.itemKey === group.itemKey)!
  await setDisposition(userId, review.id, fresh.itemKey, fresh.itemType, fresh.version, 'DEFERRED')
  await expect(itemOf(userId, { reviewId: review.id, ...groupRef, limit: 2 }))
    .rejects.toThrow(/This decision changed/)
  const deferred = await itemOf(userId, { reviewId: review.id, ...refOf({
    itemType: fresh.itemType, itemKey: fresh.itemKey,
    itemVersion: (await itemsOf(userId, { reviewId: review.id, disposition: 'DEFERRED' })).items[0].itemVersion,
  }), limit: 2 })
  expect(deferred.item.disposition).toBe('DEFERRED')

  // Scope: foreign callers and same-owner wrong-review refs are both
  // indistinguishable from missing records — no probing across owners.
  const foreign = await makeOwner('personal')
  await expect(statusOf(foreign.userId, review.id)).rejects.toThrow('Record not found.')
  await expect(itemsOf(foreign.userId, { reviewId: review.id })).rejects.toThrow('Record not found.')
  await expect(itemOf(foreign.userId, { reviewId: review.id, ...groupRef })).rejects.toThrow('Record not found.')
  const otherReview = await makeReview(userId, [checking.id], '2026-11-01', '2026-11-30', { periodLabel: 'November 2026' })
  await expect(itemOf(userId, { reviewId: otherReview.id, ...groupRef })).rejects.toThrow('Record not found.')
})
