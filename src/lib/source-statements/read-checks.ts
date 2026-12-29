import type { Prisma, PrismaClient } from '@/generated/prisma/client'
import { missing } from '@/lib/domain/errors'
import { day, range, type Tx } from '@/lib/domain/scope'
import {
  SCOPE_LIMIT_BATCH_ID, type CheckInput, type CheckLine, type FileCheck, type LedgerFact,
  type ScopedCheck, type ScopedStatementChecks, type StatementCheck, type UploadChecks,
} from './check'
import { evaluateStatement, statementScope } from './evaluate'
import { sourceStatementCheckEnabled } from './flags'

const ledgerSelect = { id: true, date: true, amount: true } as const
const chunkSize = 5000
const utcDate = (d: string) => new Date(`${d}T00:00:00.000Z`)

// Return-visit hardening (R2 slice 4): normal accounts stay below these caps;
// an oversized history fails closed with one explicit limit check instead of
// loading all rows or returning a partial pass.
export const SCOPED_CHECK_MAX_BATCHES = 200
export const SCOPED_CHECK_MAX_LINES = 20_000
export const SCOPED_CHECK_MAX_LEDGER_ROWS = 10_000
export const SCOPED_CHECK_MAX_REPAIR_CANDIDATES = 10_000

class ScopeLimitExceeded extends Error {}

function scopeBudget() {
  return { ledgerRowsLeft: SCOPED_CHECK_MAX_LEDGER_ROWS, repairsLeft: SCOPED_CHECK_MAX_REPAIR_CANDIDATES }
}

// Post-commit comparisons must see the whole period, including on receipt retries.
type ScopeBudget = ReturnType<typeof scopeBudget> | null

function scopeLimitCheck(asOf: string): ScopedCheck {
  return { status: 'failed', batchId: SCOPE_LIMIT_BATCH_ID, asOf, deliveryCount: 1 }
}

type BatchWithLines = Prisma.SourceStatementBatchGetPayload<{ include: { lines: true } }>

// A link survives a move, even outside the statement dates. Fetch only the
// missing IDs, scoped again to this account. Splits never multiply a bank row.
async function liveParents(tx: Tx, accountId: string, lines: CheckLine[], start: string | null, end: string | null,
  periods: Map<string, Map<string, LedgerFact>>, budget: ScopeBudget) {
  const { from, to } = statementScope({ start, end, lines })
  const scope = `${from}:${to}`
  const cached = periods.get(scope)
  let parents = cached ?? new Map<string, LedgerFact>()
  const add = (row: { id: string; date: Date; amount: { toFixed(digits: number): string } }) =>
    parents.set(row.id, { id: row.id, date: day(row.date), amount: row.amount.toFixed(2) })
  if (!cached && from && to && from <= to) {
    const date = range({ accountIds: [accountId], periodStart: from, periodEnd: to })
    const rows = await tx.transaction.findMany({ where: { accountId, date }, select: ledgerSelect,
      orderBy: [{ date: 'asc' }, { id: 'asc' }], ...(budget && { take: budget.ledgerRowsLeft + 1 }) })
    if (budget) {
      if (rows.length > budget.ledgerRowsLeft) throw new ScopeLimitExceeded()
      budget.ledgerRowsLeft -= rows.length
    }
    rows.forEach(add)
    periods.set(scope, parents)
  }
  const absent = lines.flatMap(l => l.transactionId && !parents.has(l.transactionId) ? [l.transactionId] : [])
  // A moved link is relevant only to the delivery that named it.
  if (absent.length) parents = new Map(parents)
  for (let i = 0; i < absent.length; i += chunkSize) {
    const rows = await tx.transaction.findMany({
      where: { accountId, id: { in: absent.slice(i, i + chunkSize) } }, select: ledgerSelect,
      ...(budget && { take: budget.ledgerRowsLeft + 1 }),
    })
    if (budget) {
      if (rows.length > budget.ledgerRowsLeft) throw new ScopeLimitExceeded()
      budget.ledgerRowsLeft -= rows.length
    }
    rows.forEach(add)
  }
  return parents
}

