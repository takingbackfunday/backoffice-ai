import { auth } from '@clerk/nextjs/server'
import { getUserBusinessType } from '@/lib/business-type'
import { measureDeposit, measureProject, operatingLine } from '@/lib/domain/treatment'
import type { Prisma } from '@/generated/prisma/client'
import { prisma } from '@/lib/prisma'
import { ok, unauthorized, serverError } from '@/lib/api-response'
import { startOfMonth, endOfMonth, subMonths, format } from 'date-fns'
import { convertAmounts } from '@/lib/fx'
import type { DashboardCurrency } from '@/lib/fx'
import { toDisplay } from '@/lib/money'
import type Decimal from 'decimal.js'
import { getUndecidedBusinessView, type UndecidedBusinessView } from '@/lib/domain/undecided-view'
import { logger } from '@/lib/log'

export interface KpiData {
  revenue: number
  expenses: number
  savingRate: number   // (revenue - expenses) / revenue, or null if revenue = 0
  netWorth: number
  // MoM deltas as percentage points (null if previous month has no data)
  revenueDelta: number | null
  expensesDelta: number | null
  savingRateDelta: number | null
  netWorthDelta: number | null
  month: string  // 'YYYY-MM' of the reported month
  currency: string
  /** Currencies excluded because no FX rate was available (never silently 1:1). */
  missingCurrencies: string[]
  /** Display-only Undecided overview; never part of the measures above. */
  undecidedView?: UndecidedBusinessView
}

