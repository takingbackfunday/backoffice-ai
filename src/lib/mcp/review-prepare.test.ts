import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DomainError } from '@/lib/domain/errors'
import { previewReviewDecisionTool } from './review-prepare'
import {
  previewReviewCategorizeOutputSchema,
  previewReviewDispositionOutputSchema,
} from './review-prepare-schemas'

const mocks = vi.hoisted(() => {
  class FinanceInputError extends Error {}
  const transactionOptions: unknown[] = []
  // Write delegates are spies only: present so a stray write in the handler
  // is caught by expectNoTxWrites() instead of throwing on a missing method.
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
    transaction: vi.fn(),
    transactionOptions,
    tx,
    snapshot: vi.fn(),
    prepareReview: vi.fn(),
    assignmentUndecided: vi.fn((row: { undecided?: boolean }) => row.undecided === true),
    resolveTarget: vi.fn(),
    checkReviewRules: vi.fn(),
    rulesEnabled: vi.fn(() => false),
    businessType: vi.fn(),
    handoff: vi.fn((reviewId?: string, itemKey?: string) => ({
      available: true,
      reviewPath: itemKey ? `/review/${reviewId}?item=${encodeURIComponent(itemKey)}` : `/review/${reviewId}`,
    })),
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
vi.mock('@/lib/domain/review-pilot', () => ({ reviewRulesEnabled: mocks.rulesEnabled }))
vi.mock('@/lib/business-type', () => ({ getUserBusinessType: mocks.businessType }))
vi.mock('./review-handoff', () => ({ reviewHandoff: mocks.handoff }))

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
      snapshotRow('r-2', { date: '2026-12-02', amount: '-30.00' }),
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
    accountId: 'acc-1',
    categoryId: null,
    categoryRef: null,
    category: null,
    projectId: null,
    project: null,
    invoicePaymentSuggestions: [],
    undecided: true,
    ...overrides,
  }
}

function queuePrepared(rows: ReturnType<typeof bankRecord>[], businessType = 'freelance') {
  return {
    businessType,
    rows,
    queue: {
      groups: [{
        itemType: 'CATEGORY_GROUP',
        itemKey: 'group:1',
        rows: rows.map(row => ({ id: row.id, personalLines: 0 })),
      }],
      exceptions: [],
      undecided: [],
    },
  }
}

