import { expect, it, vi } from 'vitest'
import { missing } from './errors'
import {
  PatchMonitorBodySchema,
  computeDedupKey,
  createMonitor,
  isMonitorEligible,
  parseMonitorConfig,
} from './proactive-monitors'

const accountsMock = vi.hoisted(() => ({ lockOwnedAccounts: vi.fn() }))
vi.mock('@/lib/accounts', () => ({ lockOwnedAccounts: accountsMock.lockOwnedAccounts }))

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

it('rejects duplicate accountIds with a bad-request error', () => {
  const attempts = [
    () => parseMonitorConfig('RENT_CHECK', { accountIds: ['a-1', 'a-1'] }),
    () => parseMonitorConfig('SAVED_QUESTION', { questionText: 'Any gaps?', accountIds: ['a-1', 'a-1'] }),
    () => parseMonitorConfig('REVIEW_CADENCE', { cadence: 'MONTHLY', accountIds: ['a-1', 'a-1'] }),
  ]
  for (const attempt of attempts) {
    expect(attempt).toThrowError(expect.objectContaining({ status: 400, code: 'INVALID_REQUEST' }))
  }
})

it('requires complete, ordered SAVED_QUESTION period ranges and allows equal dates', () => {
  const questionText = 'Any gaps?'
  const invalidRanges = [
    { periodStart: '2026-12-01' },
    { periodEnd: '2026-12-31' },
    { periodStart: '2026-12-31', periodEnd: '2026-12-01' },
  ]
  for (const range of invalidRanges) {
    expect(() => parseMonitorConfig('SAVED_QUESTION', { questionText, ...range }))
      .toThrowError(expect.objectContaining({ status: 400, code: 'INVALID_REQUEST' }))
  }
  expect(parseMonitorConfig('SAVED_QUESTION', {
    questionText, periodStart: '2026-12-01', periodEnd: '2026-12-01',
  })).toEqual({ questionText, periodStart: '2026-12-01', periodEnd: '2026-12-01' })
})

it('createMonitor locks explicit config accountIds inside the transaction before inserting', async () => {
  const create = vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({
    id: 'mon-1', ...data, snoozedUntil: null, lastEvaluatedAt: null, lastFindingHash: null,
    createdAt: new Date(), updatedAt: new Date(),
  }))
  const tx = { proactiveMonitor: { create } }
  const db = { $transaction: vi.fn(async (cb: (client: typeof tx) => unknown) => cb(tx)) }
  accountsMock.lockOwnedAccounts.mockResolvedValue(undefined)
  const monitor = await createMonitor(db as never, 'user-1', {
    type: 'REVIEW_CADENCE', config: { cadence: 'MONTHLY', accountIds: ['acct-2', 'acct-1'] },
  })
  expect(accountsMock.lockOwnedAccounts).toHaveBeenCalledWith(tx, 'user-1', ['acct-2', 'acct-1'])
  expect(create).toHaveBeenCalledTimes(1)
  expect(monitor).toMatchObject({ id: 'mon-1', status: 'ACTIVE' })
})

it('createMonitor inserts nothing when a config account is missing or foreign', async () => {
  const create = vi.fn()
  const tx = { proactiveMonitor: { create } }
  const db = { $transaction: vi.fn(async (cb: (client: typeof tx) => unknown) => cb(tx)) }
  accountsMock.lockOwnedAccounts.mockRejectedValue(missing())
  await expect(createMonitor(db as never, 'user-1', {
    type: 'REVIEW_CADENCE', config: { cadence: 'MONTHLY', accountIds: ['acct-foreign'] },
  })).rejects.toMatchObject({ status: 404, code: 'NOT_FOUND' })
  expect(create).not.toHaveBeenCalled()
})

it('rejects an empty monitor PATCH with a useful validation message', () => {
  const parsed = PatchMonitorBodySchema.safeParse({})
  expect(parsed.success).toBe(false)
  if (!parsed.success) {
    expect(parsed.error.issues).toContainEqual(expect.objectContaining({
      message: 'Provide at least one field to update.',
    }))
  }
  expect(PatchMonitorBodySchema.safeParse({ status: 'ACTIVE' }).success).toBe(true)
})
