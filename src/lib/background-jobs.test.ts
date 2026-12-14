import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  updateMany: vi.fn(),
  findUnique: vi.fn(),
  findMany: vi.fn(),
  update: vi.fn(),
  create: vi.fn(),
  queryRaw: vi.fn(),
  matchInvoicePayments: vi.fn(),
  matchReceiptTransactions: vi.fn(),
  runRulesAgentInBackground: vi.fn(),
  processInboundEmail: vi.fn(),
}))

vi.mock('@/lib/prisma', () => ({
  prisma: {
    backgroundJob: {
      updateMany: mocks.updateMany,
      findUnique: mocks.findUnique,
      findMany: mocks.findMany,
      update: mocks.update,
      create: mocks.create,
    },
    $queryRaw: mocks.queryRaw,
  },
}))
vi.mock('@/lib/agent/run-rules-agent', () => ({ runRulesAgentInBackground: mocks.runRulesAgentInBackground }))
vi.mock('@/lib/invoice-matching', () => ({ matchInvoicePayments: mocks.matchInvoicePayments }))
vi.mock('@/lib/receipt-matching', () => ({ matchReceiptTransactions: mocks.matchReceiptTransactions }))
vi.mock('@/lib/inbound-receipts/service', () => ({ processInboundEmail: mocks.processInboundEmail }))
vi.mock('@/lib/log', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))

import {
  BATCH_LIMIT,
  MAX_ATTEMPTS,
  drainPendingJobs,
  drainSingleJob,
  enqueueJob,
} from '@/lib/background-jobs'

