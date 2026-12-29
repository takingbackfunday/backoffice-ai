import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Prisma, PrismaClient } from '@/generated/prisma/client'
import { captureSourceFile, type CaptureInput } from './capture'
import { SCOPE_LIMIT_BATCH_ID, type ScopedCheck } from './check'
import { SOURCE_STATEMENT_REASON_CODES } from './index'
import {
  checkCommittedUpload, readScopedStatementChecks, SCOPED_CHECK_MAX_BATCHES, SCOPED_CHECK_MAX_LINES,
  SCOPED_CHECK_MAX_LEDGER_ROWS, SCOPED_CHECK_MAX_REPAIR_CANDIDATES,
} from './read-checks'

// ---------------------------------------------------------------------------
// In-memory fake Prisma client. It honours only the query shapes the scoped
// loader issues (owner-scoped account lookup, declared/observed batch
// discovery, period ledger reads), so the real evaluator runs against
// realistic batch/line/ledger rows.
// ---------------------------------------------------------------------------

const utc = (d: string) => new Date(`${d}T00:00:00.000Z`)
const dec = (v: string | number) => ({ toFixed: (digits: number) => Number(v).toFixed(digits) })

interface FakeLine {
  sourceOrdinal: number
  accountId: string
  date: Date
  amount: { toFixed(digits: number): string }
  currency: string
  descriptionOriginal: string
  bankHash: string
  occurrence: number
  transactionId: string | null
  outcome: string
}

interface FakeBatch {
  id: string
  accountId: string
  evidenceDigest: string
  createdAt: Date
  declaredPeriodStart: Date | null
  declaredPeriodEnd: Date | null
  supersededBy: { id: string } | null
  currency: string
  currencyBasis: string
  basis: string
  completeness: string
  inputCount: number
  insertedCount: number | null
  matchedExistingCount: number | null
  sourceOnlyCount: number | null
  excludedCount: number | null
  lockedCount: number | null
  unreadableCount: number | null
  rejectedCount: number | null
  ambiguousCount: number | null
  hasDeclaredOpeningBalance: boolean
  declaredOpeningBalance: { toFixed(digits: number): string } | null
  hasDeclaredClosingBalance: boolean
  declaredClosingBalance: { toFixed(digits: number): string } | null
  hasDeclaredCredits: boolean
  declaredCredits: { toFixed(digits: number): string } | null
  hasDeclaredDebits: boolean
  declaredDebits: { toFixed(digits: number): string } | null
  importBatchId: string | null
  lines: FakeLine[]
}

interface FakeAccount {
  id: string
  userId: string
  currency: string
  archivedAt: Date | null
}

interface FakeLedger {
  id: string
  accountId: string
  date: Date
  amount: { toFixed(digits: number): string }
}

interface BatchWhere {
  accountId?: string
  supersededBy?: null
  id?: { in: string[] }
  declaredPeriodStart?: { not?: null; lte?: Date }
  declaredPeriodEnd?: { not?: null; gte?: Date }
  OR?: Array<{ declaredPeriodStart?: null; declaredPeriodEnd?: null }>
  AND?: Array<{ lines: { some: { accountId: string; date: { gte?: Date; lte?: Date } } } }>
}

interface BatchFindManyArgs {
  where?: BatchWhere
  select?: { id: true }
  include?: { lines: { where: { accountId: string }; orderBy: { sourceOrdinal: 'asc' } } }
  orderBy?: Array<Record<string, 'asc' | 'desc'>>
  take?: number
}

function makeLine(over: Partial<FakeLine> & { ordinal: number }): FakeLine {
  return {
    sourceOrdinal: over.ordinal,
    accountId: 'acct-1',
    date: utc('2026-01-05'),
    amount: dec('-12.50'),
    currency: 'USD',
    descriptionOriginal: 'Coffee',
    bankHash: `hash-${over.ordinal}`,
    occurrence: 0,
    transactionId: null,
    outcome: 'INSERTED',
    ...over,
  }
}

let batchSeq = 0

function makeBatch(over: Partial<FakeBatch> = {}): FakeBatch {
  const lines = over.lines ?? []
  const count = (outcome: string) => lines.filter(l => l.outcome === outcome).length
  return {
    id: `batch-${++batchSeq}`,
    accountId: 'acct-1',
    evidenceDigest: 'digest-1',
    createdAt: new Date('2026-02-01T00:00:00.000Z'),
    declaredPeriodStart: utc('2026-01-01'),
    declaredPeriodEnd: utc('2026-01-31'),
    supersededBy: null,
    currency: 'USD',
    currencyBasis: 'ACCOUNT',
    basis: 'DECLARED_PERIOD',
    completeness: 'COMPLETE',
    inputCount: lines.length,
    insertedCount: count('INSERTED'),
    matchedExistingCount: count('MATCHED_EXISTING'),
    sourceOnlyCount: count('SOURCE_ONLY'),
    excludedCount: count('EXCLUDED_OWNER'),
    lockedCount: 0,
    unreadableCount: 0,
    rejectedCount: 0,
    ambiguousCount: count('AMBIGUOUS_PENDING'),
    hasDeclaredOpeningBalance: false,
    declaredOpeningBalance: null,
    hasDeclaredClosingBalance: false,
    declaredClosingBalance: null,
    hasDeclaredCredits: false,
    declaredCredits: null,
    hasDeclaredDebits: false,
    declaredDebits: null,
    importBatchId: 'import-1',
    lines,
    ...over,
  }
}

function makeLedger(id: string, over: Partial<FakeLedger> = {}): FakeLedger {
  return { id, accountId: 'acct-1', date: utc('2026-01-05'), amount: dec('-12.50'), ...over }
}

