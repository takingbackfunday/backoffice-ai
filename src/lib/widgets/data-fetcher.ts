import { prisma } from '@/lib/prisma'
import type { WidgetConfig } from '@/types/widgets'
import { resolveDateRange } from './date-utils'
import { format } from 'date-fns'
import { convertAmounts } from '@/lib/fx'
import { toDisplay } from '@/lib/money'
import { categoryValueMatch, isDeductible } from './line-filters'
import { getUserBusinessType } from '@/lib/business-type'
import { measureDeposit, measureProject, operatingLine } from '@/lib/domain/treatment'

export interface RawDataRow {
  date: Date
  amount: number
  category: string
  categoryGroup: string
  payee: string
  account: string
}

export async function fetchWidgetData(
  userId: string,
  config: WidgetConfig,
  currency = 'USD',
): Promise<{ rows: RawDataRow[]; missingCurrencies: string[] }> {
  const { start, end } = resolveDateRange(config.dateRange)
  const type = await getUserBusinessType(userId)

  const categoryFilter = config.filters.find((f) => f.field === 'category')
  const hasCategoryFilter = Boolean(categoryFilter && categoryFilter.values.length > 0)

  // Fetch rows with their split lines; category/group filters and the
  // non-deductible exclusion apply per ledger line (SDD §3.9).
  const rows = await prisma.transaction.findMany({
    where: {
      account: { userId },
      date: { gte: start, lte: end },
    },
    select: {
      date: true,
      amount: true,
      workspace: measureProject, securityDepositEvent: measureDeposit,
      categoryRef: { select: { name: true, statementRole: true, group: { select: { name: true, taxType: true } } } },
      payee: { select: { name: true } },
      account: { select: { name: true, currency: true } },
      splits: {
        select: { amount: true, sortOrder: true, workspace: measureProject, category: { select: { statementRole: true, name: true, group: { select: { name: true, taxType: true } } } } },
        orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
      },
    },
    orderBy: { date: 'asc' },
  })

  type Line = {
    date: Date
    amount: (typeof rows)[number]['amount']
    categoryName: string | null
    categoryGroup: string | null
    groupTaxType: string | null
    payee: string | null
    account: string | null
    currency: string
  }
  const lines: Line[] = rows.flatMap((row) => {
    if (row.securityDepositEvent && !row.securityDepositEvent.reversedAt) return []
    const shared = {
      date: row.date,
      payee: row.payee?.name ?? null,
      account: row.account?.name ?? null,
      currency: row.account?.currency ?? 'USD',
    }
    if (row.splits.length === 0) {
      if (!operatingLine(type, row.workspace?.accountingRole, row.categoryRef?.statementRole)) return []
      return [{
        ...shared, amount: row.amount,
        categoryName: row.categoryRef?.name ?? null,
        categoryGroup: row.categoryRef?.group?.name ?? null,
        groupTaxType: row.categoryRef?.group?.taxType ?? null,
      }]
    }
    return row.splits.filter(s => operatingLine(type, s.workspace?.accountingRole, s.category?.statementRole)).map((split) => ({
      ...shared, amount: split.amount,
      categoryName: split.category?.name ?? null,
      categoryGroup: split.category?.group?.name ?? null,
      groupTaxType: split.category?.group?.taxType ?? null,
    }))
  })

  // Only expenses (negative amounts) for spending charts, and never the
  // non-deductible groups unless the user filtered to specific categories.
  const filtered = lines
    .filter((line) => toDisplay(line.amount) < 0)
    .filter((line) => hasCategoryFilter
      ? categoryValueMatch(line.categoryName, categoryFilter!.values, categoryFilter!.operator)
      : isDeductible(line.groupTaxType))

  // Convert all amounts to the target currency in one batch
  const convertInput = filtered.map((line) => ({
    amount: Math.abs(toDisplay(line.amount)),
    currency: line.currency,
    month: format(line.date, 'yyyy-MM'),
  }))
  const converted = await convertAmounts(convertInput, currency)

  // Missing FX rate: omit the unconverted line (reported via meta) rather than
  // silently treating it as 1:1.
  const missingCurrencies = new Set<string>()
  const rowsOut: RawDataRow[] = []
  for (let i = 0; i < filtered.length; i++) {
    const line = filtered[i]
    const amount = converted[i]
    if (amount == null) {
      missingCurrencies.add(line.currency)
      continue
    }
    rowsOut.push({
      date: line.date,
      amount,
      category: line.categoryName ?? 'Uncategorized',
      categoryGroup: line.categoryGroup ?? 'No Group',
      payee: line.payee ?? 'Unknown',
      account: line.account ?? 'Unknown',
    })
  }
  return { rows: rowsOut, missingCurrencies: [...missingCurrencies].sort() }
}
