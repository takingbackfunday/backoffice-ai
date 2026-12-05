/**
 * Balance sheet, equity tie and difference attribution (SDD §6).
 *
 *   NA(t) = B(t) + FA(t) + OA(t) − Debt(t) − DepositsHeld(t) − OL(t)
 *
 * `E(O) = NA(O)` by construction; the closing equity printed is
 * `E*(D) = E(O) + NI + C − Dr`, and `Δ = NA(D) − E*(D)` prints as
 * "Unreconciled difference" — visible, never hidden.
 *
 * The attribution components below sum to Δ exactly (proved by algebra,
 * enforced by property test):
 *
 *   rollForward = ΔB − S_all            missing/duplicate imports
 *   transfers   = Σ TRANSFER + CARD_PAYMENT
 *   unclassified= Σ UNCLASSIFIED
 *   debt        = Σ LOAN_PROCEEDS + Σ LOAN_PRINCIPAL − ΔDebt
 *   deposits    = Σ DEPOSIT_HELD + Σ DEPOSIT_RETURNED − ΔDepositsHeld − deposit income
 *   fixedAssets = Δ(cost + improvements) + Σ CAPITAL_PURCHASE
 *   otherItems  = ΔOA − ΔOL
 *
 * Where the SDD's shorthand reads "+ depreciationInNI" against "ΔFA", this
 * implementation keeps the single-source rule (both come from the same
 * `BalanceItem` accumulated-depreciation rows), so those terms cancel and the
 * components stay exact for both `includeDepreciation` settings. See the
 * checkpoint report.
 *
 * Pure, integer cents, no I/O.
 */

import { rollDepositForward, type DepositEvent } from '@/lib/deposits/rollforward'
import { groupBy } from '@/lib/group-by'
import {
  AccountAnchorInput,
  AccountInfo,
  ActivityRow,
  BalanceItemInput,
  BalanceSheet,
  BalanceSheetAccountRow,
  Cents,
  ClassifiedLine,
  DebtInput,
  DebtScheduleRow,
  DifferenceAttribution,
  FixedAssetRow,
  IncomeStatement,
  LeaseInput,
  OpeningBalanceSheet,
  OtherItemRow,
  PropertyInput,
  StatementBucketId,
  StatementScope,
  StatementWarningCode,
  sumCents,
} from './types'
import { balanceAt, daysBetween } from './balances'

export type BalanceSheetInput = {
  scope: StatementScope
  accounts: AccountInfo[]
  anchors: AccountAnchorInput[]
  /** Rows over the wider balance window. */
  balanceRows: ActivityRow[]
  /** Net activity per account over `(O, D]`; Σ = `grossActivityCents`. */
  accountActivityCents: Record<string, Cents>
  grossActivityCents: Cents
  bucketTotals: Record<StatementBucketId, Cents>
  incomeStatement: IncomeStatement
  debts: DebtInput[]
  balanceItems: BalanceItemInput[]
  properties: PropertyInput[]
  leases: LeaseInput[]
  depositEvents?: DepositEvent[]
  depositIncomeCents?: Cents
  depositCashMismatch?: boolean
  /** The current-period lines; used to attribute the movement components. */
  lines: ClassifiedLine[]
}

export type DebtBalanceAt = {
  balanceCents: Cents
  date: string | null
  daysFromTarget: number | null
  noBalance: boolean
}

/**
 * Point-in-time items are carried forward until superseded: the latest item
 * with `date <= t` wins. Property kinds are keyed per property; other assets
 * and liabilities are keyed per property + label.
 */
export function latestItemValue(
  items: BalanceItemInput[],
  kind: BalanceItemInput['kind'],
  date: string,
  key: { workspaceId: string | null; label?: string },
): { amountCents: Cents; itemId: string | null } {
  let best: BalanceItemInput | null = null
  for (const item of items) {
    if (item.kind !== kind || item.workspaceId !== key.workspaceId) continue
    if (key.label !== undefined && item.label !== key.label) continue
    if (item.date > date) continue
    if (!best || item.date > best.date || (item.date === best.date && item.id > best.id)) best = item
  }
  return best ? { amountCents: best.amountCents, itemId: best.id } : { amountCents: 0, itemId: null }
}

