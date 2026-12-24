import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { PrismaClient } from '@/generated/prisma/client'
import {
  simulateReviewDecision,
  type PrepareRow,
  type ReviewDecisionAction,
  type ReviewPrepareSnapshot,
  type SimulateCategorizeResult,
  type SimulateResult,
} from './review-prepare'
import {
  applyReviewDecision,
  approveReviewConfirmation,
  buildReviewConfirmationBoundState,
  computeReviewApplyBindingHash,
  computeReviewApplyRequestHash,
  rejectReviewConfirmation,
  requestReviewConfirmation,
  reviewConfirmationApplyRefusal,
  REVIEW_CONFIRMATION_TTL_MS,
  type ReviewApplyBuild,
  type ReviewApplyCategorizePayload,
  type ReviewApplyDispositionPayload,
  type ReviewApplyInput as DomainApplyInput,
  type ReviewApplyOptions,
  type ReviewApplyRowFact,
} from './review-apply'

const mocks = vi.hoisted(() => ({
  setReviewItemTx: vi.fn(),
  previewCategoryGroup: vi.fn(),
  commitCategoryGroupTx: vi.fn(),
  createReceiptTx: vi.fn(),
}))

vi.mock('./review-service', () => ({ setReviewItemTx: mocks.setReviewItemTx }))
vi.mock('./category-batch', () => ({
  previewCategoryGroup: mocks.previewCategoryGroup,
  commitCategoryGroupTx: mocks.commitCategoryGroupTx,
}))
vi.mock('./receipts', async importOriginal => {
  const original = await importOriginal<typeof import('./receipts')>()
  return { ...original, createReceiptTx: mocks.createReceiptTx }
})

const now = new Date('2026-12-24T12:00:00.000Z')
const userId = 'user-1'
const clientId = 'client-1'
const categorise = { kind: 'CATEGORIZE', targetCategoryId: 'cat-1' } as const
const defer = { kind: 'SET_DISPOSITION', disposition: 'DEFERRED' } as const

function makeRow(over: Partial<PrepareRow> = {}): PrepareRow {
  return {
    id: 'r-1', date: '2026-12-01', amount: '-20.00', currency: 'USD',
    categoryId: null, categoryName: null, projectId: null, projectRole: null,
    assignmentUndecided: true, personalLines: 0,
    locked: false, split: false, linked: false, hasPendingSuggestion: false,
    accountId: 'acc-1',
    ...over,
  }
}

function makeSnapshot(
  overrides: Omit<Partial<ReviewPrepareSnapshot>, 'item' | 'targets'> & {
    item?: Partial<ReviewPrepareSnapshot['item']>
    targets?: Partial<ReviewPrepareSnapshot['targets']>
  } = {},
): ReviewPrepareSnapshot {
  const { item, targets, ...rest } = overrides
  return {
    reviewId: 'rev-1',
    preparedVersion: 'prep-1',
    readVersion: 'read-1',
    truncated: false,
    warning: null,
    storedStatus: 'IN_PROGRESS',
    liveStatus: 'IN_PROGRESS',
    canComplete: false,
    gapCount: 0,
    mismatchCount: 0,
    decisionCounts: { open: 2, deferred: 1, dismissed: 1, unresolved: 3 },
    businessType: 'freelance',
    activeAllocationRowIds: [],
    closes: [],
    ruleWinners: null,
    activeRuleCount: null,
    ...rest,
    item: {
      itemType: 'CATEGORY_GROUP',
      itemKey: 'group:USD:abc',
      itemVersion: 'v-1',
      disposition: 'OPEN',
      entryCount: 2,
      totalAmount: '-50.00',
      currency: 'USD',
      rows: [
        makeRow({ id: 'r-1', amount: '-20.00' }),
        makeRow({ id: 'r-2', date: '2026-12-02', amount: '-30.00' }),
      ],
      ...item,
    },
    targets: { category: { id: 'cat-1', name: 'Food' }, project: null, ...targets },
  }
}

function rowFactsFor(snapshot: ReviewPrepareSnapshot): ReviewApplyRowFact[] {
  return snapshot.item.rows.map(row => ({
    id: row.id,
    updatedAt: '2026-12-20T00:00:00.000Z',
    splitRevision: 0,
    amount: row.amount,
    currency: row.currency,
    categoryId: row.categoryId,
    projectId: row.projectId,
    accountId: row.accountId,
    locked: row.locked,
    split: row.split,
    linked: row.linked,
    personalLines: row.personalLines,
  }))
}

