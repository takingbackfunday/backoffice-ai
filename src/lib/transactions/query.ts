import type { Prisma, PrismaClient } from '@/generated/prisma/client'
import { parseAmount } from '@/lib/amount'
import { add, fmtMoney, money, type Money } from '@/lib/money'
import {
  buildLineScopeWhere,
  buildParentLinePredicate,
  buildSplitLinePredicate,
  type LineFilterPredicates,
} from '@/lib/transaction-project-scope'

export type { LineFilterPredicates }

/**
 * Shared transaction list filters for SSR (`/transactions`) and
 * `GET /api/transactions` (SDD bank-to-books §5 D2 items 1–2).
 *
 * Both callers parse their transport (searchParams) into this shape and then
 * build the Prisma `where` exclusively through {@link buildTransactionWhere},
 * so ownership scoping, date handling, and fail-closed validation can never
 * drift between the initial server render and client refetches.
 */
export interface TransactionFilters {
  accountId?: string
  accountName?: string
  /** Canonical project id, or the `unassigned` sentinel (see transactionProjectScope). */
  projectId?: string
  categoryId?: string
  categoryGroupId?: string
  description?: string
  notes?: string
  payeeName?: string
  search?: string
  amountMin?: number
  amountMax?: number
  /** Strict `YYYY-MM-DD` calendar dates; converted to UTC half-open bounds. */
  dateFrom?: string
  dateTo?: string
}

export interface CurrencyTotal {
  currency: string
  /** Signed net activity for the whole filtered set, fixed-2 decimal string (e.g. `"150.00"`, `"-12.50"`). */
  netActivity: string
  entryCount: number
  /** Matching ledger lines; only set for line-level totals (R1a). */
  lineCount?: number
}

export interface TransactionWhereParts {
  /** Transaction-level filters only (account, dates, amount bounds, text, search). */
  baseWhere: Prisma.TransactionWhereInput
  /** `baseWhere` plus the same-line clause when a line filter is active. */
  fullWhere: Prisma.TransactionWhereInput
  /** The active line predicates, or `null` when no line filter is present. */
  linePredicates: LineFilterPredicates | null
}

export interface CalendarDateRange {
  gte?: Date
  lt?: Date
}

export type ParseCalendarDateRangeResult =
  | { ok: true; range?: CalendarDateRange }
  | { ok: false; error: string }

export type BuildTransactionWhereResult =
  | { ok: true; where: Prisma.TransactionWhereInput }
  | { ok: false; error: string }

const CALENDAR_DATE = /^(\d{4})-(\d{2})-(\d{2})$/

function utcCalendarDay(value: string): Date | null {
  if (!CALENDAR_DATE.test(value)) return null
  const date = new Date(`${value}T00:00:00.000Z`)
  // Round-trip rejects rollovers such as 2026-02-30 that Date silently normalizes.
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) return null
  return date
}

/**
 * Validate `YYYY-MM-DD` bounds and convert them to a UTC half-open range
 * (`gte` start-of-day, `lt` start of the day after `dateTo`). This replaces
 * the previous `new Date(value)` + local-time `setHours(23,59,59,999)`
 * handling, which both accepted garbage (500s downstream) and drifted with
 * the server timezone around month-end entries.
 *
 * Absent (`undefined`/`null`) means unbounded; a present-but-empty or
 * malformed value is an error so a bad filter fails closed instead of
 * broadening into an unfiltered list.
 */
export function parseCalendarDateRange(
  dateFrom?: string | null,
  dateTo?: string | null,
): ParseCalendarDateRangeResult {
  let gte: Date | undefined
  let lt: Date | undefined
  if (dateFrom !== undefined && dateFrom !== null) {
    const parsed = utcCalendarDay(dateFrom)
    if (!parsed) return { ok: false, error: 'Invalid dateFrom: expected a valid YYYY-MM-DD calendar date.' }
    gte = parsed
  }
  if (dateTo !== undefined && dateTo !== null) {
    const parsed = utcCalendarDay(dateTo)
    if (!parsed) return { ok: false, error: 'Invalid dateTo: expected a valid YYYY-MM-DD calendar date.' }
    lt = new Date(parsed)
    lt.setUTCDate(lt.getUTCDate() + 1)
  }
  if (gte && lt && gte.getTime() >= lt.getTime()) {
    return { ok: false, error: 'Invalid date range: dateFrom must be on or before dateTo.' }
  }
  const range: CalendarDateRange = {
    ...(gte ? { gte } : {}),
    ...(lt ? { lt } : {}),
  }
  return { ok: true, ...(gte || lt ? { range } : {}) }
}

