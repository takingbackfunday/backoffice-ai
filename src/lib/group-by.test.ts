import { describe, expect, it } from 'vitest'
import { groupBy } from '@/lib/group-by'

describe('groupBy', () => {
  it('groups items by key in first-seen key order, keeping item order', () => {
    const items = [{ k: 'b', v: 1 }, { k: 'a', v: 2 }, { k: 'b', v: 3 }]
    const grouped = groupBy(items, item => item.k)
    expect([...grouped.keys()]).toEqual(['b', 'a'])
    expect(grouped.get('b')?.map(item => item.v)).toEqual([1, 3])
    expect(grouped.get('a')?.map(item => item.v)).toEqual([2])
  })

  it('accepts any iterable and returns an empty map for no items', () => {
    expect([...groupBy(new Set<number>(), value => value)]).toEqual([])
  })
})