function makeBuild(
  action: ReviewDecisionAction,
  snapshot = makeSnapshot(),
): ReviewApplyBuild {
  const result = action.kind === 'SET_DISPOSITION'
    ? simulateReviewDecision(snapshot, action)
    : simulateReviewDecision(snapshot, action)
  return {
    view: {
      reviewId: snapshot.reviewId,
      preparedVersion: snapshot.preparedVersion,
      readVersion: snapshot.readVersion,
      evaluatedAt: '2026-12-24T12:00:00.000Z',
      truncated: snapshot.truncated,
      warning: snapshot.warning,
    },
    item: {
      itemType: snapshot.item.itemType,
      itemKey: snapshot.item.itemKey,
      itemVersion: snapshot.item.itemVersion,
      label: 'category group · 2 entries',
      reason: 'Same payee or similar description.',
      disposition: snapshot.item.disposition,
      entryCount: snapshot.item.entryCount,
      totalAmount: snapshot.item.totalAmount,
      currency: snapshot.item.currency,
      handoff: { available: true, reviewPath: '/review/rev-1', appUrl: 'https://backoffice.cv/review/rev-1' },
    },
    snapshot,
    result,
    rowFacts: rowFactsFor(snapshot),
  }
}

function bindingFor(build: ReviewApplyBuild) {
  return computeReviewApplyBindingHash({
    userId, oauthClientId: clientId, snapshot: build.snapshot, result: build.result, rowFacts: build.rowFacts,
  })
}

function storedConfirmation(build: ReviewApplyBuild, over: Record<string, unknown> = {}) {
  const dispose = build.result.action.kind === 'SET_DISPOSITION'
  return {
    id: 'conf-1',
    userId,
    reviewId: 'rev-1',
    clientId,
    clientName: 'Test client',
    status: 'APPROVED',
    itemType: 'CATEGORY_GROUP',
    itemKey: 'group:USD:abc',
    itemVersion: 'v-1',
    actionKind: dispose ? 'SET_DISPOSITION' : 'CATEGORIZE',
    disposition: dispose ? 'DEFERRED' : null,
    targetCategoryId: dispose ? null : 'cat-1',
    projectId: null,
    bindingHash: bindingFor(build),
    previewHash: build.result.previewHash,
    boundState: {},
    receiptId: null,
    expiresAt: new Date(now.getTime() + 5 * 60_000),
    approvedAt: new Date(now),
    consumedAt: null,
    createdAt: new Date(now),
    updatedAt: new Date(now),
    ...over,
  }
}

// ── Fake transaction client ─────────────────────────────────────────────────

interface FakeTx {
  reviewConfirmation: {
    create: ReturnType<typeof vi.fn>
    findFirst: ReturnType<typeof vi.fn>
    update: ReturnType<typeof vi.fn>
    updateMany: ReturnType<typeof vi.fn>
  }
  reviewReceipt: {
    findUnique: ReturnType<typeof vi.fn>
    create: ReturnType<typeof vi.fn>
    update: ReturnType<typeof vi.fn>
  }
  reviewItemState: { findUnique: ReturnType<typeof vi.fn> }
  $queryRaw: ReturnType<typeof vi.fn>
}

function makeFakeTx(confirmation: unknown) {
  const tx: FakeTx = {
    reviewConfirmation: {
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({
        id: 'conf-1', ...data,
      })),
      findFirst: vi.fn(async () => confirmation),
      update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({ ...(confirmation as object), ...data })),
      updateMany: vi.fn(async () => ({ count: 1 })),
    },
    reviewReceipt: {
      findUnique: vi.fn(async () => null),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({
        id: 'receipt-1', createdAt: new Date('2026-12-24T12:01:00.000Z'), ...data,
      })),
      update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({ id: 'receipt-1', ...data })),
    },
    reviewItemState: {
      findUnique: vi.fn(async () => ({ note: 'keep me' })),
    },
    $queryRaw: vi.fn(async () => [{ id: 'conf-1', acquired: true }]),
  }
  const db = { $transaction: async (run: (t: FakeTx) => Promise<unknown>) => run(tx) }
  return { tx, db: db as unknown as PrismaClient }
}

function makeOpts(build: ReviewApplyBuild, over: Partial<ReviewApplyOptions> = {}): ReviewApplyOptions {
  return {
    oauthClientId: clientId,
    clientName: 'Test client',
    buildSnapshot: vi.fn(async () => build),
    now,
    applyEnabled: true,
    pilotEnabled: true,
    ...over,
  }
}

const applyInput = (action: typeof defer | typeof categorise): DomainApplyInput => ({
  reviewId: 'rev-1',
  itemType: 'CATEGORY_GROUP',
  itemKey: 'group:USD:abc',
  itemVersion: 'v-1',
  action,
  confirmationId: 'conf-1',
  idempotencyKey: '11111111-2222-4333-8444-555555555555',
})

