/**
 * Balance sheet, equity tie and difference attribution (SDD §6).
 *
 *   NA(t) = B(t) + FA(t) + Escrow(t) + OA(t) − Debt(t) − DepositsHeld(t) − OL(t)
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
 *               + Σ ASSET_SALE_PROCEEDS + A_removed − G        (register assets)
 *   escrow      = ΔEscrow + Σ ESCROW + Σ EscrowDisbursements   (R3, 8th bucket)
 *   otherItems  = ΔOA − ΔOL
 *
 * Where the SDD's shorthand reads "+ depreciationInNI" against "ΔFA", this
 * implementation keeps the single-source rule (both come from the same
 * accumulated-depreciation source), so those terms cancel and the components
 * stay exact for both `includeDepreciation` settings. See the checkpoint
 * report.
 *
 * Escrow (R3): the reserve is the signed sum of `EscrowEntry` rows per debt
 * (`B + FA + Escrow + …`). Contributions are ESCROW-bucket cash outflows that
 * build the reserve (ΔB = −C, ΔEscrow = +C → bucket 0); servicer
 * disbursements reduce it through net income (ΔEscrow = −D, NI −D → bucket
 * 0); refunds mirror a cash inflow. An unrecorded cash escrow outflow
 * surfaces as −C in the bucket instead of hiding — see SDD §4.4.
 *
 * Single-source rule (R2): a workspace with any `FixedAsset` register rows
 * ignores its legacy `FIXED_ASSET_COST` / `IMPROVEMENTS` /
 * `ACCUMULATED_DEPRECIATION` balance items; basis and accumulated
 * depreciation derive from the register instead. For a disposal in the
 * period, `A_removed` is the accumulated depreciation removed with the asset
 * and `G` the disposal gain/loss already sitting in net income (both only
 * when depreciation is included; with it excluded, `A_removed` is the
 * accumulated amount at the opening date), so the component above stays
 * exact by the same algebra. `Δ(cost + improvements)` is the net basis
 * change: additions at placed-in-service, removals at cost on disposal.
 *
 * Pure, integer cents, no I/O.
 */

import { rollDepositForward, type DepositEvent } from '@/lib/deposits/rollforward'
import { compareEscrowAnchors, escrowBalancesAt, escrowDisbursementsInWindow } from '@/lib/debts/escrow'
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
  EscrowAnchorInput,
  EscrowAnchorMismatchRow,
  EscrowEntryInput,
  EscrowReserveRow,
  FixedAssetInput,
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
  /** Fixed-asset register rows (R2 single-source); absent = legacy items only. */
  fixedAssets?: FixedAssetInput[]
  /** PITI escrow reserve entries (R3); absent = no escrow asset. */
  escrowEntries?: EscrowEntryInput[]
  /** Servicer-stated escrow balances (ES-R4); absent = no anchor comparison. */
  escrowAnchors?: EscrowAnchorInput[]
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

const REGISTER_IGNORED_KINDS = new Set<BalanceItemInput['kind']>(['FIXED_ASSET_COST', 'IMPROVEMENTS', 'ACCUMULATED_DEPRECIATION'])

/**
 * Balance items after the single-source filter: for every workspace that has
 * register assets, the three legacy fixed-asset kinds are dropped (the
 * register is the only source); `OTHER_ASSET` / `OTHER_LIABILITY` and all
 * items of register-free workspaces pass through.
 */
export function effectiveBalanceItems(items: BalanceItemInput[], assets: readonly FixedAssetInput[] = []): BalanceItemInput[] {
  if (!assets.length) return items
  const registerWorkspaces = new Set(assets.map(asset => asset.workspaceId ?? ''))
  return items.filter(item => !(REGISTER_IGNORED_KINDS.has(item.kind) && registerWorkspaces.has(item.workspaceId ?? '')))
}

function monthEndDay(month: string): string {
  const [year, mon] = month.split('-').map(Number)
  return new Date(Date.UTC(year, mon, 0)).toISOString().slice(0, 10)
}

/** Accumulated depreciation of one register asset at `t` (gross; disposal is the caller's filter). */
export function assetAccumulatedAt(asset: FixedAssetInput, date: string): Cents {
  if (asset.placedInServiceDate > date) return 0
  return sumCents([
    asset.priorAccumulatedDepreciationCents,
    ...asset.depreciationEntries.filter(entry => monthEndDay(entry.month) <= date).map(entry => entry.amountCents),
  ])
}

/** Whether the asset sits on the balance sheet at `t` (placed, not yet disposed). */
export function assetActiveAt(asset: FixedAssetInput, date: string): boolean {
  return asset.placedInServiceDate <= date && (asset.disposedDate === null || asset.disposedDate > date)
}

