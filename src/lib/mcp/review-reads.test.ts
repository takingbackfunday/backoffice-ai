import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DomainError } from '@/lib/domain/errors'
import { getReviewItemTool, getReviewStatusTool, listReviewItemsTool } from './review-reads'

const mocks = vi.hoisted(() => {
  class FinanceInputError extends Error {}
  const transactionOptions: unknown[] = []
  const pageCalls: { tool: string; input: Record<string, unknown>; version: string }[] = []
  // Offset cursor double for the real stateless helper: binds the cursor to
  // the version it was issued under, rejecting a changed view.
  function page({ tool, input, version, items }: {
    tool: string
    input: { cursor?: string; limit: number }
    version: string
    items: unknown[]
  }) {
    pageCalls.push({ tool, input: input as Record<string, unknown>, version })
    let offset = 0
    if (input.cursor) {
      const separator = input.cursor.indexOf(':')
      if (input.cursor.slice(0, separator) !== version) {
        throw new FinanceInputError('Restart this read without the cursor.')
      }
      offset = Number(input.cursor.slice(separator + 1))
    }
    const pageItems = items.slice(offset, offset + input.limit)
    const next = offset + pageItems.length
    return { items: pageItems, nextCursor: next < items.length ? `${version}:${next}` : null }
  }
  return {
    FinanceInputError,
    transaction: vi.fn(),
    snapshot: vi.fn(),
    handoff: vi.fn((reviewId?: string, itemKey?: string) => ({
      available: true,
      reviewPath: itemKey ? `/review/${reviewId}?item=${encodeURIComponent(itemKey)}` : `/review/${reviewId}`,
    })),
    page,
    pageCalls,
    transactionOptions,
  }
})

vi.mock('@/lib/prisma', () => ({ prisma: { $transaction: mocks.transaction } }))
vi.mock('./finance-data', () => ({ FinanceInputError: mocks.FinanceInputError }))
vi.mock('@/lib/domain/review-service', () => ({ reviewReadSnapshot: mocks.snapshot }))
vi.mock('./review-handoff', () => ({ reviewHandoff: mocks.handoff }))
vi.mock('./review-page', () => ({ reviewPage: mocks.page }))

const listInput = (value: Record<string, unknown>) =>
  value as unknown as Parameters<typeof listReviewItemsTool>[1]
const itemInput = (value: Record<string, unknown>) =>
  value as unknown as Parameters<typeof getReviewItemTool>[1]

function row(id: string, date: string) {
  return {
    id,
    date,
    description: `Entry ${id}`,
    amount: '-20.00',
    currency: 'USD',
    accountId: 'acc-1',
    accountLabel: 'Checking',
    category: 'Cleaning',
    assignment: 'Unassigned',
    locked: false,
    split: false,
    linked: false,
    version: { updatedAt: '2026-12-01T00:00:00.000Z', splitRevision: 0 },
  }
}

function decision(over: Record<string, unknown>) {
  return {
    itemType: 'OUTLIER_TX',
    itemKey: 'tx:1',
    itemVersion: 'v-1',
    label: 'Entry',
    reason: 'Choose a category for this entry.',
    disposition: 'OPEN',
    entryCount: 1,
    totalAmount: '-20.00',
    currency: 'USD',
    rows: [row('r-1', '2026-12-01')],
    ...over,
  }
}

// Deliberately unordered: queue order is overlap, group, outlier, undecided.
function defaultItems() {
  return [
    decision({
      itemType: 'UNDECIDED_ASSIGNMENT', itemKey: 'undecided:2', itemVersion: 'v-undecided',
      label: 'project assignment · Entry u', disposition: 'OPEN',
      rows: [row('u-1', '2026-12-02')],
    }),
    decision({
      itemType: 'OVERLAP_AMBIGUOUS', itemKey: 'overlap:1', itemVersion: 'v-overlap',
      label: 'possible duplicate · Entry o', disposition: 'DEFERRED',
      rows: [row('o-1', '2026-12-01')],
    }),
    decision({
      itemType: 'CATEGORY_GROUP', itemKey: 'group:1', itemVersion: 'v-group',
      label: 'category group · Entry g · 3 entries', entryCount: 3, totalAmount: '-60.00',
      rows: [row('r-3', '2026-12-03'), row('r-1', '2026-12-01'), row('r-2', '2026-12-02')],
    }),
    decision({
      itemType: 'OUTLIER_TX', itemKey: 'tx:9', itemVersion: 'v-outlier', disposition: 'DISMISSED',
      rows: [row('t-9', '2026-12-01')],
    }),
  ]
}

