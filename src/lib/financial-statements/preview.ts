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
  EscrowAnchorInput,
  EscrowEntryInput,
  FixedAssetInput,
  LeaseInput,
  MovementMatchInput,
  PropertyInput,
  StatementScope,
  StatementRowInput,
  StatementsPreview,
  WaiverInput,
  sumCents,
} from './types'
import { classifyRows, summarizeBuckets } from './classify'
import { buildBalanceSheet, periodDepreciationCents } from './balance-sheet'
import { addDays, balanceAt, detectAnchorConflicts, rollForwardChecks } from './balances'
import { buildIncomeStatement } from './income-statement'
import { buildReadiness, coverageGaps } from './readiness'
import { type DepositEvent, depositCashConflicts } from '@/lib/deposits/rollforward'
import { depositNonCashItems, disposalNonCashItems, escrowNonCashItems } from './non-cash'
import { buildComparativePnl } from './comparative-pnl'
import { STATEMENT_SCOPE_DISCLOSURE } from './scope-disclosure'

export const ROLLFORWARD_WINDOW_DAYS = 45

export type StatementsEngineInput = {
  scope: StatementScope
  today: string
  accounts: AccountInfo[]
  groups: CategoryGroupInfo[]
  /** In-scope rows over `(O, D]`. */
  rows: StatementRowInput[]
  comparativeRows?: StatementRowInput[]
  /** Rows over the wider balance window `[min(anchorDate) + 1, max(anchorDate)]`. */
  balanceRows: ActivityRow[]
  anchors: AccountAnchorInput[]
  /** Rule 1 portions keyed by lineId (see ledger-lines.ts). */
  allocationsByLineId?: ReadonlyMap<string, AllocationPortionInput[]>
  /** Rule 2 signed movement legs keyed by lineId (see MovementMatchInput). */
  movementMatchesByLineId?: ReadonlyMap<string, MovementMatchInput>
  debts: DebtInput[]
  balanceItems: BalanceItemInput[]
  /** Fixed-asset register rows (R2 single-source); absent = legacy items only. */
  fixedAssets?: FixedAssetInput[]
  /** PITI escrow reserve entries (R3); absent = no escrow asset or disbursements. */
  escrowEntries?: EscrowEntryInput[]
  /** Servicer-stated escrow balances (ES-R4); absent = no anchor comparison. */
  escrowAnchors?: EscrowAnchorInput[]
  properties: PropertyInput[]
  leases: LeaseInput[]
  depositEvents?: DepositEvent[]
  invalidDepositEvidence?: boolean
  waivers?: WaiverInput[]
  capitalThresholdCents?: number
}