beforeEach(() => {
  vi.clearAllMocks()
  mocks.setReviewItemTx.mockResolvedValue({ disposition: 'DEFERRED', factsVersion: 'fv-1', note: 'keep me' })
  mocks.createReceiptTx.mockImplementation(async (
    _tx: unknown, _userId: string, _key: string, _hash: string, change: { summary: string },
  ) => ({ id: 'receipt-1', createdAt: new Date('2026-12-24T12:01:00.000Z'), summary: change.summary }))
})

// ── Binding hash ────────────────────────────────────────────────────────────

describe('computeReviewApplyBindingHash', () => {
  const build = makeBuild(categorise)
  const base = { userId, oauthClientId: clientId, snapshot: build.snapshot, result: build.result, rowFacts: build.rowFacts }

  it('is a deterministic 64-char hex fingerprint', () => {
    const hash = computeReviewApplyBindingHash(base)
    expect(hash).toMatch(/^[0-9a-f]{64}$/)
    expect(computeReviewApplyBindingHash(structuredClone(base))).toBe(hash)
  })

  it('ignores display-only differences outside the bound facts', () => {
    const relabelled = makeBuild(categorise)
    relabelled.view.evaluatedAt = '2030-01-01T00:00:00.000Z'
    relabelled.item.label = 'something else entirely'
    expect(computeReviewApplyBindingHash({
      userId, oauthClientId: clientId,
      snapshot: relabelled.snapshot, result: relabelled.result, rowFacts: relabelled.rowFacts,
    })).toBe(computeReviewApplyBindingHash(base))
  })

  const mutations: [string, (input: typeof base) => void][] = [
    ['owner', i => { i.userId = 'user-2' }],
    ['clientId', i => { i.oauthClientId = 'client-2' }],
    ['reviewId', i => { i.snapshot = { ...i.snapshot, reviewId: 'rev-2' } }],
    ['itemType', i => { i.snapshot = { ...i.snapshot, item: { ...i.snapshot.item, itemType: 'OUTLIER_TX' } } }],
    ['itemKey', i => { i.snapshot = { ...i.snapshot, item: { ...i.snapshot.item, itemKey: 'group:USD:xyz' } } }],
    ['itemVersion', i => { i.snapshot = { ...i.snapshot, item: { ...i.snapshot.item, itemVersion: 'v-9' } } }],
    ['preparedVersion', i => { i.snapshot = { ...i.snapshot, preparedVersion: 'prep-9' } }],
    ['readVersion', i => { i.snapshot = { ...i.snapshot, readVersion: 'read-9' } }],
    ['businessType', i => { i.snapshot = { ...i.snapshot, businessType: 'property' } }],
    ['previewHash', i => { i.result = { ...i.result, previewHash: '0'.repeat(64) } }],
    ['targetCategoryId', i => {
      i.result = { ...i.result, action: { ...i.result.action, targetCategoryId: 'cat-9' } } as SimulateResult
    }],
    ['targetCategoryName', i => {
      i.result = { ...i.result, action: { ...i.result.action, targetCategoryName: 'Travel' } } as SimulateResult
    }],
    ['targetProjectId', i => {
      i.result = { ...i.result, action: { ...i.result.action, projectId: 'proj-9' } } as SimulateResult
    }],
    ['targetProjectName', i => {
      i.result = { ...i.result, action: { ...i.result.action, targetProjectName: 'Project Nine' } } as SimulateResult
    }],
    ['countsBefore', i => { i.result = { ...i.result, decisionCountsBefore: { ...i.result.decisionCountsBefore, open: 9 } } }],
    ['countsAfter', i => { i.result = { ...i.result, decisionCountsAfter: { ...i.result.decisionCountsAfter, open: 9 } } }],
    ['liveStatusBefore', i => { i.result = { ...i.result, liveStatusBefore: 'COMPLETED' } }],
    ['liveStatusAfter', i => { i.result = { ...i.result, liveStatusAfter: 'COMPLETED' } }],
    ['canCompleteAfter', i => { i.result = { ...i.result, canCompleteAfter: true } }],
  ]
  for (const [name, mutate] of mutations) {
    it(`changes when ${name} changes`, () => {
      const input = structuredClone(base)
      mutate(input)
      expect(computeReviewApplyBindingHash(input)).not.toBe(computeReviewApplyBindingHash(base))
    })
  }

  const rowMutations: [string, Partial<ReviewApplyRowFact>][] = [
    ['updatedAt', { updatedAt: '2026-12-21T00:00:00.000Z' }],
    ['splitRevision', { splitRevision: 1 }],
    ['amount', { amount: '-21.00' }],
    ['currency', { currency: 'EUR' }],
    ['categoryId', { categoryId: 'cat-9' }],
    ['projectId', { projectId: 'proj-9' }],
    ['accountId', { accountId: 'acc-9' }],
    ['locked', { locked: true }],
    ['split', { split: true }],
    ['linked', { linked: true }],
    ['personalLines', { personalLines: 1 }],
  ]
  for (const [name, patch] of rowMutations) {
    it(`changes when a row's ${name} changes`, () => {
      const rowFacts = build.rowFacts.map((row, index) => index === 0 ? { ...row, ...patch } : row)
      expect(computeReviewApplyBindingHash({ ...base, rowFacts }))
        .not.toBe(computeReviewApplyBindingHash(base))
    })
  }

  it('changes with the disposition on the disposition branch', () => {
    const dBuild = makeBuild(defer)
    const opened = { ...dBuild.result, action: { kind: 'SET_DISPOSITION', disposition: 'OPEN' } } as SimulateResult
    const input = { userId, oauthClientId: clientId, snapshot: dBuild.snapshot, rowFacts: dBuild.rowFacts }
    expect(computeReviewApplyBindingHash({ ...input, result: opened }))
      .not.toBe(computeReviewApplyBindingHash({ ...input, result: dBuild.result }))
  })

  it('changes when the rule summary changes', () => {
    const withRules = (ruleCheck: SimulateCategorizeResult['ruleCheck']): SimulateResult => ({
      ...build.result, ruleCheck,
    })
    const ruleCheck: NonNullable<SimulateCategorizeResult['ruleCheck']> = {
      status: 'checked', activeRuleCount: 3, evaluatedCount: 2, matchedCount: 1,
      alignedCount: 0, conflictCount: 1,
      conflicts: [{
        ruleId: 'rule-1', ruleName: 'Coffee rule', priority: 10, categoryId: 'cat-9',
        categoryName: 'Travel', setsProject: false, projectId: null, projectName: null,
        setsPayee: false, count: 1, conflictKinds: ['category'],
      }],
      conflictsTruncated: false,
    }
    const hash = (result: SimulateResult) => computeReviewApplyBindingHash({ ...base, result })
    expect(hash(withRules(ruleCheck))).not.toBe(hash(build.result))
    expect(hash(withRules({ ...ruleCheck, activeRuleCount: 4 }))).not.toBe(hash(withRules(ruleCheck)))
    expect(hash(withRules({ ...ruleCheck, matchedCount: 2 }))).not.toBe(hash(withRules(ruleCheck)))
    expect(hash(withRules({ ...ruleCheck, conflictCount: 2 }))).not.toBe(hash(withRules(ruleCheck)))
    expect(hash(withRules({
      ...ruleCheck,
      conflicts: [{ ...ruleCheck.conflicts[0], count: 2 }],
    }))).not.toBe(hash(withRules(ruleCheck)))
    expect(hash(withRules({
      ...ruleCheck,
      conflicts: [{ ...ruleCheck.conflicts[0], conflictKinds: ['category', 'payee'] }],
    }))).not.toBe(hash(withRules(ruleCheck)))
  })
})

