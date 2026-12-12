/**
 * Income statement assembly (SDD §5). Cash basis, from Jan 1 to the as-of date.
 *
 * Lines are category groups in `sortOrder`, categories nest as expandable
 * sub-lines. Interest groups are split out of operating expenses; depreciation
 * is a separate non-cash line driven by the period accumulated-depreciation
 * movement (legacy `BalanceItem` delta, or posted register entries under the
 * R2 single-source rule), and a disposal gain/loss line carries register
 * disposals — so the P&L and the balance sheet cannot disagree.
 *
 * All amounts keep the ledger sign (revenue positive, expenses negative).
 * Pure, integer cents, no I/O.
 */

import {
  CategoryGroupInfo,
  Cents,
  ClassifiedLine,
  IncomeStatement,
  PnlCategoryLine,
  PnlGroupLine,
  StatementWarningCode,
  isInterestGroupName,
} from './types'
import type { NonCashItem } from './non-cash'

export type IncomeStatementInput = {
  from: string
  to: string
  /** Lines classified over the balance window; the builder filters by date. */
  lines: ClassifiedLine[]
  /** Category groups for ordering and display names. */
  groups: CategoryGroupInfo[]
  /** Signed depreciation included in net income (negative). 0 when not included. */
  depreciationCents: Cents
  includeDepreciation: boolean
  /** Null when at least one active debt has no monthly payment. */
  annualDebtServiceCents: Cents | null
  nonCashItems?: NonCashItem[]
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'] as const
const NUMBER_WORDS = ['', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'] as const

function formatDay(date: string): string {
  const [year, month, day] = date.split('-').map(Number)
  return `${MONTHS[month - 1]} ${day}, ${year}`
}

/** "For the eleven months ended November 30, 2026" when range-aligned. */
export function periodLabel(from: string, to: string): string {
  const [fromYear, fromMonth] = from.split('-').map(Number)
  const [toYear, toMonth, toDay] = to.split('-').map(Number)
  const alignedStart = from.endsWith('-01')
  const alignedEnd = new Date(Date.UTC(toYear, toMonth, 0)).getUTCDate() === toDay
  if (alignedStart && alignedEnd) {
    const months = (toYear - fromYear) * 12 + (toMonth - fromMonth) + 1
    if (months === 12) return `For the year ended ${formatDay(to)}`
    if (months === 1) return `For the month ended ${formatDay(to)}`
    const word = NUMBER_WORDS[months] ?? String(months)
    return `For the ${word} months ended ${formatDay(to)}`
  }
  return `For the period ${formatDay(from)} to ${formatDay(to)}`
}

function aggregateGroup(lines: ClassifiedLine[], groupId: string, groupName: string): PnlGroupLine {
  const byCategory = new Map<string, PnlCategoryLine>()
  let totalCents = 0
  for (const line of lines) {
    if (line.groupId !== groupId) continue
    totalCents += line.amountCents
    const key = line.categoryId ?? `name:${line.categoryName ?? ''}`
    const existing = byCategory.get(key)
    if (existing) existing.amountCents += line.amountCents
    else byCategory.set(key, { categoryId: line.categoryId, categoryName: line.categoryName, amountCents: line.amountCents })
  }
  const categories = [...byCategory.values()].sort((a, b) =>
    Math.abs(b.amountCents) - Math.abs(a.amountCents) ||
    (a.categoryName ?? '').localeCompare(b.categoryName ?? '') ||
    (a.categoryId ?? '').localeCompare(b.categoryId ?? ''))
  return { groupId, groupName, amountCents: totalCents, categories }
}

export function buildIncomeStatement(input: IncomeStatementInput): IncomeStatement {
  const lines = input.lines.filter(line => line.date >= input.from && line.date <= input.to)
  const groupMeta = new Map(input.groups.map(group => [group.id, group]))
  const groupOrder = (groupId: string): number => groupMeta.get(groupId)?.sortOrder ?? Number.MAX_SAFE_INTEGER

  const revenueLines = lines.filter(line => line.bucket === 'REVENUE')
  const expenseLines = lines.filter(line => line.bucket === 'EXPENSE')

  const groupIdsIn = (source: ClassifiedLine[]): string[] =>
    [...new Set(source.map(line => line.groupId).filter((id): id is string => id !== null))]

  const namedGroup = (groupId: string, source: ClassifiedLine[]): string => {
    const meta = groupMeta.get(groupId)
    if (meta) return meta.name
    return source.find(line => line.groupId === groupId)?.groupName ?? groupId
  }

  const revenue = groupIdsIn(revenueLines)
    .map(groupId => aggregateGroup(revenueLines, groupId, namedGroup(groupId, revenueLines)))
    .sort((a, b) => groupOrder(a.groupId) - groupOrder(b.groupId) || a.groupId.localeCompare(b.groupId))
  const depositItems = input.nonCashItems?.filter(item => item.kind === 'DEPOSIT_INCOME' && item.date >= input.from && item.date <= input.to) ?? []
  if (depositItems.length) revenue.push({ groupId: 'non-cash:deposit-income', groupName: depositItems[0].label,
    amountCents: depositItems.reduce((sum, item) => sum + item.amountCents, 0), categories: [] })

  const interestGroupIds = new Set(groupIdsIn(expenseLines).filter(groupId => isInterestGroupName(namedGroup(groupId, expenseLines))))
  const operatingExpenses = groupIdsIn(expenseLines)
    .filter(groupId => !interestGroupIds.has(groupId))
    .map(groupId => aggregateGroup(expenseLines, groupId, namedGroup(groupId, expenseLines)))
    .sort((a, b) => groupOrder(a.groupId) - groupOrder(b.groupId) || a.groupId.localeCompare(b.groupId))

  // Non-cash servicer escrow disbursements (R3): operating expenses in the
  // year disbursed, itemized by kind under one non-cash group (mirrors the
  // deposit-income revenue group above). They sit inside NOI and EBITDA.
  const escrowItems = input.nonCashItems?.filter(
    (item): item is Extract<NonCashItem, { kind: 'ESCROW_DISBURSEMENT' }> =>
      item.kind === 'ESCROW_DISBURSEMENT' && item.date >= input.from && item.date <= input.to,
  ) ?? []
  const escrowDisbursementsCents = escrowItems.reduce((sum, item) => sum + item.amountCents, 0)
  if (escrowItems.length) {
    const byKind = new Map<string, { label: string; amountCents: number }>()
    for (const item of escrowItems) {
      const existing = byKind.get(item.disbursementKind)
      if (existing) existing.amountCents += item.amountCents
      else byKind.set(item.disbursementKind, { label: item.label, amountCents: item.amountCents })
    }
    operatingExpenses.push({
      groupId: 'non-cash:escrow-disbursements',
      groupName: 'Escrow disbursements (non-cash)',
      amountCents: escrowDisbursementsCents,
      categories: [...byKind.values()].map(category => ({
        categoryId: null, categoryName: category.label, amountCents: category.amountCents,
      })),
    })
  }

  const interest = [...interestGroupIds]
    .map(groupId => aggregateGroup(expenseLines, groupId, namedGroup(groupId, expenseLines)))
    .sort((a, b) => groupOrder(a.groupId) - groupOrder(b.groupId) || a.groupId.localeCompare(b.groupId))

  const sum = (groups: PnlGroupLine[]) => groups.reduce((total, group) => total + group.amountCents, 0)
  const revenueTotal = sum(revenue)
  const opexTotal = sum(operatingExpenses)
  const interestTotal = sum(interest)
  const netOperatingIncomeCents = revenueTotal + opexTotal
  const depreciationCents = input.includeDepreciation ? input.depreciationCents : 0
  const disposalItems = input.nonCashItems?.filter(item => item.kind === 'DISPOSAL_GAIN_LOSS' && item.date >= input.from && item.date <= input.to) ?? []
  const disposalGainLossCents = input.includeDepreciation
    ? disposalItems.reduce((sum, item) => sum + item.amountCents, 0)
    : 0
  const netIncomeCents = netOperatingIncomeCents + interestTotal + depreciationCents + disposalGainLossCents

  const unclassifiedLines = lines.filter(line => line.bucket === 'UNCLASSIFIED')
  const unclassified = {
    netCents: unclassifiedLines.reduce((total, line) => total + line.amountCents, 0),
    count: unclassifiedLines.length,
  }

  // EBITDA adds back the signed interest and depreciation lines, and excludes
  // the non-operating disposal gain/loss.
  const ebitdaCents = netIncomeCents - interestTotal - depreciationCents - disposalGainLossCents
  const annualDebtServiceCents = input.annualDebtServiceCents
  const dscr = annualDebtServiceCents !== null && annualDebtServiceCents > 0
    ? Math.round((ebitdaCents / annualDebtServiceCents) * 100) / 100
    : null

  const warnings = new Set<StatementWarningCode>()
  for (const line of lines) for (const code of line.warnings) warnings.add(code)

  return {
    from: input.from,
    to: input.to,
    label: periodLabel(input.from, input.to),
    revenue,
    operatingExpenses,
    netOperatingIncomeCents,
    interest,
    depreciationCents,
    disposalGainLossCents,
    escrowDisbursementsCents,
    netIncomeCents,
    unclassified,
    memo: { ebitdaCents, annualDebtServiceCents, dscr },
    warnings: [...warnings].sort(),
  }
}
