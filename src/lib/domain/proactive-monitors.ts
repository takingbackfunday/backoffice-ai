/**
 * Stage C C1 · Proactive Monitoring & Cadence (HA-P1–P6, HA-D4).
 *
 * Delegation ceiling (HA-H8): monitors NEVER execute financial writes or send
 * messages. Evaluation is deterministic (zero LLM calls) and only surfaces
 * findings into /review via MonitorFinding rows. Every monitor is owner-scoped
 * by userId; rent monitors require Property business type.
 */
import { createHash } from 'node:crypto'
import type { Prisma } from '@/generated/prisma/client'
import { z } from 'zod'
import { getUserBusinessType } from '@/lib/business-type'
import { day, fingerprint, type Scope, type Tx } from './scope'
import { getObservedCoverage } from './observed-coverage'
import { getRentStatusAndCandidates } from './rent-status'
import { DomainError, invalid, missing } from './errors'
import { proactiveMonitorsEnabled } from './review-pilot'

export const MonitorTypeSchema = z.enum(['RENT_CHECK', 'SAVED_QUESTION', 'REVIEW_CADENCE'])
export const MonitorStatusSchema = z.enum(['ACTIVE', 'PAUSED', 'SNOOZED', 'DISMISSED'])
export type MonitorType = z.infer<typeof MonitorTypeSchema>
export type MonitorStatus = z.infer<typeof MonitorStatusSchema>

const month = /^\d{4}-(0[1-9]|1[0-2])$/

/** Config shapes per monitor type. Extra keys are rejected (strict). */
export const RentCheckConfigSchema = z.object({
  leaseId: z.string().min(1).max(200).optional(),
  accountIds: z.array(z.string().min(1).max(200)).min(1).max(50).optional(),
  periodMonth: z.string().regex(month).optional(),
}).strict()
export const SavedQuestionConfigSchema = z.object({
  questionText: z.string().trim().min(1).max(500),
  accountIds: z.array(z.string().min(1).max(200)).min(1).max(50).optional(),
  periodStart: z.string().date().optional(),
  periodEnd: z.string().date().optional(),
}).strict()
export const ReviewCadenceConfigSchema = z.object({
  cadence: z.enum(['MONTHLY', 'QUARTERLY']),
  accountIds: z.array(z.string().min(1).max(200)).min(1).max(50).optional(),
}).strict()

export function parseMonitorConfig(type: MonitorType, config: unknown) {
  const schema = type === 'RENT_CHECK'
    ? RentCheckConfigSchema
    : type === 'SAVED_QUESTION'
      ? SavedQuestionConfigSchema
      : ReviewCadenceConfigSchema
  const parsed = schema.safeParse(config ?? {})
  if (!parsed.success) throw invalid(`Invalid config for ${type}: ${parsed.error.issues[0]?.message ?? 'check fields'}`)
  return parsed.data
}

export const CreateMonitorBodySchema = z.object({
  type: MonitorTypeSchema,
  config: z.record(z.unknown()),
}).strict()
export const PatchMonitorBodySchema = z.object({
  status: MonitorStatusSchema.optional(),
  snoozedUntil: z.string().datetime({ offset: true }).nullable().optional(),
  config: z.record(z.unknown()).optional(),
}).strict()

export type MonitorRow = {
  id: string
  userId: string
  type: MonitorType
  status: MonitorStatus
  config: unknown
  snoozedUntil: Date | null
  lastEvaluatedAt: Date | null
  lastFindingHash: string | null
  createdAt: Date
  updatedAt: Date
}

/**
 * HA-P3 gate: PAUSED and DISMISSED monitors are skipped; SNOOZED monitors are
 * skipped while snoozedUntil is still in the future. An expired snooze makes
 * the monitor eligible again (it stays SNOOZED until status changes, but no
 * longer suppresses evaluation).
 */
