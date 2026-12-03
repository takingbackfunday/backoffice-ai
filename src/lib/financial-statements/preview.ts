/**
 * Pure preview assembly — the composition the service, app and MCP all share.
 *
 * classify (§3) → balances (§4) → income statement (§5) → balance sheet and
 * equity tie (§6) → readiness (§7). Keeping the composition pure means tests
 * can exercise the whole engine without a database and the service stays thin.
 *
 * Pure, integer cents, no I/O.
 */

import {
  AccountAnchorInput,
  AccountInfo,
  ActivityRow,
  AllocationPortionInput,
  BalanceItemInput,
  CategoryGroupInfo,
  Cents,
  DebtInput,
  LeaseInput,
  PropertyInput,
  StatementScope,
  StatementRowInput,
  StatementsPreview,
  WaiverInput,
  sumCents,
} from './types'
import { classifyRows } from './classify'
import { accumulatedDepreciationAt, buildBalanceSheet } from './balance-sheet'
import { addDays, balanceAt, detectAnchorConflicts, rollForwardChecks } from './balances'
import { buildIncomeStatement } from './income-statement'
import { buildReadiness, coverageGaps } from './readiness'

export const ROLLFORWARD_WINDOW_DAYS = 45

export type StatementsEngineInput = {
  scope: StatementScope
  today: string
  accounts: AccountInfo[]
  groups: CategoryGroupInfo[]
  /** In-scope rows over `(O, D]`. */
  rows: StatementRowInput[]
  /** Rows over the wider balance window `[min(anchorDate) + 1, max(anchorDate)]`. */
  balanceRows: ActivityRow[]
  anchors: AccountAnchorInput[]
  allocationsByTransactionId?: ReadonlyMap<string, AllocationPortionInput[]>
  movementMatchesByTransactionId?: ReadonlyMap<string, 'TRANSFER' | 'CARD_SETTLEMENT'>
  debts: DebtInput[]
  balanceItems: BalanceItemInput[]
  properties: PropertyInput[]
  leases: LeaseInput[]
  waivers?: WaiverInput[]
  capitalThresholdCents?: number
}

export function buildStatementsPreview(input: StatementsEngineInput): StatementsPreview {
  const { scope, accounts } = input
  const asOf = scope.asOfDate
  const opening = `${scope.fiscalYear - 1}-12-31`

  // Classify the period rows; buckets must tie to the gross.
  const classified = classifyRows({
    rows: input.rows,
    allocationsByTransactionId: input.allocationsByTransactionId,
    movementMatchesByTransactionId: input.movementMatchesByTransactionId,
    personalWorkspaceIds: scope.personalWorkspaceIds,
    capitalThresholdCents: input.capitalThresholdCents,
  })

  // Balances at O and D per account, and the per-account activity that must
  // reconcile the anchor bank to the ledger bank.
  const accountActivityCents: Record<string, Cents> = {}
  for (const row of input.rows) {
    accountActivityCents[row.accountId] = (accountActivityCents[row.accountId] ?? 0) + row.amountCents
  }
  const balances = accounts.map(account => ({
    accountId: account.id,
    opening: balanceAt(account.id, opening, input.anchors, input.balanceRows),
    closing: balanceAt(account.id, asOf, input.anchors, input.balanceRows),
  }))
  const anchorConflicts = detectAnchorConflicts(input.anchors)
  const rollForward = rollForwardChecks(
    input.anchors,
    input.balanceRows,
    addDays(opening, -ROLLFORWARD_WINDOW_DAYS),
    addDays(asOf, ROLLFORWARD_WINDOW_DAYS),
  )
  const coverage = coverageGaps(accounts, input.rows, scope.fiscalYear, asOf)

  // Depreciation = ΔAccumulated depreciation between O and D (single source).
  const depreciationDelta = accumulatedDepreciationAt(input.balanceItems, asOf) - accumulatedDepreciationAt(input.balanceItems, opening)
  const depreciationCents = -depreciationDelta

  const activeDebts = input.debts.filter(debt => debt.status !== 'PAID_OFF')
  const annualDebtServiceCents = activeDebts.some(debt => debt.monthlyPaymentCents === null)
    ? null
    : sumCents(activeDebts.map(debt => (debt.monthlyPaymentCents ?? 0) * 12))

  const incomeStatement = buildIncomeStatement({
    from: `${scope.fiscalYear}-01-01`,
    to: asOf,
    lines: classified.lines,
    groups: input.groups,
    depreciationCents,
    includeDepreciation: scope.includeDepreciation,
    annualDebtServiceCents,
  })

  const balanceSheet = buildBalanceSheet({
    scope,
    accounts,
    anchors: input.anchors,
    balanceRows: input.balanceRows,
    accountActivityCents,
    grossActivityCents: classified.grossActivityCents,
    bucketTotals: classified.bucketTotals,
    incomeStatement,
    debts: input.debts,
    balanceItems: input.balanceItems,
    properties: input.properties,
    leases: input.leases,
    lines: classified.lines,
  })

  const readiness = buildReadiness({
    scope,
    today: input.today,
    accounts,
    rows: input.rows,
    balances,
    anchorConflicts,
    rollForward,
    classifyWarnings: classified.warnings,
    bucketTotals: classified.bucketTotals,
    balanceSheet,
    debts: input.debts,
    balanceItems: input.balanceItems,
    properties: input.properties,
    waivers: input.waivers ?? [],
  })

  return {
    scope,
    incomeStatement,
    balanceSheet,
    readiness,
    classified: classified.lines,
    bucketTotals: classified.bucketTotals,
    grossActivityCents: classified.grossActivityCents,
    coverage,
    rollForward,
  }
}
