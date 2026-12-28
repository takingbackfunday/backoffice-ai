import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  prepareReview: vi.fn(),
  getObservedCoverage: vi.fn(),
  readScopedStatementChecks: vi.fn(),
}))

vi.mock('./review-grouping', async importOriginal => ({
  ...(await importOriginal<typeof import('./review-grouping')>()),
  prepareReview: mocks.prepareReview,
}))
vi.mock('./observed-coverage', async importOriginal => ({
  ...(await importOriginal<typeof import('./observed-coverage')>()),
  getObservedCoverage: mocks.getObservedCoverage,
}))
vi.mock('@/lib/source-statements/read-checks', () => ({
  readScopedStatementChecks: mocks.readScopedStatementChecks,
}))

import { previewScope, reviewDetail } from './review-service'
import type { Tx } from './scope'

function fakeDb(reviews: unknown[]) {
  return {
    account: { findMany: vi.fn(async () => [{ id: 'acc-a' }, { id: 'acc-b' }]) },
    transaction: { groupBy: vi.fn(async () => []) },
    financialReview: { findMany: vi.fn(async () => reviews) },
  } as unknown as Tx
}

// Two full-calendar-month reviews with identical end dates and update times:
// only their IDs (and therefore their account sets) differ.
function tiedReviews() {
  const periodStart = new Date('2026-11-01')
  const periodEnd = new Date('2026-11-30')
  const updatedAt = new Date('2026-12-05T00:00:00.000Z')
  return [
    { id: 'review-b', periodStart, periodEnd, accountIds: ['acc-b'], updatedAt },
    { id: 'review-a', periodStart, periodEnd, accountIds: ['acc-a'], updatedAt },
  ]
}

describe('previewScope stable tie-break', () => {
  const input = { periodStart: '2026-12-01', periodEnd: '2026-12-31' }

  it('keeps the current web order by default', async () => {
    const preview = await previewScope(fakeDb(tiedReviews()), 'user-1', input)
    expect(preview.accounts.find(a => a.id === 'acc-b')).toMatchObject({ previous: true, suggested: true })
    expect(preview.accounts.find(a => a.id === 'acc-a')).toMatchObject({ previous: false, suggested: false })
  })

  it('breaks equal end-date/update ties by review ID when stable is set', async () => {
    const preview = await previewScope(fakeDb(tiedReviews()), 'user-1', input, true)
    expect(preview.accounts.find(a => a.id === 'acc-a')).toMatchObject({ previous: true, suggested: true })
    expect(preview.accounts.find(a => a.id === 'acc-b')).toMatchObject({ previous: false, suggested: false })
  })

  it('still rejects an inverted range', async () => {
    await expect(previewScope(fakeDb([]), 'user-1', { periodStart: '2026-12-31', periodEnd: '2026-12-01' }))
      .rejects.toMatchObject({ status: 400 })
  })
})

