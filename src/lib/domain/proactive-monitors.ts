/**
 * Stage C C1 · Proactive Monitoring & Cadence (HA-P1–P6, HA-D4).
 *
 * Delegation ceiling (HA-H8): monitors NEVER execute financial writes or send
 * messages. Evaluation is deterministic (zero LLM calls) and only surfaces
 * findings via MonitorFinding rows. Every monitor is owner-scoped
 * by userId; rent monitors require Property business type.
 */
import { createHash } from 'node:crypto'
import type { Prisma, PrismaClient } from '@/generated/prisma/client'
import { z } from 'zod'
import { getUserBusinessType } from '@/lib/business-type'
import { day, fingerprint, type Scope, type Tx } from './scope'
import {
  getObservedCoverage,
  type AccountObservedCoverage,
  type CoverageTier,
  type StatementIntervalSource,
} from './observed-coverage'
import { monitorCoverageSummary } from './monitor-coverage-summary'
import { getRentStatusAndCandidates } from './rent-status'
import { serializable } from './receipts'
import { DomainError, invalid, missing } from './errors'
import { lockOwnedAccounts } from '@/lib/accounts'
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
  const data = parsed.data
  if ('accountIds' in data && data.accountIds && new Set(data.accountIds).size !== data.accountIds.length) {
    throw invalid('Duplicate accounts in monitor config.')
  }
  if (type === 'SAVED_QUESTION') {
    const saved = data as z.infer<typeof SavedQuestionConfigSchema>
    if ((saved.periodStart === undefined) !== (saved.periodEnd === undefined)) {
      throw invalid('SAVED_QUESTION config requires both periodStart and periodEnd or neither.')
    }
    if (saved.periodStart && saved.periodEnd && saved.periodStart > saved.periodEnd) {
      throw invalid('periodStart must be on or before periodEnd.')
    }
  }
  return data
}

export const CreateMonitorBodySchema = z.object({
  type: MonitorTypeSchema,
  config: z.record(z.unknown()),
}).strict()
export const PatchMonitorBodySchema = z.object({
  status: MonitorStatusSchema.optional(),
  snoozedUntil: z.string().datetime({ offset: true }).nullable().optional(),
  config: z.record(z.unknown()).optional(),
}).strict().refine(
  b => b.status !== undefined || b.snoozedUntil !== undefined || b.config !== undefined,
  'Provide at least one field to update.',
)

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

/** Legacy finding key: sha256(monitorId + period + factHash), HA-P2. */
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