/** A one-line delivery whose line links to a matching ledger entry. */
function passDelivery(id: string, start: string, end: string, lineDate: string, over: Partial<FakeBatch> = {}) {
  const txId = `tx-${id}`
  const ledger = makeLedger(txId, { date: utc(lineDate) })
  const batch = makeBatch({
    id,
    declaredPeriodStart: utc(start),
    declaredPeriodEnd: utc(end),
    lines: [makeLine({ ordinal: 0, date: utc(lineDate), transactionId: txId })],
    ...over,
  })
  return { batch, ledger }
}

function matchesBatch(b: FakeBatch, where: BatchWhere | undefined): boolean {
  if (!where) return true
  if (where.accountId !== undefined && b.accountId !== where.accountId) return false
  if (where.supersededBy === null && b.supersededBy !== null) return false
  if (where.id?.in && !where.id.in.includes(b.id)) return false
  for (const { lines: { some } } of where.AND ?? []) {
    if (!b.lines.some(line => line.accountId === some.accountId &&
      (!some.date.gte || line.date >= some.date.gte) && (!some.date.lte || line.date <= some.date.lte))) return false
  }
  if (where.OR) {
    const ok = where.OR.some(cond =>
      Object.entries(cond).every(([key, value]) => (value === null ? b[key as 'declaredPeriodStart' | 'declaredPeriodEnd'] === null : true)))
    if (!ok) return false
  }
  const startCond = where.declaredPeriodStart
  if (startCond) {
    if (startCond.not === null && b.declaredPeriodStart === null) return false
    if (startCond.lte && (!b.declaredPeriodStart || b.declaredPeriodStart > startCond.lte)) return false
  }
  const endCond = where.declaredPeriodEnd
  if (endCond) {
    if (endCond.not === null && b.declaredPeriodEnd === null) return false
    if (endCond.gte && (!b.declaredPeriodEnd || b.declaredPeriodEnd < endCond.gte)) return false
  }
  return true
}

function createFakeDb(seed: {
  accounts?: FakeAccount[]
  batches?: FakeBatch[]
  transactions?: FakeLedger[]
  repairCandidates?: FakeLine[]
} = {}) {
  const accounts = seed.accounts ?? [{ id: 'acct-1', userId: 'user-1', currency: 'USD', archivedAt: null }]
  const batches = seed.batches ?? []
  const transactions = seed.transactions ?? []
  const calls = {
    transactionOptions: [] as unknown[],
    executeRaw: 0,
    events: [] as string[],
    accountFindFirst: [] as Array<{ where: { id: string; userId: string } }>,
    batchFindMany: [] as BatchFindManyArgs[],
    ledgerFindMany: [] as Array<{ where: { accountId: string; date?: { gte: Date; lt: Date }; id?: { in: string[] } } }>,
    lineFindMany: 0,
  }
  const tx = {
    $executeRaw: async () => {
      calls.executeRaw++
      calls.events.push('$executeRaw')
      return 0
    },
    account: {
      findFirst: async (args: { where: { id: string; userId: string } }) => {
        calls.events.push('account.findFirst')
        calls.accountFindFirst.push(args)
        const found = accounts.find(a => a.id === args.where.id && a.userId === args.where.userId)
        return found ? { currency: found.currency } : null
      },
    },
    sourceStatementBatch: {
      findMany: async (args: BatchFindManyArgs) => {
        calls.batchFindMany.push(args)
        const filtered = batches.filter(b => matchesBatch(b, args.where))
        if (args.orderBy?.length) {
          filtered.sort((a, b) => {
            for (const clause of args.orderBy ?? []) {
              const key = Object.keys(clause)[0] as 'createdAt' | 'id'
              const dir = clause[key]
              const av: unknown = a[key]
              const bv: unknown = b[key]
              const cmp = av instanceof Date && bv instanceof Date
                ? av.getTime() - bv.getTime()
                : String(av) < String(bv) ? -1 : String(av) > String(bv) ? 1 : 0
              if (cmp) return dir === 'desc' ? -cmp : cmp
            }
            return 0
          })
        }
        const limited = args.take ? filtered.slice(0, args.take) : filtered
        if (args.include) {
          const lineAccountId = args.include.lines.where.accountId
          return limited.map(b => ({
            ...b,
            lines: b.lines
              .filter(l => l.accountId === lineAccountId)
              .sort((x, y) => x.sourceOrdinal - y.sourceOrdinal),
          }))
        }
        if (args.select) return limited.map(b => ({ id: b.id }))
        return limited
      },
    },
    sourceStatementLine: {
      findMany: async (args: {
        where?: { accountId?: string; batchId?: { in: string[] }; bankHash?: { in: string[] }; outcome?: string }
        orderBy?: Array<Record<string, 'asc' | 'desc'>>
        take?: number
        select?: Record<string, unknown>
      }) => {
        calls.lineFindMany++
        if (!args.where?.batchId?.in) {
          const { accountId, bankHash, outcome } = args.where ?? {}
          return (seed.repairCandidates ?? []).filter(l => l.accountId === accountId &&
            l.outcome === outcome && bankHash?.in.includes(l.bankHash)).slice(0, args.take)
        }
        const rows: Array<FakeLine & { batchId: string }> = []
        for (const batchId of args.where.batchId.in) {
          const batch = batches.find(b => b.id === batchId)
          if (!batch) continue
          for (const line of batch.lines) {
            if (args.where.accountId && line.accountId !== args.where.accountId) continue
            rows.push({ ...line, batchId })
          }
        }
        if (args.orderBy?.length) {
          rows.sort((a, b) => {
            for (const clause of args.orderBy ?? []) {
              const key = Object.keys(clause)[0] as 'batchId' | 'sourceOrdinal'
              const dir = clause[key]
              const av = a[key]
              const bv = b[key]
              const cmp = av < bv ? -1 : av > bv ? 1 : 0
              if (cmp) return dir === 'desc' ? -cmp : cmp
            }
            return 0
          })
        }
        return args.take ? rows.slice(0, args.take) : rows
      },
    },
    transaction: {
      findMany: async (args: { where: { accountId: string; date?: { gte: Date; lt: Date }; id?: { in: string[] } }; take?: number }) => {
        calls.ledgerFindMany.push(args)
        const matched = transactions.filter(t => {
          if (t.accountId !== args.where.accountId) return false
          if (args.where.date && !(t.date >= args.where.date.gte && t.date < args.where.date.lt)) return false
          if (args.where.id && !args.where.id.in.includes(t.id)) return false
          return true
        })
        return args.take ? matched.slice(0, args.take) : matched
      },
    },
  }
  const db = {
    $transaction: async (callback: (client: typeof tx) => Promise<unknown>, options?: unknown) => {
      calls.transactionOptions.push(options)
      calls.events.push('$transaction')
      return callback(tx)
    },
  }
  return { db: db as unknown as PrismaClient, calls }
}

