import { describe, expect, it } from 'vitest'
import { mergeActivity } from './activity'

// Global IA (HA-U8): unified feed merges receipts + findings newest-first,
// owner-scoped upstream. Receipts keep their reviewId so the T25 tax-close
// bridge can reuse already-recorded decisions.
describe('Activity feed merge', () => {
  it('orders newest-first and keeps receipt review links for the bridge', () => {
    const entries = mergeActivity(
      [{ id: 'r1', createdAt: new Date('2026-12-10T10:00:00Z'), summary: 'Assigned 2 entries', actionType: 'ASSIGNMENT_BATCH_APPLY', reviewId: 'review-1' }],
      [{ id: 'f1', createdAt: new Date('2026-12-12T10:00:00Z'), summary: 'Rent check: status UNPAID (rent)', monitorType: 'RENT_CHECK', dismissedAt: null }],
      50,
      true,
    )
    expect(entries.map(e => e.id)).toEqual(['f1', 'r1'])
    expect(entries[1].kind).toBe('receipt')
    if (entries[1].kind === 'receipt') {
      expect(entries[1].reviewId).toBe('review-1')
      expect(entries[1].href).toBe('/review/review-1')
    }
  })

  it('keeps dismissed findings visible and respects the limit', () => {
    const entries = mergeActivity(
      [{ id: 'r1', createdAt: new Date('2026-12-10T10:00:00Z'), summary: 's1', actionType: 'CATEGORY_GROUP_APPLY', reviewId: 'review-1' }],
      [
        { id: 'f1', createdAt: new Date('2026-12-11T10:00:00Z'), summary: 's2', monitorType: 'SAVED_QUESTION', dismissedAt: new Date('2026-12-11T12:00:00Z') },
        { id: 'f2', createdAt: new Date('2026-12-09T10:00:00Z'), summary: 's3', monitorType: 'REVIEW_CADENCE', dismissedAt: null },
      ],
      2,
    )
    expect(entries).toHaveLength(2)
    expect(entries[0].id).toBe('f1')
    expect(entries[0].kind).toBe('finding')
    if (entries[0].kind === 'finding') expect(entries[0].dismissedAt).toBe('2026-12-11T12:00:00.000Z')
  })

  it('breaks ties deterministically by kind then id', () => {
    const same = new Date('2026-12-10T10:00:00Z')
    const entries = mergeActivity(
      [{ id: 'r2', createdAt: same, summary: 's', actionType: 'A', reviewId: null }],
      [{ id: 'f1', createdAt: same, summary: 's', monitorType: 'RENT_CHECK', dismissedAt: null }],
      50,
    )
    expect(entries.map(e => e.kind)).toEqual(['finding', 'receipt'])
  })

  it('suppresses receipt review links only when review is disabled', () => {
    const receipts = [
      { id: 'r1', createdAt: new Date('2026-12-10T10:00:00Z'), summary: 's', actionType: 'A', reviewId: 'review-1' },
    ]

    const disabled = mergeActivity(receipts, [], 50, false)
    const enabled = mergeActivity(receipts, [], 50, true)

    expect(disabled[0]).toMatchObject({ kind: 'receipt', reviewId: 'review-1', href: null })
    expect(enabled[0]).toMatchObject({ kind: 'receipt', reviewId: 'review-1', href: '/review/review-1' })
  })
})
