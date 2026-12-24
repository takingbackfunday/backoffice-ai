import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DomainError } from '@/lib/domain/errors'
import {
  applyReviewDecisionTool, buildReviewApplySnapshot, mcpReviewApplyEnabled, requestReviewConfirmationTool,
} from './review-apply'
import {
  applyReviewDecisionOutputSchema, requestReviewConfirmationOutputSchema,
} from './review-apply-schemas'
import { UNVERIFIED_CLIENT_MESSAGE } from './tool-context'

const mocks = vi.hoisted(() => {
  class FinanceInputError extends Error {}
  const tx = {
    category: {
      findFirst: vi.fn(), create: vi.fn(), update: vi.fn(), updateMany: vi.fn(),
      delete: vi.fn(), deleteMany: vi.fn(), upsert: vi.fn(),
    },
    allocationSet: {
      findMany: vi.fn(), create: vi.fn(), update: vi.fn(), updateMany: vi.fn(),
      delete: vi.fn(), deleteMany: vi.fn(), upsert: vi.fn(),
    },
    taxClose: {
      findMany: vi.fn(), create: vi.fn(), update: vi.fn(), updateMany: vi.fn(),
      delete: vi.fn(), deleteMany: vi.fn(), upsert: vi.fn(),
    },
  }
  return {
    FinanceInputError,
    tx,
    transaction: vi.fn(),
    snapshot: vi.fn(),
    prepareReview: vi.fn(),
    assignmentUndecided: vi.fn((row: { undecided?: boolean }) => row.undecided === true),
    resolveTarget: vi.fn(),
    checkReviewRules: vi.fn(),
    rulesEnabled: vi.fn(() => false),
    pilotEnabled: vi.fn(() => true),
    businessType: vi.fn(),
    handoff: vi.fn((reviewId?: string, itemKey?: string) => ({
      available: true,
      reviewPath: itemKey ? `/review/${reviewId}?item=${encodeURIComponent(itemKey)}` : `/review/${reviewId}`,
    })),
    domainRequest: vi.fn(),
    domainApply: vi.fn(),
  }
})

vi.mock('@/lib/prisma', () => ({ prisma: { $transaction: mocks.transaction } }))
vi.mock('./finance-data', () => ({ FinanceInputError: mocks.FinanceInputError }))
vi.mock('@/lib/domain/review-service', () => ({ reviewReadSnapshot: mocks.snapshot }))
vi.mock('@/lib/domain/review-grouping', () => ({
  prepareReview: mocks.prepareReview,
  assignmentUndecided: mocks.assignmentUndecided,
}))
vi.mock('@/lib/domain/broad-batch', () => ({ resolveTarget: mocks.resolveTarget }))
vi.mock('@/lib/domain/review-rules', () => ({ checkReviewRules: mocks.checkReviewRules }))
vi.mock('@/lib/domain/review-pilot', () => ({
  reviewRulesEnabled: mocks.rulesEnabled,
  reviewPilotEnabled: mocks.pilotEnabled,
}))
vi.mock('@/lib/business-type', () => ({ getUserBusinessType: mocks.businessType }))
vi.mock('./review-handoff', () => ({ reviewHandoff: mocks.handoff }))
vi.mock('@/lib/domain/review-apply', () => ({
  requestReviewConfirmation: mocks.domainRequest,
  applyReviewDecision: mocks.domainApply,
}))

const userId = 'user-1'
const toolContext = { oauthClientId: 'client-verified-1', clientName: 'Test client', clientVersion: '1.0.0' }
const idempotencyKey = '11111111-2222-4333-8444-555555555555'

function snapshotRow(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    date: '2026-12-01',
    description: `Entry ${id}`,
    amount: '-20.00',
    currency: 'USD',
    accountId: 'acc-1',
    accountLabel: 'Checking',
    category: null,
    assignment: 'Unassigned',
    locked: false,
    split: false,
    linked: false,
    version: { updatedAt: '2026-12-01T00:00:00.000Z', splitRevision: 0 },
    ...overrides,
  }
}

