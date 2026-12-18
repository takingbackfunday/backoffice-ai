import { expect, it } from 'vitest'
import {
  computeDedupKey,
  isMonitorEligible,
  parseMonitorConfig,
} from './proactive-monitors'

const now = new Date('2026-12-16T12:00:00Z')

it('T24: respects PAUSED, DISMISSED, and snoozedUntil in the future', () => {
  expect(isMonitorEligible({ status: 'ACTIVE', snoozedUntil: null }, now)).toBe(true)
  expect(isMonitorEligible({ status: 'PAUSED', snoozedUntil: null }, now)).toBe(false)
  expect(isMonitorEligible({ status: 'DISMISSED', snoozedUntil: null }, now)).toBe(false)
  expect(isMonitorEligible({ status: 'SNOOZED', snoozedUntil: new Date('2026-12-23T12:00:00Z') }, now)).toBe(false)
  // Expired snooze re-enables evaluation without a status change.
  expect(isMonitorEligible({ status: 'SNOOZED', snoozedUntil: new Date('2026-12-09T12:00:00Z') }, now)).toBe(true)
  // ACTIVE with a future snooze date is still suppressed.
  expect(isMonitorEligible({ status: 'ACTIVE', snoozedUntil: new Date('2026-12-20T12:00:00Z') }, now)).toBe(false)
})

it('T27: dedupKey is a deterministic sha256 of monitorId + period + factHash', () => {
  const a = computeDedupKey('mon-1', '2026-12-01..2026-12-31', 'fact-a')
  expect(a).toMatch(/^[0-9a-f]{64}$/)
  expect(computeDedupKey('mon-1', '2026-12-01..2026-12-31', 'fact-a')).toBe(a)
  expect(computeDedupKey('mon-1', '2026-12-01..2026-12-31', 'fact-b')).not.toBe(a)
  expect(computeDedupKey('mon-2', '2026-12-01..2026-12-31', 'fact-a')).not.toBe(a)
  expect(computeDedupKey('mon-1', '2027-01-01..2027-01-31', 'fact-a')).not.toBe(a)
})

it('T12/T18: parses strict configs and rejects unknown keys', () => {
  expect(parseMonitorConfig('RENT_CHECK', { leaseId: 'l-1', periodMonth: '2026-12' })).toEqual({
    leaseId: 'l-1', periodMonth: '2026-12',
  })
  expect(parseMonitorConfig('SAVED_QUESTION', { questionText: 'Did rent arrive?' })).toEqual({
    questionText: 'Did rent arrive?',
  })
  expect(parseMonitorConfig('REVIEW_CADENCE', { cadence: 'MONTHLY' })).toEqual({ cadence: 'MONTHLY' })
  expect(() => parseMonitorConfig('RENT_CHECK', { leaseId: 'l-1', unexpected: true })).toThrow()
  expect(() => parseMonitorConfig('SAVED_QUESTION', { questionText: '   ' })).toThrow()
  expect(() => parseMonitorConfig('REVIEW_CADENCE', { cadence: 'WEEKLY' })).toThrow()
  expect(() => parseMonitorConfig('RENT_CHECK', { periodMonth: '2026-13' })).toThrow()
})