/** Accumulated depreciation removed with the asset at its disposal date. */
export function accumulatedAtDisposal(asset: FixedAssetInput): Cents {
  if (!asset.disposedDate) return 0
  return sumCents([
    asset.priorAccumulatedDepreciationCents,
    ...asset.depreciationEntries.filter(entry => monthEndDay(entry.month) <= asset.disposedDate!).map(entry => entry.amountCents),
  ])
}

/** Disposal gain/loss (signed; gain positive) of one disposed register asset. */
export function disposalGainLossCents(asset: FixedAssetInput): Cents {
  if (!asset.disposedDate) return 0
  return (asset.saleProceedsCents ?? 0) - (asset.costBasisCents - accumulatedAtDisposal(asset))
}

/**
 * Period depreciation magnitude over `(fromExclusive, toInclusive]` from the
 * single source: legacy item delta for register-free workspaces, posted
 * entry month-ends (plus the prior carryover of assets placed inside the
 * window) for register workspaces. Disposal removals are deliberately not
 * netted here — the gain/loss line carries them (see header).
 */
export function periodDepreciationCents(
  items: BalanceItemInput[],
  assets: readonly FixedAssetInput[] = [],
  fromExclusive: string,
  toInclusive: string,
): Cents {
  const legacy = effectiveBalanceItems(items, assets)
  const legacyDelta = accumulatedDepreciationAt(legacy, toInclusive) - accumulatedDepreciationAt(legacy, fromExclusive)
  const registerDelta = sumCents(assets.flatMap(asset => [
    ...asset.depreciationEntries
      .filter(entry => { const end = monthEndDay(entry.month); return end > fromExclusive && end <= toInclusive })
      .map(entry => entry.amountCents),
    ...(asset.placedInServiceDate > fromExclusive && asset.placedInServiceDate <= toInclusive
      ? [asset.priorAccumulatedDepreciationCents] : []),
  ]))
  return legacyDelta + registerDelta
}

/** Gross register basis (Σ cost of assets active at `t`). */
export function registerBasisAt(assets: readonly FixedAssetInput[], date: string): Cents {
  return sumCents(assets.filter(asset => assetActiveAt(asset, date)).map(asset => asset.costBasisCents))
}

export function fixedAssetRows(
  items: BalanceItemInput[],
  properties: PropertyInput[],
  date: string,
  accumulatedAt: string,
  assets: readonly FixedAssetInput[] = [],
): FixedAssetRow[] {
  const nameById = new Map(properties.map(property => [property.workspaceId, property.name]))
  const labelFor = (workspaceId: string | null) => workspaceId ? nameById.get(workspaceId) ?? workspaceId : 'Unassigned'
  const legacy = effectiveBalanceItems(items, assets)
  const legacyRows = assetBasisAt(legacy, date).map(basis => {
    const accumulatedDepreciationCents = latestItemValue(legacy, 'ACCUMULATED_DEPRECIATION', accumulatedAt, { workspaceId: basis.workspaceId }).amountCents
    return {
      workspaceId: basis.workspaceId,
      label: labelFor(basis.workspaceId),
      costCents: basis.costCents,
      improvementsCents: basis.improvementsCents,
      accumulatedDepreciationCents,
      netCents: basis.costCents + basis.improvementsCents - accumulatedDepreciationCents,
    }
  })
  const registerWorkspaces = [...new Set(assets.map(asset => asset.workspaceId))]
  const registerRows = registerWorkspaces.map(workspaceId => {
    const active = assets.filter(asset => asset.workspaceId === workspaceId && assetActiveAt(asset, date))
    const costCents = sumCents(active.map(asset => asset.costBasisCents))
    const accumulatedDepreciationCents = sumCents(active.map(asset => assetAccumulatedAt(asset, accumulatedAt)))
    return {
      workspaceId,
      label: labelFor(workspaceId),
      costCents,
      improvementsCents: 0,
      accumulatedDepreciationCents,
      netCents: costCents - accumulatedDepreciationCents,
    }
  })
  return [...legacyRows, ...registerRows]
    .sort((a, b) => (a.workspaceId ?? '').localeCompare(b.workspaceId ?? ''))
}

/**
 * Per-debt escrow reserve rows at `t` (R3): one row per debt with at least
 * one entry ≤ t, balance = signed entry sum. Creditor/workspace come from
 * the debt schedule inputs; a reserve for a debt no longer in the set still
 * totals into assets under its debtId.
 */
