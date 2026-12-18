import { Prisma } from '@/generated/prisma/client'
import { prisma } from '@/lib/prisma'
import { runRulesAgentInBackground } from '@/lib/agent/run-rules-agent'
import { matchInvoicePayments } from '@/lib/invoice-matching'
import { matchReceiptTransactions } from '@/lib/receipt-matching'
import { processInboundEmail } from '@/lib/inbound-receipts/service'
import { evaluateMonitorsForImport, proactiveMonitorJobEnabled } from '@/lib/domain/proactive-monitors'

export type JobType = 'rules-agent' | 'invoice-matching' | 'receipt-matching' | 'inbound-receipt' | 'proactive-monitor'

export type JobPayload = {
  'rules-agent': { userId: string }
  'invoice-matching': { userId: string; importedIds: string[] }
  'receipt-matching': { userId: string; importedIds: string[] }
  'inbound-receipt': { userId: string; inboundEmailId: string }
  'proactive-monitor': { userId: string; importBatchId: string }
}

export const MAX_ATTEMPTS = 3
export const BATCH_LIMIT = 10
const STALE_RUNNING_MS = 10 * 60 * 1000
const STALE_ERROR_MESSAGE = 'Timed out while running (machine suspended)'

/**
 * Enqueue a background job. Inserts a PENDING row and optionally kicks an
 * immediate in-process drain (best-effort, keeps current latency characteristics).
 */
export async function enqueueJob<T extends JobType>(
  type: T,
  userId: string,
  payload: JobPayload[T],
): Promise<string> {
  const job = await prisma.backgroundJob.create({
    data: {
      userId,
      type,
      payload: payload as unknown as Prisma.InputJsonValue,
      status: 'PENDING',
    },
  })

  // Best-effort immediate drain — don't await, don't block the response.
  // If the machine suspends before this resolves, the cron drain will pick it up.
  drainSingleJob(job.id).catch((err) => {
    console.error(`[bg-jobs] immediate drain failed for ${job.id}:`, err instanceof Error ? err.message : err)
  })

  return job.id
}

/**
 * Atomically claim a single PENDING job and execute it once (used for the
 * immediate drain after enqueue). The claim increments `attempts` exactly once;
 * executeJob never increments it again.
 */
export async function drainSingleJob(jobId: string): Promise<boolean> {
  const claimed = await prisma.backgroundJob.updateMany({
    where: { id: jobId, status: 'PENDING', attempts: { lt: MAX_ATTEMPTS } },
    data: { status: 'RUNNING', startedAt: new Date(), attempts: { increment: 1 } },
  })
  if (claimed.count === 0) return false

  const job = await prisma.backgroundJob.findUnique({ where: { id: jobId } })
  if (!job) return false
  return executeJob(job)
}

/**
 * Reap jobs stuck in RUNNING for > 10 minutes (e.g. Fly machine suspension),
 * then atomically claim up to BATCH_LIMIT PENDING jobs with FOR UPDATE SKIP LOCKED
 * and execute them once each (used by the cron drain endpoint).
 */
export async function drainPendingJobs(): Promise<{ processed: number; failed: number }> {
  // 1. Stale-RUNNING reaper.
  const staleCutoff = new Date(Date.now() - STALE_RUNNING_MS)
  await prisma.backgroundJob.updateMany({
    where: { status: 'RUNNING', startedAt: { lt: staleCutoff }, attempts: { lt: MAX_ATTEMPTS } },
    data: { status: 'PENDING', startedAt: null },
  })
  await prisma.backgroundJob.updateMany({
    where: { status: 'RUNNING', startedAt: { lt: staleCutoff }, attempts: { gte: MAX_ATTEMPTS } },
    data: { status: 'FAILED', lastError: STALE_ERROR_MESSAGE },
  })

  // 2. Atomic batch claim: attempts increments once at claim time.
  // Pass the JS timestamp rather than NOW() so "startedAt" (timestamp without
  // time zone) stays aligned with Prisma-written Dates and the JS stale cutoff.
  const claimedAt = new Date()
  const claimed = await prisma.$queryRaw<{ id: string }[]>`
    UPDATE "BackgroundJob"
    SET status = 'RUNNING', "startedAt" = ${claimedAt}, attempts = attempts + 1
    WHERE id IN (
      SELECT id FROM "BackgroundJob"
      WHERE status = 'PENDING' AND attempts < ${MAX_ATTEMPTS}
      ORDER BY "createdAt" ASC, id ASC
      LIMIT ${BATCH_LIMIT}
      FOR UPDATE SKIP LOCKED
    )
    RETURNING id
  `

  if (claimed.length === 0) return { processed: 0, failed: 0 }

  const ids = claimed.map(row => row.id)
  const jobs = await prisma.backgroundJob.findMany({
    where: { id: { in: ids } },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  })

  let processed = 0
  let failed = 0
  for (const job of jobs) {
    const ok = await executeJob(job)
    if (ok) processed++
    else failed++
  }
  return { processed, failed }
}

