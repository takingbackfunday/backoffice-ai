/**
 * Stage A M4 — BackgroundJob atomic claim + stale-RUNNING reaper (T29).
 * Disposable Postgres suite (run via `pnpm test:splits-postgres`).
 */
import { randomUUID } from 'node:crypto'
import type { Prisma } from '@/generated/prisma/client'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const handlers = vi.hoisted(() => ({
  matchInvoicePayments: vi.fn(),
  matchReceiptTransactions: vi.fn(),
  runRulesAgentInBackground: vi.fn(),
  processInboundEmail: vi.fn(),
  beforeFindingInsert: vi.fn<() => Promise<void>>(),
}))

vi.mock('@/lib/prisma', async () => {
  const { db } = await import('./domain/postgres-fixture')
  return { prisma: db.$extends({
    query: {
      monitorFinding: {
        async $allOperations({ operation, args, query }) {
          if (operation === 'create' || operation === 'createMany') await handlers.beforeFindingInsert()
          return query(args)
        },
      },
    },
  }) }
})
vi.mock('@/lib/agent/run-rules-agent', () => ({ runRulesAgentInBackground: handlers.runRulesAgentInBackground }))
vi.mock('@/lib/invoice-matching', () => ({ matchInvoicePayments: handlers.matchInvoicePayments }))
vi.mock('@/lib/receipt-matching', () => ({ matchReceiptTransactions: handlers.matchReceiptTransactions }))
vi.mock('@/lib/inbound-receipts/service', () => ({ processInboundEmail: handlers.processInboundEmail }))

import { prisma as db } from '@/lib/prisma'
import { BATCH_LIMIT, MAX_ATTEMPTS, drainPendingJobs, drainSingleJob } from '@/lib/background-jobs'
import { owner } from './domain/postgres-fixture'
import { createMonitor } from './domain/proactive-monitors'

const userId = `bg-jobs-test-${randomUUID()}`

async function enqueueRow(overrides: {
  status?: string
  attempts?: number
  startedAt?: Date | null
  createdAt?: Date
  type?: string
  payload?: Record<string, unknown>
} = {}) {
  return db.backgroundJob.create({
    data: {
      userId,
      type: overrides.type ?? 'invoice-matching',
      payload: (overrides.payload ?? { userId, importedIds: [randomUUID()] }) as Prisma.InputJsonValue,
      status: overrides.status ?? 'PENDING',
      attempts: overrides.attempts ?? 0,
      startedAt: overrides.startedAt ?? null,
      createdAt: overrides.createdAt ?? new Date(),
    },
  })
}

async function queueProactiveMonitorJob({ userId, checking, base }: Awaited<ReturnType<typeof owner>>) {
  const batch = await db.importBatch.create({ data: { accountId: checking.id, filename: 'Dec.csv', rowCount: 1 } })
  await db.transaction.create({ data: { ...base, importBatchId: batch.id, duplicateHash: randomUUID() } })
  return db.backgroundJob.create({
    data: { userId, type: 'proactive-monitor', payload: { userId, importBatchId: batch.id } },
  })
}

beforeEach(async () => {
  vi.clearAllMocks()
  // Disposable database dedicated to this suite: clear all rows so leftover
  // jobs from an interrupted run can't be claimed by the next test.
  await db.backgroundJob.deleteMany({})
  handlers.matchInvoicePayments.mockResolvedValue(undefined)
})
afterEach(() => {
  handlers.beforeFindingInsert.mockReset()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})
afterAll(async () => db.$disconnect())

it('finishes two distinct same-fact import jobs in one attempt with one finding', async () => {
  vi.stubEnv('PROACTIVE_MONITORS_ENABLED', '1')
  const fixture = await owner('personal')
  const { userId } = fixture
  const monitor = await createMonitor(db, userId, { type: 'REVIEW_CADENCE', config: { cadence: 'MONTHLY' } })
  // Seed the pending rows directly: enqueueJob starts an immediate drain.
  const jobs = [await queueProactiveMonitorJob(fixture), await queueProactiveMonitorJob(fixture)]
  // Both workers must reach the INSERT before either can write. Release on
  // completion too, so a worker that skips the INSERT cannot strand its peer.
  let release!: () => void
  const barrier = new Promise<void>(resolve => { release = resolve })
  handlers.beforeFindingInsert.mockImplementationOnce(() => barrier).mockImplementationOnce(async () => release())
  await Promise.all(jobs.map(job => drainSingleJob(job.id).finally(release)))

  expect(handlers.beforeFindingInsert).toHaveBeenCalledTimes(2)
  expect(await db.monitorFinding.count({ where: { monitorId: monitor.id } })).toBe(1)
  const results = await db.backgroundJob.findMany({
    where: { id: { in: jobs.map(job => job.id) } }, select: { status: true, attempts: true, lastError: true },
  })
  expect(results).toEqual(jobs.map(() => ({ status: 'DONE', attempts: 1, lastError: null })))
})