function makeSnapshot(overrides: Record<string, unknown> = {}) {
  const item = {
    itemType: 'CATEGORY_GROUP',
    itemKey: 'group:1',
    itemVersion: 'v-group',
    label: 'category group · Entry r-1 · 2 entries',
    reason: 'Same payee or similar description.',
    disposition: 'OPEN',
    entryCount: 2,
    totalAmount: '-50.00',
    currency: 'USD',
    rows: [
      snapshotRow('r-1'),
      snapshotRow('r-2', { date: '2026-12-02', amount: '-30.00', locked: true }),
    ],
  }
  return {
    evaluatedAt: '2026-12-24T00:00:00.000Z',
    reviewId: 'rev-1',
    preparedVersion: 'prep-1',
    readVersion: 'read-1',
    storedStatus: 'IN_PROGRESS',
    liveStatus: 'IN_PROGRESS',
    decisionCounts: { open: 2, deferred: 1, dismissed: 1, unresolved: 3 },
    gapCount: 0,
    mismatchCount: 0,
    canComplete: false,
    truncated: false,
    warning: null,
    items: [item],
    ...overrides,
  }
}

function bankRecord(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    accountId: 'acc-9',
    categoryId: 'cat-old',
    categoryRef: { name: 'Old category' },
    category: null,
    projectId: 'proj-old',
    project: { accountingRole: 'STANDARD' },
    invoicePaymentSuggestions: [{ id: 'sug-1' }],
    updatedAt: new Date('2026-12-20T00:00:00.000Z'),
    splitRevision: 3,
    undecided: true,
    ...overrides,
  }
}

function queuePrepared(rows: ReturnType<typeof bankRecord>[], businessType = 'freelance', firstPersonalLines = 1) {
  return {
    businessType,
    rows,
    queue: {
      groups: [{
        itemType: 'CATEGORY_GROUP',
        itemKey: 'group:1',
        rows: rows.map((row, index) => ({ id: row.id, personalLines: index === 0 ? firstPersonalLines : 0 })),
      }],
      exceptions: [],
      undecided: [],
    },
  }
}

const dispositionInput = {
  reviewId: 'rev-1', itemType: 'CATEGORY_GROUP', itemKey: 'group:1', itemVersion: 'v-group',
  action: { kind: 'SET_DISPOSITION', disposition: 'DEFERRED' },
} as const

const categorizeInput = {
  reviewId: 'rev-1', itemType: 'CATEGORY_GROUP', itemKey: 'group:1', itemVersion: 'v-group',
  action: { kind: 'CATEGORIZE', targetCategoryId: 'cat-1' },
} as const

const applyInput = { ...dispositionInput, confirmationId: 'conf-1', idempotencyKey }

function queueSnapshot(overrides: Record<string, unknown> = {}) {
  mocks.snapshot.mockResolvedValue(makeSnapshot(overrides))
}

/** Domain stub that runs the real builder adapter, then mints a confirmation. */
function domainRequestViaBuilder() {
  mocks.domainRequest.mockImplementation(async (
    _db: unknown, uid: string, input: unknown, opts: { buildSnapshot: (tx: unknown, u: string, i: unknown) => Promise<unknown> },
  ) => {
    void _db
    const build = await opts.buildSnapshot(mocks.tx, uid, input) as Record<string, unknown>
    return {
      ...build,
      confirmation: {
        confirmationId: 'conf-1',
        status: 'PENDING',
        expiresAt: '2026-12-24T10:10:00.000Z',
      },
    }
  })
}