const idsOf = (checks: ScopedCheck[]) => checks.map(c => c.batchId)

beforeEach(() => {
  vi.stubEnv('SOURCE_STATEMENT_CHECK_ENABLED', '1')
})

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('readScopedStatementChecks — flag and transaction envelope', () => {
  it('returns undefined with zero DB reads when the flag is off', async () => {
    vi.stubEnv('SOURCE_STATEMENT_CHECK_ENABLED', '0')
    const { db, calls } = createFakeDb({ batches: [passDelivery('jan', '2026-01-01', '2026-01-31', '2026-01-05').batch] })
    await expect(readScopedStatementChecks(db, 'user-1', 'acct-1')).resolves.toBeUndefined()
    expect(calls.transactionOptions).toHaveLength(0)
    expect(calls.executeRaw).toBe(0)
    expect(calls.accountFindFirst).toHaveLength(0)
    expect(calls.batchFindMany).toHaveLength(0)
    expect(calls.ledgerFindMany).toHaveLength(0)
  })

  it('runs once inside a RepeatableRead read-only transaction', async () => {
    const { batch, ledger } = passDelivery('jan', '2026-01-01', '2026-01-31', '2026-01-05')
    const { db, calls } = createFakeDb({ batches: [batch], transactions: [ledger] })
    const result = await readScopedStatementChecks(db, 'user-1', 'acct-1')
    expect(result?.checks).toHaveLength(1)
    expect(calls.transactionOptions).toEqual([{ isolationLevel: 'RepeatableRead', timeout: 15_000 }])
    expect(calls.executeRaw).toBe(1)
    expect(calls.events.slice(0, 2)).toEqual(['$transaction', '$executeRaw'])
  })

  it('treats a foreign user and an unknown account as not found', async () => {
    const { batch, ledger } = passDelivery('jan', '2026-01-01', '2026-01-31', '2026-01-05')
    const { db } = createFakeDb({ batches: [batch], transactions: [ledger] })
    await expect(readScopedStatementChecks(db, 'foreign-user', 'acct-1')).rejects.toMatchObject({ status: 404 })
    await expect(readScopedStatementChecks(db, 'user-1', 'missing-account')).rejects.toMatchObject({ status: 404 })
  })

  it('reads archived account history without any active/archived filter', async () => {
    const { batch, ledger } = passDelivery('jan', '2026-01-01', '2026-01-31', '2026-01-05')
    const { db, calls } = createFakeDb({
      accounts: [{ id: 'acct-1', userId: 'user-1', currency: 'USD', archivedAt: utc('2026-12-01') }],
      batches: [batch],
      transactions: [ledger],
    })
    const result = await readScopedStatementChecks(db, 'user-1', 'acct-1')
    expect(result?.checks[0]).toMatchObject({ status: 'pass', batchId: 'jan', deliveryCount: 1 })
    expect(calls.accountFindFirst[0]?.where).toEqual({ id: 'acct-1', userId: 'user-1' })
  })
})

