import type { Prisma, PrismaClient } from '@/generated/prisma/client'
import { parseAmount } from '@/lib/amount'
import { fmtMoney, money, type Money } from '@/lib/money'
import { transactionProjectScope } from '@/lib/transaction-project-scope'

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
 * Line-level filters match against split lines (`TransactionSplit`), whose
 * portions need not sum to the parent bank amount. Parent-basis currency
 * totals are therefore dishonest while any of them is active and are omitted
 * by both callers (see `loadTotalsByCurrency` consumers).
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
export function buildTransactionWhere(userId: string, filters: TransactionFilters): BuildTransactionWhereResult {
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
  if (filters.projectId) andClauses.push(transactionProjectScope(userId, filters.projectId))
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

  // One combined owner-scoped relation clause: with both categoryId and
  // categoryGroupId present this stays an intersection (the category must be
  // the caller's and belong to the given group).
  const categoryRef = filters.categoryId || filters.categoryGroupId
    ? {
      is: {
        userId,
        ...(filters.categoryId ? { id: filters.categoryId } : {}),
        ...(filters.categoryGroupId ? { groupId: filters.categoryGroupId } : {}),
      },
    }
    : undefined

  const where: Prisma.TransactionWhereInput = {
    account: { userId, ...(filters.accountName ? { name: filters.accountName } : {}) },
    ...(filters.accountId ? { accountId: filters.accountId } : {}),
    ...(andClauses.length ? { AND: andClauses } : {}),
    ...(dates.range ? { date: dates.range } : {}),
    ...(filters.description ? { description: { contains: filters.description, mode: 'insensitive' as const } } : {}),
    ...(filters.notes ? { notes: { contains: filters.notes, mode: 'insensitive' as const } } : {}),
    ...(filters.payeeName ? { payee: { is: { userId, name: { contains: filters.payeeName, mode: 'insensitive' as const } } } } : {}),
    ...(filters.categoryId ? { categoryId: filters.categoryId } : {}),
    ...(categoryRef ? { categoryRef } : {}),
    ...(amountMin !== undefined || amountMax !== undefined
      ? {
        amount: {
          ...(amountMin !== undefined ? { gte: amountMin } : {}),
          ...(amountMax !== undefined ? { lte: amountMax } : {}),
        },
      }
      : {}),
  }
  return { ok: true, where }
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
 * regardless of splits). Callers must skip this when a line-level filter is
 * active (`hasLineLevelFilter`) — the parent bank amount is not the filtered
 * line portion. The account lookup is restricted to `userId` and to the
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