/**
 * Line-level filters match one ledger line (an unsplit parent row or one
 * `TransactionSplit` row). Callers use this to choose line-basis totals
 * (`loadLineTotalsByCurrency`) over parent-basis totals
 * (`loadTotalsByCurrency`); totals are reported either way (R1a).
 */
export function hasLineLevelFilter(filters: TransactionFilters): boolean {
  return filters.projectId !== undefined ||
    filters.categoryId !== undefined ||
    filters.categoryGroupId !== undefined
}

// Present-but-empty id/name filters must never silently broaden the result;
// the caller surfaces `error` (400 / FilterAlert) instead of an unfiltered list.
const ID_FILTERS: readonly (readonly [keyof TransactionFilters, string])[] = [
  ['accountId', 'Choose a single account filter.'],
  ['accountName', 'Choose a single account filter.'],
  ['projectId', 'Invalid project filter.'],
  ['categoryId', 'Invalid category filter.'],
  ['categoryGroupId', 'Invalid category group filter.'],
]

const TEXT_FILTERS: readonly (keyof TransactionFilters)[] = ['description', 'notes', 'payeeName', 'search']

/**
 * Build the single owner-scoped `where` shared by SSR and the list API.
 *
 * Every clause sits under `account: { userId }`, and relation filters
 * (project, category, category group, payee) additionally require the related
 * row to belong to `userId`, so a foreign id filter can match nothing rather
 * than broadening or leaking another user's rows. Malformed filters return
 * `{ ok: false, error }` — callers must not fall back to an unfiltered query.
 */