function applyPayload(overrides: Record<string, unknown> = {}) {
  return {
    reviewId: 'rev-1',
    preparedVersion: 'prep-1',
    readVersion: 'read-1',
    evaluatedAt: '2026-12-24T00:00:00.000Z',
    truncated: false,
    warning: null,
    action: { kind: 'SET_DISPOSITION', disposition: 'DEFERRED' },
    item: {
      itemType: 'CATEGORY_GROUP',
      itemKey: 'group:1',
      itemVersion: 'v-group',
      label: 'category group · Entry r-1 · 2 entries',
      reason: 'Same payee or similar description.',
      disposition: 'OPEN',
      entryCount: 2,
      totalAmount: '-50.00',
      currency: 'USD',
      handoff: { available: true, reviewPath: '/review/rev-1?item=group%3A1' },
    },
    before: { disposition: 'OPEN' },
    after: { disposition: 'DEFERRED' },
    affectedEntryCount: 2,
    currency: 'USD',
    totalAmount: '-50.00',
    decisionCountsBefore: { open: 2, deferred: 1, dismissed: 1, unresolved: 3 },
    decisionCountsAfter: { open: 1, deferred: 2, dismissed: 1, unresolved: 3 },
    liveStatusBefore: 'IN_PROGRESS',
    liveStatusAfter: 'IN_PROGRESS',
    canCompleteBefore: false,
    canCompleteAfter: false,
    receipt: {
      receiptId: 'receipt-1',
      confirmationId: 'conf-1',
      idempotencyKey,
      actionType: 'DISPOSITION_SET',
      summary: 'Disposition set to DEFERRED for 2 entries.',
      appliedAt: '2026-12-24T00:05:00.000Z',
      replayed: false,
    },
    ...overrides,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubEnv('MCP_REVIEW_HANDOFF_ENABLED', '1')
  vi.stubEnv('MCP_REVIEW_READS_ENABLED', '1')
  vi.stubEnv('MCP_REVIEW_PREPARE_ENABLED', '1')
  vi.stubEnv('MCP_REVIEW_APPLY_ENABLED', '1')
  vi.stubEnv('MCP_RESOURCE_URL', 'https://backoffice.cv')
  mocks.rulesEnabled.mockReturnValue(false)
  mocks.pilotEnabled.mockReturnValue(true)
  mocks.businessType.mockResolvedValue('freelance')
  mocks.assignmentUndecided.mockImplementation((row: { undecided?: boolean }) => row.undecided === true)
  mocks.tx.category.findFirst.mockResolvedValue({ id: 'cat-1', name: 'Food' })
  mocks.tx.allocationSet.findMany.mockResolvedValue([])
  mocks.tx.taxClose.findMany.mockResolvedValue([])
  queueSnapshot()
  // Default prepared records: r-1 carries real category/project/version facts.
  mocks.prepareReview.mockResolvedValue(queuePrepared([
    bankRecord('r-1'),
    bankRecord('r-2', { undecided: false, categoryId: null, categoryRef: null, projectId: null, project: null, invoicePaymentSuggestions: [] }),
  ]))
})

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('mcpReviewApplyEnabled gate', () => {
  it('requires H+R+P+A together', () => {
    expect(mcpReviewApplyEnabled()).toBe(true)
    vi.stubEnv('MCP_REVIEW_APPLY_ENABLED', undefined)
    expect(mcpReviewApplyEnabled()).toBe(false)
    vi.stubEnv('MCP_REVIEW_APPLY_ENABLED', '1')
    vi.stubEnv('MCP_REVIEW_PREPARE_ENABLED', undefined)
    expect(mcpReviewApplyEnabled()).toBe(false)
  })

  it('fails both handlers closed with nothing written when A is off', async () => {
    vi.stubEnv('MCP_REVIEW_APPLY_ENABLED', undefined)
    await expect(requestReviewConfirmationTool(userId, dispositionInput, toolContext))
      .rejects.toMatchObject({ message: 'Monthly Review apply is disabled.' })
    await expect(applyReviewDecisionTool(userId, applyInput, toolContext))
      .rejects.toMatchObject({ message: 'Monthly Review apply is disabled.' })
    expect(mocks.domainRequest).not.toHaveBeenCalled()
    expect(mocks.domainApply).not.toHaveBeenCalled()
    expect(mocks.snapshot).not.toHaveBeenCalled()
  })

  it('fails both handlers closed when the verified OAuth client id is missing (before DB work)', async () => {
    for (const context of [{}, { oauthClientId: null }, { oauthClientId: '   ', clientId: 'client-alias' }]) {
      await expect(requestReviewConfirmationTool(userId, dispositionInput, context))
        .rejects.toMatchObject({ message: UNVERIFIED_CLIENT_MESSAGE })
      await expect(applyReviewDecisionTool(userId, applyInput, context))
        .rejects.toMatchObject({ message: UNVERIFIED_CLIENT_MESSAGE })
    }
    expect(mocks.domainRequest).not.toHaveBeenCalled()
    expect(mocks.domainApply).not.toHaveBeenCalled()
    expect(mocks.snapshot).not.toHaveBeenCalled()
  })

  it('accepts the clientId alias when oauthClientId is absent (tool-context contract)', async () => {
    mocks.domainApply.mockResolvedValue(applyPayload())
    await applyReviewDecisionTool(userId, applyInput, { clientId: 'client-alias-1' })
    expect(mocks.domainApply.mock.calls[0][3]).toMatchObject({ oauthClientId: 'client-alias-1' })
  })
})