export function isMonitorEligible(
  monitor: Pick<MonitorRow, 'status' | 'snoozedUntil'>,
  now: Date = new Date(),
): boolean {
  if (monitor.status === 'PAUSED' || monitor.status === 'DISMISSED') return false
  if (monitor.snoozedUntil && monitor.snoozedUntil.getTime() > now.getTime()) return false
  return true
}

/** Deterministic dedup key: sha256(monitorId + period + factHash), HA-P2. */
export function computeDedupKey(monitorId: string, period: string, factHash: string): string {
  return createHash('sha256').update(monitorId + period + factHash).digest('hex')
}

function monthRange(periodMonth: string): { periodStart: string; periodEnd: string } {
  const start = `${periodMonth}-01`
  const end = new Date(`${start}T00:00:00Z`)
  end.setUTCMonth(end.getUTCMonth() + 1, 0)
  end.setUTCDate(end.getUTCDate())
  return { periodStart: start, periodEnd: day(end) }
}

function validateScope(scope: Scope) {
  if (!scope.accountIds.length || scope.periodEnd < scope.periodStart) {
    throw invalid('Monitor scope needs accounts and a valid date range.')
  }
  if (new Set(scope.accountIds).size !== scope.accountIds.length) {
    throw invalid('Duplicate accounts in monitor config.')
  }
}

async function assertAccountsOwned(db: Tx, userId: string, accountIds: string[]) {
  if (!accountIds.length) return
  const owned = await db.account.findMany({ where: { userId, id: { in: accountIds } }, select: { id: true } })
  if (owned.length !== accountIds.length) throw missing()
}

export async function listMonitors(db: Tx, userId: string, status?: MonitorStatus) {
  const monitors = await db.proactiveMonitor.findMany({
    where: { userId, ...(status && { status }) },
    orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
    include: { findings: { where: { userId }, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], take: 100 } },
  })
  return monitors
}

export async function getMonitor(db: Tx, userId: string, id: string) {
  const monitor = await db.proactiveMonitor.findFirst({
    where: { id, userId },
    include: { findings: { where: { userId }, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }] } },
  })
  if (!monitor) throw missing()
  return monitor
}

export async function createMonitor(db: Tx, userId: string, input: { type: MonitorType; config: unknown }) {
  const config = parseMonitorConfig(input.type, input.config)
  if (input.type === 'RENT_CHECK' && (await getUserBusinessType(userId, db)) !== 'property') {
    throw new DomainError('Rent checks require Property.', 409, 'BUSINESS_TYPE')
  }
  if ('accountIds' in config && config.accountIds) await assertAccountsOwned(db, userId, config.accountIds)
  if ('leaseId' in config && config.leaseId) {
    const lease = await db.lease.findFirst({ where: { id: config.leaseId, tenant: { userId } } })
    if (!lease) throw missing()
  }
  return db.proactiveMonitor.create({
    data: { userId, type: input.type, config: config as unknown as Prisma.InputJsonValue, status: 'ACTIVE' },
  })
}

export async function updateMonitor(
  db: Tx, userId: string, id: string,
  input: { status?: MonitorStatus; snoozedUntil?: string | null; config?: unknown },
) {
  const current = await db.proactiveMonitor.findFirst({ where: { id, userId } })
  if (!current) throw missing()
  const data: { status?: MonitorStatus; snoozedUntil?: Date | null; config?: Prisma.InputJsonValue } = {}
  if (input.status) data.status = input.status
  if (input.snoozedUntil !== undefined) {
    data.snoozedUntil = input.snoozedUntil ? new Date(input.snoozedUntil) : null
    if (data.snoozedUntil && Number.isNaN(data.snoozedUntil.getTime())) throw invalid('Invalid snooze date.')
  }
  if (input.config !== undefined) {
    const config = parseMonitorConfig(current.type, input.config)
    if ('accountIds' in config && config.accountIds) await assertAccountsOwned(db, userId, config.accountIds)
    data.config = config as unknown as Prisma.InputJsonValue
  }
  if (input.status === 'SNOOZED' && !input.snoozedUntil && !current.snoozedUntil) {
    throw invalid('Snooze needs a snoozedUntil date.')
  }
  return db.proactiveMonitor.update({ where: { id, userId }, data })
}