// ── Request hash canonicalisation ───────────────────────────────────────────

describe('computeReviewApplyRequestHash', () => {
  const base = {
    userId, oauthClientId: clientId, reviewId: 'rev-1', itemType: 'CATEGORY_GROUP' as const,
    itemKey: 'group:USD:abc', itemVersion: 'v-1', confirmationId: 'conf-1',
  }

  it('is stable regardless of JSON key order in the action', () => {
    const reversed = JSON.parse('{"targetCategoryId":"cat-1","kind":"CATEGORIZE"}') as typeof categorise
    expect(computeReviewApplyRequestHash({ ...base, action: reversed }))
      .toBe(computeReviewApplyRequestHash({ ...base, action: categorise }))
  })

  it('distinguishes categorize project set from unchanged', () => {
    const withProject = { kind: 'CATEGORIZE', targetCategoryId: 'cat-1', projectId: 'proj-1' } as const
    expect(computeReviewApplyRequestHash({ ...base, action: withProject }))
      .not.toBe(computeReviewApplyRequestHash({ ...base, action: categorise }))
    const otherProject = { ...withProject, projectId: 'proj-2' }
    expect(computeReviewApplyRequestHash({ ...base, action: otherProject }))
      .not.toBe(computeReviewApplyRequestHash({ ...base, action: withProject }))
  })

  it('binds confirmationId, clientId, owner and disposition', () => {
    const hash = computeReviewApplyRequestHash({ ...base, action: defer })
    expect(computeReviewApplyRequestHash({ ...base, action: defer, confirmationId: 'conf-2' })).not.toBe(hash)
    expect(computeReviewApplyRequestHash({ ...base, action: defer, oauthClientId: 'client-2' })).not.toBe(hash)
    expect(computeReviewApplyRequestHash({ ...base, action: defer, userId: 'user-2' })).not.toBe(hash)
    expect(computeReviewApplyRequestHash({
      ...base, action: { kind: 'SET_DISPOSITION', disposition: 'DISMISSED' },
    })).not.toBe(hash)
  })
})