export async function fetchKpi(userId: string, currency: DashboardCurrency): Promise<KpiData> {
  const now = new Date()
  // Last full completed month
  const lastMonth = subMonths(now, 1)
  const thisStart = startOfMonth(lastMonth)
  const thisEnd = endOfMonth(lastMonth)

  // Previous month (for MoM delta)
  const prevMonth = subMonths(now, 2)
  const prevStart = startOfMonth(prevMonth)
  const prevEnd = endOfMonth(prevMonth)

  // Category-group exclusions apply per ledger line so split lines are
  // excluded individually (SDD §3.9); net worth stays transaction-level.
  const kpiSelect = {
    amount: true, date: true, account: { select: { currency: true } },
    workspace: measureProject, securityDepositEvent: measureDeposit,
    categoryRef: { select: { statementRole: true, group: { select: { taxType: true } } } },
    splits: {
      select: { amount: true, sortOrder: true, workspace: measureProject, category: { select: { statementRole: true, group: { select: { taxType: true } } } } },
      orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
    },
  } satisfies Prisma.TransactionSelect
  const [thisRows, prevRows, allRows, type] = await Promise.all([
    prisma.transaction.findMany({
      where: { account: { userId }, date: { gte: thisStart, lte: thisEnd } },
      select: kpiSelect,
    }),
    prisma.transaction.findMany({
      where: { account: { userId }, date: { gte: prevStart, lte: prevEnd } },
      select: kpiSelect,
    }),
    // Net worth uses ALL transactions — transfers still move money between accounts
    prisma.transaction.findMany({
      where: { account: { userId } },
      select: { amount: true, date: true, account: { select: { currency: true } } },
    }),
    getUserBusinessType(userId),
  ])

  // Exclude lines in non-deductible category groups (e.g. "Account transfer",
  // "Transfers & other") — they inflate both revenue and expenses and are not
  // real income or spending regardless of the user's business-type config.
  const deductibleLines = (rows: (typeof thisRows)[number][]) =>
    rows.flatMap(row => {
      if (row.securityDepositEvent && !row.securityDepositEvent.reversedAt) return []
      const lines = row.splits.length ? row.splits : [{ ...row, category: row.categoryRef }]
      return lines.filter(l => operatingLine(type, l.workspace?.accountingRole, l.category?.statementRole) &&
        l.category?.group?.taxType !== 'non_deductible').map(l => ({ amount: l.amount, date: row.date, account: row.account }))
    })

  // Convert amounts to target currency using monthly rates. Rows whose currency
  // has no rate are excluded and reported via missingCurrencies (no 1:1 fallback).
  const toConvertRows = (rows: { amount: unknown; date: Date; account: { currency: string } }[]) =>
    rows.map((r) => ({
      amount: toDisplay(r.amount as Decimal.Value),
      currency: r.account.currency,
      month: format(r.date, 'yyyy-MM'),
    }))

  const convertRows = async (rows: { amount: unknown; date: Date; account: { currency: string } }[]) => {
    const input = toConvertRows(rows)
    const converted = await convertAmounts(input, currency)
    const amounts: number[] = []
    const missing: string[] = []
    for (let i = 0; i < converted.length; i++) {
      if (converted[i] == null) missing.push(input[i].currency)
      else amounts.push(converted[i] as number)
    }
    return { amounts, missing }
  }

  const thisRowsConverted = await convertRows(deductibleLines(thisRows))
  const prevRowsConverted = await convertRows(deductibleLines(prevRows))
  const allRowsConverted = await convertRows(allRows)
  const thisConverted = thisRowsConverted.amounts
  const prevConverted = prevRowsConverted.amounts
  const allConverted = allRowsConverted.amounts
  const missingCurrencies = [...new Set([
    ...thisRowsConverted.missing,
    ...prevRowsConverted.missing,
    ...allRowsConverted.missing,
  ])].sort()

  function calcMonthStats(amounts: number[]) {
    let revenue = 0
    let expenses = 0
    for (const amt of amounts) {
      if (amt > 0) revenue += amt
      else expenses += Math.abs(amt)
    }
    const savingRate = revenue > 0 ? (revenue - expenses) / revenue : 0
    return { revenue, expenses, savingRate }
  }

  const thisStats = calcMonthStats(thisConverted)
  const prevStats = calcMonthStats(prevConverted)

  const netWorth = allConverted.reduce((sum, amt) => sum + amt, 0)
  // Net worth previous month = netWorth minus this month's net
  const thisNet = (await convertRows(thisRows)).amounts.reduce((sum, amount) => sum + amount, 0)
  const prevNetWorth = netWorth - thisNet

  function pctDelta(curr: number, prev: number): number | null {
    if (prev === 0) return null
    return Math.round(((curr - prev) / Math.abs(prev)) * 1000) / 10  // 1dp
  }

  const month = `${lastMonth.getFullYear()}-${String(lastMonth.getMonth() + 1).padStart(2, '0')}`
  const undecidedView = await getUndecidedBusinessView(prisma, userId)

  const result: KpiData = {
    revenue: Math.round(thisStats.revenue * 100) / 100,
    expenses: Math.round(thisStats.expenses * 100) / 100,
    savingRate: Math.round(thisStats.savingRate * 1000) / 10,  // percentage
    netWorth: Math.round(netWorth * 100) / 100,
    revenueDelta: pctDelta(thisStats.revenue, prevStats.revenue),
    expensesDelta: pctDelta(thisStats.expenses, prevStats.expenses),
    savingRateDelta: prevStats.savingRate > 0
      ? Math.round((thisStats.savingRate - prevStats.savingRate) * 1000) / 10
      : null,
    netWorthDelta: pctDelta(netWorth, prevNetWorth),
    month,
    currency,
    missingCurrencies,
    ...(undecidedView ? { undecidedView } : {}),
  }

  return result
}

export async function GET(request: Request) {
  try {
    const { userId } = await auth()
    if (!userId) return unauthorized()

    const { searchParams } = new URL(request.url)
    const currency = (searchParams.get('currency') ?? 'USD') as DashboardCurrency

    const result = await fetchKpi(userId, currency)
    return ok(result)
  } catch (err) {
    logger.error('widgets-kpi', 'GET error', { message: err instanceof Error ? err.message : String(err) })
    return serverError('Failed to fetch KPI data')
  }
}
