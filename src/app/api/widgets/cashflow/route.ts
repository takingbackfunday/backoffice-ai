import { auth } from '@clerk/nextjs/server'
import { prisma } from '@/lib/prisma'
import { ok, unauthorized, serverError } from '@/lib/api-response'
import { resolveDateRange } from '@/lib/widgets/date-utils'
import { format, startOfMonth } from 'date-fns'
import { getRate } from '@/lib/fx'
import type { DashboardCurrency } from '@/lib/fx'
import { toDisplay } from '@/lib/money'
import { categoryValueMatch, isDeductible } from '@/lib/widgets/line-filters'
import { logger } from '@/lib/log'
import { getUserBusinessType } from '@/lib/business-type'
import { measureDeposit, measureProject, operatingLine } from '@/lib/domain/treatment'

export interface CashflowPoint {
  label: string
  income: number   // positive
  expenses: number // positive (absolute value)
  net: number      // income - expenses
}

export async function fetchCashflow(
  userId: string,
  currency: DashboardCurrency,
  period: string,
  customStart?: string | null,
  customEnd?: string | null,
  categoryNames?: string[],
): Promise<{ data: CashflowPoint[]; missingCurrencies: string[] }> {
  const dateRange = customStart && customEnd
    ? { type: 'static' as const, start: customStart, end: customEnd }
    : { type: 'live' as const, period: period as 'last-3-months' | 'last-6-months' | 'last-12-months' | 'ytd' | 'all-time' }

  const { start, end } = resolveDateRange(dateRange)

  const names = categoryNames ?? []
  const type = await getUserBusinessType(userId)

  // Category filters and the non-deductible exclusion apply per ledger line
  // so split rows match on their own categories (SDD §3.9).
  const rows = await prisma.transaction.findMany({
    where: {
      account: { userId },
      date: { gte: start, lte: end },
    },
    select: {
      date: true, amount: true, account: { select: { currency: true } },
      workspace: measureProject, securityDepositEvent: measureDeposit,
      categoryRef: { select: { name: true, statementRole: true, group: { select: { taxType: true } } } },
      splits: {
        select: { amount: true, sortOrder: true, workspace: measureProject, category: { select: { name: true, statementRole: true, group: { select: { taxType: true } } } } },
        orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
      },
    },
    orderBy: { date: 'asc' },
  })
  type Line = { date: Date; amount: (typeof rows)[number]['amount']; currency: string; categoryName: string | null; groupTaxType: string | null }
  const lines: Line[] = rows.flatMap((row) => {
    if (row.securityDepositEvent && !row.securityDepositEvent.reversedAt) return []
    if (row.splits.length === 0) {
      if (!operatingLine(type, row.workspace?.accountingRole, row.categoryRef?.statementRole)) return []
      return [{ date: row.date, amount: row.amount, currency: row.account.currency,
        categoryName: row.categoryRef?.name ?? null, groupTaxType: row.categoryRef?.group?.taxType ?? null }]
    }
    return row.splits.filter(s => operatingLine(type, s.workspace?.accountingRole, s.category?.statementRole)).map((split) => ({
      date: row.date, amount: split.amount, currency: row.account.currency,
      categoryName: split.category?.name ?? null, groupTaxType: split.category?.group?.taxType ?? null,
    }))
  })
  const filtered = lines.filter((line) => names.length > 0
    ? categoryValueMatch(line.categoryName, names, 'include')
    : isDeductible(line.groupTaxType))

  // Build month buckets
  const buckets = new Map<string, { income: number; expenses: number }>()

  // Pre-populate all months in range so there are no gaps
  let cursor = startOfMonth(start)
  while (cursor <= end) {
    buckets.set(format(cursor, 'yyyy-MM'), { income: 0, expenses: 0 })
    cursor = startOfMonth(new Date(cursor.getFullYear(), cursor.getMonth() + 1, 1))
  }

  // Prefetch all distinct (sourceCurrency, month) rate pairs in parallel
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

  const missingCurrencies = new Set<string>()
  for (const line of filtered) {
    const key = format(new Date(line.date), 'yyyy-MM')
    const bucket = buckets.get(key)
    if (!bucket) continue
    const rate = await getRate(line.currency, currency, key)
    if (rate == null) {
      // Missing FX rate: omit this line from converted totals (reported via meta).
      missingCurrencies.add(line.currency)
      continue
    }
    const rawAmt = toDisplay(line.amount)
    const amt = rawAmt * rate
    if (amt > 0) bucket.income += amt
    else bucket.expenses += Math.abs(amt)  // store as positive
  }

  const data: CashflowPoint[] = [...buckets.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([label, { income, expenses }]) => ({
      label,
      income: Math.round(income * 100) / 100,
      expenses: Math.round(expenses * 100) / 100,
      net: Math.round((income - expenses) * 100) / 100,
    }))

  return { data, missingCurrencies: [...missingCurrencies].sort() }
}

export async function GET(request: Request) {
  try {
    const { userId } = await auth()
    if (!userId) return unauthorized()

    const { searchParams } = new URL(request.url)
    const period = searchParams.get('period') ?? 'last-6-months'
    const customStart = searchParams.get('start')
    const customEnd = searchParams.get('end')
    const currency = (searchParams.get('currency') ?? 'USD') as DashboardCurrency
    const categoriesParam = searchParams.get('categories')
    const categoryNames = categoriesParam ? categoriesParam.split(',').filter(Boolean) : []

    const result = await fetchCashflow(userId, currency, period, customStart, customEnd, categoryNames)
    return ok(
      result.data,
      result.missingCurrencies.length > 0 ? { missingCurrencies: result.missingCurrencies } : undefined,
    )
  } catch (err) {
    logger.error('widgets-cashflow', 'GET error', { message: err instanceof Error ? err.message : String(err) })
    return serverError('Failed to fetch cashflow data')
  }
}