describe('readScopedStatementChecks — bounded history fails closed', () => {
  it('returns one explicit limit check when active batches exceed the cap', async () => {
    const batches = Array.from({ length: SCOPED_CHECK_MAX_BATCHES + 1 }, (_, index) => makeBatch({
      id: `batch-${index}`,
      declaredPeriodStart: utc('2026-01-01'),
      declaredPeriodEnd: utc('2026-01-31'),
    }))
    const { db, calls } = createFakeDb({ batches })
    const result = await readScopedStatementChecks(db, 'user-1', 'acct-1')
    expect(result?.checks).toEqual([{
      status: 'failed', batchId: SCOPE_LIMIT_BATCH_ID, asOf: expect.any(String), deliveryCount: 1,
    }])
    expect(calls.ledgerFindMany).toHaveLength(0)
  })

  it('returns one explicit limit check when statement lines exceed the cap', async () => {
    const batch = makeBatch({
      id: 'huge-lines',
      declaredPeriodStart: utc('2026-01-01'),
      declaredPeriodEnd: utc('2026-01-31'),
      lines: Array.from({ length: SCOPED_CHECK_MAX_LINES + 1 }, (_, index) =>
        makeLine({ ordinal: index, bankHash: `hash-${index}` })),
    })
    const { db, calls } = createFakeDb({ batches: [batch] })
    const result = await readScopedStatementChecks(db, 'user-1', 'acct-1')
    expect(result?.checks).toEqual([{
      status: 'failed', batchId: SCOPE_LIMIT_BATCH_ID, asOf: expect.any(String), deliveryCount: 1,
    }])
    expect(calls.ledgerFindMany).toHaveLength(0)
  })

  it('returns one explicit limit check when period ledger rows exceed the cap', async () => {
    const batch = makeBatch({
      id: 'huge-ledger',
      declaredPeriodStart: utc('2026-01-01'),
      declaredPeriodEnd: utc('2026-01-31'),
      lines: [makeLine({ ordinal: 0, transactionId: 'tx-0', bankHash: 'hash-0' })],
    })
    const transactions = Array.from({ length: SCOPED_CHECK_MAX_LEDGER_ROWS + 1 }, (_, index) =>
      makeLedger(`tx-${index}`, { date: utc('2026-01-05') }))
    const { db } = createFakeDb({ batches: [batch], transactions })
    const result = await readScopedStatementChecks(db, 'user-1', 'acct-1')
    expect(result?.checks).toEqual([{
      status: 'failed', batchId: SCOPE_LIMIT_BATCH_ID, asOf: expect.any(String), deliveryCount: 1,
    }])
    const upload = await checkCommittedUpload(db, 'user-1', 'acct-1', [{ sourceBatchId: batch.id }])
    expect(upload).toMatchObject({ kind: 'checked', results: [{ status: 'difference', matched: 1 }] })
    if (upload?.kind === 'checked' && upload.results[0].status === 'difference') {
      expect(upload.results[0].extra).toHaveLength(SCOPED_CHECK_MAX_LEDGER_ROWS)
    }
  })

  it('fails the entire scoped read on repair overflow but checks the complete upload', async () => {
    const batch = makeBatch({ lines: [makeLine({ ordinal: 0, outcome: 'SOURCE_ONLY' })] })
    const repairCandidates = Array.from({ length: SCOPED_CHECK_MAX_REPAIR_CANDIDATES + 1 }, (_, i) =>
      makeLine({ ordinal: 0, transactionId: `repair-${i}` }))
    const { db } = createFakeDb({ batches: [batch], repairCandidates,
      transactions: [makeLedger(`repair-${SCOPED_CHECK_MAX_REPAIR_CANDIDATES}`)] })
    const scoped = await readScopedStatementChecks(db, 'user-1', 'acct-1')
    expect(scoped?.checks).toMatchObject([{ status: 'failed', batchId: SCOPE_LIMIT_BATCH_ID }])
    const upload = await checkCommittedUpload(db, 'user-1', 'acct-1', [{ sourceBatchId: batch.id }])
    expect(upload).toMatchObject({ kind: 'checked', results: [{ status: 'pass', matched: 1 }] })
  })
})

describe('readScopedStatementChecks — declared-period discovery', () => {
  it('with no date filter returns every active declared delivery, newest period first', async () => {
    const dec = passDelivery('dec25', '2025-12-01', '2025-12-31', '2025-12-05')
    const jan = passDelivery('jan26', '2026-01-01', '2026-01-31', '2026-01-05')
    const feb = passDelivery('feb26', '2026-02-01', '2026-02-28', '2026-02-05')
    const { db } = createFakeDb({
      batches: [dec.batch, jan.batch, feb.batch],
      transactions: [dec.ledger, jan.ledger, feb.ledger],
    })
    const result = await readScopedStatementChecks(db, 'user-1', 'acct-1')
    expect(result?.checks.every(c => c.status === 'pass' && c.deliveryCount === 1)).toBe(true)
    expect(idsOf(result?.checks ?? [])).toEqual(['feb26', 'jan26', 'dec25'])
  })

  it('intersects the requested range, including batches touching either edge', async () => {
    const before = passDelivery('before', '2025-12-01', '2025-12-31', '2025-12-05')
    const inside = passDelivery('inside', '2026-01-01', '2026-01-31', '2026-01-05')
    const after = passDelivery('after', '2026-02-01', '2026-02-28', '2026-02-05')
    const endsOnFrom = passDelivery('ends-on-from', '2025-12-15', '2026-01-01', '2026-01-01')
    const startsOnTo = passDelivery('starts-on-to', '2026-01-31', '2026-02-15', '2026-01-31')
    const { db } = createFakeDb({
      batches: [before.batch, inside.batch, after.batch, endsOnFrom.batch, startsOnTo.batch],
      transactions: [before.ledger, inside.ledger, after.ledger, endsOnFrom.ledger, startsOnTo.ledger],
    })
    const result = await readScopedStatementChecks(db, 'user-1', 'acct-1', { dateFrom: '2026-01-01', dateTo: '2026-01-31' })
    expect(new Set(idsOf(result?.checks ?? []))).toEqual(new Set(['inside', 'ends-on-from', 'starts-on-to']))
  })

  it('honours a lone dateTo bound and a lone dateFrom bound', async () => {
    const dec = passDelivery('dec25', '2025-12-01', '2025-12-31', '2025-12-05')
    const jan = passDelivery('jan26', '2026-01-01', '2026-01-31', '2026-01-05')
    const feb = passDelivery('feb26', '2026-02-01', '2026-02-28', '2026-02-05')
    const { db } = createFakeDb({
      batches: [dec.batch, jan.batch, feb.batch],
      transactions: [dec.ledger, jan.ledger, feb.ledger],
    })
    const toBound = await readScopedStatementChecks(db, 'user-1', 'acct-1', { dateTo: '2026-01-15' })
    expect(new Set(idsOf(toBound?.checks ?? []))).toEqual(new Set(['dec25', 'jan26']))
    const fromBound = await readScopedStatementChecks(db, 'user-1', 'acct-1', { dateFrom: '2026-01-15' })
    expect(new Set(idsOf(fromBound?.checks ?? []))).toEqual(new Set(['jan26', 'feb26']))
  })

  it('surfaces an inverted declared period as unavailable instead of crashing discovery', async () => {
    const ledger = makeLedger('tx-inv', { date: utc('2026-01-05') })
    const batch = makeBatch({
      id: 'inverted',
      declaredPeriodStart: utc('2026-01-31'),
      declaredPeriodEnd: utc('2026-01-01'),
      lines: [makeLine({ ordinal: 0, transactionId: 'tx-inv' })],
    })
    const { db } = createFakeDb({ batches: [batch], transactions: [ledger] })
    const unfiltered = await readScopedStatementChecks(db, 'user-1', 'acct-1')
    expect(unfiltered?.checks).toHaveLength(1)
    expect(unfiltered?.checks[0]).toMatchObject({ status: 'unavailable', batchId: 'inverted', from: '2026-01-31', to: '2026-01-01' })
    if (unfiltered?.checks[0].status === 'unavailable') {
      expect(unfiltered.checks[0].limit).toContain('end before start')
    }
    const wide = await readScopedStatementChecks(db, 'user-1', 'acct-1', { dateFrom: '2026-01-01', dateTo: '2026-12-31' })
    expect(idsOf(wide?.checks ?? [])).toEqual(['inverted'])
  })

  it('returns an empty scoped result when nothing intersects', async () => {
    const { batch, ledger } = passDelivery('jan', '2026-01-01', '2026-01-31', '2026-01-05')
    const { db } = createFakeDb({ batches: [batch], transactions: [ledger] })
    const result = await readScopedStatementChecks(db, 'user-1', 'acct-1', { dateFrom: '2030-01-01', dateTo: '2030-01-31' })
    expect(result?.checks).toEqual([])
    expect(result?.asOf).toMatch(/^\d{4}-\d{2}-\d{2}T/)
  })
})