// ── Confirmation predicates ─────────────────────────────────────────────────

describe('reviewConfirmationApplyRefusal', () => {
  const conf = (over: Record<string, unknown>) => ({
    status: 'APPROVED', expiresAt: new Date(now.getTime() + 60_000), clientId, ...over,
  }) as Parameters<typeof reviewConfirmationApplyRefusal>[0]

  it('allows an unexpired APPROVED confirmation for its client', () => {
    expect(reviewConfirmationApplyRefusal(conf({}), clientId, now)).toBeNull()
  })

  it.each([
    ['PENDING', 'This confirmation has not been approved in Backoffice.'],
    ['REJECTED', 'This confirmation was declined in Backoffice.'],
    ['CONSUMED', 'This confirmation has already been used.'],
    ['EXPIRED', 'This confirmation expired. Preview and request it again.'],
  ])('%s refuses with its message', (status, message) => {
    expect(reviewConfirmationApplyRefusal(conf({ status }), clientId, now)).toBe(message)
  })

  it('treats a past expiresAt as expired for PENDING and APPROVED', () => {
    const past = new Date(now.getTime() - 1)
    expect(reviewConfirmationApplyRefusal(conf({ expiresAt: past }), clientId, now))
      .toBe('This confirmation expired. Preview and request it again.')
    expect(reviewConfirmationApplyRefusal(conf({ status: 'PENDING', expiresAt: past }), clientId, now))
      .toBe('This confirmation expired. Preview and request it again.')
  })

  it('rejected/consumed refusal precedes expiry', () => {
    const past = new Date(now.getTime() - 1)
    expect(reviewConfirmationApplyRefusal(conf({ status: 'REJECTED', expiresAt: past }), clientId, now))
      .toBe('This confirmation was declined in Backoffice.')
    expect(reviewConfirmationApplyRefusal(conf({ status: 'CONSUMED', expiresAt: past }), clientId, now))
      .toBe('This confirmation has already been used.')
  })

  it('refuses another client only after status checks pass', () => {
    expect(reviewConfirmationApplyRefusal(conf({}), 'client-2', now))
      .toBe('This confirmation was issued to a different client. Request it again from this client.')
    expect(reviewConfirmationApplyRefusal(conf({ status: 'PENDING' }), 'client-2', now))
      .toBe('This confirmation has not been approved in Backoffice.')
  })
})

// ── Bound state ─────────────────────────────────────────────────────────────

describe('buildReviewConfirmationBoundState', () => {
  it('captures the approval-card facts for categorize', () => {
    const build = makeBuild(categorise)
    const state = buildReviewConfirmationBoundState(build) as Record<string, unknown>
    expect(state.entryCount).toBe(2)
    expect(state.currency).toBe('USD')
    expect(state.totalAmount).toBe('-50.00')
    expect(state.beforeCategories).toEqual([{ categoryId: null, categoryName: null, count: 2 }])
    expect(state.assignment).toEqual({ mode: 'unchanged' })
    expect(state.undecidedAssignmentCount).toBe(2)
    expect(state.ruleCheck).toBeNull()
    expect(state.rowFacts).toEqual(build.rowFacts)
  })

  it('captures before/after disposition for the disposition branch', () => {
    const state = buildReviewConfirmationBoundState(makeBuild(defer)) as Record<string, unknown>
    expect(state.before).toEqual({ disposition: 'OPEN' })
    expect(state.after).toEqual({ disposition: 'DEFERRED' })
  })
})

// ── Request ─────────────────────────────────────────────────────────────────