export function buildTransactionWhereParts(
  userId: string,
  filters: TransactionFilters,
): { ok: true; parts: TransactionWhereParts } | { ok: false; error: string } {
  if (!userId?.trim()) return { ok: false, error: 'Invalid transaction filter.' }
  for (const [key, message] of ID_FILTERS) {
    const value = filters[key]
    if (value !== undefined && (typeof value !== 'string' || !value.trim())) return { ok: false, error: message }
  }
  for (const key of TEXT_FILTERS) {
    if (filters[key] === '') return { ok: false, error: `Invalid ${key} filter.` }
  }
  const { amountMin, amountMax } = filters
  if ((amountMin !== undefined && !Number.isFinite(amountMin)) ||
      (amountMax !== undefined && !Number.isFinite(amountMax))) {
    return { ok: false, error: 'Invalid amount filter.' }
  }
  if (amountMin !== undefined && amountMax !== undefined && amountMin > amountMax) {
    return { ok: false, error: 'Invalid amount range: amountMin must be less than or equal to amountMax.' }
  }
  const dates = parseCalendarDateRange(filters.dateFrom, filters.dateTo)
  if (!dates.ok) return dates

  const andClauses: Prisma.TransactionWhereInput[] = []
  if (filters.search) {
    const search = filters.search
    // Money-looking searches also match by amount, parsed with the shared
    // format-aware parser (never bare parseFloat on user-supplied amounts).
    const searchAsNumber = parseAmount(search, false)
    andClauses.push({
      OR: [
        { description: { contains: search, mode: 'insensitive' as const } },
        { notes: { contains: search, mode: 'insensitive' as const } },
        { category: { contains: search, mode: 'insensitive' as const } },
        { payee: { is: { userId, name: { contains: search, mode: 'insensitive' as const } } } },
        { account: { name: { contains: search, mode: 'insensitive' as const } } },
        { categoryRef: { is: { userId, name: { contains: search, mode: 'insensitive' as const } } } },
        { project: { is: { userId, name: { contains: search, mode: 'insensitive' as const } } } },
        ...(searchAsNumber !== null ? [{ amount: searchAsNumber }, { amount: -searchAsNumber }] : []),
      ],
    })
  }

  // Transaction-level filters only. Amount bounds stay on the parent bank
  // amount (B1); line filters are layered on top as one same-line clause.
  const baseWhere: Prisma.TransactionWhereInput = {
    account: { userId, ...(filters.accountName ? { name: filters.accountName } : {}) },
    ...(filters.accountId ? { accountId: filters.accountId } : {}),
    ...(andClauses.length ? { AND: andClauses } : {}),
    ...(dates.range ? { date: dates.range } : {}),
    ...(filters.description ? { description: { contains: filters.description, mode: 'insensitive' as const } } : {}),
    ...(filters.notes ? { notes: { contains: filters.notes, mode: 'insensitive' as const } } : {}),
    ...(filters.payeeName ? { payee: { is: { userId, name: { contains: filters.payeeName, mode: 'insensitive' as const } } } } : {}),
    ...(amountMin !== undefined || amountMax !== undefined
      ? {
        amount: {
          ...(amountMin !== undefined ? { gte: amountMin } : {}),
          ...(amountMax !== undefined ? { lte: amountMax } : {}),
        },
      }
      : {}),
  }

  const linePredicates: LineFilterPredicates | null =
    filters.projectId !== undefined || filters.categoryId !== undefined || filters.categoryGroupId !== undefined
      ? {
        ...(filters.projectId !== undefined ? { projectId: filters.projectId } : {}),
        ...(filters.categoryId !== undefined ? { categoryId: filters.categoryId } : {}),
        ...(filters.categoryGroupId !== undefined ? { categoryGroupId: filters.categoryGroupId } : {}),
      }
      : null

  const fullWhere: Prisma.TransactionWhereInput = linePredicates
    ? {
      ...baseWhere,
      AND: [
        ...(Array.isArray(baseWhere.AND) ? baseWhere.AND : baseWhere.AND ? [baseWhere.AND] : []),
        buildLineScopeWhere(userId, linePredicates),
      ],
    }
    : baseWhere

  return { ok: true, parts: { baseWhere, fullWhere, linePredicates } }
}

/** Thin wrapper kept for existing callers: the full (line-aware) `where`. */
export function buildTransactionWhere(userId: string, filters: TransactionFilters): BuildTransactionWhereResult {
  const built = buildTransactionWhereParts(userId, filters)
  return built.ok ? { ok: true, where: built.parts.fullWhere } : built
}

export interface AccountCurrency {
  id: string
  currency: string
}

export interface TransactionAmountRow {
  accountId: string
  amount: Prisma.Decimal | string | number | null
  count: number
}

/**
 * Sum group-by rows into per-currency totals. Rows whose account is not in
 * the owner-scoped `accounts` list (or has no usable currency) are skipped —
 * never attributed to a guessed currency. Sorted by currency for a stable
 * payload on both SSR and the API.
 */
export function sumTotalsByCurrency(
  rows: readonly TransactionAmountRow[],
  accounts: readonly AccountCurrency[],
): CurrencyTotal[] {
  const currencyByAccountId = new Map<string, string>()
  for (const account of accounts) {
    const currency = account.currency?.trim().toUpperCase()
    if (currency) currencyByAccountId.set(account.id, currency)
  }
  const buckets = new Map<string, { total: Money; entryCount: number }>()
  for (const row of rows) {
    const currency = currencyByAccountId.get(row.accountId)
    if (!currency) continue
    const bucket = buckets.get(currency) ?? { total: money(0), entryCount: 0 }
    bucket.total = bucket.total.plus(money(row.amount ?? 0))
    bucket.entryCount += row.count
    buckets.set(currency, bucket)
  }
  return [...buckets.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([currency, bucket]) => ({
      currency,
      netActivity: fmtMoney(bucket.total),
      entryCount: bucket.entryCount,
    }))
}

type TotalsDb = Pick<PrismaClient, 'transaction' | 'account'>

