import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  reviewDetail: vi.fn(),
}))

vi.mock('@/lib/prisma', () => ({ prisma: { marker: 'review-tools-prisma' } }))
vi.mock('@/lib/domain/review-service', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/domain/review-service')>()),
  reviewDetail: mocks.reviewDetail,
}))

import { getReviewTool } from './review-tools'

const SECRET = 'SOURCE-ONLY-MEMO-SECRET-DO-NOT-LEAK'

function detailWithSourceChecks() {
  return {
    id: 'review-1',
    status: 'IN_PROGRESS',
    periodStart: '2026-01-01',
    periodEnd: '2026-01-31',
    periodLabel: 'January 2026',
    accountIds: ['acc-1'],
    businessType: 'personal',
    preparedVersion: 'pv-1',
    canComplete: false,
    gapCount: 1,
    coverage: [],
    totals: [],
    sourceChecks: {
      asOf: '2026-12-28T10:15:00.000Z',
      checks: [{
        status: 'difference', batchId: 'b1', accountId: 'acc-1', asOf: '2026-12-28T10:15:00.000Z',
        currency: 'EUR', currencyBasis: 'ACCOUNT', basis: 'DECLARED_PERIOD',
        from: '2026-01-01', to: '2026-01-31', limit: null, matched: 0, netDifference: null,
        missing: [{ date: '2026-01-05', amount: '-1.00', ordinal: 0, description: SECRET }],
        changed: [], extra: [], groups: [], discrepancies: [], deliveryCount: 1,
      }],
    },
  }
}

describe('getReviewTool sourceChecks stripping (F4)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('strips sourceChecks (and any source-only memo text) even when the service returns it', async () => {
    mocks.reviewDetail.mockResolvedValue(detailWithSourceChecks())
    const result = await getReviewTool('user-1', { reviewId: 'review-1' })
    expect(result).not.toHaveProperty('sourceChecks')
    expect(JSON.stringify(result)).not.toContain(SECRET)
    expect(JSON.stringify(result)).not.toContain('sourceChecks')
    // Everything else passes through untouched.
    expect(result).toMatchObject({
      id: 'review-1', gapCount: 1, canComplete: false, reviewPath: '/review/review-1',
    })
  })

  it('returns the detail unchanged when no sourceChecks is present (flag off)', async () => {
    const detail = detailWithSourceChecks() as Record<string, unknown>
    delete detail.sourceChecks
    mocks.reviewDetail.mockResolvedValue(detail)
    const result = await getReviewTool('user-1', { id: 'review-1' })
    expect(result).not.toHaveProperty('sourceChecks')
    expect(result).toMatchObject({ id: 'review-1', reviewPath: '/review/review-1' })
  })
})