async function validateMonitorConfig(db: Tx, userId: string, type: MonitorType, rawConfig: unknown) {
  const config = parseMonitorConfig(type, rawConfig)
  if (type === 'RENT_CHECK' && (await getUserBusinessType(userId, db)) !== 'property') {
    throw new DomainError('Rent checks require Property.', 409, 'BUSINESS_TYPE')
  }
  if ('accountIds' in config && config.accountIds) await lockOwnedAccounts(db, userId, config.accountIds)
  if ('leaseId' in config && config.leaseId) {
    const lease = await db.lease.findFirst({ where: { id: config.leaseId, tenant: { userId } } })
    if (!lease) throw missing()
  }
  return config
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

export async function createMonitor(db: PrismaClient, userId: string, input: { type: MonitorType; config: unknown }) {
  // Validation (account locks) and the insert share one transaction: a lock
  // taken in autocommit would release before the config row lands.
  return serializable(db, async tx => {
    const config = await validateMonitorConfig(tx, userId, input.type, input.config)
    return tx.proactiveMonitor.create({
      data: { userId, type: input.type, config: config as unknown as Prisma.InputJsonValue, status: 'ACTIVE' },
    })
  })
}

export async function updateMonitor(
  db: PrismaClient, userId: string, id: string,
  input: { status?: MonitorStatus; snoozedUntil?: string | null; config?: unknown },
  now: Date = new Date(),
) {
  // Same transaction as createMonitor: config account locks are held to commit.
  return serializable(db, async tx => {
    const current = await tx.proactiveMonitor.findFirst({ where: { id, userId } })
    if (!current) throw missing()
    const nextStatus = input.status ?? current.status
    const data: { status?: MonitorStatus; snoozedUntil?: Date | null; config?: Prisma.InputJsonValue } = {}
    if (input.status !== undefined) data.status = input.status
    let parsedSnooze: Date | null | undefined
    if (input.snoozedUntil !== undefined) {
      parsedSnooze = input.snoozedUntil === null ? null : new Date(input.snoozedUntil)
      if (parsedSnooze && Number.isNaN(parsedSnooze.getTime())) throw invalid('Invalid snooze date.')
    }
    if (input.status !== undefined || input.snoozedUntil !== undefined) {
      if (nextStatus === 'SNOOZED') {
        const snoozedUntil = input.snoozedUntil !== undefined ? parsedSnooze : current.snoozedUntil
        if (!snoozedUntil) throw invalid('Snooze needs a snoozedUntil date.')
        if (snoozedUntil.getTime() <= now.getTime()) throw invalid('Snooze date must be in the future.')
        data.snoozedUntil = snoozedUntil
      } else {
        if (parsedSnooze !== undefined && parsedSnooze !== null) {
          throw invalid('Snooze date is only valid while SNOOZED.')
        }
        if (input.status !== undefined || input.snoozedUntil === null) data.snoozedUntil = null
      }
    }
    if (input.config !== undefined) {
      const config = await validateMonitorConfig(tx, userId, current.type, input.config)
      data.config = config as unknown as Prisma.InputJsonValue
    }
    return tx.proactiveMonitor.update({ where: { id, userId }, data })
  })
}

export async function deleteMonitor(db: Tx, userId: string, id: string) {
  const deleted = await db.proactiveMonitor.deleteMany({ where: { id, userId } })
  if (deleted.count === 0) throw missing()
  return { id }
}

export async function dismissFinding(db: Tx, userId: string, findingId: string, monitorId?: string) {
  const finding = await db.monitorFinding.findFirst({
    where: { id: findingId, userId, ...(monitorId !== undefined ? { monitorId } : {}) },
  })
  if (!finding) throw missing()
  const dismissedAt = finding.dismissedAt ?? new Date()
  if (!finding.dismissedAt) {
    await db.monitorFinding.update({ where: { id: findingId, userId }, data: { dismissedAt } })
  }
  return { ...finding, dismissedAt }
}

function findingSummary(monitor: MonitorRow, scope: Scope, detail: string) {
  const label = monitor.type === 'RENT_CHECK' ? 'Rent check'
    : monitor.type === 'SAVED_QUESTION' ? 'Saved question'
      : 'Review reminder'
  const dates = scope.periodStart === scope.periodEnd ? scope.periodStart : `${scope.periodStart}–${scope.periodEnd}`
  return `${label} for ${dates}: ${detail}`
}

export type EvaluateResult = { evaluated: number; findings: number; skipped: number }

type StatementIdentity = {
  accountId: string
  statementIntervalTier: CoverageTier
  statementInterval: {
    tier: CoverageTier; periodStart: string; periodEnd: string; source: StatementIntervalSource
  } | null
  statementIntervalUnknown: boolean
}
type FindingState = { version: 1; stateHash: string; sequence: number }
type FindingCandidate = { id: string; dedupKey: string; evidence: unknown; createdAt: Date }

const coverageTiers: CoverageTier[] = ['observed', 'source-declared', 'reconciled', 'mismatched']
const intervalSources: StatementIntervalSource[] = ['header', 'statement-period']
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const isTier = (value: unknown): value is CoverageTier => typeof value === 'string' && coverageTiers.includes(value as CoverageTier)
const byCodepoint = (left: string, right: string) => (left < right ? -1 : left > right ? 1 : 0)

function sameAccounts(left: string[], right: string[]) {
  return left.length === right.length && left.every((id, index) => id === right[index])
}

function canonicalAccounts(value: unknown) {
  if (!Array.isArray(value) || !value.length || !value.every(id => typeof id === 'string' && id.length > 0)) return null
  if (new Set(value).size !== value.length) return null
  return [...value].sort(byCodepoint)
}

function savedAccounts(evidence: unknown) {
  if (!isRecord(evidence) || !isRecord(evidence.scope)) return null
  return canonicalAccounts(evidence.scope.accountIds)
}

function currentStatementIdentity(coverage: readonly AccountObservedCoverage[]): StatementIdentity[] | null {
  if (!coverage.length || coverage.some(row => !isTier(row.statementIntervalTier))) return null
  return coverage.map(row => ({
    accountId: row.accountId,
    statementIntervalTier: row.statementIntervalTier as CoverageTier,
    statementInterval: row.statementInterval ? {
      tier: row.statementInterval.tier,
      periodStart: row.statementInterval.periodStart,
      periodEnd: row.statementInterval.periodEnd,
      source: row.statementInterval.source,
    } : null,
    statementIntervalUnknown: row.statementIntervalUnknown === true,
  })).sort((left, right) => byCodepoint(left.accountId, right.accountId))
}

function validObservedCoverage(coverage: unknown[], accounts: string[]) {
  if (coverage.length !== accounts.length) return null
  const byAccount = new Map<string, Record<string, unknown>>()
  for (const row of coverage) {
    if (!isRecord(row) || typeof row.accountId !== 'string' || byAccount.has(row.accountId)) return null
    if (typeof row.hasZeroRowsInPeriod !== 'boolean' || typeof row.hasTrailingGap !== 'boolean') return null
    byAccount.set(row.accountId, row)
  }
  return sameAccounts([...byAccount.keys()].sort(byCodepoint), accounts) ? byAccount : null
}

function savedStatementIdentity(byAccount: Map<string, Record<string, unknown>>, accounts: string[]): StatementIdentity[] | null {
  const result: StatementIdentity[] = []
  for (const accountId of accounts) {
    const row = byAccount.get(accountId)!
    if (!isTier(row.statementIntervalTier) || typeof row.statementIntervalUnknown !== 'boolean') return null
    const interval = row.statementInterval
    let statementInterval: StatementIdentity['statementInterval'] = null
    if (interval !== null) {
      if (!isRecord(interval) || !isTier(interval.tier) || !intervalSources.includes(interval.source as StatementIntervalSource) ||
        typeof interval.periodStart !== 'string' || typeof interval.periodEnd !== 'string') return null
      statementInterval = {
        tier: interval.tier, periodStart: interval.periodStart, periodEnd: interval.periodEnd,
        source: interval.source as StatementIntervalSource,
      }
    }
    result.push({
      accountId, statementIntervalTier: row.statementIntervalTier,
      statementInterval, statementIntervalUnknown: row.statementIntervalUnknown,
    })
  }
  return result
}

function savedFindingState(evidence: unknown): FindingState | null {
  if (!isRecord(evidence) || !isRecord(evidence.monitorState)) return null
  const { version, stateHash, sequence } = evidence.monitorState
  if (version !== 1 || typeof stateHash !== 'string' || !/^[0-9a-f]{64}$/.test(stateHash) ||
    !Number.isInteger(sequence) || (sequence as number) < 1) return null
  return { version: 1, stateHash, sequence: sequence as number }
}

/** Saved evidence can confirm a legacy row only when every material input matches. */
function legacyFindingMatches(finding: FindingCandidate, expected: {
  legacyDedupKey: string
  accounts: string[]
  period: string
  kind: string
  statement: StatementIdentity[] | null
  evidence: Record<string, unknown>
}) {
  if (finding.dedupKey !== expected.legacyDedupKey) return false
  const saved = finding.evidence
  if (!isRecord(saved) || saved.period !== expected.period || saved.kind !== expected.kind) return false
  const accounts = savedAccounts(saved)
  if (!accounts || !sameAccounts(accounts, expected.accounts)) return false
  if (expected.kind === 'skipped') {
    return typeof saved.error === 'string' && saved.error === expected.evidence.error
  }
  if (!Array.isArray(saved.coverage)) return false
  const byAccount = validObservedCoverage(saved.coverage, expected.accounts)
  if (!byAccount) return false
  if (expected.statement === null) {
    return expected.accounts.every(id => byAccount.get(id)!.statementIntervalTier === undefined)
  }
  const statement = savedStatementIdentity(byAccount, expected.accounts)
  return statement !== null && JSON.stringify(statement) === JSON.stringify(expected.statement)
}

function transitionDedupKey(
  monitorId: string, period: string, accounts: string[], previousKey: string | null, stateHash: string,
) {
  return createHash('sha256').update(JSON.stringify([1, monitorId, period, accounts, previousKey, stateHash])).digest('hex')
}

/**
 * HA-P2: deterministic, zero-LLM evaluation after an import. Calls Stage B's
 * getRentStatusAndCandidates() (RENT_CHECK) and getObservedCoverage() (all
 * types) for the monitor's selected accounts/period. The import does not
 * expand monitor scope. Atomically inserts MonitorFinding by deterministic
 * dedupKey so repeat imports never duplicate alerts (T27). Respects PAUSED /
 * DISMISSED / snoozedUntil (T24). Never writes ledger rows or sends messages.
 */
export async function evaluateMonitorsForImport(
  db: PrismaClient, userId: string, importBatchId: string, now: Date = new Date(),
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
    const outcome = await serializable(db, async tx => {
      const liveMonitor = await tx.proactiveMonitor.findFirst({ where: { id: monitor.id, userId } })
      if (!liveMonitor || !isMonitorEligible(liveMonitor, now)) return null
      let parsed: ReturnType<typeof parseMonitorConfig>
      try { parsed = parseMonitorConfig(liveMonitor.type, liveMonitor.config) } catch { return null }

      const accountIds = ('accountIds' in parsed && parsed.accountIds?.length
        ? parsed.accountIds
        : [batch.accountId]).filter((id, i, a) => a.indexOf(id) === i)
      let periodMonth = importPeriodMonth
      let scope: Scope = { accountIds, periodStart, periodEnd }
      if (liveMonitor.type === 'RENT_CHECK' && 'periodMonth' in parsed && parsed.periodMonth) {
        periodMonth = parsed.periodMonth
        scope = { accountIds, ...monthRange(periodMonth) }
      } else if (liveMonitor.type === 'SAVED_QUESTION' && 'periodStart' in parsed && 'periodEnd' in parsed && parsed.periodStart && parsed.periodEnd) {
        scope = { accountIds, periodStart: parsed.periodStart as string, periodEnd: parsed.periodEnd as string }
      }
      try { validateScope(scope); await lockOwnedAccounts(tx, userId, accountIds) } catch { return null }

      const period = `${scope.periodStart}..${scope.periodEnd}`
      const accounts = [...accountIds].sort(byCodepoint)
      let summary: string
      let evidence: Record<string, unknown>
      let factCore: unknown
      let coverage: AccountObservedCoverage[] = []
      try {
        coverage = await getObservedCoverage(tx, userId, scope)
        const gaps = coverage.filter(c => c.hasZeroRowsInPeriod || c.hasTrailingGap).map(c => c.accountId)
        const coverageSummary = monitorCoverageSummary(coverage)
        if (liveMonitor.type === 'RENT_CHECK') {
          const cfg = parsed as { leaseId?: string }
          const rent = await getRentStatusAndCandidates(tx, userId, { periodMonth, leaseId: cfg.leaseId, scope })
          factCore = { type: liveMonitor.type, period, status: rent.status,
            units: rent.units.map(u => `${u.leaseId}:${u.status}`), candidates: rent.candidates.length, gaps }
          evidence = { kind: 'rent', period, scope, status: rent.status,
            units: rent.units.map(u => ({ leaseId: u.leaseId, propertyName: u.propertyName, unitLabel: u.unitLabel, status: u.status })),
            candidateCount: rent.candidates.length, coverage }
          summary = findingSummary(liveMonitor, scope,
            `${coverageSummary} Rent status: ${rent.status}, ${rent.candidates.length} candidate credit${rent.candidates.length === 1 ? '' : 's'}.`)
        } else if (liveMonitor.type === 'SAVED_QUESTION') {
          const cfg = parsed as { questionText: string }
          factCore = { type: liveMonitor.type, period, questionText: cfg.questionText,
            rows: coverage.map(c => `${c.accountId}:${c.rowCountInPeriod}`), gaps }
          evidence = { kind: 'coverage', period, scope, questionText: cfg.questionText, coverage }
          summary = findingSummary(liveMonitor, scope, coverageSummary)
        } else {
          factCore = { type: liveMonitor.type, period, gaps }
          evidence = { kind: 'cadence', period, scope, coverage }
          summary = findingSummary(liveMonitor, scope, coverageSummary)
        }
      } catch (err) {
        if (err instanceof DomainError) {
          // Business-type / scope guard failures are surfaced as findings so the
          // owner can fix setup; they never abort evaluation of other monitors.
          factCore = { type: liveMonitor.type, period, error: err.message }
          evidence = { kind: 'skipped', period, scope, error: err.message }
          summary = findingSummary(liveMonitor, scope, `Skipped. ${err.message}`)
        } else {
          throw err
        }
      }

      const statement = evidence.kind === 'skipped' ? null : currentStatementIdentity(coverage)
      const stateHash = fingerprint({ version: 1, factCore, accounts, statement })
      const legacyFactHash = fingerprint(factCore)
      const legacyDedupKey = computeDedupKey(liveMonitor.id, period, legacyFactHash)
      const candidates = await tx.monitorFinding.findMany({
        where: { monitorId: liveMonitor.id, userId, evidence: { path: ['period'], equals: period } },
        select: { id: true, dedupKey: true, evidence: true, createdAt: true },
      })
      const lineage = candidates.filter(candidate => {
        const saved = savedAccounts(candidate.evidence)
        return saved !== null && sameAccounts(saved, accounts)
      })
      const keyed = lineage.flatMap(candidate => {
        const state = savedFindingState(candidate.evidence)
        return state ? [{ candidate, state }] : []
      })
      keyed.sort((left, right) => right.state.sequence - left.state.sequence ||
        right.candidate.createdAt.getTime() - left.candidate.createdAt.getTime() ||
        byCodepoint(right.candidate.id, left.candidate.id))
      const latest = keyed[0]?.candidate ?? lineage.slice().sort((left, right) =>
        right.createdAt.getTime() - left.createdAt.getTime() || byCodepoint(left.id, right.id))[0]
      const matches = latest
        ? (savedFindingState(latest.evidence)?.stateHash ?? null) === stateHash ||
          (savedFindingState(latest.evidence) === null && legacyFindingMatches(latest, {
            legacyDedupKey, accounts, period, kind: evidence.kind as string, statement, evidence,
          }))
        : false
      let count = 0
      if (!matches) {
        const sequence = Math.max(0, ...keyed.map(item => item.state.sequence)) + 1
        const newest = lineage.reduce((time, candidate) => Math.max(time, candidate.createdAt.getTime()), 0)
        const createdAt = new Date(Math.max(now.getTime(), newest + 1))
        // Atomic insert on the transition key: concurrent same-state runs keep
        // one finding, and prior findings/dismissals are never rewritten.
        const added = await tx.monitorFinding.createMany({ data: [{
          monitorId: liveMonitor.id, userId,
          dedupKey: transitionDedupKey(liveMonitor.id, period, accounts, latest?.dedupKey ?? null, stateHash),
          summary,
          evidence: {
            ...evidence,
            monitorState: { version: 1, stateHash, sequence },
          } as unknown as Prisma.InputJsonValue,
          createdAt,
        }], skipDuplicates: true })
        count = added.count
      }
      await tx.proactiveMonitor.update({
        where: { id: liveMonitor.id, userId }, data: { lastEvaluatedAt: now, lastFindingHash: stateHash },
      })
      return count
    })
    if (outcome === null) { skipped++; continue }
    findings += outcome
    evaluated++
  }
  return { evaluated, findings, skipped }
}

/** Import-route / job helper: enqueue only when the flag is on. */
export function proactiveMonitorJobEnabled(): boolean {
  return proactiveMonitorsEnabled()
}
