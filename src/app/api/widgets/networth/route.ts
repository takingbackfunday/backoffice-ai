import { auth } from '@clerk/nextjs/server'
import { prisma } from '@/lib/prisma'
import { ok, unauthorized, serverError } from '@/lib/api-response'
import { resolveDateRange } from '@/lib/widgets/date-utils'
import { format, startOfMonth } from 'date-fns'
import { getRate } from '@/lib/fx'
import type { DashboardCurrency } from '@/lib/fx'
import { toDisplay } from '@/lib/money'
import { categoryValueMatch } from '@/lib/widgets/line-filters'
import { logger } from '@/lib/log'

export interface NetWorthPoint {
  label: string    // 'YYYY-MM'
  netWorth: number // cumulative running total up to this month
}

export async function fetchNetWorth(
  userId: string,
  currency: DashboardCurrency,
  period: string,
  customStart?: string | null,
  customEnd?: string | null,
  categoryNames?: string[],
): Promise<{ data: NetWorthPoint[]; missingCurrencies: string[] }> {
  const dateRange = customStart && customEnd
    ? { type: 'static' as const, start: customStart, end: customEnd }
    : { type: 'live' as const, period: period as 'last-3-months' | 'last-6-months' | 'last-12-months' | 'ytd' | 'all-time' }

  const { start, end } = resolveDateRange(dateRange)

  const names = categoryNames ?? []

  // Fetch ALL transactions (no date filter) — needed for correct cumulative
  // totals. Category filters apply per ledger line so split rows match on
  // their own categories (SDD §3.9).
  const rows = await prisma.transaction.findMany({
    where: { account: { userId } },
    select: {
      date: true, amount: true, account: { select: { currency: true } },
      categoryRef: { select: { name: true, group: { select: { taxType: true } } } },
      splits: {
        select: { amount: true, sortOrder: true, category: { select: { name: true, group: { select: { taxType: true } } } } },
        orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
      },
    },
    orderBy: { date: 'asc' },
  })
  type Line = { date: Date; amount: (typeof rows)[number]['amount']; currency: string; categoryName: string | null }
  const lines: Line[] = rows.flatMap((row) => {
    if (row.splits.length === 0) {
      return [{ date: row.date, amount: row.amount, currency: row.account.currency, categoryName: row.categoryRef?.name ?? null }]
    }
    return row.splits.map((split) => ({
      date: row.date, amount: split.amount, currency: row.account.currency, categoryName: split.category?.name ?? null,
    }))
  })
  const filtered = names.length > 0 ? lines.filter((line) => categoryValueMatch(line.categoryName, names, 'include')) : lines

  // Prefetch all rate pairs in parallel before the loop
  const ratePairs = new Set<string>()
  for (const line of filtered) {
    const acctCurrency = line.currency
    if (acctCurrency !== currency) {
      ratePairs.add(`${acctCurrency}:${format(new Date(line.date), 'yyyy-MM')}`)
    }
  }
  await Promise.all(
    [...ratePairs].map(async (key) => {
      const [from, month] = key.split(':')
      await getRate(from, currency, month)
    }),
  )

  // Group by month bucket (converted); lines with a missing FX rate are omitted
  // and their currencies reported in meta.
  const buckets = new Map<string, number>()
  const missingCurrencies = new Set<string>()
  for (const line of filtered) {
    const key = format(new Date(line.date), 'yyyy-MM')
    const rate = await getRate(line.currency, currency, key)
    if (rate == null) {
      missingCurrencies.add(line.currency)
      continue
    }
    const converted = toDisplay(line.amount) * rate
    buckets.set(key, (buckets.get(key) ?? 0) + converted)
  }

  // Compute cumulative running total across all months
  const sortedMonths = [...buckets.keys()].sort()
  const cumulative = new Map<string, number>()
  let running = 0
  for (const month of sortedMonths) {
    running += buckets.get(month)!
    cumulative.set(month, Math.round(running * 100) / 100)
  }

  // If period is all-time, derive start from the earliest actual transaction
  // rather than the hardcoded Jan 2000 fallback in resolveDateRange
  const effectiveStart = (period === 'all-time' && !customStart && filtered.length > 0)
    ? new Date(filtered[0].date)
    : start

  // Pre-populate window months so there are no gaps in the returned range
  const windowMonths: string[] = []
  let cursor = startOfMonth(effectiveStart)
  while (cursor <= end) {
    windowMonths.push(format(cursor, 'yyyy-MM'))
    cursor = startOfMonth(new Date(cursor.getFullYear(), cursor.getMonth() + 1, 1))
  }

  // For months in window with no transactions, carry forward the last known cumulative value
  let lastKnown = 0
  for (const month of sortedMonths) {
    if (month < windowMonths[0]) lastKnown = cumulative.get(month) ?? lastKnown
    else break
  }

  const data: NetWorthPoint[] = windowMonths.map((label) => {
    if (cumulative.has(label)) {
      lastKnown = cumulative.get(label)!
    }
    return { label, netWorth: lastKnown }
  })

  return { data, missingCurrencies: [...missingCurrencies].sort() }
}

export async function GET(request: Request) {
  try {
    const { userId } = await auth()
    if (!userId) return unauthorized()

    const { searchParams } = new URL(request.url)
    const period = searchParams.get('period') ?? 'all-time'
    const customStart = searchParams.get('start')
    const customEnd = searchParams.get('end')
    const currency = (searchParams.get('currency') ?? 'USD') as DashboardCurrency
    const categoriesParam = searchParams.get('categories')
    const categoryNames = categoriesParam ? categoriesParam.split(',').filter(Boolean) : []

    const result = await fetchNetWorth(userId, currency, period, customStart, customEnd, categoryNames)
    return ok(
      result.data,
      result.missingCurrencies.length > 0 ? { missingCurrencies: result.missingCurrencies } : undefined,
    )
  } catch (err) {
    logger.error('widgets-networth', 'GET error', { message: err instanceof Error ? err.message : String(err) })
    return serverError('Failed to fetch net worth data')
  }
}