export async function deleteMonitor(db: Tx, userId: string, id: string) {
  const deleted = await db.proactiveMonitor.deleteMany({ where: { id, userId } })
  if (deleted.count === 0) throw missing()
  return { id }
}

export async function dismissFinding(db: Tx, userId: string, findingId: string) {
  const finding = await db.monitorFinding.findFirst({ where: { id: findingId, userId } })
  if (!finding) throw missing()
  const dismissedAt = finding.dismissedAt ?? new Date()
  if (!finding.dismissedAt) {
    await db.monitorFinding.update({ where: { id: findingId, userId }, data: { dismissedAt } })
  }
  return { ...finding, dismissedAt }
}

function findingSummary(monitor: MonitorRow, scope: Scope, kind: string, detail: string) {
  const label = monitor.type === 'RENT_CHECK' ? 'Rent check'
    : monitor.type === 'SAVED_QUESTION' ? 'Saved question'
      : 'Review reminder'
  return `${label} for ${scope.periodStart}–${scope.periodEnd}: ${detail} (${kind})`
}

export type EvaluateResult = { evaluated: number; findings: number; skipped: number }

/**
 * HA-P2: deterministic, zero-LLM evaluation after an import. Calls Stage B's
 * getRentStatusAndCandidates() (RENT_CHECK) and getObservedCoverage() (all
 * types) for the monitor's selected accounts/period. The import does not
 * expand monitor scope. Upserts MonitorFinding by deterministic dedupKey so
 * repeat imports never duplicate alerts (T27). Respects PAUSED / DISMISSED /
 * snoozedUntil (T24). Never writes ledger rows or sends messages.
 */