describe('readScopedStatementChecks — observed-span discovery', () => {
  function observedDelivery(id: string, lineDates: Array<{ date: string; amount: string }>) {
    const ledgers = lineDates.map((row, i) => makeLedger(`tx-${id}-${i}`, { date: utc(row.date), amount: dec(row.amount) }))
    const batch = makeBatch({
      id,
      basis: 'OBSERVED_SPAN',
      declaredPeriodStart: null,
      declaredPeriodEnd: null,
      lines: lineDates.map((row, i) => makeLine({
        ordinal: i, date: utc(row.date), amount: dec(row.amount), transactionId: `tx-${id}-${i}`,
      })),
    })
    return { batch, ledgers }
  }

  it('counts only intersecting observed spans, while still rejecting an oversized selection', async () => {
    const old = Array.from({ length: SCOPED_CHECK_MAX_BATCHES }, (_, i) =>
      observedDelivery(`old-${i}`, [{ date: '2024-02-15', amount: '-1.00' }]).batch)
    const current = observedDelivery('current', [{ date: '2026-01-15', amount: '-5.00' }])
    const { db } = createFakeDb({ batches: [...old, current.batch], transactions: current.ledgers })
    const january = await readScopedStatementChecks(db, 'user-1', 'acct-1', { dateFrom: '2026-01-01', dateTo: '2026-01-31' })
    expect(january?.checks).toMatchObject([{ status: 'pass', batchId: 'current' }])
    const all = await readScopedStatementChecks(db, 'user-1', 'acct-1', { dateTo: '2026-01-31' })
    expect(all?.checks).toMatchObject([{ status: 'failed', batchId: SCOPE_LIMIT_BATCH_ID }])
  })

  it('shares the batch limit across declared and observed deliveries before reading details', async () => {
    const declared = Array.from({ length: SCOPED_CHECK_MAX_BATCHES }, () => makeBatch())
    const current = observedDelivery('current', [{ date: '2026-01-15', amount: '-5.00' }])
    const { db, calls } = createFakeDb({ batches: [...declared, current.batch] })
    const result = await readScopedStatementChecks(db, 'user-1', 'acct-1', { dateFrom: '2026-01-01' })
    expect(result?.checks).toMatchObject([{ status: 'failed', batchId: SCOPE_LIMIT_BATCH_ID }])
    expect(calls.lineFindMany).toBe(0)
  })

  it('includes a batch whose span intersects the filter even with no line inside it', async () => {
    const { batch, ledgers } = observedDelivery('span', [
      { date: '2026-01-01', amount: '-10.00' },
      { date: '2026-01-31', amount: '-20.00' },
    ])
    const { db } = createFakeDb({ batches: [batch], transactions: ledgers })
    const result = await readScopedStatementChecks(db, 'user-1', 'acct-1', { dateFrom: '2026-01-10', dateTo: '2026-01-20' })
    expect(result?.checks).toHaveLength(1)
    expect(result?.checks[0]).toMatchObject({
      status: 'pass', batchId: 'span', from: '2026-01-01', to: '2026-01-31', deliveryCount: 1,
    })
    const outside = await readScopedStatementChecks(db, 'user-1', 'acct-1', { dateFrom: '2026-02-01', dateTo: '2026-02-28' })
    expect(outside?.checks).toEqual([])
  })

  it('excludes observed batches whose span lies wholly before or after the filter', async () => {
    const before = observedDelivery('obs-before', [{ date: '2025-12-10', amount: '-10.00' }])
    const after = observedDelivery('obs-after', [{ date: '2026-02-10', amount: '-10.00' }])
    const { db } = createFakeDb({
      batches: [before.batch, after.batch],
      transactions: [...before.ledgers, ...after.ledgers],
    })
    const result = await readScopedStatementChecks(db, 'user-1', 'acct-1', { dateFrom: '2026-01-01', dateTo: '2026-01-31' })
    expect(result?.checks).toEqual([])
  })

  it('includes observed batches touching either filter edge by span', async () => {
    const endsAtFrom = observedDelivery('ends-at-from', [
      { date: '2026-01-05', amount: '-10.00' },
      { date: '2026-01-10', amount: '-11.00' },
    ])
    const startsAtTo = observedDelivery('starts-at-to', [
      { date: '2026-01-20', amount: '-12.00' },
      { date: '2026-01-25', amount: '-13.00' },
    ])
    const { db } = createFakeDb({
      batches: [endsAtFrom.batch, startsAtTo.batch],
      transactions: [...endsAtFrom.ledgers, ...startsAtTo.ledgers],
    })
    const result = await readScopedStatementChecks(db, 'user-1', 'acct-1', { dateFrom: '2026-01-10', dateTo: '2026-01-20' })
    expect(new Set(idsOf(result?.checks ?? []))).toEqual(new Set(['ends-at-from', 'starts-at-to']))
  })

  it('excludes a line-less observed batch under a filter but includes it unfiltered', async () => {
    const batch = makeBatch({
      id: 'empty-observed',
      basis: 'OBSERVED_SPAN',
      completeness: 'INCOMPLETE',
      declaredPeriodStart: null,
      declaredPeriodEnd: null,
      lines: [],
    })
    const { db } = createFakeDb({ batches: [batch] })
    const filtered = await readScopedStatementChecks(db, 'user-1', 'acct-1', { dateFrom: '2026-01-01', dateTo: '2026-01-31' })
    expect(filtered?.checks).toEqual([])
    const unfiltered = await readScopedStatementChecks(db, 'user-1', 'acct-1')
    expect(unfiltered?.checks).toHaveLength(1)
    expect(unfiltered?.checks[0]).toMatchObject({ status: 'unavailable', batchId: 'empty-observed' })
  })

  it('treats one-sided declared batches as observed-span batches', async () => {
    const ledger = makeLedger('tx-one-sided', { date: utc('2026-02-10') })
    const batch = makeBatch({
      id: 'one-sided',
      basis: 'OBSERVED_SPAN',
      declaredPeriodStart: utc('2026-01-01'),
      declaredPeriodEnd: null,
      lines: [makeLine({ ordinal: 0, date: utc('2026-02-10'), transactionId: 'tx-one-sided' })],
    })
    const { db } = createFakeDb({ batches: [batch], transactions: [ledger] })
    const inside = await readScopedStatementChecks(db, 'user-1', 'acct-1', { dateFrom: '2026-02-01', dateTo: '2026-02-28' })
    expect(idsOf(inside?.checks ?? [])).toEqual(['one-sided'])
    const outside = await readScopedStatementChecks(db, 'user-1', 'acct-1', { dateFrom: '2026-03-01', dateTo: '2026-03-31' })
    expect(outside?.checks).toEqual([])
  })

  it('never returns superseded declared or observed batches', async () => {
    const active = passDelivery('active', '2026-01-01', '2026-01-31', '2026-01-05')
    const supersededDeclared = makeBatch({
      id: 'old-declared',
      supersededBy: { id: 'active' },
      lines: [makeLine({ ordinal: 0, transactionId: 'tx-gone' })],
    })
    const supersededObserved = makeBatch({
      id: 'old-observed',
      basis: 'OBSERVED_SPAN',
      declaredPeriodStart: null,
      declaredPeriodEnd: null,
      supersededBy: { id: 'active' },
      lines: [makeLine({ ordinal: 0, transactionId: 'tx-gone' })],
    })
    const { db, calls } = createFakeDb({
      batches: [active.batch, supersededDeclared, supersededObserved],
      transactions: [active.ledger],
    })
    const result = await readScopedStatementChecks(db, 'user-1', 'acct-1')
    expect(idsOf(result?.checks ?? [])).toEqual(['active'])
    expect(calls.batchFindMany.every(a => a.where?.supersededBy === null)).toBe(true)
    expect(calls.batchFindMany.every(a => a.where?.accountId === 'acct-1')).toBe(true)
  })
})