export function escrowReservesAt(
  entries: readonly EscrowEntryInput[],
  debts: readonly DebtInput[],
  date: string,
): EscrowReserveRow[] {
  const balances = escrowBalancesAt(entries, date)
  const debtById = new Map(debts.map(debt => [debt.id, debt]))
  return [...balances.entries()]
    .map(([debtId, balanceCents]) => {
      const debt = debtById.get(debtId)
      return {
        debtId,
        creditor: debt?.creditor ?? debtId,
        workspaceId: debt?.workspaceId ?? entries.find(entry => entry.debtId === debtId && entry.date <= date)?.workspaceId ?? null,
        balanceCents,
      }
    })
    .sort((a, b) => a.creditor.localeCompare(b.creditor) || a.debtId.localeCompare(b.debtId))
}

/**
 * ES-R4: one mismatch row per debt whose latest servicer anchor on/before
 * `asOf` disagrees with the ledger balance computed at the anchor date.
 */
export function escrowAnchorMismatchesAt(
  entries: readonly EscrowEntryInput[],
  anchors: readonly EscrowAnchorInput[],
  debts: readonly DebtInput[],
  asOf: string,
): EscrowAnchorMismatchRow[] {
  const latestByDebt = new Map<string, ReturnType<typeof compareEscrowAnchors>[number]>()
  for (const comparison of compareEscrowAnchors(entries, anchors, undefined, asOf)) {
    latestByDebt.set(comparison.debtId, comparison)
  }
  const debtById = new Map(debts.map(debt => [debt.id, debt]))
  return [...latestByDebt.values()]
    .filter(comparison => !comparison.matches)
    .map(comparison => ({
      debtId: comparison.debtId,
      creditor: debtById.get(comparison.debtId)?.creditor ?? comparison.debtId,
      anchorDate: comparison.date,
      servicerBalanceCents: comparison.servicerBalanceCents,
      computedBalanceCents: comparison.computedBalanceCents,
      mismatchCents: comparison.mismatchCents,
    }))
    .sort((a, b) => a.creditor.localeCompare(b.creditor) || a.debtId.localeCompare(b.debtId))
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
  const registerAssets = input.fixedAssets ?? []
  const effectiveItems = effectiveBalanceItems(balanceItems, registerAssets)
  const accumulatedAt = scope.includeDepreciation ? asOf : opening
  const fixedAssets = fixedAssetRows(balanceItems, input.properties, asOf, accumulatedAt, registerAssets)
  const fixedAssetsAtOpening = fixedAssetRows(balanceItems, input.properties, opening, opening, registerAssets)
  const fixedAssetsNetCents = sumCents(fixedAssets.map(row => row.netCents))
  const legacyBasisAt = (date: string) => sumCents(assetBasisAt(effectiveItems, date).flatMap(basis => [basis.costCents, basis.improvementsCents]))
  const basisAtAsOf = legacyBasisAt(asOf) + registerBasisAt(registerAssets, asOf)
  const basisAtOpening = legacyBasisAt(opening) + registerBasisAt(registerAssets, opening)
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

  // ── Escrow reserves (R3) ─────────────────────────────────────────────────
  const escrowEntries = input.escrowEntries ?? []
  const escrowReserves = escrowReservesAt(escrowEntries, debts, asOf)
  const escrowReservesCents = sumCents(escrowReserves.map(row => row.balanceCents))
  const escrowReservesAtOpening = escrowReservesAt(escrowEntries, debts, opening)
  const escrowReservesAtOpeningCents = sumCents(escrowReservesAtOpening.map(row => row.balanceCents))
  if (escrowReserves.some(row => row.balanceCents < 0)) warnings.add('ESCROW_NEGATIVE')
  const escrowAnchorMismatches = escrowAnchorMismatchesAt(escrowEntries, input.escrowAnchors ?? [], debts, asOf)
  if (escrowAnchorMismatches.length) warnings.add('ESCROW_ANCHOR_MISMATCH')

  // ── Net assets and the equity tie ────────────────────────────────────────
  const totalAssetsCents = cashCents + fixedAssetsNetCents + escrowReservesCents + otherAssetsCents
  const totalLiabilitiesCents = cardLiabilitiesCents + debtTotalCents + depositsHeldCents + otherLiabilitiesCents
  const netAssetsCents = totalAssetsCents - totalLiabilitiesCents

  const fixedAssetsNetAtOpeningCents = sumCents(fixedAssetsAtOpening.map(row => row.netCents))
  const cashAtOpeningCents = cashCentsAtOpening(input)
  const cardLiabilitiesAtOpeningCents = cardLiabilitiesAtOpening(input)
  const openingEquityCents = cashAtOpeningCents + fixedAssetsNetAtOpeningCents + escrowReservesAtOpeningCents + otherAssetsAtOpeningCents -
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
    escrowReserves: escrowReservesAtOpening,
    escrowReservesCents: escrowReservesAtOpeningCents,
    otherAssets: otherAssetsAtOpening,
    otherAssetsCents: otherAssetsAtOpeningCents,
    debts: debtRows.map(row => ({ debtId: row.debtId, creditor: row.creditor, isCard: false, balanceCents: debtBalanceAt(debts.find(debt => debt.id === row.debtId)!, opening) })),
    debtTotalCents: sumCents(debts.map(debt => debtBalanceAt(debt, opening))),
    depositsHeldCents: depositsHeldAtOpeningCents,
    otherLiabilities: otherLiabilitiesAtOpening,
    otherLiabilitiesCents: otherLiabilitiesAtOpeningCents,
    totalAssetsCents: cashAtOpeningCents + fixedAssetsNetAtOpeningCents + escrowReservesAtOpeningCents + otherAssetsAtOpeningCents,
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
  // Register disposals in the period: A_removed (accumulated removed with the
  // asset) and G (gain/loss already in NI) keep the component exact — see the
  // header algebra. With depreciation excluded both NI terms are 0 and
  // A_removed is the accumulated amount at the opening date instead.
  const disposedInPeriod = registerAssets.filter(asset => asset.disposedDate !== null && asset.disposedDate > opening && asset.disposedDate <= asOf)
  const removedAccumCents = sumCents(disposedInPeriod.map(asset =>
    scope.includeDepreciation ? accumulatedAtDisposal(asset) : assetAccumulatedAt(asset, opening)))
  const fixedAssetsCents = (basisAtAsOf - basisAtOpening) + buckets.CAPITAL_PURCHASE +
    (buckets.ASSET_SALE_PROCEEDS ?? 0) + removedAccumCents - (input.incomeStatement.disposalGainLossCents ?? 0)
  // 8th bucket (R3): ΔEscrow + Σ ESCROW cash + disbursement magnitude — the
  // disbursements already sit in net income, so they are added back here to
  // keep Σ attribution === Δ exact (SDD §4.4 sign verification).
  const escrowDisbursementsCents = escrowDisbursementsInWindow(escrowEntries, opening, asOf).totalCents
  const escrowCents = (escrowReservesCents - escrowReservesAtOpeningCents) + (buckets.ESCROW ?? 0) + escrowDisbursementsCents
  const otherItemsCents = (otherAssetsCents - otherAssetsAtOpeningCents) - (otherLiabilitiesCents - otherLiabilitiesAtOpeningCents)

  const attribution: DifferenceAttribution = {
    rollForwardCents,
    transfersCents,
    unclassifiedCents,
    debtCents,
    depositsCents,
    fixedAssetsCents,
    escrowCents,
    otherItemsCents,
    totalCents: rollForwardCents + transfersCents + unclassifiedCents + debtCents + depositsCents + fixedAssetsCents + escrowCents + otherItemsCents,
    subjects: {
      accounts: perAccount.filter(entry => entry.delta !== 0).map(entry => entry.accountId).sort(),
      debts: [...new Set([
        ...debts.filter(debt => debtBalanceAt(debt, asOf) !== debtBalanceAt(debt, opening)).map(debt => debt.id),
        ...escrowEntries.filter(entry => entry.date > opening && entry.date <= asOf).map(entry => entry.debtId),
      ])].sort(),
      properties: [...new Set([
        ...input.lines.filter(line => (line.bucket === 'CAPITAL_PURCHASE' || line.bucket === 'ASSET_SALE_PROCEEDS' || line.bucket === 'ESCROW') && line.workspaceId).map(line => line.workspaceId as string),
        ...fixedAssets.filter(row => row.workspaceId).map(row => row.workspaceId as string),
        ...escrowReserves.filter(row => row.workspaceId).map(row => row.workspaceId as string),
      ])].sort(),
      transactionIds: [...new Set(input.lines
        .filter(line => line.bucket === 'TRANSFER' || line.bucket === 'CARD_PAYMENT' || line.bucket === 'UNCLASSIFIED' || line.bucket === 'OWNER_DRAW' || line.bucket === 'OWNER_CONTRIBUTION' || line.bucket === 'ESCROW')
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
    escrowReserves,
    escrowReservesCents,
    ...(escrowAnchorMismatches.length ? { escrowAnchorMismatches } : {}),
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