it.each(['immediate', 'cron'] as const)('skips a pending proactive-monitor job when the flag switches off (%s)', async mode => {
  vi.stubEnv('PROACTIVE_MONITORS_ENABLED', '1')
  const fixture = await owner('personal')
  const monitor = await createMonitor(db, fixture.userId, { type: 'REVIEW_CADENCE', config: { cadence: 'MONTHLY' } })
  const job = await queueProactiveMonitorJob(fixture)

  vi.stubEnv('PROACTIVE_MONITORS_ENABLED', '0')
  const unrelated = mode === 'cron' ? await enqueueRow() : null
  if (mode === 'immediate') await drainSingleJob(job.id)
  else await drainPendingJobs()

  const skipped = await db.backgroundJob.findUniqueOrThrow({ where: { id: job.id } })
  expect(skipped).toMatchObject({
    status: 'SKIPPED', attempts: 1, lastError: null, completedAt: expect.any(Date),
  })
  expect(await db.proactiveMonitor.findUniqueOrThrow({ where: { id: monitor.id } })).toMatchObject({
    lastEvaluatedAt: null, lastFindingHash: null,
  })
  expect(await db.monitorFinding.count({ where: { monitorId: monitor.id } })).toBe(0)
  expect(handlers.beforeFindingInsert).not.toHaveBeenCalled()

  if (unrelated) {
    expect(await db.backgroundJob.findUniqueOrThrow({ where: { id: unrelated.id } })).toMatchObject({
      status: 'DONE', attempts: 1, lastError: null, completedAt: expect.any(Date),
    })
    expect(handlers.matchInvoicePayments).toHaveBeenCalledTimes(1)
  }

  vi.stubEnv('PROACTIVE_MONITORS_ENABLED', '1')
  await expect(drainPendingJobs()).resolves.toEqual({ processed: 0, failed: 0 })
  expect(await db.backgroundJob.findUniqueOrThrow({ where: { id: job.id } })).toMatchObject({
    status: 'SKIPPED', attempts: 1, lastError: null, completedAt: skipped.completedAt,
  })
  expect(await db.monitorFinding.count({ where: { monitorId: monitor.id } })).toBe(0)
  expect(handlers.beforeFindingInsert).not.toHaveBeenCalled()
})

describe('BackgroundJob atomic claim and recovery on disposable Postgres (T29)', () => {
  it('runs a job at most once under concurrent drains (immediate + cron overlap)', async () => {
    const job = await enqueueRow()
    let resolveHandler!: () => void
    const gate = new Promise<void>(resolve => { resolveHandler = resolve })
    handlers.matchInvoicePayments.mockImplementation(async () => { await gate })

    const first = drainPendingJobs()
    const second = drainPendingJobs()
    // Wait until the handler is actually invoked, then let it finish.
    await vi.waitFor(() => expect(handlers.matchInvoicePayments).toHaveBeenCalledTimes(1))
    resolveHandler()
    const results = await Promise.all([first, second])

    expect(handlers.matchInvoicePayments).toHaveBeenCalledTimes(1)
    expect(results.reduce((s, r) => s + r.processed, 0)).toBe(1)
    expect(results.reduce((s, r) => s + r.failed, 0)).toBe(0)
    const row = await db.backgroundJob.findUniqueOrThrow({ where: { id: job.id } })
    expect(row.status).toBe('DONE')
    expect(row.attempts).toBe(1)
  })

  it('recovers a stale RUNNING row after simulated mid-run suspension', async () => {
    const stale = await enqueueRow({
      status: 'RUNNING',
      attempts: 1,
      startedAt: new Date(Date.now() - 15 * 60 * 1000),
    })
    const result = await drainPendingJobs()
    expect(result.processed).toBe(1)
    expect(handlers.matchInvoicePayments).toHaveBeenCalledTimes(1)
    const row = await db.backgroundJob.findUniqueOrThrow({ where: { id: stale.id } })
    expect(row.status).toBe('DONE')
    expect(row.attempts).toBe(2)
  })

  it('marks a stale RUNNING row FAILED when it is already at MAX_ATTEMPTS', async () => {
    const stale = await enqueueRow({
      status: 'RUNNING',
      attempts: MAX_ATTEMPTS,
      startedAt: new Date(Date.now() - 15 * 60 * 1000),
    })
    const result = await drainPendingJobs()
    expect(result).toEqual({ processed: 0, failed: 0 })
    expect(handlers.matchInvoicePayments).not.toHaveBeenCalled()
    const row = await db.backgroundJob.findUniqueOrThrow({ where: { id: stale.id } })
    expect(row.status).toBe('FAILED')
    expect(row.lastError).toBe('Timed out while running (machine suspended)')
  })

  it('does not double-count attempts across failures and fails at MAX_ATTEMPTS', async () => {
    const job = await enqueueRow()
    handlers.matchInvoicePayments.mockRejectedValue(new Error('permanent failure'))

    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      const result = await drainPendingJobs()
      expect(result.failed).toBe(1)
      const row = await db.backgroundJob.findUniqueOrThrow({ where: { id: job.id } })
      expect(row.attempts).toBe(attempt)
      expect(row.status).toBe(attempt >= MAX_ATTEMPTS ? 'FAILED' : 'PENDING')
    }
    expect(handlers.matchInvoicePayments).toHaveBeenCalledTimes(MAX_ATTEMPTS)
  })

  it('claims at most BATCH_LIMIT jobs per drain invocation', async () => {
    for (let i = 0; i < BATCH_LIMIT + 3; i++) await enqueueRow()
    const first = await drainPendingJobs()
    expect(first.processed).toBe(BATCH_LIMIT)
    expect(first.failed).toBe(0)
    const remaining = await db.backgroundJob.count({ where: { userId, status: 'PENDING' } })
    expect(remaining).toBe(3)
  })
})