/** Per-property `(cost + improvements)` gross basis at `t` (before depreciation). */
export function assetBasisAt(items: BalanceItemInput[], date: string): { workspaceId: string | null; costCents: Cents; improvementsCents: Cents }[] {
  const workspaceIds = [...new Set(items
    .filter(item => item.kind === 'FIXED_ASSET_COST' || item.kind === 'IMPROVEMENTS')
    .map(item => item.workspaceId))]
  return workspaceIds
    .map(workspaceId => ({
      workspaceId,
      costCents: latestItemValue(items, 'FIXED_ASSET_COST', date, { workspaceId }).amountCents,
      improvementsCents: latestItemValue(items, 'IMPROVEMENTS', date, { workspaceId }).amountCents,
    }))
    .sort((a, b) => (a.workspaceId ?? '').localeCompare(b.workspaceId ?? ''))
}

/** Accumulated depreciation at `t` as a positive magnitude. */
export function accumulatedDepreciationAt(items: BalanceItemInput[], date: string): Cents {
  const workspaceIds = [...new Set(items.filter(item => item.kind === 'ACCUMULATED_DEPRECIATION').map(item => item.workspaceId))]
  return sumCents(workspaceIds.map(workspaceId => latestItemValue(items, 'ACCUMULATED_DEPRECIATION', date, { workspaceId }).amountCents))
}

export function fixedAssetRows(
  items: BalanceItemInput[],
  properties: PropertyInput[],
  date: string,
  accumulatedAt: string,
): FixedAssetRow[] {
  const nameById = new Map(properties.map(property => [property.workspaceId, property.name]))
  return assetBasisAt(items, date).map(basis => {
    const accumulatedDepreciationCents = latestItemValue(items, 'ACCUMULATED_DEPRECIATION', accumulatedAt, { workspaceId: basis.workspaceId }).amountCents
    return {
      workspaceId: basis.workspaceId,
      label: basis.workspaceId ? nameById.get(basis.workspaceId) ?? basis.workspaceId : 'Unassigned',
      costCents: basis.costCents,
      improvementsCents: basis.improvementsCents,
      accumulatedDepreciationCents,
      netCents: basis.costCents + basis.improvementsCents - accumulatedDepreciationCents,
    }
  })
}

export function otherItemsAt(items: BalanceItemInput[], kind: 'OTHER_ASSET' | 'OTHER_LIABILITY', date: string): OtherItemRow[] {
  const keys = [...new Set(items
    .filter(item => item.kind === kind)
    .map(item => `${item.workspaceId ?? ''}\u0000${item.label}`))]
  return keys
    .map(key => {
      const [workspaceId, label] = key.split('\u0000')
      return {
        workspaceId: workspaceId || null,
        label,
        amountCents: latestItemValue(items, kind, date, { workspaceId: workspaceId || null, label }).amountCents,
      }
    })
    .filter(row => row.amountCents !== 0)
    .sort((a, b) => (a.label).localeCompare(b.label) || (a.workspaceId ?? '').localeCompare(b.workspaceId ?? ''))
}

/**
 * Deposits held at `t`: security deposits on leases active at `t`
 * (`startDate <= t`, `endDate` null or `>= t`, status not DRAFT).
 */
export function depositsHeldAt(leases: LeaseInput[], date: string, events: readonly DepositEvent[] = []): Cents {
  const grouped = groupBy(events, event => event.leaseId)
  return sumCents(leases.map(lease => {
    const history = grouped.get(lease.id)
    if (history) return rollDepositForward(history, '0001-01-01', date).closingCents
    return lease.status !== 'DRAFT' && lease.startDate <= date && (lease.endDate === null || lease.endDate >= date) ? lease.securityDepositCents : 0
  }))
}

/** Nearest dated debt balance; on a tie prefers `date <= target`. No interpolation. */
export function nearestDebtBalance(debt: DebtInput, date: string): DebtBalanceAt {
  let best: DebtInput['balances'][number] | null = null
  let bestDistance = Number.POSITIVE_INFINITY
  for (const balance of debt.balances) {
    const distance = Math.abs(daysBetween(balance.date, date))
    if (best === null || distance < bestDistance) {
      best = balance
      bestDistance = distance
      continue
    }
    if (distance === bestDistance && balance.date <= date && best.date > date) best = balance
  }
  if (!best) return { balanceCents: 0, date: null, daysFromTarget: null, noBalance: true }
  return { balanceCents: best.balanceCents, date: best.date, daysFromTarget: Math.abs(daysBetween(best.date, date)), noBalance: false }
}

export function debtBalanceAt(debt: DebtInput, date: string): Cents {
  return nearestDebtBalance(debt, date).balanceCents
}