export async function evaluateMonitorsForImport(
  db: Tx, userId: string, importBatchId: string, now: Date = new Date(),
): Promise<EvaluateResult> {
  const batch = await db.importBatch.findFirst({
    where: { id: importBatchId, account: { userId } },
    select: { id: true, accountId: true },
  })
  if (!batch) throw missing()

  const dates = await db.transaction.aggregate({
    where: { importBatchId, account: { userId } },
    _min: { date: true }, _max: { date: true },
  })
  const periodStart = dates._min.date ? day(dates._min.date) : day(now)
  const periodEnd = dates._max.date ? day(dates._max.date) : day(now)
  const importPeriodMonth = periodStart.slice(0, 7)

  const monitors = await db.proactiveMonitor.findMany({
    where: { userId },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  })

  let evaluated = 0
  let findings = 0
  let skipped = 0

  for (const monitor of monitors) {
    if (!isMonitorEligible(monitor, now)) { skipped++; continue }
    let parsed: ReturnType<typeof parseMonitorConfig>
    try { parsed = parseMonitorConfig(monitor.type, monitor.config) } catch { skipped++; continue }

    const accountIds = ('accountIds' in parsed && parsed.accountIds?.length
      ? parsed.accountIds
      : [batch.accountId]).filter((id, i, a) => a.indexOf(id) === i)
    let periodMonth = importPeriodMonth
    let scope: Scope = { accountIds, periodStart, periodEnd }
    if (monitor.type === 'RENT_CHECK' && 'periodMonth' in parsed && parsed.periodMonth) {
      periodMonth = parsed.periodMonth
      scope = { accountIds, ...monthRange(periodMonth) }
    } else if (monitor.type === 'SAVED_QUESTION' && 'periodStart' in parsed && 'periodEnd' in parsed && parsed.periodStart && parsed.periodEnd) {
      scope = { accountIds, periodStart: parsed.periodStart as string, periodEnd: parsed.periodEnd as string }
    }
    try { validateScope(scope); await assertAccountsOwned(db, userId, accountIds) } catch { skipped++; continue }

    const period = `${scope.periodStart}..${scope.periodEnd}`
    let summary: string
    let evidence: Record<string, unknown>
    let factCore: unknown
    try {
      const coverage = await getObservedCoverage(db, userId, scope)
      if (monitor.type === 'RENT_CHECK') {
        const cfg = parsed as { leaseId?: string }
        const rent = await getRentStatusAndCandidates(db, userId, { periodMonth, leaseId: cfg.leaseId, scope })
        const gaps = coverage.filter(c => c.hasZeroRowsInPeriod || c.hasTrailingGap).map(c => c.accountId)
        factCore = { type: monitor.type, period, status: rent.status,
          units: rent.units.map(u => `${u.leaseId}:${u.status}`), candidates: rent.candidates.length, gaps }
        evidence = { kind: 'rent', period, scope, status: rent.status,
          units: rent.units.map(u => ({ leaseId: u.leaseId, propertyName: u.propertyName, unitLabel: u.unitLabel, status: u.status })),
          candidateCount: rent.candidates.length, coverage }
        summary = findingSummary(monitor, scope, 'rent',
          `status ${rent.status}, ${rent.candidates.length} candidate credit${rent.candidates.length === 1 ? '' : 's'}`)
      } else if (monitor.type === 'SAVED_QUESTION') {
        const cfg = parsed as { questionText: string }
        const gaps = coverage.filter(c => c.hasZeroRowsInPeriod || c.hasTrailingGap)
        factCore = { type: monitor.type, period, questionText: cfg.questionText,
          rows: coverage.map(c => `${c.accountId}:${c.rowCountInPeriod}`), gaps: gaps.map(g => g.accountId) }
        evidence = { kind: 'coverage', period, scope, questionText: cfg.questionText, coverage }
        summary = findingSummary(monitor, scope, 'coverage',
          gaps.length ? `${gaps.length} account${gaps.length === 1 ? '' : 's'} with gaps (${gaps.map(g => g.accountName).join(', ')})`
            : 'observed coverage has no gaps')
      } else {
        const gaps = coverage.filter(c => c.hasZeroRowsInPeriod || c.hasTrailingGap)
        factCore = { type: monitor.type, period, gaps: gaps.map(g => g.accountId) }
        evidence = { kind: 'cadence', period, scope, coverage }
        summary = findingSummary(monitor, scope, 'cadence',
          gaps.length ? `review due — gaps in ${gaps.map(g => g.accountName).join(', ')}` : 'review due — coverage looks complete')
      }
    } catch (err) {
      if (err instanceof DomainError) {
        // Business-type / scope guard failures are surfaced as findings so the
        // owner can fix setup; they never abort evaluation of other monitors.
        factCore = { type: monitor.type, period, error: err.message }
        evidence = { kind: 'skipped', period, scope, error: err.message }
        summary = findingSummary(monitor, scope, 'skipped', err.message)
      } else {
        throw err
      }
    }

    const factHash = fingerprint(factCore)
    const dedupKey = computeDedupKey(monitor.id, period, factHash)
    // Upsert: repeat imports with identical facts keep one finding (T27).
    // dismissedAt is never overwritten — a dismissed finding stays dismissed.
    const existing = await db.monitorFinding.findUnique({
      where: { monitorId_dedupKey: { monitorId: monitor.id, dedupKey } },
    })
    if (!existing) {
      await db.monitorFinding.create({ data: {
        monitorId: monitor.id, userId, dedupKey, summary,
        evidence: evidence as unknown as Prisma.InputJsonValue,
      } })
      findings++
    }
    await db.proactiveMonitor.update({
      where: { id: monitor.id, userId }, data: { lastEvaluatedAt: now, lastFindingHash: factHash },
    })
    evaluated++
  }
  return { evaluated, findings, skipped }
}

/** Import-route / job helper: enqueue only when the flag is on. */
export function proactiveMonitorJobEnabled(): boolean {
  return proactiveMonitorsEnabled()
}
