import { describe, expect, it } from 'vitest'
import { nextOpenAfter, nextOpenAfterPosition, orderedQueueItems, queueCounts, queueItemDescription, type QueueItemLike } from '../queue-order'
import { chunkBatches, BATCH_LIMIT } from '../batches'

function item(over: Partial<QueueItemLike> & Pick<QueueItemLike, 'itemType' | 'itemKey'>): QueueItemLike {
  return {
    disposition: 'OPEN',
    rowCount: 1,
    rows: [{ date: '2026-11-15', description: 'Entry' }],
    ...over,
  }
}

describe('review queue order', () => {
  it('orders by type, then oldest row date, then itemKey', () => {
    const items = [
      item({ itemType: 'UNDECIDED_ASSIGNMENT', itemKey: 'undecided:1', rows: [{ date: '2026-11-01', description: 'U' }] }),
      item({ itemType: 'CATEGORY_GROUP', itemKey: 'group:b', rows: [{ date: '2026-11-20', description: 'G' }, { date: '2026-11-05', description: 'G2' }] }),
      item({ itemType: 'RENT_CREDIT_EXCEPTION', itemKey: 'rent:1', rows: [{ date: '2026-11-02', description: 'R' }] }),
      item({ itemType: 'OVERLAP_AMBIGUOUS', itemKey: 'overlap:b', rows: [{ date: '2026-11-10', description: 'O' }] }),
      item({ itemType: 'OVERLAP_AMBIGUOUS', itemKey: 'overlap:a', rows: [{ date: '2026-11-10', description: 'O' }] }),
      item({ itemType: 'CATEGORY_GROUP', itemKey: 'group:a', rows: [{ date: '2026-11-03', description: 'G' }] }),
      item({ itemType: 'OUTLIER_TX', itemKey: 'tx:1', rows: [{ date: '2026-11-01', description: 'T' }] }),
    ]
    expect(orderedQueueItems(items).map(i => i.itemKey)).toEqual([
      'overlap:a', 'overlap:b', 'rent:1', 'group:a', 'group:b', 'tx:1', 'undecided:1',
    ])
    // Input is not mutated.
    expect(items[0].itemKey).toBe('undecided:1')
  })

  it('counts OPEN as decisions left, with deferred and dismissed separate', () => {
    const items = [
      item({ itemType: 'OUTLIER_TX', itemKey: 'a' }),
      item({ itemType: 'OUTLIER_TX', itemKey: 'b', disposition: 'DEFERRED' }),
      item({ itemType: 'OUTLIER_TX', itemKey: 'c', disposition: 'DISMISSED' }),
      item({ itemType: 'OUTLIER_TX', itemKey: 'd' }),
    ]
    expect(queueCounts(items)).toEqual({ open: 2, deferred: 1, dismissed: 1 })
    expect(queueCounts([], { open: 2, deferred: 1, dismissed: 1 })).toEqual({ open: 2, deferred: 1, dismissed: 1 })
  })

  it('finds the next OPEN item after the current one, wrapping only when none follows', () => {
    const items = [
      item({ itemType: 'OVERLAP_AMBIGUOUS', itemKey: 'overlap:1' }),
      item({ itemType: 'CATEGORY_GROUP', itemKey: 'group:1' }),
      item({ itemType: 'OUTLIER_TX', itemKey: 'tx:1', disposition: 'DEFERRED' }),
    ]
    expect(nextOpenAfter(items, items[0])?.itemKey).toBe('group:1')
    // Nothing OPEN after group:1, so wrap to the first OPEN item.
    expect(nextOpenAfter(items, items[1])?.itemKey).toBe('overlap:1')
    expect(nextOpenAfter([items[1]], items[1])).toBeNull()
    expect(nextOpenAfter(items, item({ itemType: 'OUTLIER_TX', itemKey: 'gone' }))?.itemKey).toBe('overlap:1')
  })

  it('advances by the position captured before a mutation, not to the first OPEN item', () => {
    const before = [
      item({ itemType: 'OVERLAP_AMBIGUOUS', itemKey: 'overlap:1' }),
      item({ itemType: 'RENT_CREDIT_EXCEPTION', itemKey: 'rent:1' }),
      item({ itemType: 'CATEGORY_GROUP', itemKey: 'group:1' }),
      item({ itemType: 'OUTLIER_TX', itemKey: 'tx:1' }),
    ]
    // Rent was deferred by the mutation: still present but no longer OPEN.
    const fresh = before.map(i => i.itemKey === 'rent:1' ? { ...i, disposition: 'DEFERRED' as const } : i)
    expect(nextOpenAfterPosition(before, before[1], fresh)?.itemKey).toBe('group:1')
    // Current resolved and gone from fresh data: still the item after its old position.
    const freshWithoutRent = fresh.filter(i => i.itemKey !== 'rent:1')
    expect(nextOpenAfterPosition(before, before[1], freshWithoutRent)?.itemKey).toBe('group:1')
    // Last item resolved: wrap to the first OPEN item.
    expect(nextOpenAfterPosition(before, before[3], freshWithoutRent)?.itemKey).toBe('overlap:1')
  })

  it('describes the next item in plain words with its transaction count', () => {
    expect(queueItemDescription(item({ itemType: 'OVERLAP_AMBIGUOUS', itemKey: 'o', rows: [{ date: '2026-11-01', description: 'Rent' }] })))
      .toBe('possible duplicate · Rent')
    expect(queueItemDescription(item({ itemType: 'CATEGORY_GROUP', itemKey: 'g', rowCount: 3, rows: [{ date: '2026-11-01', description: 'Bright Cleaning' }] })))
      .toBe('category group · Bright Cleaning · 3 entries')
    expect(queueItemDescription(item({ itemType: 'UNDECIDED_ASSIGNMENT', itemKey: 'u', rowCount: 1, rows: [{ date: '2026-11-01', description: 'Bright Cleaning' }] })))
      .toBe('project assignment · Bright Cleaning')
    expect(queueItemDescription(item({ itemType: 'UNDECIDED_ASSIGNMENT', itemKey: 'u2', rowCount: 4, rows: [{ date: '2026-11-01', description: 'Bright Cleaning' }] })))
      .toBe('project assignment · Bright Cleaning · 4 entries')
  })
})

describe('review batches', () => {
  it('splits into batches of at most 500 without losing entries', () => {
    const ids = Array.from({ length: 1201 }, (_, i) => `tx-${i}`)
    const batches = chunkBatches(ids)
    expect(batches.map(b => b.length)).toEqual([500, 500, 201])
    expect(batches.flat()).toEqual(ids)
    expect(BATCH_LIMIT).toBe(500)
    expect(chunkBatches([])).toEqual([])
  })
})