/**
 * Execute a single claimed job based on its type. Returns true on success and
 * false on handled failure. `job.attempts` already includes this claim's
 * increment, so failure updates never increment attempts again.
 */
async function executeJob(job: {
  id: string
  type: string
  payload: unknown
  attempts: number
}): Promise<boolean> {
  const payload = job.payload as Record<string, unknown>

  try {
    switch (job.type) {
      case 'rules-agent': {
        const userId = payload.userId as string
        await runRulesAgentInBackground(userId)
        break
      }
      case 'invoice-matching': {
        const userId = payload.userId as string
        const importedIds = payload.importedIds as string[]
        await matchInvoicePayments(userId, importedIds)
        break
      }
      case 'receipt-matching': {
        const userId = payload.userId as string
        const importedIds = payload.importedIds as string[]
        await matchReceiptTransactions(userId, importedIds)
        break
      }
      case 'inbound-receipt': {
        const inboundEmailId = payload.inboundEmailId as string
        await processInboundEmail(inboundEmailId)
        break
      }
      case 'proactive-monitor': {
        if (!proactiveMonitorJobEnabled()) {
          await prisma.backgroundJob.update({
            where: { id: job.id },
            data: { status: 'SKIPPED', completedAt: new Date(), lastError: null },
          })
          return true
        }
        const userId = payload.userId as string
        const importBatchId = payload.importBatchId as string
        await evaluateMonitorsForImport(prisma, userId, importBatchId)
        break
      }
      default:
        throw new Error(`Unknown job type: ${job.type}`)
    }

    await prisma.backgroundJob.update({
      where: { id: job.id },
      data: { status: 'DONE', completedAt: new Date() },
    })
    return true
  } catch (err) {
    const errorMessage = err instanceof Error ? err.message : String(err)
    // attempts was incremented once by the claim; never add 1 again here.
    const newStatus = job.attempts >= MAX_ATTEMPTS ? 'FAILED' : 'PENDING'

    await prisma.backgroundJob.update({
      where: { id: job.id },
      data: {
        status: newStatus,
        lastError: errorMessage,
        ...(newStatus === 'PENDING' ? { startedAt: null } : { completedAt: new Date() }),
      },
    })

    if (newStatus === 'FAILED') {
      console.error(`[bg-jobs] job ${job.id} (${job.type}) failed after ${job.attempts} attempts:`, errorMessage)
    }
    return false
  }
}

/**
 * Get recent jobs for a user (for status polling in the UI).
 */
export async function getRecentJobs(userId: string, limit = 10) {
  return prisma.backgroundJob.findMany({
    where: { userId },
    orderBy: { createdAt: 'desc' },
    take: limit,
    select: {
      id: true,
      type: true,
      status: true,
      attempts: true,
      lastError: true,
      createdAt: true,
      completedAt: true,
    },
  })
}

/** Get only the jobs created by one operation; user scoping is mandatory. */
export async function getJobsByIds(userId: string, ids: string[]) {
  if (ids.length === 0) return []
  return prisma.backgroundJob.findMany({
    where: { userId, id: { in: ids } },
    orderBy: { createdAt: 'asc' },
    select: {
      id: true,
      type: true,
      status: true,
      attempts: true,
      lastError: true,
      createdAt: true,
      completedAt: true,
    },
  })
}
