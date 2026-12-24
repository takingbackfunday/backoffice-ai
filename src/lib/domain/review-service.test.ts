import { describe, expect, it, vi } from 'vitest'
import { previewScope } from './review-service'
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