describe('readScopedStatementChecks — evaluation and failure isolation', () => {
  it('reports a missing linked entry as a difference', async () => {
    const batch = makeBatch({
      id: 'missing-link',
      lines: [makeLine({ ordinal: 0, transactionId: 'tx-gone' })],
    })
    const { db } = createFakeDb({ batches: [batch] })
    const result = await readScopedStatementChecks(db, 'user-1', 'acct-1')
    expect(result?.checks[0]).toMatchObject({ status: 'difference', batchId: 'missing-link', deliveryCount: 1 })
    if (result?.checks[0].status === 'difference') {
      expect(result.checks[0].missing).toHaveLength(1)
      expect(result.checks[0].missing[0]).toMatchObject({ ordinal: 0, date: '2026-01-05', amount: '-12.50' })
    }
  })

  it('isolates a corrupt batch as failed without blanking a passing sibling', async () => {
    const good = passDelivery('good', '2026-01-01', '2026-01-31', '2026-01-05')
    const corrupt = makeBatch({
      id: 'corrupt',
      lines: [makeLine({ ordinal: 0, transactionId: 'tx-good', currency: 'EUR' })],
    })
    const { db } = createFakeDb({ batches: [good.batch, corrupt], transactions: [good.ledger] })
    const result = await readScopedStatementChecks(db, 'user-1', 'acct-1')
    expect(result?.checks).toHaveLength(2)
    expect(result?.checks[0]).toEqual({
      status: 'failed', batchId: 'corrupt', asOf: result?.asOf, deliveryCount: 1,
    })
    expect(result?.checks[1]).toMatchObject({ status: 'pass', batchId: 'good', deliveryCount: 1 })
  })

  it('never collapses failed checks', async () => {
    const corruptA = makeBatch({
      id: 'corrupt-a',
      lines: [makeLine({ ordinal: 0, transactionId: 'tx-gone', currency: 'EUR' })],
    })
    const corruptB = makeBatch({
      id: 'corrupt-b',
      lines: [makeLine({ ordinal: 0, transactionId: 'tx-gone', currency: 'EUR' })],
    })
    const { db } = createFakeDb({ batches: [corruptA, corruptB] })
    const result = await readScopedStatementChecks(db, 'user-1', 'acct-1')
    expect(result?.checks).toHaveLength(2)
    expect(result?.checks.map(c => c.status)).toEqual(['failed', 'failed'])
    expect(result?.checks.map(c => c.deliveryCount)).toEqual([1, 1])
    expect(new Set(idsOf(result?.checks ?? []))).toEqual(new Set(['corrupt-a', 'corrupt-b']))
  })

  it('shares one period ledger read across batches with the same scope', async () => {
    const ledger = makeLedger('tx-shared')
    const mk = (id: string) => makeBatch({
      id,
      lines: [makeLine({ ordinal: 0, transactionId: 'tx-shared', bankHash: 'hash-shared' })],
    })
    const { db, calls } = createFakeDb({ batches: [mk('one'), mk('two')], transactions: [ledger] })
    const result = await readScopedStatementChecks(db, 'user-1', 'acct-1')
    expect(result?.checks).toHaveLength(1)
    expect(result?.checks[0]).toMatchObject({ status: 'pass', deliveryCount: 2 })
    const periodReads = calls.ledgerFindMany.filter(a => a.where.date !== undefined)
    expect(periodReads).toHaveLength(1)
  })
})