function makeSnapshot(overrides: Record<string, unknown> = {}) {
  return {
    evaluatedAt: '2026-12-24T00:00:00.000Z',
    reviewId: 'rev-1',
    preparedVersion: 'prep-1',
    readVersion: 'read-1',
    periodStart: '2026-12-01',
    periodEnd: '2026-12-31',
    periodLabel: 'December 2026',
    accounts: [{ id: 'acc-1', label: 'Checking', currency: 'USD', archived: false }],
    storedStatus: 'IN_PROGRESS',
    liveStatus: 'IN_PROGRESS',
    lastReviewedAt: null,
    changedSinceReview: false,
    decisionCounts: { open: 2, deferred: 1, dismissed: 1, unresolved: 3 },
    queueTotal: 10,
    coverage: [{
      accountId: 'acc-1', evidence: 'full', statementIntervalTier: 'source-declared',
      statementIntervalUnknown: false, rowCountInPeriod: 10,
      earliestTxDateInPeriod: '2026-12-01', latestTxDateInPeriod: '2026-12-31',
    }],
    gapCount: 0,
    mismatchCount: 0,
    totals: [{ currency: 'USD', transactionCount: 10, inflow: '100.00', outflow: '40.00', net: '60.00' }],
    canComplete: false,
    truncated: false,
    warning: null,
    intervalCoverageEnabled: true,
    items: defaultItems(),
    ...overrides,
  }
}

function queueSnapshot(overrides: Record<string, unknown> = {}) {
  mocks.snapshot.mockResolvedValue(makeSnapshot(overrides))
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.pageCalls.length = 0
  mocks.transactionOptions.length = 0
  mocks.transaction.mockImplementation(
    async (run: (tx: unknown) => Promise<unknown>, options: unknown) => {
      mocks.transactionOptions.push(options)
      return run({})
    },
  )
})

describe('get_review_status', () => {
  it('runs one RepeatableRead snapshot and reports live status, counts and the next decision', async () => {
    queueSnapshot()
    const result = await getReviewStatusTool('user-1', { reviewId: 'rev-1' })

    expect(mocks.transactionOptions).toEqual([{ isolationLevel: 'RepeatableRead', timeout: 15_000 }])
    expect(mocks.snapshot).toHaveBeenCalledWith(
      expect.anything(), 'user-1', 'rev-1', expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
    )
    expect(result).toMatchObject({
      reviewId: 'rev-1',
      preparedVersion: 'prep-1',
      readVersion: 'read-1',
      evaluatedAt: '2026-12-24T00:00:00.000Z',
      truncated: false,
      warning: null,
      periodStart: '2026-12-01',
      periodEnd: '2026-12-31',
      periodLabel: 'December 2026',
      storedStatus: 'IN_PROGRESS',
      liveStatus: 'IN_PROGRESS',
      lastReviewedAt: null,
      changedSinceReview: false,
      decisionCounts: { open: 2, deferred: 1, dismissed: 1, unresolved: 3 },
      queueTotal: 10,
      gapCount: 0,
      mismatchCount: 0,
      totals: [{ currency: 'USD', transactionCount: 10, inflow: '100.00', outflow: '40.00', net: '60.00' }],
      canComplete: false,
      handoff: { available: true, reviewPath: '/review/rev-1' },
    })
    expect(result.coverageNote).toContain('only an explicit RECONCILED period')
    expect(result.nextAction.kind).toBe('OPEN_DECISION')
    expect(result.nextDecision).toEqual({
      itemType: 'CATEGORY_GROUP',
      itemKey: 'group:1',
      itemVersion: 'v-group',
      label: 'category group · Entry g · 3 entries',
      disposition: 'OPEN',
      handoff: { available: true, reviewPath: '/review/rev-1?item=group%3A1' },
    })
  })

  it('reports a clean completion with no next decision', async () => {
    queueSnapshot({
      storedStatus: 'COMPLETED',
      liveStatus: 'COMPLETED',
      decisionCounts: { open: 0, deferred: 0, dismissed: 1, unresolved: 0 },
      canComplete: true,
      items: [decision({ itemKey: 'tx:9', disposition: 'DISMISSED', itemVersion: 'v-outlier' })],
    })
    const result = await getReviewStatusTool('user-1', { reviewId: 'rev-1' })
    expect(result.nextAction.kind).toBe('DONE')
    expect(result.nextDecision).toBeNull()
  })

  it('prioritises narrowing the scope on a partial check', async () => {
    queueSnapshot({ truncated: true, warning: 'Only the first 10,000 bank records are shown.', mismatchCount: 3 })
    const result = await getReviewStatusTool('user-1', { reviewId: 'rev-1' })
    expect(result.nextAction.kind).toBe('NARROW_SCOPE')
    expect(result.nextAction.message).toContain('10,000')
    // The next decision still refers to the checked prefix.
    expect(result.nextDecision?.itemKey).toBe('group:1')
  })

  it('maps a missing or foreign review to Record not found.', async () => {
    mocks.snapshot.mockRejectedValueOnce(new DomainError('Record not found.', 404, 'NOT_FOUND'))
    await expect(getReviewStatusTool('user-1', { reviewId: 'rev-foreign' }))
      .rejects.toMatchObject({ message: 'Record not found.' })
    expect(mocks.handoff).not.toHaveBeenCalled()
  })
})

