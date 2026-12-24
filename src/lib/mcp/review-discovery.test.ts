import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DomainError } from '@/lib/domain/errors'

const mocks = vi.hoisted(() => ({
  $transaction: vi.fn(),
  accountFindMany: vi.fn(),
  financialReviewFindMany: vi.fn(),
  previewScope: vi.fn(),
  reviewAccountLabels: vi.fn(),
  listReviewsTool: vi.fn(),
  reviewPage: vi.fn(),
  reviewHandoff: vi.fn(),
}))

vi.mock('@/lib/prisma', () => ({ prisma: { $transaction: mocks.$transaction } }))
vi.mock('@/lib/domain/review-service', () => ({
  previewScope: mocks.previewScope,
  reviewAccountLabels: mocks.reviewAccountLabels,
}))
vi.mock('./review-tools', () => ({ listReviewsTool: mocks.listReviewsTool }))
vi.mock('./review-page', () => ({ reviewPage: mocks.reviewPage }))
vi.mock('./review-handoff', () => ({ reviewHandoff: mocks.reviewHandoff }))

import { FinanceInputError } from './finance-data'
import { scopedListReviewsTool } from './review-discovery'
import { scopedListReviewsOutputSchema } from './review-read-schemas'

const userId = 'user-1'
const tx = {
  account: { findMany: mocks.accountFindMany },
  financialReview: { findMany: mocks.financialReviewFindMany },
}
type Input = Parameters<typeof scopedListReviewsTool>[1]
const scopedInput = (overrides: Record<string, unknown> = {}) => ({
  periodStart: '2026-11-01',
  periodEnd: '2026-11-30',
  ...overrides,
}) as unknown as Input

type ScopedResult = {
  accounts: Array<{
    id: string; name: string; label: string; currency: string; archived: boolean
    rowCount: number; previous: boolean; suggested: boolean
  }>
  reviews: Array<{
    id: string; periodStart: string; periodEnd: string; accountIds: string[]
    status: string; storedStatus: string; statusSource: string; overlap: string
    completedAt: string | null; lastReviewedAt: string | null; handoff: unknown
  }>
  suggested: { periodStart: string; periodEnd: string; periodLabel: string; accountIds: string[] }
  statusNote: string
  discovery: {
    evaluatedAt: string; matchCount: number; nextCursor: string | null; startHandoff: unknown
  }
}

function accountRows() {
  return [
    {
      id: 'acc-b', name: 'Checking', currency: 'USD', type: 'CHECKING',
      archivedAt: new Date('2026-10-01T00:00:00.000Z'), institution: { name: 'Bank B' },
    },
    {
      id: 'acc-a', name: 'Checking', currency: 'EUR', type: 'SAVINGS',
      archivedAt: null, institution: { name: 'Bank A' },
    },
    {
      id: 'acc-c', name: 'Savings', currency: 'USD', type: 'CHECKING',
      archivedAt: null, institution: { name: 'Bank C' },
    },
  ]
}

function previewResult() {
  return {
    periodStart: '2026-11-01',
    periodEnd: '2026-11-30',
    accounts: [
      { id: 'acc-a', rowCount: 5, previous: true, suggested: true },
      { id: 'acc-b', rowCount: 0, previous: true, suggested: true },
      { id: 'acc-c', rowCount: 0, previous: false, suggested: false },
    ],
  }
}

function reviewRows() {
  return [
    {
      id: 'rev-exact', periodStart: new Date('2026-11-01T00:00:00.000Z'),
      periodEnd: new Date('2026-11-30T00:00:00.000Z'), periodLabel: 'November 2026',
      accountIds: ['acc-a', 'acc-c'], status: 'COMPLETED',
      completedAt: new Date('2026-12-03T10:00:00.000Z'),
      updatedAt: new Date('2026-12-03T10:00:00.000Z'),
    },
    {
      id: 'rev-partial', periodStart: new Date('2026-10-15T00:00:00.000Z'),
      periodEnd: new Date('2026-11-15T00:00:00.000Z'), periodLabel: 'Oct – Nov',
      accountIds: ['acc-b'], status: 'IN_PROGRESS', completedAt: null,
      updatedAt: new Date('2026-11-20T09:00:00.000Z'),
    },
    {
      id: 'rev-foreign-account', periodStart: new Date('2026-11-01T00:00:00.000Z'),
      periodEnd: new Date('2026-11-30T00:00:00.000Z'), periodLabel: 'November 2026',
      accountIds: ['acc-foreign'], status: 'IN_PROGRESS', completedAt: null,
      updatedAt: new Date('2026-11-19T09:00:00.000Z'),
    },
  ]
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.$transaction.mockImplementation(async (callback: (client: typeof tx) => Promise<unknown>) => callback(tx))
  mocks.accountFindMany.mockResolvedValue(accountRows())
  mocks.financialReviewFindMany.mockResolvedValue(reviewRows())
  mocks.previewScope.mockResolvedValue(previewResult())
  mocks.reviewAccountLabels.mockImplementation(
    (accounts: Array<{ id: string; name: string; archived: boolean }>) => new Map(
      accounts.map(account => [account.id, account.archived ? `${account.name} · Archived` : account.name]),
    ),
  )
  mocks.reviewPage.mockImplementation(({ input, items }: { input: { limit: number }; items: unknown[] }) => ({
    items: items.slice(0, input.limit),
    nextCursor: items.length > input.limit ? 'cursor-next' : null,
  }))
  mocks.reviewHandoff.mockImplementation((reviewId?: string) => (
    reviewId
      ? { available: true, reviewPath: `/review/${reviewId}` }
      : { available: true, reviewPath: '/review?start=1' }
  ))
})