describe('buildReviewApplySnapshot · SET_DISPOSITION enrichment', () => {
  it('enriches rows and returns rowFacts merged by ID from prepareReview records', async () => {
    const build = await buildReviewApplySnapshot(mocks.tx as never, userId, dispositionInput)
    expect(mocks.prepareReview).toHaveBeenCalledWith(mocks.tx, userId, 'rev-1')
    expect(build.view).toEqual({
      reviewId: 'rev-1',
      preparedVersion: 'prep-1',
      readVersion: 'read-1',
      evaluatedAt: '2026-12-24T00:00:00.000Z',
      truncated: false,
      warning: null,
    })
    expect(build.snapshot.item.rows).toEqual([
      expect.objectContaining({
        id: 'r-1', categoryId: 'cat-old', categoryName: 'Old category',
        projectId: 'proj-old', projectRole: 'STANDARD', personalLines: 1,
        accountId: 'acc-9', hasPendingSuggestion: true, assignmentUndecided: true,
      }),
      expect.objectContaining({
        id: 'r-2', categoryId: null, projectId: null, personalLines: 0,
        accountId: 'acc-9', locked: true,
      }),
    ])
    // Row facts follow snapshot order and carry record versions over the
    // snapshot row versions; flags come from the snapshot rows.
    expect(build.rowFacts).toEqual([
      {
        id: 'r-1', updatedAt: '2026-12-20T00:00:00.000Z', splitRevision: 3,
        amount: '-20.00', currency: 'USD', categoryId: 'cat-old', projectId: 'proj-old',
        accountId: 'acc-9', locked: false, split: false, linked: false, personalLines: 1,
      },
      {
        id: 'r-2', updatedAt: '2026-12-20T00:00:00.000Z', splitRevision: 3,
        amount: '-30.00', currency: 'USD', categoryId: null, projectId: null,
        accountId: 'acc-9', locked: true, split: false, linked: false, personalLines: 0,
      },
    ])
    expect(build.result.ready).toBe(true)
    expect(mocks.tx.category.findFirst).not.toHaveBeenCalled()
    expect(mocks.checkReviewRules).not.toHaveBeenCalled()
  })

  it('falls back to snapshot row versions when records lack version fields', async () => {
    mocks.prepareReview.mockResolvedValue(queuePrepared([
      bankRecord('r-1', { updatedAt: undefined, splitRevision: undefined }),
      bankRecord('r-2', { updatedAt: undefined, splitRevision: undefined }),
    ]))
    const build = await buildReviewApplySnapshot(mocks.tx as never, userId, dispositionInput)
    expect(build.rowFacts[0]).toMatchObject({
      updatedAt: '2026-12-01T00:00:00.000Z', splitRevision: 0,
    })
  })

  it('masks a missing item and rejects a stale itemVersion (M3 messages)', async () => {
    await expect(buildReviewApplySnapshot(mocks.tx as never, userId, {
      ...dispositionInput, itemKey: 'tx:nope', itemType: 'OUTLIER_TX',
    })).rejects.toMatchObject({ message: 'Record not found.' })
    await expect(buildReviewApplySnapshot(mocks.tx as never, userId, {
      ...dispositionInput, itemVersion: 'v-old',
    })).rejects.toMatchObject({ message: 'This decision changed. Call list_review_items again.' })
  })
})