describe('list_review_items', () => {
  it('filters in queue order before paging and reports counts for every disposition', async () => {
    queueSnapshot()
    const first = await listReviewItemsTool('user-1', listInput({ reviewId: 'rev-1', disposition: 'OPEN', limit: 1 }))
    expect(first.decisionCounts).toEqual({ open: 2, deferred: 1, dismissed: 1, unresolved: 3 })
    expect(first.disposition).toBe('OPEN')
    expect(first.items.map(i => i.itemKey)).toEqual(['group:1'])
    expect(first.items[0]).toMatchObject({ entryCount: 3, totalAmount: '-60.00', itemVersion: 'v-group' })
    expect(first.nextCursor).toBe('read-1:1')
    expect(mocks.pageCalls[0]).toMatchObject({ tool: 'list_review_items', version: 'read-1' })

    const second = await listReviewItemsTool('user-1', listInput({ reviewId: 'rev-1', disposition: 'OPEN', limit: 1, cursor: first.nextCursor }))
    expect(second.items.map(i => i.itemKey)).toEqual(['undecided:2'])
    expect(second.nextCursor).toBeNull()
  })

  it('defaults to OPEN decisions with a limit of 20', async () => {
    queueSnapshot()
    const result = await listReviewItemsTool('user-1', listInput({ reviewId: 'rev-1' }))
    expect(result.items.map(i => i.itemKey)).toEqual(['group:1', 'undecided:2'])
    expect(mocks.pageCalls[0].input).toMatchObject({ disposition: 'OPEN', limit: 20 })
  })

  it('lists deferred decisions when asked', async () => {
    queueSnapshot()
    const result = await listReviewItemsTool('user-1', listInput({ reviewId: 'rev-1', disposition: 'DEFERRED', limit: 20 }))
    expect(result.items.map(i => i.itemKey)).toEqual(['overlap:1'])
    expect(result.items[0].handoff).toMatchObject({ reviewPath: '/review/rev-1?item=overlap%3A1' })
  })
})

describe('get_review_item', () => {
  const ref = { reviewId: 'rev-1', itemType: 'CATEGORY_GROUP', itemKey: 'group:1', itemVersion: 'v-group' }

  it('returns the whole-group totals with rows in record order across pages', async () => {
    queueSnapshot()
    const first = await getReviewItemTool('user-1', itemInput({ ...ref, limit: 2 }))
    expect(first.item).toMatchObject({
      itemType: 'CATEGORY_GROUP', itemKey: 'group:1', itemVersion: 'v-group',
      entryCount: 3, totalAmount: '-60.00',
      handoff: { available: true, reviewPath: '/review/rev-1?item=group%3A1' },
    })
    expect(first.rows.map(r => r.id)).toEqual(['r-1', 'r-2'])
    expect(first.nextCursor).toBe('read-1:2')
    expect(mocks.pageCalls[0]).toMatchObject({ tool: 'get_review_item', version: 'read-1' })

    const second = await getReviewItemTool('user-1', itemInput({ ...ref, limit: 2, cursor: first.nextCursor }))
    expect(second.rows.map(r => r.id)).toEqual(['r-3'])
    expect(second.nextCursor).toBeNull()
    expect(second.item.totalAmount).toBe('-60.00')
  })

  it('rejects a foreign item type/key pair as not found', async () => {
    queueSnapshot()
    await expect(getReviewItemTool('user-1', itemInput({ ...ref, itemKey: 'tx:nope', itemType: 'OUTLIER_TX' })))
      .rejects.toMatchObject({ message: 'Record not found.' })
  })

  it('rejects a stale item version without returning rows', async () => {
    queueSnapshot()
    await expect(getReviewItemTool('user-1', itemInput({ ...ref, itemVersion: 'v-old' })))
      .rejects.toMatchObject({ message: 'This decision changed. Call list_review_items again.' })
  })

  it('rejects a cursor from a changed read version', async () => {
    queueSnapshot()
    const first = await getReviewItemTool('user-1', itemInput({ ...ref, limit: 2 }))
    queueSnapshot({ readVersion: 'read-2' })
    await expect(getReviewItemTool('user-1', itemInput({ ...ref, limit: 2, cursor: first.nextCursor })))
      .rejects.toMatchObject({ message: 'Restart this read without the cursor.' })
  })
})