type PreviewResult = Awaited<ReturnType<typeof previewReviewDecisionTool>>
function asDisposition(result: PreviewResult) {
  return result as { after: { disposition: string } }
}
function asCategorize(result: PreviewResult) {
  return result as {
    assignment: unknown
    ruleCheck: { conflicts: Record<string, unknown>[] } | null
    blockedRows: unknown
    eligibleCount: number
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

function queueSnapshot(overrides: Record<string, unknown> = {}) {
  mocks.snapshot.mockResolvedValue(makeSnapshot(overrides))
}

/** The preview handler is read-only: no tx delegate write method may fire. */
function expectNoTxWrites() {
  const writeMethods = ['create', 'update', 'updateMany', 'delete', 'deleteMany', 'upsert'] as const
  for (const delegate of [mocks.tx.category, mocks.tx.allocationSet, mocks.tx.taxClose]) {
    for (const method of writeMethods) {
      const write = (delegate as Record<string, unknown>)[method] as ReturnType<typeof vi.fn>
      expect(write, method).not.toHaveBeenCalled()
    }
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.transactionOptions.length = 0
  mocks.transaction.mockImplementation(
    async (run: (tx: unknown) => Promise<unknown>, options: unknown) => {
      mocks.transactionOptions.push(options)
      return run(mocks.tx)
    },
  )
  mocks.rulesEnabled.mockReturnValue(false)
  mocks.businessType.mockResolvedValue('freelance')
  mocks.assignmentUndecided.mockImplementation((row: { undecided?: boolean }) => row.undecided === true)
  mocks.tx.category.findFirst.mockResolvedValue({ id: 'cat-1', name: 'Food' })
  mocks.tx.allocationSet.findMany.mockResolvedValue([])
  mocks.tx.taxClose.findMany.mockResolvedValue([])
  queueSnapshot()
})

describe('previewReviewDecisionTool · SET_DISPOSITION', () => {
  it('previews a deferral in one RepeatableRead snapshot without enrichment queries', async () => {
    const result = await previewReviewDecisionTool('user-1', dispositionInput)
    expect(mocks.transactionOptions).toEqual([{ isolationLevel: 'RepeatableRead', timeout: 15_000 }])
    expect(mocks.snapshot).toHaveBeenCalledWith(
      mocks.tx, 'user-1', 'rev-1', expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
    )
    expect(mocks.prepareReview).not.toHaveBeenCalled()
    expect(mocks.checkReviewRules).not.toHaveBeenCalled()
    expect(mocks.tx.category.findFirst).not.toHaveBeenCalled()
    expect(result).toMatchObject({
      reviewId: 'rev-1',
      preparedVersion: 'prep-1',
      readVersion: 'read-1',
      truncated: false,
      action: { kind: 'SET_DISPOSITION', disposition: 'DEFERRED' },
      before: { disposition: 'OPEN' },
      after: { disposition: 'DEFERRED' },
      ready: true,
      blockers: [],
      decisionCountsBefore: { open: 2, deferred: 1, dismissed: 1, unresolved: 3 },
      decisionCountsAfter: { open: 1, deferred: 2, dismissed: 1, unresolved: 3 },
      item: {
        itemType: 'CATEGORY_GROUP', itemKey: 'group:1', itemVersion: 'v-group',
        disposition: 'OPEN', entryCount: 2, totalAmount: '-50.00',
        handoff: { available: true, reviewPath: '/review/rev-1?item=group%3A1' },
      },
    })
    expect(result.previewHash).toMatch(/^[0-9a-f]{64}$/)
    expect(previewReviewDispositionOutputSchema.parse(result)).toEqual(result)
  })

  it('returns a structured not-ready preview for a no-change disposition', async () => {
    const result = await previewReviewDecisionTool('user-1', {
      ...dispositionInput,
      action: { kind: 'SET_DISPOSITION', disposition: 'OPEN' },
    })
    expect(result.ready).toBe(false)
    expect(result.blockers.map((b: { code: string }) => b.code)).toEqual(['NO_DISPOSITION_CHANGE'])
    expect(result.decisionCountsAfter).toEqual(result.decisionCountsBefore)
    expect(asDisposition(result).after).toEqual({ disposition: 'OPEN' })
  })

  it('rejects a missing item and a stale version without helper output', async () => {
    await expect(previewReviewDecisionTool('user-1', {
      ...dispositionInput, itemKey: 'tx:nope', itemType: 'OUTLIER_TX',
    })).rejects.toMatchObject({ message: 'Record not found.' })
    await expect(previewReviewDecisionTool('user-1', {
      ...dispositionInput, itemVersion: 'v-old',
    })).rejects.toMatchObject({ message: 'This decision changed. Call list_review_items again.' })
  })

  it('masks a foreign review from the snapshot as Record not found.', async () => {
    mocks.snapshot.mockRejectedValueOnce(new DomainError('Record not found.', 404, 'NOT_FOUND'))
    await expect(previewReviewDecisionTool('user-1', dispositionInput))
      .rejects.toMatchObject({ message: 'Record not found.' })
  })

  it('returns a structured TRUNCATED blocker without enrichment or writes when the snapshot is truncated', async () => {
    const warning = 'Only the first 10,000 bank records are shown. Narrow the period or accounts.'
    queueSnapshot({ truncated: true, warning })
    const result = await previewReviewDecisionTool('user-1', dispositionInput)
    expect(result.truncated).toBe(true)
    expect(result.warning).toBe(warning)
    expect(result.ready).toBe(false)
    expect(result.blockers).toEqual([{ code: 'TRUNCATED', message: warning }])
    expect(result.decisionCountsAfter).toEqual(result.decisionCountsBefore)
    expect(result.liveStatusAfter).toBe(result.liveStatusBefore)
    expect(result.canCompleteAfter).toBe(false)
    expect(asDisposition(result).after).toEqual({ disposition: 'DEFERRED' })
    expect(mocks.prepareReview).not.toHaveBeenCalled()
    expect(mocks.checkReviewRules).not.toHaveBeenCalled()
    expect(mocks.tx.category.findFirst).not.toHaveBeenCalled()
    expect(result.previewHash).toMatch(/^[0-9a-f]{64}$/)
    expect(previewReviewDispositionOutputSchema.parse(result)).toEqual(result)
    expectNoTxWrites()
  })
})

describe('previewReviewDecisionTool · CATEGORIZE', () => {
  it('previews whole-item categorization category-only with enrichment on the same client', async () => {
    mocks.prepareReview.mockResolvedValue(queuePrepared([
      bankRecord('r-1'),
      bankRecord('r-2', { undecided: false }),
    ]))
    const result = await previewReviewDecisionTool('user-1', categorizeInput)
    expect(mocks.prepareReview).toHaveBeenCalledWith(mocks.tx, 'user-1', 'rev-1')
    expect(mocks.tx.allocationSet.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ userId: 'user-1', isActive: true }),
    }))
    expect(mocks.checkReviewRules).not.toHaveBeenCalled()
    expect(result).toMatchObject({
      ready: true,
      entryCount: 2, eligibleCount: 2, blockedCount: 0, excludedCount: 0,
      currency: 'USD', totalAmount: '-50.00', eligibleTotalAmount: '-50.00',
      beforeCategories: [{ categoryId: null, categoryName: null, count: 2 }],
      assignment: { mode: 'unchanged' },
      undecidedAssignmentCount: 1,
      ruleCheck: null,
      action: {
        kind: 'CATEGORIZE', targetCategoryId: 'cat-1', targetCategoryName: 'Food',
        projectId: null, targetProjectName: null,
      },
      decisionCountsAfter: { open: 1, deferred: 1, dismissed: 1, unresolved: 2 },
    })
    expect(result.warnings.map((w: { code: string }) => w.code)).toEqual(['RULE_CHECK_DISABLED'])
    expect(previewReviewCategorizeOutputSchema.parse(result)).toEqual(result)
  })

  it('previews categorization with an owned project target', async () => {
    mocks.prepareReview.mockResolvedValue(queuePrepared([
      bankRecord('r-1', { projectId: 'proj-old', project: { accountingRole: 'STANDARD' }, undecided: false }),
      bankRecord('r-2', { undecided: false }),
    ]))
    mocks.resolveTarget.mockResolvedValue({
      projectId: 'proj-1', name: 'Client A', role: 'STANDARD',
      project: { id: 'proj-1' },
    })
    const result = await previewReviewDecisionTool('user-1', {
      ...categorizeInput,
      action: { kind: 'CATEGORIZE', targetCategoryId: 'cat-1', projectId: 'proj-1' },
    })
    expect(mocks.resolveTarget).toHaveBeenCalledWith(mocks.tx, 'user-1', 'freelance', 'proj-1')
    expect(asCategorize(result).assignment).toEqual({
      mode: 'set', projectId: 'proj-1', projectName: 'Client A', projectRole: 'STANDARD',
      reassignCount: 1, pendingSuggestionCount: 0, closeImpact: [],
    })
    expect(result.action).toMatchObject({ projectId: 'proj-1', targetProjectName: 'Client A' })
    expect(previewReviewCategorizeOutputSchema.parse(result)).toEqual(result)
  })

  it('masks foreign categories and projects and surfaces owned ineligible projects', async () => {
    mocks.tx.category.findFirst.mockResolvedValue(null)
    await expect(previewReviewDecisionTool('user-1', categorizeInput))
      .rejects.toMatchObject({ message: 'Record not found.' })
    expect(mocks.prepareReview).not.toHaveBeenCalled()

    mocks.tx.category.findFirst.mockResolvedValue({ id: 'cat-1', name: 'Food' })
    mocks.resolveTarget.mockRejectedValueOnce(new DomainError('Record not found.', 404, 'NOT_FOUND'))
    await expect(previewReviewDecisionTool('user-1', {
      ...categorizeInput,
      action: { kind: 'CATEGORIZE', targetCategoryId: 'cat-1', projectId: 'proj-foreign' },
    })).rejects.toMatchObject({ message: 'Record not found.' })

    mocks.resolveTarget.mockRejectedValueOnce(
      new DomainError('Choose an active destination for this business type.', 400, 'INVALID_REQUEST'),
    )
    await expect(previewReviewDecisionTool('user-1', {
      ...categorizeInput,
      action: { kind: 'CATEGORIZE', targetCategoryId: 'cat-1', projectId: 'proj-wrong-type' },
    })).rejects.toMatchObject({ message: 'Choose an active destination for this business type.' })
  })

  it('rejects a project target for personal accounts before enrichment', async () => {
    mocks.businessType.mockResolvedValue('personal')
    await expect(previewReviewDecisionTool('user-1', {
      ...categorizeInput,
      action: { kind: 'CATEGORIZE', targetCategoryId: 'cat-1', projectId: 'proj-1' },
    })).rejects.toMatchObject({
      message: 'Only property and freelance accounts can assign a project with a category.',
    })
    expect(mocks.resolveTarget).not.toHaveBeenCalled()
    expect(mocks.prepareReview).not.toHaveBeenCalled()
  })

  it('runs the winners-only rule check when rules are enabled and merges conflicts', async () => {
    mocks.rulesEnabled.mockReturnValue(true)
    mocks.prepareReview.mockResolvedValue(queuePrepared([bankRecord('r-1'), bankRecord('r-2')]))
    mocks.checkReviewRules.mockResolvedValue({
      activeRuleCount: 2,
      evaluatedIds: ['r-1', 'r-2'],
      winners: [{
        ruleId: 'rule-1', ruleName: 'Coffee rule', priority: 10,
        categoryId: 'cat-other', categoryName: 'Other', transactionIds: ['r-1'],
        setsProject: false, projectName: null, setsPayee: false, projectId: null,
      }],
      suggestedKeyword: null,
    })
    const result = await previewReviewDecisionTool('user-1', categorizeInput)
    expect(mocks.checkReviewRules).toHaveBeenCalledWith(mocks.tx, 'user-1', 'rev-1', ['r-1', 'r-2'])
    const categorized = asCategorize(result)
    expect(categorized.ruleCheck).toMatchObject({
      status: 'checked', activeRuleCount: 2, evaluatedCount: 2,
      matchedCount: 1, alignedCount: 0, conflictCount: 1,
    })
    expect(categorized.ruleCheck?.conflicts[0]).toMatchObject({
      ruleId: 'rule-1', ruleName: 'Coffee rule', count: 1, conflictKinds: ['category'],
    })
    expect(result.warnings.map((w: { code: string }) => w.code)).toEqual(['RULE_CONFLICTS_PRESENT'])
    expect(result.ready).toBe(true)
    expect(previewReviewCategorizeOutputSchema.parse(result)).toEqual(result)
  })

  it('does not run the rule check for an ineligible item type and returns a structured blocker', async () => {
    mocks.rulesEnabled.mockReturnValue(true)
    const rentItem = {
      ...makeSnapshot().items[0],
      itemType: 'RENT_CREDIT_EXCEPTION',
      itemKey: 'rent_credit:r-1',
      itemVersion: 'v-rent',
      entryCount: 1,
      totalAmount: '-20.00',
      rows: [snapshotRow('r-1')],
    }
    queueSnapshot({ items: [rentItem] })
    mocks.prepareReview.mockResolvedValue(queuePrepared([bankRecord('r-1')]))
    const result = await previewReviewDecisionTool('user-1', {
      reviewId: 'rev-1', itemType: 'RENT_CREDIT_EXCEPTION', itemKey: 'rent_credit:r-1',
      itemVersion: 'v-rent',
      action: { kind: 'CATEGORIZE', targetCategoryId: 'cat-1' },
    })
    expect(mocks.checkReviewRules).not.toHaveBeenCalled()
    expect(result.ready).toBe(false)
    expect(result.blockers.map((b: { code: string }) => b.code)).toEqual(['ITEM_TYPE_NOT_CATEGORIZABLE'])
    expect(asCategorize(result).ruleCheck).toBeNull()
    expect(result.warnings).toEqual([])
  })

  it('returns locked rows as structured blockers instead of throwing', async () => {
    const lockedItem = {
      ...makeSnapshot().items[0],
      rows: [snapshotRow('r-1', { locked: true }), snapshotRow('r-2', { date: '2026-12-02', amount: '-30.00' })],
    }
    queueSnapshot({ items: [lockedItem] })
    mocks.prepareReview.mockResolvedValue(queuePrepared([bankRecord('r-1'), bankRecord('r-2')]))
    const result = await previewReviewDecisionTool('user-1', categorizeInput)
    expect(result.ready).toBe(false)
    expect(asCategorize(result).blockedRows).toEqual([{ id: 'r-1', reason: 'Locked period' }])
    expect(asCategorize(result).eligibleCount).toBe(1)
    expect(previewReviewCategorizeOutputSchema.parse(result)).toEqual(result)
  })

  it('returns a structured TRUNCATED blocker (no rule check, no writes) when the snapshot is truncated', async () => {
    const warning = 'Only the first 10,000 bank records are shown. Narrow the period or accounts.'
    mocks.rulesEnabled.mockReturnValue(true)
    queueSnapshot({ truncated: true, warning })
    mocks.prepareReview.mockResolvedValue(queuePrepared([bankRecord('r-1'), bankRecord('r-2')]))
    const result = await previewReviewDecisionTool('user-1', categorizeInput)
    // Enrichment still runs on the same client; the result is a structured
    // not-ready preview (never a throw, never a write), with truncation
    // signalled in both the view fields and the TRUNCATED blocker.
    expect(mocks.prepareReview).toHaveBeenCalledWith(mocks.tx, 'user-1', 'rev-1')
    expect(mocks.checkReviewRules).not.toHaveBeenCalled()
    expect(result.truncated).toBe(true)
    expect(result.warning).toBe(warning)
    expect(result.ready).toBe(false)
    expect(result.blockers).toEqual([{ code: 'TRUNCATED', message: warning }])
    expect(result.warnings).toEqual([])
    expect(asCategorize(result).ruleCheck).toBeNull()
    expect(result.decisionCountsAfter).toEqual(result.decisionCountsBefore)
    expect(result.liveStatusAfter).toBe(result.liveStatusBefore)
    expect(result.canCompleteAfter).toBe(false)
    expect(result).toMatchObject({
      entryCount: 2, eligibleCount: 2, blockedCount: 0, excludedCount: 0,
      currency: 'USD', totalAmount: '-50.00', eligibleTotalAmount: '-50.00',
      assignment: { mode: 'unchanged' },
      action: {
        kind: 'CATEGORIZE', targetCategoryId: 'cat-1', targetCategoryName: 'Food',
        projectId: null, targetProjectName: null,
      },
      item: {
        itemType: 'CATEGORY_GROUP', itemKey: 'group:1', itemVersion: 'v-group',
        disposition: 'OPEN', entryCount: 2, totalAmount: '-50.00', currency: 'USD',
      },
    })
    expect(result.previewHash).toMatch(/^[0-9a-f]{64}$/)
    expect(previewReviewCategorizeOutputSchema.parse(result)).toEqual(result)
    expectNoTxWrites()
  })

  it('returns ENTRY_COUNT_OVER_LIMIT with the too-large rule warning for >500 entries (no rule check, no writes)', async () => {
    mocks.rulesEnabled.mockReturnValue(true)
    const entryCount = 501
    const bigItem = {
      ...makeSnapshot().items[0],
      entryCount,
      totalAmount: '501.00',
      rows: Array.from({ length: entryCount }, (_, i) =>
        snapshotRow(`r-${i + 1}`, { amount: '1.00' })),
    }
    queueSnapshot({ items: [bigItem] })
    mocks.prepareReview.mockResolvedValue(queuePrepared(
      Array.from({ length: entryCount }, (_, i) => bankRecord(`r-${i + 1}`, { undecided: false })),
    ))
    const result = await previewReviewDecisionTool('user-1', categorizeInput)
    // Whole-item preview still returns a structured result (no throw from
    // the previewCategoryGroup-style truncation) and skips the rule check.
    expect(mocks.prepareReview).toHaveBeenCalledWith(mocks.tx, 'user-1', 'rev-1')
    expect(mocks.checkReviewRules).not.toHaveBeenCalled()
    expect(result.truncated).toBe(false)
    expect(result.warning).toBeNull()
    expect(result.ready).toBe(false)
    expect(result.blockers).toEqual([{
      code: 'ENTRY_COUNT_OVER_LIMIT',
      message: '501 entries exceed the 500-entry limit for categorizing the whole item.',
    }])
    expect(result.warnings).toEqual([{
      code: 'RULE_CHECK_SKIPPED_TOO_LARGE',
      message: 'Existing-rule check was skipped because this decision has 501 entries (limit 500).',
    }])
    expect(asCategorize(result).ruleCheck).toBeNull()
    expect(result).toMatchObject({
      entryCount: 501, eligibleCount: 501, blockedCount: 0, excludedCount: 0,
      currency: 'USD', totalAmount: '501.00', eligibleTotalAmount: '501.00',
      assignment: { mode: 'unchanged' },
      action: {
        kind: 'CATEGORIZE', targetCategoryId: 'cat-1', targetCategoryName: 'Food',
        projectId: null, targetProjectName: null,
      },
      item: {
        itemType: 'CATEGORY_GROUP', itemKey: 'group:1', itemVersion: 'v-group',
        disposition: 'OPEN', entryCount: 501, totalAmount: '501.00', currency: 'USD',
      },
    })
    expect(result.decisionCountsAfter).toEqual(result.decisionCountsBefore)
    expect(result.liveStatusAfter).toBe(result.liveStatusBefore)
    expect(result.canCompleteAfter).toBe(false)
    expect(result.previewHash).toMatch(/^[0-9a-f]{64}$/)
    expect(previewReviewCategorizeOutputSchema.parse(result)).toEqual(result)
    expectNoTxWrites()
  })
})