describe('readScopedStatementChecks — equivalent-evidence collapse', () => {
  const sameTxDelivery = (id: string, createdAt: string, over: Partial<FakeBatch> = {}, lineOver: Partial<FakeLine> = {}) => makeBatch({
    id,
    createdAt: new Date(createdAt),
    lines: [makeLine({ ordinal: 0, transactionId: 'tx-shared', bankHash: 'hash-shared', ...lineOver })],
    ...over,
  })

  it('collapses identical deliveries and keeps the most recent batchId', async () => {
    const ledger = makeLedger('tx-shared')
    const older = sameTxDelivery('older', '2026-02-01T10:00:00.000Z')
    const newer = sameTxDelivery('newer', '2026-02-01T11:00:00.000Z')
    const { db } = createFakeDb({ batches: [older, newer], transactions: [ledger] })
    const result = await readScopedStatementChecks(db, 'user-1', 'acct-1')
    expect(result?.checks).toHaveLength(1)
    expect(result?.checks[0]).toMatchObject({ status: 'pass', batchId: 'newer', deliveryCount: 2 })
  })

  it('counts three equivalent deliveries', async () => {
    const ledger = makeLedger('tx-shared')
    const batches = [
      sameTxDelivery('d1', '2026-02-01T10:00:00.000Z'),
      sameTxDelivery('d2', '2026-02-01T11:00:00.000Z'),
      sameTxDelivery('d3', '2026-02-01T12:00:00.000Z'),
    ]
    const { db } = createFakeDb({ batches, transactions: [ledger] })
    const result = await readScopedStatementChecks(db, 'user-1', 'acct-1')
    expect(result?.checks).toHaveLength(1)
    expect(result?.checks[0]).toMatchObject({ status: 'pass', batchId: 'd3', deliveryCount: 3 })
  })

  it('does not collapse deliveries with different evidence digests', async () => {
    const ledger = makeLedger('tx-shared')
    const first = sameTxDelivery('first', '2026-02-01T10:00:00.000Z')
    const second = sameTxDelivery('second', '2026-02-01T11:00:00.000Z', { evidenceDigest: 'digest-2' })
    const { db } = createFakeDb({ batches: [first, second], transactions: [ledger] })
    const result = await readScopedStatementChecks(db, 'user-1', 'acct-1')
    expect(result?.checks).toHaveLength(2)
    expect(result?.checks.every(c => c.deliveryCount === 1)).toBe(true)
  })

  it('does not collapse when a per-line tuple field differs but the result matches', async () => {
    const ledger = makeLedger('tx-shared')
    const first = sameTxDelivery('first', '2026-02-01T10:00:00.000Z', {}, { bankHash: 'hash-a' })
    const second = sameTxDelivery('second', '2026-02-01T11:00:00.000Z', {}, { bankHash: 'hash-b' })
    const { db } = createFakeDb({ batches: [first, second], transactions: [ledger] })
    const result = await readScopedStatementChecks(db, 'user-1', 'acct-1')
    expect(result?.checks).toHaveLength(2)
    expect(result?.checks.every(c => c.status === 'pass' && c.deliveryCount === 1)).toBe(true)
  })

  it('does not collapse same-evidence deliveries whose results differ', async () => {
    const ledger = makeLedger('tx-shared')
    const passing = sameTxDelivery('passing', '2026-02-01T10:00:00.000Z')
    const internal = sameTxDelivery('internal', '2026-02-01T11:00:00.000Z', {
      hasDeclaredCredits: true,
      declaredCredits: dec('999.00'),
    })
    const { db } = createFakeDb({ batches: [passing, internal], transactions: [ledger] })
    const result = await readScopedStatementChecks(db, 'user-1', 'acct-1')
    expect(result?.checks).toHaveLength(2)
    expect(result?.checks.map(c => c.status)).toEqual(['internal_mismatch', 'pass'])
    expect(result?.checks.every(c => c.deliveryCount === 1)).toBe(true)
  })

  it('never combines distinct periods into a single pass', async () => {
    const jan = passDelivery('jan', '2026-01-01', '2026-01-31', '2026-01-05')
    const feb = passDelivery('feb', '2026-02-01', '2026-02-28', '2026-02-05')
    const { db } = createFakeDb({ batches: [jan.batch, feb.batch], transactions: [jan.ledger, feb.ledger] })
    const result = await readScopedStatementChecks(db, 'user-1', 'acct-1')
    expect(result?.checks).toHaveLength(2)
    expect(result?.checks.every(c => c.status === 'pass' && c.deliveryCount === 1)).toBe(true)
  })
})

