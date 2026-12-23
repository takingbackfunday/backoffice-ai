import { describe, expect, it } from 'vitest'
import { batchCount, batchPosition } from '../batches'

describe('batchPosition', () => {
  it('numbers pending chunks from 1 before anything is completed', () => {
    expect(batchPosition(0, 0, 2)).toEqual({ current: 1, total: 2 })
    expect(batchPosition(1, 0, 2)).toEqual({ current: 2, total: 2 })
    expect(batchPosition(2, 0, 3)).toEqual({ current: 3, total: 3 })
  })

  it('numbers after fully completed batches: 520 entries fully applying batch 1 leaves 2 of 2', () => {
    expect(batchPosition(0, 1, 1)).toEqual({ current: 2, total: 2 })
    expect(batchPosition(0, 1, 2)).toEqual({ current: 2, total: 3 })
    expect(batchPosition(1, 1, 2)).toEqual({ current: 3, total: 3 })
  })

  it('stays unique after a partial apply completes no original batch (reviewer scenario)', () => {
    // 1000 rows, 1 applied from batch 1: 999 pending re-chunk into 2 batches,
    // neither may share a label.
    const labels = [batchPosition(0, 0, 2), batchPosition(1, 0, 2)]
    expect(labels).toEqual([{ current: 1, total: 2 }, { current: 2, total: 2 }])
    expect(new Set(labels.map(l => l.current)).size).toBe(2)
  })

  it('never exceeds the total and guards the empty case', () => {
    expect(batchPosition(0, 2, 0)).toEqual({ current: 2, total: 2 })
    expect(batchCount(520)).toBe(2)
    expect(batchCount(1201)).toBe(3)
  })
})