function cardBalanceAt(accountId: string, date: string, anchors: AccountAnchorInput[], rows: ActivityRow[]): { owedCents: Cents; balanceDate: string | null; daysFromAsOf: number | null } {
  const result = balanceAt(accountId, date, anchors, rows)
  return {
    owedCents: -result.balanceCents,
    balanceDate: result.provenance.anchorDate,
    daysFromAsOf: result.provenance.noAnchor ? null : result.provenance.daysFromAnchor,
  }
}

export function buildBalanceSheet(input: BalanceSheetInput): BalanceSheet {
  const { scope, anchors, balanceRows, debts, balanceItems, leases } = input
  const asOf = scope.asOfDate
  const opening = `${scope.fiscalYear - 1}-12-31`

  // ── Accounts: cash and cards from anchors rolled to the date ─────────────
  const accountRows: BalanceSheetAccountRow[] = input.accounts.map(account => {
    const result = balanceAt(account.id, asOf, anchors, balanceRows)
    return {
      accountId: account.id,
      accountName: account.name,
      kind: account.kind,
      balanceCents: result.balanceCents,
      provenance: result.provenance,
    }
  }).sort((a, b) => a.accountName.localeCompare(b.accountName) || a.accountId.localeCompare(b.accountId))

  const cashCents = sumCents(accountRows.filter(row => row.kind === 'CASH').map(row => row.balanceCents))
  const cardLiabilitiesCents = -sumCents(accountRows.filter(row => row.kind === 'CREDIT_CARD').map(row => row.balanceCents))
  const warnings = new Set<StatementWarningCode>()
  for (const row of accountRows) {
    if (row.kind === 'CASH' && row.balanceCents < 0) warnings.add('OVERDRAFT')
  }

  // ── Fixed assets and other items ─────────────────────────────────────────
  const accumulatedAt = scope.includeDepreciation ? asOf : opening
  const fixedAssets = fixedAssetRows(balanceItems, input.properties, asOf, accumulatedAt)
  const fixedAssetsAtOpening = fixedAssetRows(balanceItems, input.properties, opening, opening)
  const fixedAssetsNetCents = sumCents(fixedAssets.map(row => row.netCents))
  const basisAtAsOf = sumCents(assetBasisAt(balanceItems, asOf).flatMap(basis => [basis.costCents, basis.improvementsCents]))
  const basisAtOpening = sumCents(assetBasisAt(balanceItems, opening).flatMap(basis => [basis.costCents, basis.improvementsCents]))
  const otherAssets = otherItemsAt(balanceItems, 'OTHER_ASSET', asOf)
  const otherAssetsCents = sumCents(otherAssets.map(row => row.amountCents))
  const otherAssetsAtOpening = otherItemsAt(balanceItems, 'OTHER_ASSET', opening)
  const otherAssetsAtOpeningCents = sumCents(otherAssetsAtOpening.map(row => row.amountCents))
  const otherLiabilities = otherItemsAt(balanceItems, 'OTHER_LIABILITY', asOf)
  const otherLiabilitiesCents = sumCents(otherLiabilities.map(row => row.amountCents))
  const otherLiabilitiesAtOpening = otherItemsAt(balanceItems, 'OTHER_LIABILITY', opening)
  const otherLiabilitiesAtOpeningCents = sumCents(otherLiabilitiesAtOpening.map(row => row.amountCents))

  // ── Debt schedule: each Debt plus each in-scope card ─────────────────────
  const debtRows: DebtScheduleRow[] = debts.map(debt => {
    const nearest = nearestDebtBalance(debt, asOf)
    return {
      debtId: debt.id,
      creditor: debt.creditor,
      kind: debt.kind,
      collateral: debt.collateral,
      originalAmountCents: debt.originalAmountCents,
      originationDate: debt.originationDate,
      interestRatePct: debt.interestRatePct,
      monthlyPaymentCents: debt.monthlyPaymentCents,
      maturityDate: debt.maturityDate,
      status: debt.status,
      balanceCents: nearest.balanceCents,
      balanceDate: nearest.date,
      daysFromAsOf: nearest.daysFromTarget,
      isCard: false,
      toBeRefinanced: debt.toBeRefinanced,
    }
  })
  const cardRows: DebtScheduleRow[] = accountRows
    .filter(row => row.kind === 'CREDIT_CARD')
    .map(row => {
      const card = cardBalanceAt(row.accountId, asOf, anchors, balanceRows)
      return {
        debtId: `card:${row.accountId}`,
        creditor: row.accountName,
        kind: 'CREDIT_CARD' as const,
        collateral: null,
        originalAmountCents: null,
        originationDate: null,
        interestRatePct: null,
        monthlyPaymentCents: null,
        maturityDate: null,
        status: 'CURRENT' as const,
        balanceCents: card.owedCents,
        balanceDate: card.balanceDate,
        daysFromAsOf: card.daysFromAsOf,
        isCard: true,
        toBeRefinanced: false,
      }
    })
  const schedule = [...debtRows, ...cardRows].sort((a, b) => b.balanceCents - a.balanceCents || a.creditor.localeCompare(b.creditor) || a.debtId.localeCompare(b.debtId))
  const debtTotalCents = sumCents(debtRows.map(row => row.balanceCents))
  const scheduleTotalCents = sumCents(schedule.map(row => row.balanceCents))

  // ── Deposits held ────────────────────────────────────────────────────────
  const depositsHeldCents = depositsHeldAt(leases, asOf, input.depositEvents)
  const depositsHeldAtOpeningCents = depositsHeldAt(leases, opening, input.depositEvents)

  // ── Net assets and the equity tie ────────────────────────────────────────
  const totalAssetsCents = cashCents + fixedAssetsNetCents + otherAssetsCents
  const totalLiabilitiesCents = cardLiabilitiesCents + debtTotalCents + depositsHeldCents + otherLiabilitiesCents
  const netAssetsCents = totalAssetsCents - totalLiabilitiesCents

  const fixedAssetsNetAtOpeningCents = sumCents(fixedAssetsAtOpening.map(row => row.netCents))
  const cashAtOpeningCents = cashCentsAtOpening(input)
  const cardLiabilitiesAtOpeningCents = cardLiabilitiesAtOpening(input)
  const openingEquityCents = cashAtOpeningCents + fixedAssetsNetAtOpeningCents + otherAssetsAtOpeningCents -
    cardLiabilitiesAtOpeningCents - sumCents(debts.map(debt => debtBalanceAt(debt, opening))) -
    depositsHeldAtOpeningCents - otherLiabilitiesAtOpeningCents

  const openingSheet: OpeningBalanceSheet = {
    date: opening,
    accounts: input.accounts.map(account => ({
      accountId: account.id, accountName: account.name, kind: account.kind,
      balanceCents: balanceAt(account.id, opening, anchors, balanceRows).balanceCents,
    })).sort((a, b) => a.accountName.localeCompare(b.accountName) || a.accountId.localeCompare(b.accountId)),
    cashCents: cashAtOpeningCents,
    cardLiabilitiesCents: cardLiabilitiesAtOpeningCents,
    fixedAssets: fixedAssetsAtOpening,
    fixedAssetsNetCents: fixedAssetsNetAtOpeningCents,
    otherAssets: otherAssetsAtOpening,
    otherAssetsCents: otherAssetsAtOpeningCents,
    debts: debtRows.map(row => ({ debtId: row.debtId, creditor: row.creditor, isCard: false, balanceCents: debtBalanceAt(debts.find(debt => debt.id === row.debtId)!, opening) })),
    debtTotalCents: sumCents(debts.map(debt => debtBalanceAt(debt, opening))),
    depositsHeldCents: depositsHeldAtOpeningCents,
    otherLiabilities: otherLiabilitiesAtOpening,
    otherLiabilitiesCents: otherLiabilitiesAtOpeningCents,
    totalAssetsCents: cashAtOpeningCents + fixedAssetsNetAtOpeningCents + otherAssetsAtOpeningCents,
    totalLiabilitiesCents: cardLiabilitiesAtOpeningCents + sumCents(debts.map(debt => debtBalanceAt(debt, opening))) +
      depositsHeldAtOpeningCents + otherLiabilitiesAtOpeningCents,
    netAssetsCents: openingEquityCents,
  }

  const { bucketTotals: buckets } = input
  const contributionsCents = buckets.OWNER_CONTRIBUTION
  const drawsMagnitudeCents = -buckets.OWNER_DRAW
  const expectedEquityCents = openingEquityCents + input.incomeStatement.netIncomeCents + contributionsCents - drawsMagnitudeCents
  const unreconciledDifferenceCents = netAssetsCents - expectedEquityCents

  // ── Difference attribution (components sum to Δ exactly) ─────────────────
  const perAccount = [...new Set(input.accounts.map(account => account.id))].map(accountId => {
    const closing = balanceAt(accountId, asOf, anchors, balanceRows).balanceCents
    const openingBalance = balanceAt(accountId, opening, anchors, balanceRows).balanceCents
    const activity = input.accountActivityCents[accountId] ?? 0
    return { accountId, delta: closing - openingBalance - activity }
  })
  const rollForwardCents = sumCents(perAccount.map(entry => entry.delta))

  const transfersCents = buckets.TRANSFER + buckets.CARD_PAYMENT
  const unclassifiedCents = buckets.UNCLASSIFIED
  const debtCents = buckets.LOAN_PROCEEDS + buckets.LOAN_PRINCIPAL -
    sumCents(debts.map(debt => debtBalanceAt(debt, asOf) - debtBalanceAt(debt, opening)))
  const depositsCents = buckets.DEPOSIT_HELD + buckets.DEPOSIT_RETURNED - (depositsHeldCents - depositsHeldAtOpeningCents) - (input.depositIncomeCents ?? 0)
  const fixedAssetsCents = (basisAtAsOf - basisAtOpening) + buckets.CAPITAL_PURCHASE
  const otherItemsCents = (otherAssetsCents - otherAssetsAtOpeningCents) - (otherLiabilitiesCents - otherLiabilitiesAtOpeningCents)

  const attribution: DifferenceAttribution = {
    rollForwardCents,
    transfersCents,
    unclassifiedCents,
    debtCents,
    depositsCents,
    fixedAssetsCents,
    otherItemsCents,
    totalCents: rollForwardCents + transfersCents + unclassifiedCents + debtCents + depositsCents + fixedAssetsCents + otherItemsCents,
    subjects: {
      accounts: perAccount.filter(entry => entry.delta !== 0).map(entry => entry.accountId).sort(),
      debts: debts.filter(debt => debtBalanceAt(debt, asOf) !== debtBalanceAt(debt, opening)).map(debt => debt.id).sort(),
      properties: [...new Set([
        ...input.lines.filter(line => line.bucket === 'CAPITAL_PURCHASE' && line.workspaceId).map(line => line.workspaceId as string),
        ...fixedAssets.filter(row => row.workspaceId).map(row => row.workspaceId as string),
      ])].sort(),
      transactionIds: [...new Set(input.lines
        .filter(line => line.bucket === 'TRANSFER' || line.bucket === 'CARD_PAYMENT' || line.bucket === 'UNCLASSIFIED' || line.bucket === 'OWNER_DRAW' || line.bucket === 'OWNER_CONTRIBUTION')
        .map(line => line.transactionId))].sort(),
    },
  }

  if (debtCents !== 0 && buckets.LOAN_PRINCIPAL === 0) warnings.add('PRINCIPAL_NOT_RECORDED')
  if (depositsCents !== 0 || input.depositCashMismatch) warnings.add('DEPOSIT_MISMATCH')

  return {
    asOfDate: asOf,
    openingDate: opening,
    opening: openingSheet,
    accounts: accountRows,
    cashCents,
    cardLiabilitiesCents,
    fixedAssets,
    fixedAssetsNetCents,
    otherAssets,
    otherAssetsCents,
    debts: schedule,
    debtTotalCents,
    scheduleTotalCents,
    depositsHeldCents,
    otherLiabilities,
    otherLiabilitiesCents,
    totalAssetsCents,
    totalLiabilitiesCents,
    netAssetsCents,
    openingEquityCents,
    netIncomeCents: input.incomeStatement.netIncomeCents,
    contributionsCents,
    drawsCents: drawsMagnitudeCents,
    expectedEquityCents,
    unreconciledDifferenceCents,
    attribution,
    warnings: [...warnings].sort(),
  }
}

function cashCentsAtOpening(input: BalanceSheetInput): Cents {
  const opening = `${input.scope.fiscalYear - 1}-12-31`
  return sumCents(input.accounts
    .filter(account => account.kind === 'CASH')
    .map(account => balanceAt(account.id, opening, input.anchors, input.balanceRows).balanceCents))
}

function cardLiabilitiesAtOpening(input: BalanceSheetInput): Cents {
  const opening = `${input.scope.fiscalYear - 1}-12-31`
  return -sumCents(input.accounts
    .filter(account => account.kind === 'CREDIT_CARD')
    .map(account => balanceAt(account.id, opening, input.anchors, input.balanceRows).balanceCents))
}