describe('requestReviewConfirmation', () => {
  it('creates one PENDING confirmation expiring in 10 minutes when ready', async () => {
    const build = makeBuild(defer)
    const { tx, db } = makeFakeTx(null)
    const result = await requestReviewConfirmation(db, userId, applyInput(defer), makeOpts(build))
    expect(result.confirmation).toEqual({
      confirmationId: 'conf-1', status: 'PENDING',
      expiresAt: new Date(now.getTime() + REVIEW_CONFIRMATION_TTL_MS).toISOString(),
    })
    expect(tx.reviewConfirmation.create).toHaveBeenCalledTimes(1)
    const data = tx.reviewConfirmation.create.mock.calls[0][0].data as Record<string, unknown>
    expect(data).toMatchObject({
      userId, reviewId: 'rev-1', clientId, status: 'PENDING',
      actionKind: 'SET_DISPOSITION', disposition: 'DEFERRED',
      bindingHash: bindingFor(build), previewHash: build.result.previewHash,
    })
    expect((data.expiresAt as Date).getTime() - now.getTime()).toBe(REVIEW_CONFIRMATION_TTL_MS)
  })

  it('refuses a not-ready decision with the first blocker and writes nothing', async () => {
    const snapshot = makeSnapshot({ item: { disposition: 'DEFERRED' } })
    const build = makeBuild(defer, snapshot)
    const { tx, db } = makeFakeTx(null)
    await expect(requestReviewConfirmation(db, userId, applyInput(defer), makeOpts(build)))
      .rejects.toThrow('This decision is already DEFERRED.')
    expect(tx.reviewConfirmation.create).not.toHaveBeenCalled()
  })

  it('fails closed without a verified OAuth client id', async () => {
    const { db } = makeFakeTx(null)
    await expect(requestReviewConfirmation(
      db, userId, applyInput(defer), makeOpts(makeBuild(defer), { oauthClientId: undefined }),
    )).rejects.toThrow('Could not verify the connecting client. Reconnect and try again.')
  })

  it('refuses while the review pilot is off', async () => {
    const { tx, db } = makeFakeTx(null)
    await expect(requestReviewConfirmation(
      db, userId, applyInput(defer), makeOpts(makeBuild(defer), { pilotEnabled: false }),
    )).rejects.toThrow('Backoffice Monthly Review approval is unavailable.')
    expect(tx.reviewConfirmation.create).not.toHaveBeenCalled()
  })
})

// ── Approve / reject ────────────────────────────────────────────────────────

describe('approveReviewConfirmation', () => {
  it('approves a PENDING confirmation when the binding still matches', async () => {
    const build = makeBuild(defer)
    const { tx, db } = makeFakeTx(storedConfirmation(build, { status: 'PENDING', approvedAt: null }))
    const approved = await approveReviewConfirmation(db, userId, 'conf-1', makeOpts(build)) as { status: string }
    expect(approved.status).toBe('APPROVED')
    expect(tx.reviewConfirmation.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: 'APPROVED' }),
    }))
  })

  it('refuses on drift and leaves the row PENDING', async () => {
    const build = makeBuild(defer)
    const drifted = { ...build, rowFacts: build.rowFacts.map((row, i) => i === 0 ? { ...row, amount: '-99.00' } : row) }
    const { tx, db } = makeFakeTx(storedConfirmation(build, { status: 'PENDING', approvedAt: null }))
    await expect(approveReviewConfirmation(db, userId, 'conf-1', makeOpts(drifted)))
      .rejects.toThrow('This decision changed since you approved it. Preview and request it again.')
    expect(tx.reviewConfirmation.update).not.toHaveBeenCalled()
  })

  it('refuses an expired PENDING confirmation', async () => {
    const build = makeBuild(defer)
    const expired = storedConfirmation(build, {
      status: 'PENDING', approvedAt: null, expiresAt: new Date(now.getTime() - 1000),
    })
    const { tx, db } = makeFakeTx(expired)
    await expect(approveReviewConfirmation(db, userId, 'conf-1', makeOpts(build)))
      .rejects.toThrow('This confirmation expired. Preview and request it again.')
    expect(tx.reviewConfirmation.update).not.toHaveBeenCalled()
  })

  it('masks a foreign confirmation id as not found', async () => {
    const { db } = makeFakeTx(null)
    await expect(approveReviewConfirmation(db, userId, 'conf-x', makeOpts(makeBuild(defer))))
      .rejects.toThrow('Record not found.')
  })
})

describe('rejectReviewConfirmation', () => {
  it('moves PENDING and APPROVED to REJECTED, idempotently', async () => {
    const build = makeBuild(defer)
    for (const status of ['PENDING', 'APPROVED']) {
      const { tx, db } = makeFakeTx(storedConfirmation(build, { status }))
      const rejected = await rejectReviewConfirmation(db, userId, 'conf-1') as { status: string }
      expect(rejected.status).toBe('REJECTED')
      expect(tx.reviewConfirmation.update).toHaveBeenCalledTimes(1)
    }
    const { tx, db } = makeFakeTx(storedConfirmation(build, { status: 'REJECTED' }))
    const rejected = await rejectReviewConfirmation(db, userId, 'conf-1') as { status: string }
    expect(rejected.status).toBe('REJECTED')
    expect(tx.reviewConfirmation.update).not.toHaveBeenCalled()
  })

  it('refuses to reject a CONSUMED confirmation', async () => {
    const build = makeBuild(defer)
    const { db } = makeFakeTx(storedConfirmation(build, { status: 'CONSUMED' }))
    await expect(rejectReviewConfirmation(db, userId, 'conf-1'))
      .rejects.toThrow('This confirmation has already been used.')
  })
})

