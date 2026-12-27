import { describe, expect, it } from 'vitest'
import { PeriodDetailRequestTracker } from './period-detail-request'

// Race guard for quickly changing the selected period: only the most
// recent fetch may apply its result, and only for the period it requested.
describe('PeriodDetailRequestTracker', () => {
  it('supersedes an earlier request when a newer period is picked', () => {
    const tracker = new PeriodDetailRequestTracker()
    const first = tracker.begin()
    const second = tracker.begin()

    expect(first.signal.aborted).toBe(true)
    expect(second.signal.aborted).toBe(false)
    expect(tracker.isCurrent(first.sequence)).toBe(false)
    expect(tracker.isCurrent(second.sequence)).toBe(true)
  })

  it('rejects a latest-sequence payload for a different period', () => {
    const tracker = new PeriodDetailRequestTracker()
    const { sequence } = tracker.begin()
    expect(tracker.isCurrent(sequence, 'period-a', 'period-b')).toBe(false)
    expect(tracker.isCurrent(sequence, 'period-b', 'period-b')).toBe(true)
    expect(tracker.isCurrent(sequence)).toBe(true)
  })

  it('drops the in-flight request on invalidate (unmount)', () => {
    const tracker = new PeriodDetailRequestTracker()
    const { sequence, signal } = tracker.begin()
    tracker.invalidate()
    expect(signal.aborted).toBe(true)
    expect(tracker.isCurrent(sequence)).toBe(false)
  })

  it('accepts a fresh request after invalidation', () => {
    const tracker = new PeriodDetailRequestTracker()
    const first = tracker.begin()
    tracker.invalidate()
    const second = tracker.begin()
    expect(tracker.isCurrent(first.sequence)).toBe(false)
    expect(tracker.isCurrent(second.sequence, 'period-1', 'period-1')).toBe(true)
  })
})