beforeEach(() => {
  vi.clearAllMocks()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  mocks.matchInvoicePayments.mockResolvedValue(undefined)
  mocks.matchReceiptTransactions.mockResolvedValue(undefined)
  mocks.runRulesAgentInBackground.mockResolvedValue(undefined)
  mocks.processInboundEmail.mockResolvedValue(undefined)
  mocks.update.mockResolvedValue({})
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('drainSingleJob atomic claim and attempt accounting (T29)', () => {
  it('claims with a single conditional UPDATE that increments attempts once', async () => {
    mocks.updateMany.mockResolvedValue({ count: 1 })
    mocks.findUnique.mockResolvedValue({
      id: 'job-1', type: 'invoice-matching', payload: { userId: 'u1', importedIds: ['tx1'] }, attempts: 1,
    })

    const ok = await drainSingleJob('job-1')
    expect(ok).toBe(true)
    expect(mocks.updateMany).toHaveBeenCalledTimes(1)
    expect(mocks.updateMany.mock.calls[0][0]).toMatchObject({
      where: { id: 'job-1', status: 'PENDING', attempts: { lt: MAX_ATTEMPTS } },
      data: { status: 'RUNNING', attempts: { increment: 1 } },
    })
    expect(mocks.matchInvoicePayments).toHaveBeenCalledWith('u1', ['tx1'])
    expect(mocks.update).toHaveBeenCalledWith({
      where: { id: 'job-1' },
      data: { status: 'DONE', completedAt: expect.any(Date) },
    })
  })

  it('does not execute when the atomic claim finds no PENDING row (concurrent drain / overlap)', async () => {
    mocks.updateMany.mockResolvedValue({ count: 0 })
    expect(await drainSingleJob('job-1')).toBe(false)
    expect(mocks.findUnique).not.toHaveBeenCalled()
    expect(mocks.matchInvoicePayments).not.toHaveBeenCalled()
  })

  it('two concurrent immediate drains run the job at most once', async () => {
    let claimed = false
    mocks.updateMany.mockImplementation(async () => {
      if (claimed) return { count: 0 }
      claimed = true
      return { count: 1 }
    })
    mocks.findUnique.mockResolvedValue({
      id: 'job-1', type: 'invoice-matching', payload: { userId: 'u1', importedIds: ['tx1'] }, attempts: 1,
    })

    const results = await Promise.all([drainSingleJob('job-1'), drainSingleJob('job-1')])
    expect(results.sort()).toEqual([false, true])
    expect(mocks.matchInvoicePayments).toHaveBeenCalledTimes(1)
  })

  it('does not double-increment attempts when execution fails', async () => {
    mocks.updateMany.mockResolvedValue({ count: 1 })
    mocks.findUnique.mockResolvedValue({
      id: 'job-1', type: 'invoice-matching', payload: { userId: 'u1', importedIds: ['tx1'] }, attempts: 1,
    })
    mocks.matchInvoicePayments.mockRejectedValue(new Error('boom'))

    expect(await drainSingleJob('job-1')).toBe(false)
    expect(mocks.update).toHaveBeenCalledWith({
      where: { id: 'job-1' },
      data: { status: 'PENDING', lastError: 'boom', startedAt: null },
    })
    // attempts not included in failure update (claim already incremented it)
    expect(mocks.update.mock.calls[0][0].data).not.toHaveProperty('attempts')
  })

  it('marks FAILED when the claimed attempt reaches MAX_ATTEMPTS', async () => {
    mocks.updateMany.mockResolvedValue({ count: 1 })
    mocks.findUnique.mockResolvedValue({
      id: 'job-1', type: 'invoice-matching', payload: { userId: 'u1', importedIds: ['tx1'] }, attempts: MAX_ATTEMPTS,
    })
    mocks.matchInvoicePayments.mockRejectedValue(new Error('still broken'))

    expect(await drainSingleJob('job-1')).toBe(false)
    expect(mocks.update).toHaveBeenCalledWith({
      where: { id: 'job-1' },
      data: { status: 'FAILED', lastError: 'still broken', completedAt: expect.any(Date) },
    })
    expect(mocks.update.mock.calls[0][0].data).not.toHaveProperty('attempts')
  })

  it('enqueueJob kicks an immediate drain using atomic claim', async () => {
    mocks.create.mockResolvedValue({ id: 'job-new' })
    mocks.updateMany.mockResolvedValue({ count: 0 })
    const id = await enqueueJob('receipt-matching', 'u1', { userId: 'u1', importedIds: ['tx1'] })
    expect(id).toBe('job-new')
    await vi.waitFor(() => expect(mocks.updateMany).toHaveBeenCalled())
    expect(mocks.updateMany.mock.calls[0][0].where).toEqual({
      id: 'job-new', status: 'PENDING', attempts: { lt: MAX_ATTEMPTS },
    })
  })
})

describe('drainPendingJobs stale reaper and batch loop (T29)', () => {
  it('reaps stale RUNNING rows before claiming and claims a bounded batch', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-14T12:00:00.000Z') })
    mocks.updateMany.mockResolvedValue({ count: 0 })
    mocks.queryRaw.mockResolvedValue([])

    const result = await drainPendingJobs()
    expect(result).toEqual({ processed: 0, failed: 0 })

    const cutoff = new Date(Date.now() - 10 * 60 * 1000)
    expect(mocks.updateMany).toHaveBeenCalledTimes(2)
    expect(mocks.updateMany.mock.calls[0][0]).toEqual({
      where: { status: 'RUNNING', startedAt: { lt: cutoff }, attempts: { lt: MAX_ATTEMPTS } },
      data: { status: 'PENDING', startedAt: null },
    })
    expect(mocks.updateMany.mock.calls[1][0]).toEqual({
      where: { status: 'RUNNING', startedAt: { lt: cutoff }, attempts: { gte: MAX_ATTEMPTS } },
      data: { status: 'FAILED', lastError: 'Timed out while running (machine suspended)' },
    })
    expect(mocks.queryRaw).toHaveBeenCalledTimes(1)
    const strings = mocks.queryRaw.mock.calls[0][0] as TemplateStringsArray
    const sqlText = strings.join('?')
    expect(sqlText).toContain('FOR UPDATE SKIP LOCKED')
    expect(sqlText).toContain('attempts = attempts + 1')
    expect(sqlText).toContain('LIMIT')
    // values passed to the template: claimedAt, MAX_ATTEMPTS, BATCH_LIMIT
    const values = mocks.queryRaw.mock.calls[0].slice(1)
    expect(values[0]).toEqual(cutoff === values[0] ? values[0] : expect.any(Date))
    expect(values.slice(1)).toEqual([MAX_ATTEMPTS, BATCH_LIMIT])
  })

  it('counts processed and failed accurately and does not re-claim within the same batch', async () => {
    mocks.updateMany.mockResolvedValue({ count: 0 })
    mocks.queryRaw.mockResolvedValue([{ id: 'j-ok' }, { id: 'j-fail' }])
    mocks.findMany.mockResolvedValue([
      { id: 'j-ok', type: 'invoice-matching', payload: { userId: 'u1', importedIds: ['tx1'] }, attempts: 1, createdAt: new Date('2026-01-01') },
      { id: 'j-fail', type: 'invoice-matching', payload: { userId: 'u1', importedIds: ['tx2'] }, attempts: 1, createdAt: new Date('2026-01-02') },
    ])
    mocks.matchInvoicePayments
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('fail'))

    const result = await drainPendingJobs()
    expect(result).toEqual({ processed: 1, failed: 1 })
    expect(mocks.matchInvoicePayments).toHaveBeenCalledTimes(2)
  })
})
