import type { PrismaClient } from '@/generated/prisma/client'
import { missing } from '@/lib/domain/errors'
import { day, range, type Tx } from '@/lib/domain/scope'
import type { CheckInput, CheckLine, FileCheck, LedgerFact, StatementCheck, UploadChecks } from './check'
import { evaluateStatement, statementScope } from './evaluate'
import { sourceStatementCheckEnabled } from './flags'

const ledgerSelect = { id: true, date: true, amount: true } as const
const chunkSize = 5000

// A link survives a move, even outside the statement dates. Fetch only the
// missing IDs, scoped again to this account. Splits never multiply a bank row.
async function liveParents(tx: Tx, accountId: string, lines: CheckLine[], start: string | null, end: string | null,
  periods: Map<string, Map<string, LedgerFact>>) {
  const { from, to } = statementScope({ start, end, lines })
  const scope = `${from}:${to}`
  const cached = periods.get(scope)
  let parents = cached ?? new Map<string, LedgerFact>()
  const add = (row: { id: string; date: Date; amount: { toFixed(digits: number): string } }) =>
    parents.set(row.id, { id: row.id, date: day(row.date), amount: row.amount.toFixed(2) })
  if (!cached && from && to && from <= to) {
    const date = range({ accountIds: [accountId], periodStart: from, periodEnd: to })
    const rows = await tx.transaction.findMany({ where: { accountId, date }, select: ledgerSelect,
      orderBy: [{ date: 'asc' }, { id: 'asc' }] })
    rows.forEach(add)
    periods.set(scope, parents)
  }
  const absent = lines.flatMap(l => l.transactionId && !parents.has(l.transactionId) ? [l.transactionId] : [])
  // A moved link is relevant only to the delivery that named it.
  if (absent.length) parents = new Map(parents)
  for (let i = 0; i < absent.length; i += chunkSize) {
    const rows = await tx.transaction.findMany({
      where: { accountId, id: { in: absent.slice(i, i + chunkSize) } }, select: ledgerSelect,
    })
    rows.forEach(add)
  }
  return parents
}

// Allocated ledger hashes can fill occurrence holes. Only a later normal
// insertion with original CSV provenance can establish a repair candidate.
async function laterInsertions(tx: Tx, accountId: string, createdAt: Date, lines: CheckLine[], parents: Map<string, LedgerFact>) {
  const hashes = lines.filter(l => l.outcome === 'SOURCE_ONLY' || (l.transactionId && !parents.has(l.transactionId)))
    .map(l => l.bankHash)
  const repairs: CheckInput['repairs'] = []
  for (let i = 0; i < hashes.length; i += chunkSize) {
    const candidates = await tx.sourceStatementLine.findMany({
      where: { accountId, outcome: 'INSERTED', bankHash: { in: hashes.slice(i, i + chunkSize) },
        batch: { accountId, createdAt: { gt: createdAt }, importBatchId: { not: null }, supersededBy: null } },
      select: { bankHash: true, occurrence: true, transactionId: true },
    })
    for (const row of candidates) {
      if (row.transactionId && parents.has(row.transactionId)) repairs.push({ ...row, transactionId: row.transactionId })
    }
  }
  return repairs
}

/** One snapshot per read, one independent comparison per active statement. */
async function snapshot(db: PrismaClient, userId: string, accountId: string, batchIds: string[], upload: boolean) {
  if (!sourceStatementCheckEnabled() || !batchIds.length || new Set(batchIds).size !== batchIds.length) throw missing()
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
    async function compare(batchId: string): Promise<StatementCheck> {
      const b = byId.get(batchId)
      if (!b || !account) throw missing()
      const start = b.declaredPeriodStart && day(b.declaredPeriodStart)
      const end = b.declaredPeriodEnd && day(b.declaredPeriodEnd)
      const lines = b.lines.map(l => {
        if (l.currency !== b.currency) throw new Error('Inconsistent statement currency')
        return { ordinal: l.sourceOrdinal, description: l.descriptionOriginal.replace(/[\p{Cc}\p{Cf}]/gu, ''),
          date: day(l.date), amount: l.amount.toFixed(2), transactionId: l.transactionId,
          outcome: l.outcome, bankHash: l.bankHash, occurrence: l.occurrence }
      })
      const parents = await liveParents(tx, accountId, lines, start, end, periods)
      const repairs = await laterInsertions(tx, accountId, b.createdAt, lines, parents)
      return evaluateStatement({
        batchId, accountId, asOf, accountCurrency: account.currency, currency: b.currency, currencyBasis: b.currencyBasis,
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