describe('buildReviewApplySnapshot · CATEGORIZE', () => {
  it('resolves targets first, enriches, and simulates the whole item', async () => {
    const item = { ...makeSnapshot().items[0], rows: [snapshotRow('r-1'), snapshotRow('r-2', { date: '2026-12-02', amount: '-30.00' })] }
    queueSnapshot({ items: [item] })
    mocks.prepareReview.mockResolvedValue(queuePrepared([
      bankRecord('r-1', { categoryId: null, categoryRef: null, projectId: null, project: null, invoicePaymentSuggestions: [] }),
      bankRecord('r-2', { categoryId: null, categoryRef: null, projectId: null, project: null, invoicePaymentSuggestions: [], undecided: false }),
    ], 'freelance', 0))
    const build = await buildReviewApplySnapshot(mocks.tx as never, userId, categorizeInput)
    expect(mocks.tx.category.findFirst).toHaveBeenCalledWith({
      where: { id: 'cat-1', userId }, select: { id: true, name: true },
    })
    expect(mocks.prepareReview).toHaveBeenCalledWith(mocks.tx, userId, 'rev-1')
    expect(build.result).toMatchObject({
      ready: true,
      entryCount: 2, eligibleCount: 2, blockedCount: 0, excludedCount: 0,
      action: {
        kind: 'CATEGORIZE', targetCategoryId: 'cat-1', targetCategoryName: 'Food',
        projectId: null, targetProjectName: null,
      },
    })
    expect(build.rowFacts.map(row => row.id)).toEqual(['r-1', 'r-2'])
    expect(build.snapshot.targets).toEqual({ category: { id: 'cat-1', name: 'Food' }, project: null })
  })

  it('masks a foreign category before any enrichment query', async () => {
    mocks.tx.category.findFirst.mockResolvedValue(null)
    await expect(buildReviewApplySnapshot(mocks.tx as never, userId, categorizeInput))
      .rejects.toMatchObject({ message: 'Record not found.' })
    expect(mocks.prepareReview).not.toHaveBeenCalled()
  })

  it('rejects a project target for personal accounts before enrichment', async () => {
    mocks.businessType.mockResolvedValue('personal')
    await expect(buildReviewApplySnapshot(mocks.tx as never, userId, {
      ...categorizeInput,
      action: { kind: 'CATEGORIZE', targetCategoryId: 'cat-1', projectId: 'proj-1' },
    })).rejects.toMatchObject({
      message: 'Only property and freelance accounts can assign a project with a category.',
    })
    expect(mocks.resolveTarget).not.toHaveBeenCalled()
    expect(mocks.prepareReview).not.toHaveBeenCalled()
  })

  it('resolves an owned project target and binds it into the snapshot', async () => {
    mocks.prepareReview.mockResolvedValue(queuePrepared([
      bankRecord('r-1', { invoicePaymentSuggestions: [] }),
      bankRecord('r-2', { undecided: false, invoicePaymentSuggestions: [] }),
    ], 'freelance', 0))
    mocks.resolveTarget.mockResolvedValue({
      projectId: 'proj-1', name: 'Client A', role: 'STANDARD', project: { id: 'proj-1' },
    })
    const build = await buildReviewApplySnapshot(mocks.tx as never, userId, {
      ...categorizeInput,
      action: { kind: 'CATEGORIZE', targetCategoryId: 'cat-1', projectId: 'proj-1' },
    })
    expect(mocks.resolveTarget).toHaveBeenCalledWith(mocks.tx, userId, 'freelance', 'proj-1')
    expect(build.snapshot.targets.project).toEqual({
      projectId: 'proj-1', name: 'Client A', role: 'STANDARD',
    })
    expect(build.result.action).toMatchObject({ projectId: 'proj-1', targetProjectName: 'Client A' })
  })
})