/**
 * Full-filtered-set totals (parent basis: each transaction counted once,
 * regardless of splits). Callers use this when no line-level filter is
 * active; with one, `loadLineTotalsByCurrency` sums the matching line
 * portions instead. The account lookup is restricted to `userId` and to the
 * account ids present in the grouped rows, so archived accounts contribute
 * their history under their own currency and foreign rows can never enter.
 */
export async function loadTotalsByCurrency(
  db: TotalsDb,
  userId: string,
  where: Prisma.TransactionWhereInput,
): Promise<CurrencyTotal[]> {
  const rows = await db.transaction.groupBy({
    by: ['accountId'],
    where,
    _sum: { amount: true },
    _count: { _all: true },
  })
  if (!rows.length) return []
  const accounts = await db.account.findMany({
    where: { userId, id: { in: rows.map((row) => row.accountId) } },
    select: { id: true, currency: true },
  })
  return sumTotalsByCurrency(
    rows.map((row) => ({ accountId: row.accountId, amount: row._sum.amount, count: row._count._all })),
    accounts,
  )
}

export type LineTotalsDb = Pick<PrismaClient, 'transaction' | 'transactionSplit' | 'account'>

const SPLIT_ACCOUNT_CHUNK = 500

/**
 * Line-basis totals over the matching ledger lines (R1a D2). `entryCount`
 * stays the distinct matching bank entries per currency (from the parent
 * `groupBy`); `lineCount` counts matching lines, and `netActivity` sums the
 * matching unsplit parents plus the matching split lines. Currencies are
 * never summed together.
 *
 * Returns `undefined` — never a partial sum — when any matching entry's
 * account is missing from the caller's owned accounts (archived accounts
 * included) or has a blank currency. Callers should run this inside the
 * same read snapshot as the page/count (the API uses `RepeatableRead`).
 */
export async function loadLineTotalsByCurrency(
  db: LineTotalsDb,
  userId: string,
  parts: TransactionWhereParts,
): Promise<CurrencyTotal[] | undefined> {
  const predicates: LineFilterPredicates = parts.linePredicates ?? {}

  // Distinct matching parents per account -> per-currency entry counts.
  const entryRows = await db.transaction.groupBy({
    by: ['accountId'],
    where: parts.fullWhere,
    _count: { _all: true },
  })
  if (!entryRows.length) return []

  const accounts = await db.account.findMany({
    where: { userId, id: { in: entryRows.map((row) => row.accountId) } },
    select: { id: true, currency: true },
  })
  const currencyByAccountId = new Map<string, string>()
  for (const account of accounts) {
    const currency = typeof account.currency === 'string' ? account.currency.trim().toUpperCase() : ''
    if (!currency || (currencyByAccountId.has(account.id) && currencyByAccountId.get(account.id) !== currency)) {
      return undefined
    }
    currencyByAccountId.set(account.id, currency)
  }
  // Every returned accountId must resolve to an owned account with a usable
  // currency; a partial sum would misstate the filtered set.
  for (const row of entryRows) {
    if (!currencyByAccountId.has(row.accountId)) return undefined
  }

  const buckets = new Map<string, { total: Money; entryCount: number; lineCount: number }>()
  const bucketFor = (currency: string) => {
    const bucket = buckets.get(currency) ?? { total: money(0), entryCount: 0, lineCount: 0 }
    buckets.set(currency, bucket)
    return bucket
  }
  for (const row of entryRows) {
    bucketFor(currencyByAccountId.get(row.accountId)!).entryCount += row._count._all
  }

  // Unsplit branch: the parent row IS the matching line.
  const parentLinePredicate = buildParentLinePredicate(userId, predicates)
  const unsplitRows = await db.transaction.groupBy({
    by: ['accountId'],
    where: { AND: [parts.baseWhere, { splits: { none: {} } }, parentLinePredicate] },
    _sum: { amount: true },
    _count: { _all: true },
  })
  for (const row of unsplitRows) {
    const currency = currencyByAccountId.get(row.accountId)
    if (!currency) return undefined
    const bucket = bucketFor(currency)
    bucket.total = add(bucket.total, money(row._sum.amount ?? 0))
    bucket.lineCount += row._count._all
  }

  // Split branch: one aggregate per distinct currency over bounded account
  // chunks (never an unbounded transaction-id list, never per-entry queries).
  const accountIdsByCurrency = new Map<string, string[]>()
  for (const row of entryRows) {
    const currency = currencyByAccountId.get(row.accountId)!
    const ids = accountIdsByCurrency.get(currency) ?? []
    ids.push(row.accountId)
    accountIdsByCurrency.set(currency, ids)
  }
  const splitLinePredicate = buildSplitLinePredicate(userId, predicates)
  for (const [currency, accountIds] of accountIdsByCurrency) {
    const bucket = bucketFor(currency)
    for (let offset = 0; offset < accountIds.length; offset += SPLIT_ACCOUNT_CHUNK) {
      const chunk = accountIds.slice(offset, offset + SPLIT_ACCOUNT_CHUNK)
      const aggregate = await db.transactionSplit.aggregate({
        where: {
          userId,
          ...splitLinePredicate,
          transaction: { AND: [parts.baseWhere, { accountId: { in: chunk } }] },
        },
        _sum: { amount: true },
        _count: { _all: true },
      })
      bucket.total = add(bucket.total, money(aggregate._sum.amount ?? 0))
      bucket.lineCount += aggregate._count._all
    }
  }

  return [...buckets.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([currency, bucket]) => ({
      currency,
      netActivity: fmtMoney(bucket.total),
      entryCount: bucket.entryCount,
      lineCount: bucket.lineCount,
    }))
}