describe('readScopedStatementChecks — sort order', () => {
  it('sorts exceptions first, with failed after unavailable inside their shared rank', async () => {
    const internal = makeBatch({
      id: 's-internal',
      lines: [makeLine({ ordinal: 0, transactionId: 'tx-shared' })],
      hasDeclaredCredits: true,
      declaredCredits: dec('999.00'),
    })
    const difference = makeBatch({
      id: 's-difference',
      lines: [makeLine({ ordinal: 0, transactionId: 'tx-gone', bankHash: 'hash-gone' })],
    })
    const unavailable = makeBatch({
      id: 'z-unavailable',
      completeness: 'UNKNOWN',
      lines: [makeLine({ ordinal: 0, transactionId: 'tx-unavail', bankHash: 'hash-unavail' })],
    })
    const failed = makeBatch({
      id: 'a-failed',
      lines: [makeLine({ ordinal: 0, transactionId: 'tx-gone', currency: 'EUR' })],
    })
    // Passing sibling lives in March so January ledger rows cannot pollute it.
    const passing = passDelivery('s-pass', '2026-03-01', '2026-03-31', '2026-03-05')
    const { db } = createFakeDb({
      batches: [internal, difference, unavailable, failed, passing.batch],
      transactions: [
        makeLedger('tx-shared'),
        makeLedger('tx-unavail'),
        passing.ledger,
      ],
    })
    const result = await readScopedStatementChecks(db, 'user-1', 'acct-1')
    expect(result?.checks.map(c => c.status)).toEqual([
      'internal_mismatch', 'difference', 'unavailable', 'failed', 'pass',
    ])
    expect(idsOf(result?.checks ?? [])).toEqual([
      's-internal', 's-difference', 'z-unavailable', 'a-failed', 's-pass',
    ])
  })

  it('breaks ties by from descending, then batchId ascending', async () => {
    const diffB = makeBatch({
      id: 'd-b',
      lines: [makeLine({ ordinal: 0, transactionId: 'tx-gone-b', bankHash: 'hash-b' })],
    })
    const diffA = makeBatch({
      id: 'd-a',
      lines: [makeLine({ ordinal: 0, transactionId: 'tx-gone-a', bankHash: 'hash-a' })],
    })
    const jan = passDelivery('p-jan', '2026-01-01', '2026-01-31', '2026-01-05')
    const feb = passDelivery('p-feb', '2026-02-01', '2026-02-28', '2026-02-05')
    const { db } = createFakeDb({
      batches: [diffB, diffA, jan.batch, feb.batch],
      transactions: [jan.ledger, feb.ledger],
    })
    const result = await readScopedStatementChecks(db, 'user-1', 'acct-1')
    expect(idsOf(result?.checks ?? [])).toEqual(['d-a', 'd-b', 'p-feb', 'p-jan'])
  })

  it('breaks from-ties by to descending before batchId', async () => {
    const shortTo = makeBatch({
      id: 'a-short',
      completeness: 'UNKNOWN',
      lines: [makeLine({ ordinal: 0, transactionId: 'tx-short' })],
    })
    const longTo = makeBatch({
      id: 'z-long',
      completeness: 'UNKNOWN',
      declaredPeriodEnd: utc('2026-02-28'),
      lines: [makeLine({ ordinal: 0, transactionId: 'tx-long', bankHash: 'hash-long' })],
    })
    const { db } = createFakeDb({
      batches: [shortTo, longTo],
      transactions: [makeLedger('tx-short'), makeLedger('tx-long')],
    })
    const result = await readScopedStatementChecks(db, 'user-1', 'acct-1')
    expect(result?.checks.map(c => c.status)).toEqual(['unavailable', 'unavailable'])
    expect(idsOf(result?.checks ?? [])).toEqual(['z-long', 'a-short'])
  })
})

describe('SOURCE_STATEMENT_REASON_CODES — shared closed list', () => {
  it('is exactly WRONG_MAPPING and CORRECTED_FILE, re-exported from the package index', () => {
    expect(SOURCE_STATEMENT_REASON_CODES).toEqual(['WRONG_MAPPING', 'CORRECTED_FILE'])
  })

  function captureTx() {
    return {
      transaction: { findMany: async () => [] },
      sourceStatementBatch: { create: async () => ({ id: 'batch-created' }) },
      sourceStatementLine: {
        createMany: async (args: { data: Record<string, unknown>[] }) => ({ count: args.data.length }),
      },
    } as unknown as Prisma.TransactionClient
  }

  function replacementInput(reasonCode: string): CaptureInput {
    const row: CaptureInput['rows'][number] = {
      date: '2026-01-05', amount: -12.5, description: 'Coffee',
      duplicateHash: 'hash-x', occurrence: 0, decision: 'duplicate',
    }
    return {
      accountId: 'acct-1', currency: 'USD', deliveryId: 'delivery-1', fileIndex: 0, fileCount: 1,
      requestDigest: 'request-digest', evidenceDigest: 'evidence-digest', parserVersion: 'csv-v1',
      importBatchId: null,
      extraction: {
        inputCount: 1, unreadableCount: 0, extractionVerified: true, ordinals: [0],
        declaredPeriodStart: '2026-01-01', declaredPeriodEnd: '2026-01-31',
        declaredOpeningBalance: null, declaredClosingBalance: null,
        declaredCredits: null, declaredDebits: null, declaredCurrency: null,
      },
      rows: [row],
      replacement: { supersedesBatchId: 'batch-old', reasonCode: reasonCode as never },
    }
  }

  it('capture rejects a reason outside the shared list', async () => {
    await expect(captureSourceFile(captureTx(), replacementInput('OTHER')))
      .rejects.toThrow(/REASON_CODE/)
  })

  it.each([...SOURCE_STATEMENT_REASON_CODES])('capture accepts %s through reason validation', async (reasonCode) => {
    // The unresolved duplicate makes the replacement incomplete, which is
    // only reachable after the reason code has passed validation.
    await expect(captureSourceFile(captureTx(), replacementInput(reasonCode)))
      .rejects.toThrow(/REPLACEMENT_INCOMPLETE_FORBIDDEN/)
  })
})