export function buildStatementsPreview(input: StatementsEngineInput): StatementsPreview {
  const { scope, accounts } = input
  const asOf = scope.asOfDate
  const opening = `${scope.fiscalYear - 1}-12-31`

  // Classify the period rows; buckets must tie to the gross.
  const allClassified = classifyRows({
    rows: input.comparativeRows ? [...input.rows, ...input.comparativeRows] : input.rows,
    allocationsByLineId: input.allocationsByLineId,
    movementMatchesByLineId: input.movementMatchesByLineId,
    personalWorkspaceIds: scope.personalWorkspaceIds,
    capitalThresholdCents: input.capitalThresholdCents,
  })
  const rowsById = new Map(input.rows.map(row => [row.transactionId, row]))
  const lines = input.comparativeRows ? allClassified.lines.filter(line => rowsById.has(line.transactionId)) : allClassified.lines
  const classified = input.comparativeRows ? { lines, bucketTotals: summarizeBuckets(lines),
    grossActivityCents: sumCents(input.rows.map(row => row.amountCents)),
    warnings: allClassified.warnings.filter(warning => rowsById.has(warning.transactionId)) } : allClassified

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

  // Depreciation = period accumulated-depreciation movement between O and D
  // (single source: legacy items, or posted register entries per workspace).
  const depreciationCents = -periodDepreciationCents(input.balanceItems, input.fixedAssets ?? [], opening, asOf)

  const activeDebts = input.debts.filter(debt => debt.status !== 'PAID_OFF')
  const annualDebtServiceCents = activeDebts.some(debt => debt.monthlyPaymentCents === null)
    ? null
    : sumCents(activeDebts.map(debt => (debt.monthlyPaymentCents ?? 0) * 12))

  const nonCashItems = [
    ...depositNonCashItems(input.depositEvents ?? [], `${scope.fiscalYear}-01-01`, asOf),
    ...disposalNonCashItems(input.fixedAssets ?? [], `${scope.fiscalYear}-01-01`, asOf),
    ...escrowNonCashItems(input.escrowEntries ?? [], `${scope.fiscalYear}-01-01`, asOf),
  ]
  const depositCashMismatch = input.depositEvents?.length ? depositCashConflicts(
    input.depositEvents.filter(event => event.transactionId && rowsById.has(event.transactionId)),
    classified.lines.filter(line => line.bucket === 'DEPOSIT_HELD' || line.bucket === 'DEPOSIT_RETURNED').map(line => ({
      transactionId: line.transactionId, workspaceId: line.workspaceId, currency: scope.currency ?? '', amountCents: line.amountCents,
    })), false).length > 0 : false
  const incomeStatement = buildIncomeStatement({
    from: `${scope.fiscalYear}-01-01`,
    to: asOf,
    lines: classified.lines,
    groups: input.groups,
    depreciationCents,
    includeDepreciation: scope.includeDepreciation,
    annualDebtServiceCents,
    nonCashItems,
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
    fixedAssets: input.fixedAssets,
    escrowEntries: input.escrowEntries,
    escrowAnchors: input.escrowAnchors,
    properties: input.properties,
    leases: input.leases,
    depositEvents: input.depositEvents,
    depositIncomeCents: sumCents(nonCashItems.filter(item => item.kind === 'DEPOSIT_INCOME').map(item => item.amountCents)),
    depositCashMismatch: depositCashMismatch || input.invalidDepositEvidence,
    lines: classified.lines,
  })

  // Non-offsettable readiness inputs, from the current-period lines only:
  // opposite-signed remainders can net a bucket to 0 without ever matching.
  const unclassifiedLines = classified.lines.filter(line => line.bucket === 'UNCLASSIFIED')
  const partialRemainderLines = classified.lines.filter(line => line.warnings.includes('PARTIAL_MOVEMENT_REMAINDER'))
  const conflictingAllocationLines = classified.lines.filter(line => line.warnings.includes('CONFLICTING_MOVEMENT_ALLOCATION'))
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
    unclassified: {
      count: unclassifiedLines.length,
      absCents: sumCents(unclassifiedLines.map(line => Math.abs(line.amountCents))),
    },
    partialMovementRemainders: {
      count: partialRemainderLines.length,
      absCents: sumCents(partialRemainderLines.map(line => Math.abs(line.amountCents))),
    },
    conflictingMovementAllocations: {
      count: conflictingAllocationLines.length,
      absCents: sumCents(conflictingAllocationLines.map(line => Math.abs(line.amountCents))),
    },
    balanceSheet,
    debts: input.debts,
    balanceItems: input.balanceItems,
    fixedAssets: input.fixedAssets,
    properties: input.properties,
    waivers: input.waivers ?? [],
  })
  const comparatives = buildComparativePnl(input, incomeStatement, input.comparativeRows ? allClassified.lines.filter(line => !rowsById.has(line.transactionId)) : [], coverage, classified.lines)

  return {
    scope,
    scopeDisclosure: STATEMENT_SCOPE_DISCLOSURE,
    incomeStatement,
    balanceSheet,
    readiness,
    classified: classified.lines,
    bucketTotals: classified.bucketTotals,
    grossActivityCents: classified.grossActivityCents,
    coverage,
    rollForward,
    ...(comparatives ? { comparatives } : {}),
  }
}