// Allocated ledger hashes can fill occurrence holes. Only a later normal
// insertion with original CSV provenance can establish a repair candidate.
async function laterInsertions(tx: Tx, accountId: string, createdAt: Date, lines: CheckLine[], parents: Map<string, LedgerFact>,
  budget: ScopeBudget) {
  const hashes = lines.filter(l => l.outcome === 'SOURCE_ONLY' || (l.transactionId && !parents.has(l.transactionId)))
    .map(l => l.bankHash)
  const repairs: CheckInput['repairs'] = []
  for (let i = 0; i < hashes.length; i += chunkSize) {
    const candidates = await tx.sourceStatementLine.findMany({
      where: { accountId, outcome: 'INSERTED', bankHash: { in: hashes.slice(i, i + chunkSize) },
        batch: { accountId, createdAt: { gt: createdAt }, importBatchId: { not: null }, supersededBy: null } },
      select: { bankHash: true, occurrence: true, transactionId: true },
      ...(budget && { take: budget.repairsLeft + 1 }),
    })
    if (budget) {
      if (candidates.length > budget.repairsLeft) throw new ScopeLimitExceeded()
      budget.repairsLeft -= candidates.length
    }
    for (const row of candidates) {
      if (row.transactionId && parents.has(row.transactionId)) repairs.push({ ...row, transactionId: row.transactionId })
    }
  }
  return repairs
}

// Shared by the upload-commit snapshot and the scoped return-visit loader:
// one pure comparison for one already-fetched batch, reusing the snapshot's
// per-period ledger cache across batches.
async function compareBatch(tx: Tx, accountId: string, accountCurrency: string, b: BatchWithLines,
  asOf: string, periods: Map<string, Map<string, LedgerFact>>, budget: ScopeBudget): Promise<StatementCheck> {
  const start = b.declaredPeriodStart && day(b.declaredPeriodStart)
  const end = b.declaredPeriodEnd && day(b.declaredPeriodEnd)
  const lines = b.lines.map(l => {
    if (l.currency !== b.currency) throw new Error('Inconsistent statement currency')
    return { ordinal: l.sourceOrdinal, description: l.descriptionOriginal.replace(/[\p{Cc}\p{Cf}]/gu, ''),
      date: day(l.date), amount: l.amount.toFixed(2), transactionId: l.transactionId,
      outcome: l.outcome, bankHash: l.bankHash, occurrence: l.occurrence }
  })
  const parents = await liveParents(tx, accountId, lines, start, end, periods, budget)
  const repairs = await laterInsertions(tx, accountId, b.createdAt, lines, parents, budget)
  return evaluateStatement({
    batchId: b.id, accountId, asOf, accountCurrency, currency: b.currency, currencyBasis: b.currencyBasis,
    basis: b.basis, completeness: b.completeness, inputCount: b.inputCount, start, end,
    counts: { inserted: b.insertedCount, matchedExisting: b.matchedExistingCount, sourceOnly: b.sourceOnlyCount,
      excluded: b.excludedCount, locked: b.lockedCount, unreadable: b.unreadableCount,
      rejected: b.rejectedCount, ambiguous: b.ambiguousCount },
    opening: b.hasDeclaredOpeningBalance ? (b.declaredOpeningBalance?.toFixed(2) ?? null) : null,
    closing: b.hasDeclaredClosingBalance ? (b.declaredClosingBalance?.toFixed(2) ?? null) : null,
    credits: b.hasDeclaredCredits ? (b.declaredCredits?.toFixed(2) ?? null) : null,
    debits: b.hasDeclaredDebits ? (b.declaredDebits?.toFixed(2) ?? null) : null,
    lines, ledger: [...parents.values()], repairs,
  })
}

/** One snapshot per read, one independent comparison per active statement. */
async function snapshot(db: PrismaClient, userId: string, accountId: string, batchIds: string[], upload: boolean) {
  if (!sourceStatementCheckEnabled() || !batchIds.length || new Set(batchIds).size !== batchIds.length) throw missing()
  if (!upload && batchIds.length > SCOPED_CHECK_MAX_BATCHES) throw new ScopeLimitExceeded()
  return db.$transaction(async tx => {
    await tx.$executeRaw`SET TRANSACTION READ ONLY`
    const asOf = new Date().toISOString()
    const account = await tx.account.findFirst({ where: { id: accountId, userId }, select: { currency: true } })
    if (!account) throw missing()
    const batches = await tx.sourceStatementBatch.findMany({
      where: { id: { in: batchIds }, accountId, supersededBy: null },
      include: { lines: { where: { accountId }, orderBy: { sourceOrdinal: 'asc' } } },
    })
    if (!upload && batches.length !== batchIds.length) throw missing()
    const byId = new Map(batches.map(b => [b.id, b]))
    const periods = new Map<string, Map<string, LedgerFact>>()
    const budget = upload ? null : scopeBudget()
    async function compare(batchId: string): Promise<StatementCheck> {
      const b = byId.get(batchId)
      if (!b || !account) throw missing()
      return compareBatch(tx, accountId, account.currency, b, asOf, periods, budget)
    }
    const results: FileCheck[] = []
    for (const batchId of batchIds) {
      try {
        results.push(await compare(batchId))
      } catch (error) {
        if (!upload) throw error
        // A superseded file or evaluation failure must not hide a sibling.
        results.push({ status: 'failed', batchId, asOf })
      }
    }
    return results
  }, { isolationLevel: 'RepeatableRead', timeout: 15_000 })
}