describe('requestReviewConfirmationTool', () => {
  it('returns the ready preview branch plus a PENDING confirmation with a confirm handoff (disposition)', async () => {
    // Unlocked fixture rows so the disposition preview is ready.
    const item = { ...makeSnapshot().items[0], rows: [snapshotRow('r-1'), snapshotRow('r-2', { date: '2026-12-02', amount: '-30.00' })] }
    queueSnapshot({ items: [item] })
    domainRequestViaBuilder()
    const result = await requestReviewConfirmationTool(userId, dispositionInput, toolContext)
    expect(mocks.domainRequest).toHaveBeenCalledTimes(1)
    const [db, uid, input, opts] = mocks.domainRequest.mock.calls[0]
    expect(uid).toBe(userId)
    expect(input).toEqual(dispositionInput)
    expect(opts).toMatchObject({
      oauthClientId: 'client-verified-1',
      clientName: 'Test client',
      applyEnabled: true,
    })
    expect(opts.buildSnapshot).toBe(buildReviewApplySnapshot)
    expect(db).toBeDefined()
    expect(requestReviewConfirmationOutputSchema.parse(result)).toEqual(result)
    expect(result).toMatchObject({
      ready: true,
      action: { kind: 'SET_DISPOSITION', disposition: 'DEFERRED' },
      before: { disposition: 'OPEN' },
      after: { disposition: 'DEFERRED' },
      confirmation: {
        confirmationId: 'conf-1',
        status: 'PENDING',
        expiresAt: '2026-12-24T10:10:00.000Z',
      },
    })
    const itemOut = (result as { item: { handoff: { reviewPath?: string; appUrl?: string } } }).item
    expect(itemOut.handoff.reviewPath).toBe('/review/rev-1?item=group%3A1&confirm=conf-1')
    expect(itemOut.handoff.appUrl).toBe('https://backoffice.cv/review/rev-1?item=group%3A1&confirm=conf-1')
    // The builder internals (snapshot/rowFacts) never cross the MCP boundary.
    expect(result).not.toHaveProperty('snapshot')
    expect(result).not.toHaveProperty('rowFacts')
  })

  it('returns the categorize branch plus confirmation and validates against the output schema', async () => {
    const item = { ...makeSnapshot().items[0], rows: [snapshotRow('r-1'), snapshotRow('r-2', { date: '2026-12-02', amount: '-30.00' })] }
    queueSnapshot({ items: [item] })
    mocks.prepareReview.mockResolvedValue(queuePrepared([
      bankRecord('r-1', { categoryId: null, categoryRef: null, projectId: null, project: null, invoicePaymentSuggestions: [] }),
      bankRecord('r-2', { categoryId: null, categoryRef: null, projectId: null, project: null, invoicePaymentSuggestions: [], undecided: false }),
    ], 'freelance', 0))
    domainRequestViaBuilder()
    const result = await requestReviewConfirmationTool(userId, categorizeInput, toolContext)
    expect(requestReviewConfirmationOutputSchema.parse(result)).toEqual(result)
    expect(result).toMatchObject({
      ready: true,
      entryCount: 2, eligibleCount: 2, blockedCount: 0, excludedCount: 0,
      confirmation: { confirmationId: 'conf-1', status: 'PENDING' },
    })
    const itemOut = (result as { item: { handoff: { reviewPath?: string } } }).item
    expect(itemOut.handoff.reviewPath).toContain('&confirm=conf-1')
    expect(result).not.toHaveProperty('snapshot')
    expect(result).not.toHaveProperty('rowFacts')
  })

  it('converts a domain refusal (not-ready first blocker) to FinanceInputError with its message', async () => {
    mocks.domainRequest.mockRejectedValue(new DomainError('This decision is already DEFERRED.'))
    await expect(requestReviewConfirmationTool(userId, dispositionInput, toolContext))
      .rejects.toMatchObject({ message: 'This decision is already DEFERRED.' })
    await expect(requestReviewConfirmationTool(userId, dispositionInput, toolContext))
      .rejects.toBeInstanceOf(mocks.FinanceInputError)
  })

  it('passes a null clientName when the registrar supplied none (display only)', async () => {
    mocks.domainApply.mockResolvedValue(applyPayload())
    domainRequestViaBuilder()
    await requestReviewConfirmationTool(userId, dispositionInput, { oauthClientId: 'client-1' })
    expect(mocks.domainRequest.mock.calls[0][3]).toMatchObject({ clientName: null })
  })
})

describe('applyReviewDecisionTool', () => {
  it('wires the verified client id, client name and full apply input to the domain and returns its payload', async () => {
    const payload = applyPayload()
    mocks.domainApply.mockResolvedValue(payload)
    const result = await applyReviewDecisionTool(userId, applyInput, toolContext)
    expect(result).toBe(payload)
    expect(applyReviewDecisionOutputSchema.parse(result)).toEqual(result)
    const [db, uid, input, opts] = mocks.domainApply.mock.calls[0]
    expect(db).toBeDefined()
    expect(uid).toBe(userId)
    expect(input).toEqual(applyInput)
    expect(opts).toMatchObject({
      oauthClientId: 'client-verified-1',
      clientName: 'Test client',
      applyEnabled: true,
    })
    expect(opts.buildSnapshot).toBe(buildReviewApplySnapshot)
  })

  it('converts domain refusals (declined / expired / other client / conflict) verbatim', async () => {
    for (const message of [
      'This confirmation has not been approved in Backoffice.',
      'This confirmation was declined in Backoffice.',
      'This confirmation expired. Preview and request it again.',
      'This confirmation has already been used.',
      'This confirmation was issued to a different client. Request it again from this client.',
      'This confirmation does not match the requested change. Preview and request it again.',
      'This decision changed since you approved it. Preview and request it again.',
      'This idempotency key was already used for a different change.',
      'Record not found.',
    ]) {
      mocks.domainApply.mockRejectedValueOnce(new DomainError(message))
      await expect(applyReviewDecisionTool(userId, applyInput, toolContext))
        .rejects.toMatchObject({ message })
    }
  })

  it('rethrows unexpected failures untouched for the registrar generic message', async () => {
    const boom = new Error('database exploded')
    mocks.domainApply.mockRejectedValue(boom)
    await expect(applyReviewDecisionTool(userId, applyInput, toolContext)).rejects.toBe(boom)
  })
})