describe('scopedListReviewsTool', () => {
  it('routes {} to the legacy tool unchanged', async () => {
    const legacy = {
      accounts: [{ id: 'acc-a', name: 'Checking', currency: 'EUR' }],
      reviews: [],
      suggested: { periodStart: '2026-10-01', periodEnd: '2026-10-31', periodLabel: 'October 2026', accountIds: [] },
      statusNote: 'status is as of lastReviewedAt; call get_review for current status.',
    }
    mocks.listReviewsTool.mockResolvedValue(legacy)

    await expect(scopedListReviewsTool(userId, {} as Input)).resolves.toBe(legacy)
    expect(mocks.listReviewsTool).toHaveBeenCalledTimes(1)
    expect(mocks.listReviewsTool).toHaveBeenCalledWith(userId, {})
    expect(mocks.$transaction).not.toHaveBeenCalled()
    expect(mocks.previewScope).not.toHaveBeenCalled()
    expect(mocks.reviewPage).not.toHaveBeenCalled()
    expect(mocks.reviewHandoff).not.toHaveBeenCalled()
  })

  it('returns a scoped snapshot with labelled accounts, overlap and stored status', async () => {
    const result = await scopedListReviewsTool(userId, scopedInput({ limit: 1 })) as unknown as ScopedResult

    expect(mocks.$transaction).toHaveBeenCalledTimes(1)
    expect(mocks.$transaction.mock.calls[0][1]).toEqual({ isolationLevel: 'RepeatableRead', timeout: 15_000 })
    expect(mocks.previewScope).toHaveBeenCalledTimes(1)
    expect(mocks.previewScope).toHaveBeenCalledWith(
      tx, userId, { periodStart: '2026-11-01', periodEnd: '2026-11-30' }, true,
    )
    expect(mocks.reviewAccountLabels).toHaveBeenCalledWith(expect.arrayContaining([
      expect.objectContaining({
        id: 'acc-b', name: 'Checking', currency: 'USD', type: 'CHECKING',
        institution: 'Bank B', archived: true,
      }),
    ]))
    expect(mocks.accountFindMany).toHaveBeenCalledWith({
      where: { userId },
      select: {
        id: true, name: true, currency: true, type: true, archivedAt: true,
        institution: { select: { name: true } },
      },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
    })
    expect(mocks.financialReviewFindMany).toHaveBeenCalledWith({
      where: {
        userId,
        periodStart: { lte: new Date('2026-11-30') },
        periodEnd: { gte: new Date('2026-11-01') },
      },
      select: {
        id: true, periodStart: true, periodEnd: true, periodLabel: true,
        accountIds: true, status: true, completedAt: true, updatedAt: true,
      },
      orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
    })

    // All owned accounts are kept (quiet and archived included), ordered by
    // raw name then ID even though the repository returned them unsorted.
    expect(result.accounts.map(account => account.id)).toEqual(['acc-a', 'acc-b', 'acc-c'])
    expect(result.accounts[0]).toMatchObject({
      name: 'Checking', currency: 'EUR', archived: false, rowCount: 5, previous: true, suggested: true,
    })
    expect(result.accounts[1]).toMatchObject({
      name: 'Checking', currency: 'USD', archived: true, rowCount: 0, previous: true, suggested: true,
    })
    expect(result.accounts[1].label).toContain('Archived')
    expect(result.accounts[2]).toMatchObject({
      name: 'Savings', label: 'Savings', archived: false, rowCount: 0, previous: false, suggested: false,
    })

    expect(result.reviews).toHaveLength(1)
    expect(result.reviews[0]).toMatchObject({
      id: 'rev-exact',
      periodStart: '2026-11-01',
      periodEnd: '2026-11-30',
      accountIds: ['acc-a', 'acc-c'],
      status: 'COMPLETED',
      storedStatus: 'COMPLETED',
      statusSource: 'stored',
      overlap: 'exact',
      completedAt: '2026-12-03T10:00:00.000Z',
      lastReviewedAt: '2026-12-03T10:00:00.000Z',
      handoff: { available: true, reviewPath: '/review/rev-exact' },
    })
    expect(result.suggested).toEqual({
      periodStart: '2026-11-01',
      periodEnd: '2026-11-30',
      periodLabel: 'November 2026',
      accountIds: ['acc-a', 'acc-b'],
    })
    expect(result.statusNote).toBe('status is as of lastReviewedAt; check get_review_status for live completion.')
    expect(result.discovery.matchCount).toBe(2)
    expect(result.discovery.nextCursor).toBe('cursor-next')
    expect(result.discovery.startHandoff).toEqual({ available: true, reviewPath: '/review?start=1' })
    expect(Number.isNaN(Date.parse(result.discovery.evaluatedAt))).toBe(false)
    expect(scopedListReviewsOutputSchema.parse(result)).toEqual(result)

    const pageArg = mocks.reviewPage.mock.calls[0][0]
    expect(pageArg).toMatchObject({
      userId,
      tool: 'list_reviews',
      input: { periodStart: '2026-11-01', periodEnd: '2026-11-30', limit: 1 },
    })
    expect(pageArg.version).toMatch(/^[a-f0-9]{64}$/)
    // The foreign-account review is filtered before paging; partial overlap
    // keeps its stored header order after the exact match.
    expect(pageArg.items.map((review: { id: string }) => review.id)).toEqual(['rev-exact', 'rev-partial'])
    expect(pageArg.items[1]).toMatchObject({ id: 'rev-partial', overlap: 'partial', storedStatus: 'IN_PROGRESS' })
  })

  it('applies the default limit after choosing the scoped branch and forwards cursor', async () => {
    await scopedListReviewsTool(userId, scopedInput({ cursor: 'cursor-1' }))
    expect(mocks.reviewPage.mock.calls[0][0].input).toEqual({
      periodStart: '2026-11-01',
      periodEnd: '2026-11-30',
      cursor: 'cursor-1',
      limit: 20,
    })

    mocks.reviewPage.mockClear()
    await scopedListReviewsTool(userId, scopedInput({ cursor: 'cursor-2', limit: 1 }))
    expect(mocks.reviewPage.mock.calls[0][0].input).toEqual({
      periodStart: '2026-11-01',
      periodEnd: '2026-11-30',
      cursor: 'cursor-2',
      limit: 1,
    })
  })

  it('treats zero matches as valid while returning account suggestions', async () => {
    mocks.financialReviewFindMany.mockResolvedValue([])

    const result = await scopedListReviewsTool(userId, scopedInput({ limit: 20 })) as unknown as ScopedResult

    expect(result.reviews).toEqual([])
    expect(result.accounts).toHaveLength(3)
    expect(result.suggested.accountIds).toEqual(['acc-a', 'acc-b'])
    expect(result.discovery).toMatchObject({
      matchCount: 0,
      nextCursor: null,
      startHandoff: { available: true, reviewPath: '/review?start=1' },
    })
    expect(mocks.reviewPage.mock.calls[0][0].items).toEqual([])
  })

  it('rejects incomplete or invalid scoped branches before any reads', async () => {
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ periodStart: '2026-11-01' }, 'Provide periodStart and periodEnd together.'],
      [{ periodEnd: '2026-11-30' }, 'Provide periodStart and periodEnd together.'],
      [{ cursor: 'cursor-1', limit: 5 }, 'Provide periodStart and periodEnd together.'],
      [{ limit: 5 }, 'Provide periodStart and periodEnd together.'],
      [{ periodStart: '2026-11-30', periodEnd: '2026-11-01' }, 'periodEnd must be on or after periodStart.'],
      [{ periodStart: '2026-13-01', periodEnd: '2026-12-31' }, 'Select a valid date range.'],
      [{ periodStart: '2025-01-01', periodEnd: '2026-01-02' }, 'The date range must be at most 366 days.'],
      [{ periodStart: '2026-11-01', periodEnd: '2026-11-30', limit: 0 }, 'limit must be between 1 and 50.'],
      [{ periodStart: '2026-11-01', periodEnd: '2026-11-30', limit: 51 }, 'limit must be between 1 and 50.'],
    ]

    for (const [input, message] of cases) {
      vi.clearAllMocks()
      const error = await scopedListReviewsTool(userId, input as unknown as Input).catch((cause: unknown) => cause)
      expect(error, JSON.stringify(input)).toBeInstanceOf(FinanceInputError)
      expect((error as Error).message, JSON.stringify(input)).toBe(message)
      expect(mocks.listReviewsTool, JSON.stringify(input)).not.toHaveBeenCalled()
      expect(mocks.$transaction, JSON.stringify(input)).not.toHaveBeenCalled()
    }
  })

  it('maps domain failures to FinanceInputError without partial data', async () => {
    mocks.previewScope.mockRejectedValue(new DomainError('Select a valid date range.'))

    const call = scopedListReviewsTool(userId, scopedInput({ limit: 20 }))
    await expect(call).rejects.toBeInstanceOf(FinanceInputError)
    await expect(scopedListReviewsTool(userId, scopedInput({ limit: 20 })))
      .rejects.toThrow('Select a valid date range.')
  })

  it('passes through unavailable handoffs without inventing links', async () => {
    mocks.reviewHandoff.mockImplementation(() => ({ available: false, reason: 'Review is disabled.' }))

    const result = await scopedListReviewsTool(userId, scopedInput({ limit: 20 })) as unknown as ScopedResult

    expect(result.discovery.startHandoff).toEqual({ available: false, reason: 'Review is disabled.' })
    expect(result.reviews[0].handoff).toEqual({ available: false, reason: 'Review is disabled.' })
    expect(JSON.stringify(result)).not.toContain('/review/')
  })
})