export async function readStatementChecks(db: PrismaClient, userId: string, accountId: string, batchIds: string[]): Promise<StatementCheck[]> {
  const checks = await snapshot(db, userId, accountId, batchIds, false)
  return checks.map(check => {
    if (check.status === 'failed') throw missing()
    return check
  })
}

/** Called only after commit, including on a receipt retry. An unavailable
 * snapshot must never turn a successful import into a failed submission. */
export async function checkCommittedUpload(db: PrismaClient, userId: string, accountId: string,
  files: { sourceBatchId?: string }[]): Promise<UploadChecks | undefined> {
  if (!sourceStatementCheckEnabled()) return
  const ids = files.flatMap(f => f.sourceBatchId ? [f.sourceBatchId] : [])
  if (!ids.length || ids.length !== files.length) return { kind: 'unavailable', asOf: new Date().toISOString() }
  try {
    const results = await snapshot(db, userId, accountId, ids, true)
    if (results.every(r => r.status === 'failed')) return { kind: 'failed', asOf: results[0].asOf }
    return { kind: 'checked', results }
  } catch {
    return { kind: 'failed', asOf: new Date().toISOString() }
  }
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null'
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, entry]) => entry !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${stableStringify(entry)}`).join(',')}}`
}

// Equivalent deliveries collapse only when the evidence digest, the ordered
// per-line identity tuples, and the canonical result (minus batchId/asOf)
// all match. Anything less keeps deliveries separate; periods and evidence
// are never combined into a single month pass.
function equivalenceKey(batch: BatchWithLines, check: StatementCheck): string {
  const tuples = [...batch.lines]
    .sort((a, b) => a.sourceOrdinal - b.sourceOrdinal)
    .map(l => [l.transactionId, l.outcome, l.bankHash, l.occurrence, day(l.date), l.amount.toFixed(2)])
  const canonical = stableStringify(
    Object.fromEntries(Object.entries(check).filter(([key]) => key !== 'batchId' && key !== 'asOf')),
  )
  return JSON.stringify([batch.evidenceDigest, tuples, canonical])
}

const scopedRank = (status: ScopedCheck['status']): number =>
  status === 'internal_mismatch' ? 0 : status === 'difference' ? 1 : status === 'pass' ? 3 : 2

const descNullsLast = (a: string | null, b: string | null): number =>
  a === b ? 0 : a === null ? 1 : b === null ? -1 : b < a ? -1 : 1

function compareScoped(a: ScopedCheck, b: ScopedCheck): number {
  const rank = scopedRank(a.status) - scopedRank(b.status)
  if (rank) return rank
  const from = descNullsLast(a.status === 'failed' ? null : a.from, b.status === 'failed' ? null : b.from)
  if (from) return from
  const to = descNullsLast(a.status === 'failed' ? null : a.to, b.status === 'failed' ? null : b.to)
  if (to) return to
  return a.batchId < b.batchId ? -1 : a.batchId > b.batchId ? 1 : 0
}

/**
 * Return visits (Increment 2 F4): every active delivery intersecting the
 * selected account/date scope, recomputed from one read-only snapshot.
 * Archived accounts stay readable; a foreign or unknown account is
 * not-found. One corrupt batch fails alone and never blanks its siblings.
 */