// F4: optional read-only `sourceChecks` on reviewDetail (owner UI only).
// snapshot()/coverage fingerprint logic is mocked at its seams; the formal
// fields must come back byte-identical whether the check attaches or not.
describe('reviewDetail sourceChecks (F4)', () => {
  const account = { id: 'acc-1', name: 'Checking', currency: 'EUR', type: 'CHECKING', archivedAt: null, institution: { name: 'Bank' } }
  const coverageRow = (accountId: string) => ({
    accountId, accountName: 'Checking', currency: 'EUR', rowCountInPeriod: 0,
    earliestTxDateInPeriod: null, latestTxDateInPeriod: null, latestTxDateOverall: null,
    lastImportAt: null, hasZeroRowsInPeriod: false, hasTrailingGap: false,
    statementIntervalTier: 'observed', statementInterval: undefined, statementIntervalUnknown: undefined,
    reconciliationNote: 'note',
  })
  const fakeReviewDb = () => ({
    reviewReceipt: { findMany: vi.fn(async () => []) },
    category: { findMany: vi.fn(async () => []) },
    account: { findMany: vi.fn(async () => [account]) },
    project: { findMany: vi.fn(async () => []) },
  }) as unknown as Tx
  const snapshotFixture = (accountIds: string[]) => ({
    review: {
      status: 'IN_PROGRESS', preparedVersion: 'pv-1', completedAt: null,
      periodLabel: 'January 2026', importLinks: [],
    },
    rows: [],
    scope: { accountIds, periodStart: '2026-01-01', periodEnd: '2026-01-31' },
    businessType: 'personal',
    queue: {
      groups: [], exceptions: [], undecided: [], personal: [], alreadyCategorized: [],
      truncated: false, total: 0, warning: null,
    },
  })

  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubEnv('SOURCE_STATEMENT_CHECK_ENABLED', '0')
    mocks.prepareReview.mockResolvedValue(snapshotFixture(['acc-1']))
    mocks.getObservedCoverage.mockImplementation(async (_db: unknown, _userId: string, scope: { accountIds: string[] }) =>
      scope.accountIds.map(id => coverageRow(id)))
  })
  afterEach(() => vi.unstubAllEnvs())

  it('omits sourceChecks completely and reads nothing while the flag is off', async () => {
    const detail = await reviewDetail(fakeReviewDb(), 'user-1', 'review-1')
    expect(detail).not.toHaveProperty('sourceChecks')
    expect(mocks.readScopedStatementChecks).not.toHaveBeenCalled()
    // Formal fields stay exactly as snapshot computed them.
    expect(detail.gapCount).toBe(1)
    expect(detail.canComplete).toBe(false)
    expect(detail.statementMismatchCount).toBe(0)
    expect(detail.preparedVersion).toMatch(/^[a-f0-9]{64}$/)
  })

  it('attaches scoped checks for a single-account review when the flag is on', async () => {
    vi.stubEnv('SOURCE_STATEMENT_CHECK_ENABLED', '1')
    const sourceChecks = {
      asOf: '2026-12-28T10:15:00.000Z',
      checks: [{ status: 'pass', batchId: 'b1', accountId: 'acc-1', asOf: '2026-12-28T10:15:00.000Z', deliveryCount: 2 }],
    }
    mocks.readScopedStatementChecks.mockResolvedValue(sourceChecks)
    const db = fakeReviewDb()
    const detail = await reviewDetail(db, 'user-1', 'review-1')
    expect(detail.sourceChecks).toEqual(sourceChecks)
    expect(mocks.readScopedStatementChecks).toHaveBeenCalledTimes(1)
    expect(mocks.readScopedStatementChecks.mock.calls[0][0]).toBe(db)
    expect(mocks.readScopedStatementChecks.mock.calls[0].slice(1)).toEqual([
      'user-1', 'acc-1', { dateFrom: '2026-01-01', dateTo: '2026-01-31' },
    ])
    // Formal coverage verdicts are untouched by the attachment.
    expect(detail.gapCount).toBe(1)
    expect(detail.canComplete).toBe(false)
    expect(detail.preparedVersion).toMatch(/^[a-f0-9]{64}$/)
  })

  it('degrades to a single failed entry (never throws) when the loader fails', async () => {
    vi.stubEnv('SOURCE_STATEMENT_CHECK_ENABLED', '1')
    mocks.readScopedStatementChecks.mockRejectedValue(new Error('boom'))
    const detail = await reviewDetail(fakeReviewDb(), 'user-1', 'review-1')
    expect(detail.sourceChecks?.checks).toEqual([
      expect.objectContaining({ status: 'failed', batchId: 'unavailable', deliveryCount: 1 }),
    ])
    expect(detail.gapCount).toBe(1)
    expect(detail.canComplete).toBe(false)
  })

  it('does not attach checks for a multi-account review scope', async () => {
    vi.stubEnv('SOURCE_STATEMENT_CHECK_ENABLED', '1')
    mocks.prepareReview.mockResolvedValue(snapshotFixture(['acc-1', 'acc-2']))
    const detail = await reviewDetail(fakeReviewDb(), 'user-1', 'review-1')
    expect(detail).not.toHaveProperty('sourceChecks')
    expect(mocks.readScopedStatementChecks).not.toHaveBeenCalled()
  })
})