// ── Apply ───────────────────────────────────────────────────────────────────

describe('applyReviewDecision', () => {
  it('applies an approved disposition, preserves the note, and writes a DISPOSITION_SET receipt', async () => {
    const build = makeBuild(defer)
    const { tx, db } = makeFakeTx(storedConfirmation(build, { status: 'APPROVED' }))
    const payload = await applyReviewDecision(db, userId, applyInput(defer), makeOpts(build))

    expect(mocks.setReviewItemTx).toHaveBeenCalledWith(expect.anything(), userId, 'rev-1', {
      itemKey: 'group:USD:abc', itemType: 'CATEGORY_GROUP', disposition: 'DEFERRED',
      version: 'v-1', note: 'keep me',
    })
    expect(mocks.createReceiptTx).toHaveBeenCalledTimes(1)
    const change = mocks.createReceiptTx.mock.calls[0][4] as { actionType: string; after: Record<string, unknown> }
    expect(change.actionType).toBe('DISPOSITION_SET')
    expect(change.after.mcpReceipt).toMatchObject({ receipt: { actionType: 'DISPOSITION_SET' } })
    expect(payload.receipt).toMatchObject({
      receiptId: 'receipt-1', confirmationId: 'conf-1', actionType: 'DISPOSITION_SET', replayed: false,
    })
    const dispositionPayload = payload as ReviewApplyDispositionPayload
    expect(dispositionPayload.before).toEqual({ disposition: 'OPEN' })
    expect(dispositionPayload.after).toEqual({ disposition: 'DEFERRED' })
    expect(dispositionPayload.affectedEntryCount).toBe(2)
    expect(tx.reviewConfirmation.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ status: 'APPROVED' }),
      data: expect.objectContaining({ status: 'CONSUMED' }),
    }))
    expect(tx.reviewConfirmation.update).toHaveBeenCalledWith(expect.objectContaining({
      data: { receiptId: 'receipt-1' },
    }))
    expect(tx.reviewReceipt.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        afterState: expect.objectContaining({
          mcpReceipt: expect.objectContaining({ receipt: expect.objectContaining({ receiptId: 'receipt-1' }) }),
        }),
      }),
    }))
  })

  it('applies an approved categorize through the category Tx core without offerRule', async () => {
    const build = makeBuild(categorise)
    const { tx, db } = makeFakeTx(storedConfirmation(build, { status: 'APPROVED' }))
    mocks.previewCategoryGroup.mockResolvedValue({
      previewVersion: 'pv-1',
      expectedVersions: {
        'r-1': { updatedAt: '2026-12-20T00:00:00.000Z', splitRevision: 0 },
        'r-2': { updatedAt: '2026-12-20T00:00:00.000Z', splitRevision: 0 },
      },
      blockedRows: [],
      excludedCount: 0,
    })
    mocks.commitCategoryGroupTx.mockResolvedValue({
      actionType: 'CATEGORY_BATCH_APPLY',
      reviewId: 'rev-1',
      targetIds: ['r-1', 'r-2'],
      summary: '2 entries · USD -50.00 → Food',
      before: { rows: [] },
      after: { targetCategoryId: 'cat-1' },
    })

    const payload = await applyReviewDecision(db, userId, applyInput(categorise), makeOpts(build))
    expect(mocks.previewCategoryGroup).toHaveBeenCalledWith(expect.anything(), userId, 'rev-1', {
      transactionIds: ['r-1', 'r-2'], targetCategoryId: 'cat-1',
    })
    const commitInput = mocks.commitCategoryGroupTx.mock.calls[0][3] as Record<string, unknown>
    expect('offerRule' in commitInput).toBe(false)
    expect(commitInput).toMatchObject({
      transactionIds: ['r-1', 'r-2'], targetCategoryId: 'cat-1', previewVersion: 'pv-1',
      idempotencyKey: '11111111-2222-4333-8444-555555555555',
    })
    const categorizePayload = payload as ReviewApplyCategorizePayload
    expect(categorizePayload.receipt.actionType).toBe('CATEGORY_BATCH_APPLY')
    expect(categorizePayload.affectedEntryCount).toBe(categorizePayload.entryCount)
    expect(categorizePayload.entryCount).toBe(2)
  })

  it('replays an identical retry from the stored receipt without domain writes', async () => {
    const build = makeBuild(defer)
    const first = makeFakeTx(storedConfirmation(build, { status: 'APPROVED' }))
    const payload = await applyReviewDecision(first.db, userId, applyInput(defer), makeOpts(build))
    const storedAfter = first.tx.reviewReceipt.update.mock.calls[0][0].data.afterState as Record<string, unknown>

    const builder = vi.fn(async () => build)
    const { tx, db } = makeFakeTx(storedConfirmation(build, { status: 'CONSUMED' }))
    tx.reviewReceipt.findUnique.mockResolvedValue({ id: 'receipt-1', afterState: storedAfter })
    const replayed = await applyReviewDecision(db, userId, applyInput(defer), makeOpts(build, { buildSnapshot: builder }))
    expect(replayed.receipt).toMatchObject({ receiptId: 'receipt-1', replayed: true })
    expect(replayed).toEqual({ ...payload, receipt: { ...payload.receipt, replayed: true } })
    expect(builder).not.toHaveBeenCalled()
    expect(mocks.setReviewItemTx).toHaveBeenCalledTimes(1)
    expect(tx.reviewConfirmation.updateMany).not.toHaveBeenCalled()
  })

  it('refuses the same idempotency key for a different change', async () => {
    const build = makeBuild(defer)
    const { tx, db } = makeFakeTx(null)
    tx.reviewReceipt.findUnique.mockResolvedValue({
      id: 'receipt-1', afterState: { requestHash: 'different', mcpReceipt: {} },
    })
    await expect(applyReviewDecision(db, userId, applyInput(defer), makeOpts(build)))
      .rejects.toThrow('This idempotency key was already used for a different change.')
    expect(mocks.setReviewItemTx).not.toHaveBeenCalled()
  })

  it.each([
    ['PENDING', {}, 'This confirmation has not been approved in Backoffice.'],
    ['REJECTED', {}, 'This confirmation was declined in Backoffice.'],
    ['CONSUMED', {}, 'This confirmation has already been used.'],
    ['APPROVED', { clientId: 'client-2' }, 'This confirmation was issued to a different client. Request it again from this client.'],
    ['APPROVED', { expiresAt: new Date(now.getTime() - 1000) }, 'This confirmation expired. Preview and request it again.'],
  ])('refuses apply while confirmation is %s with no writes', async (status, over, message) => {
    const build = makeBuild(defer)
    const { tx, db } = makeFakeTx(storedConfirmation(build, { status, ...over }))
    await expect(applyReviewDecision(db, userId, applyInput(defer), makeOpts(build)))
      .rejects.toThrow(message as string)
    expect(tx.reviewConfirmation.updateMany).not.toHaveBeenCalled()
    expect(mocks.setReviewItemTx).not.toHaveBeenCalled()
    expect(mocks.createReceiptTx).not.toHaveBeenCalled()
  })

  it('refuses when the input disagrees with the stored confirmation', async () => {
    const build = makeBuild(defer)
    const { tx, db } = makeFakeTx(storedConfirmation(build, { disposition: 'DISMISSED' }))
    await expect(applyReviewDecision(db, userId, applyInput(defer), makeOpts(build)))
      .rejects.toThrow('This confirmation does not match the requested change. Preview and request it again.')
    expect(tx.reviewConfirmation.updateMany).not.toHaveBeenCalled()
  })

  it('refuses when facts changed since approval and leaves the confirmation APPROVED', async () => {
    const build = makeBuild(defer)
    const drifted = { ...build, rowFacts: build.rowFacts.map((row, i) => i === 0 ? { ...row, splitRevision: 3 } : row) }
    const { tx, db } = makeFakeTx(storedConfirmation(build, { status: 'APPROVED' }))
    await expect(applyReviewDecision(db, userId, applyInput(defer), makeOpts(drifted)))
      .rejects.toThrow('This decision changed since you approved it. Preview and request it again.')
    expect(tx.reviewConfirmation.updateMany).not.toHaveBeenCalled()
    expect(mocks.setReviewItemTx).not.toHaveBeenCalled()
    expect(mocks.createReceiptTx).not.toHaveBeenCalled()
  })

  it('fails closed when apply is disabled or the client is unverifiable, before any DB work', async () => {
    const build = makeBuild(defer)
    const { tx, db } = makeFakeTx(storedConfirmation(build, {}))
    await expect(applyReviewDecision(db, userId, applyInput(defer), makeOpts(build, { applyEnabled: false })))
      .rejects.toThrow('Monthly Review apply is disabled.')
    await expect(applyReviewDecision(db, userId, applyInput(defer), makeOpts(build, { oauthClientId: '  ' })))
      .rejects.toThrow('Could not verify the connecting client. Reconnect and try again.')
    expect(tx.reviewReceipt.findUnique).not.toHaveBeenCalled()
  })
})