export async function readScopedStatementChecks(
  db: PrismaClient,
  userId: string,
  accountId: string,
  scope?: { dateFrom?: string; dateTo?: string },
): Promise<ScopedStatementChecks | undefined> {
  if (!sourceStatementCheckEnabled()) return undefined
  const dateFrom = scope?.dateFrom || undefined
  const dateTo = scope?.dateTo || undefined
  const asOf = new Date().toISOString()
  try {
    return await db.$transaction(async tx => {
      await tx.$executeRaw`SET TRANSACTION READ ONLY`
      // No isActive/archived filter: archived history remains readable, while
      // ownership scoping still makes foreign accounts indistinguishable 404s.
      const account = await tx.account.findFirst({ where: { id: accountId, userId }, select: { currency: true } })
      if (!account) throw missing()

      // Declared-period batches via the [accountId, declaredPeriodStart,
      // declaredPeriodEnd] index. Inverted periods are not special-cased here:
      // they surface when this intersection admits them and the evaluator
      // reports them unavailable.
      const declared = await tx.sourceStatementBatch.findMany({
        where: {
          accountId, supersededBy: null,
          declaredPeriodStart: { not: null, ...(dateTo ? { lte: utcDate(dateTo) } : {}) },
          declaredPeriodEnd: { not: null, ...(dateFrom ? { gte: utcDate(dateFrom) } : {}) },
        },
        select: { id: true },
        take: SCOPED_CHECK_MAX_BATCHES + 1,
      })
      if (declared.length > SCOPED_CHECK_MAX_BATCHES) throw new ScopeLimitExceeded()

      // Test max(date) >= from and min(date) <= to before applying the cap.
      // Different lines may satisfy each bound, even with none inside the filter.
      const span: Prisma.SourceStatementBatchWhereInput[] = []
      if (dateFrom) span.push({ lines: { some: { accountId, date: { gte: utcDate(dateFrom) } } } })
      if (dateTo) span.push({ lines: { some: { accountId, date: { lte: utcDate(dateTo) } } } })
      const observed = await tx.sourceStatementBatch.findMany({
        where: {
          accountId, supersededBy: null,
          OR: [{ declaredPeriodStart: null }, { declaredPeriodEnd: null }],
          AND: span,
        },
        select: { id: true },
        take: SCOPED_CHECK_MAX_BATCHES - declared.length + 1,
      })
      const ids = [...declared, ...observed].map(b => b.id)
      if (ids.length > SCOPED_CHECK_MAX_BATCHES) throw new ScopeLimitExceeded()
      if (!ids.length) return { asOf, checks: [] }
      // Newest first so an equivalent group keeps its most recent batchId.
      const batchRows = await tx.sourceStatementBatch.findMany({
        where: { id: { in: ids }, accountId, supersededBy: null },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: SCOPED_CHECK_MAX_BATCHES + 1,
      })
      if (batchRows.length > SCOPED_CHECK_MAX_BATCHES) throw new ScopeLimitExceeded()
      const lineRows = await tx.sourceStatementLine.findMany({
        where: { accountId, batchId: { in: ids } },
        orderBy: [{ batchId: 'asc' }, { sourceOrdinal: 'asc' }],
        take: SCOPED_CHECK_MAX_LINES + 1,
      })
      if (lineRows.length > SCOPED_CHECK_MAX_LINES) throw new ScopeLimitExceeded()
      const linesByBatch = new Map<string, typeof lineRows>()
      for (const line of lineRows) {
        const bucket = linesByBatch.get(line.batchId)
        if (bucket) bucket.push(line)
        else linesByBatch.set(line.batchId, [line])
      }
      const batches: BatchWithLines[] = batchRows.map(batch => ({
        ...batch,
        lines: linesByBatch.get(batch.id) ?? [],
      }))

      const periods = new Map<string, Map<string, LedgerFact>>()
      const budget = scopeBudget()
      const checks: ScopedCheck[] = []
      const equivalent = new Map<string, Extract<ScopedCheck, { deliveryCount: number }>>()
      for (const batch of batches) {
        try {
          const result = await compareBatch(tx, accountId, account.currency, batch, asOf, periods, budget)
          const key = equivalenceKey(batch, result)
          const existing = equivalent.get(key)
          if (existing) {
            existing.deliveryCount++
          } else {
            const entry = { ...result, deliveryCount: 1 }
            equivalent.set(key, entry)
            checks.push(entry)
          }
        } catch (error) {
          if (error instanceof ScopeLimitExceeded) throw error
          checks.push({ status: 'failed', batchId: batch.id, asOf, deliveryCount: 1 })
        }
      }
      checks.sort(compareScoped)
      return { asOf, checks }
    }, { isolationLevel: 'RepeatableRead', timeout: 15_000 })
  } catch (error) {
    if (error instanceof ScopeLimitExceeded) return { asOf, checks: [scopeLimitCheck(asOf)] }
    throw error
  }
}