/** A split row as needed by {@link computeMatchedSplitAmount}. */
export interface MatchableSplit {
  amount: Prisma.Decimal | string | number
  userId: string
  categoryId: string | null
  projectId: string | null
  project?: { id: string; userId: string; accountingRole: string } | null
  category?: { id: string; userId: string; groupId: string } | null
}

function splitMatchesPredicates(
  userId: string,
  split: MatchableSplit,
  predicates: LineFilterPredicates,
): boolean {
  if (split.userId !== userId) return false

  if (predicates.projectId !== undefined) {
    if (predicates.projectId === 'unassigned') {
      const unassigned = split.projectId === null ||
        (split.project !== undefined && split.project !== null &&
          split.project.id === split.projectId &&
          split.project.userId === userId &&
          split.project.accountingRole === 'UNATTRIBUTED')
      if (!unassigned) return false
    } else {
      if (split.projectId !== predicates.projectId) return false
      // When the relation was loaded it must be the caller's own row for
      // that project; a foreign (or missing) relation never matches.
      if (split.project !== undefined &&
          (!split.project || split.project.id !== predicates.projectId || split.project.userId !== userId)) {
        return false
      }
    }
  }

  if (predicates.categoryId !== undefined || predicates.categoryGroupId !== undefined) {
    if (split.category !== undefined) {
      if (!split.category || split.category.userId !== userId) return false
      if (predicates.categoryId !== undefined &&
          (split.category.id !== predicates.categoryId || split.categoryId !== predicates.categoryId)) {
        return false
      }
      if (predicates.categoryGroupId !== undefined && split.category.groupId !== predicates.categoryGroupId) {
        return false
      }
    } else {
      // No category relation loaded: the scalar can prove the category id,
      // but a group-only filter cannot be verified and fails closed.
      if (predicates.categoryId !== undefined && split.categoryId !== predicates.categoryId) return false
      if (predicates.categoryGroupId !== undefined) return false
    }
  }

  return true
}

/**
 * Signed sum of the split lines matching `predicates` under the same
 * owner-scoped rules as the Prisma same-line clause (including the
 * `unassigned` sentinel), as a fixed-2 string. `undefined` for an unsplit
 * row (no splits); `"0.00"` when splits exist but none match.
 */
export function computeMatchedSplitAmount(
  userId: string,
  splits: readonly MatchableSplit[],
  predicates: LineFilterPredicates,
): string | undefined {
  if (splits.length === 0) return undefined
  let total = money(0)
  for (const split of splits) {
    if (splitMatchesPredicates(userId, split, predicates)) {
      total = add(total, money(split.amount))
    }
  }
  return fmtMoney(total)
}
