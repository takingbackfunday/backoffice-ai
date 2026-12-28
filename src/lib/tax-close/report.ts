/**
 * Rental tax-year close — bank-to-tax report and versioned handoff.
 *
 * `buildTaxCloseReport` assembles the report the preparer reads: reconciliation
 * status per account period, the disjoint bridge, property totals, deposit
 * balances, candidate tax lines, and the unresolved items that stay visible but
 * out of the candidate lines.
 *
 * `freezeTaxClose` writes a `CloseSnapshot` (immutable, content-addressed).
 * The export reads a stored snapshot, so preview and download agree to the cent
 * even after later edits — see Rule 4 in `./snapshot`.
 */

import * as XLSX from 'xlsx'
import type { Prisma } from '@/generated/prisma/client'
import { prisma } from '@/lib/prisma'
import { isScheduleUnit, isSharedOverhead } from '@/lib/workspaces/accounting-role'
import { groupBy } from '@/lib/group-by'
import { allocationEffects, AllocationEffects, AllocationTreatment } from './allocate'
import { buildBridge, BridgeLineInput, BridgeResult } from './bridge'
import { canonicalJson, computeSnapshotHash, freezeSnapshot, FrozenSnapshot, SnapshotPayload } from './snapshot'
import { attestationTieHolds, closeTransactionScope, getCloseStatus, CloseStatus, lockCloseAccounts, lockOwnedClose, StatementAttestationKind, TaxCloseServiceError, toIsoDate } from './service'
import { reconcilePeriod } from './reconcile'
import { createHash } from 'node:crypto'
import { centsFromDecimal, centsToString, Cents } from './types'
import { proposeMovementMatches } from './movements'
import { isStaleDerivedAllocation, STALE_ALLOCATION_REASON } from './allocation-staleness'
import { loadDepositEvents } from '@/lib/deposits/service'
import { depositCashConflicts, invalidDepositTransfers, rollDepositForward } from '@/lib/deposits/rollforward'
import { depositNonCashItems, type NonCashItem } from '@/lib/financial-statements/non-cash'
import { loadGroupedScopedTaxWarnings } from '@/lib/tax-warnings/service'
import { loadProjectedCloseSummary } from './bulk-allocation-preview'
import { closeVelocityEnabled } from '@/lib/workspaces/close-velocity-config'
import { fingerprintInputs } from '@/lib/period-locks/drift'
import { acquirePeriodLockGate } from '@/lib/period-locks/guard'
import { changePeriodLock } from '@/lib/period-locks/service'
import { isSerializationConflict } from '@/lib/db-conflicts'
import {
  buildScheduleE, emptyScheduleEProperty, ScheduleECashLineInput, ScheduleEWorkpaper,
} from './schedule-e'
import {
  ProrationError, ProrationResult, ProrationTargetInfo, applyProration,
  prorateSharedOverhead, sharedOverheadPool,
} from './proration'
import { milesToHundredths, summarizeMileage, tripDeductionCents } from '@/lib/mileage/calc'
import { mileageRateForDate } from '@/lib/mileage/rates'
import { escrowDisbursementLabel, isEscrowDisbursement } from '@/lib/debts/escrow'

/** Tax-line mapping version recorded on every snapshot. */
export const TAX_MAP_VERSION = '2026.1'

/** A saved overhead-proration policy as applied to this report (or why it could not apply). */
export type ProrationSchedule =
  | (ProrationResult & { revision: number })
  | { revision: number; method: string; error: string }

/** One row of the Form 4562 workpaper detail (assets active in the tax year). */
export type FixedAssetWorkpaperRow = {
  assetId: string
  workspaceId: string | null
  name: string
  assetClass: string
  placedInServiceDate: string
  costBasisCents: Cents
  priorAccumulatedDepreciationCents: Cents
  postedInYearCents: Cents
  disposedDate: string | null
  saleProceedsCents: Cents | null
  currency: string
}

/** One trip of the Mileage Log detail. `deductionCents` is per-trip rounded;
 *  Schedule E Line 6 uses the per-(property, rate-period) bucketed total. */
export type MileageLogRow = {
  tripId: string
  workspaceId: string | null
  date: string
  createdAt: string
  origin: string
  destination: string
  purpose: string
  miles: string
  roundTrip: boolean
  vehicleLabel: string
  recordedAs: string
  deductionCents: Cents
}

export const TAX_CLOSE_EXPORT_PATH = '/api/finance/tax-close-export'

export type UnresolvedItem = {
  transactionId: string
  amountCents: Cents
  reason: string
}

export type TaxCloseReport = {
  closeId: string
  taxYear: number
  workspaceId: string | null
  generatedAt: string
  reconciliation: CloseStatus
  bridge: BridgeResult
  propertyTotals: AllocationEffects['propertyTotals']
  sharedOverheadTotals?: AllocationEffects['propertyTotals']
  depositBalances: AllocationEffects['depositBalances']
  nonCashAdjustments?: (NonCashItem & { currency: string })[]
  depositUnsubstantiatedCount?: number
  taxWarnings?: Awaited<ReturnType<typeof loadGroupedScopedTaxWarnings>>
  candidateTaxLines: { rentIncomeCents: Cents; expenseCents: Cents }
  /** Per-property IRS Schedule E workpaper (cash ties to the bridge; non-cash segregated). */
  scheduleE: ScheduleEWorkpaper
  /** Present only when an OverheadProrationPolicy is saved on this close. */
  prorationSchedule?: ProrationSchedule
  /** Form 4562 workpaper detail rows; present only when assets are active in the tax year. */
  fixedAssets4562?: FixedAssetWorkpaperRow[]
  /** Mileage Log detail rows; present only when deductible trips exist in the tax year. */
  mileageLog?: MileageLogRow[]
  unresolvedItems: UnresolvedItem[]
  allocationVersions: Record<string, number>
}

const toTreatment = (value: string): AllocationTreatment => value.toLowerCase() as AllocationTreatment

/**
 * A set covers its source when it is split-aware (every line carries a
 * splitId) and every split line is covered exactly — or when it is a legacy
 * transaction-level set that sums to the parent (SDD §3.9).
 */
function allocationCoversSource(
  lines: readonly { amount: unknown; splitId: string | null }[],
  tx: { cents: Cents; splits: readonly { id: string; amount: unknown }[] },
): boolean {
  if (lines.length === 0) return false
  const cents = (value: unknown) => centsFromDecimal(value as Parameters<typeof centsFromDecimal>[0])
  if (!lines.every(line => line.splitId != null)) {
    return lines.reduce((sum, line) => sum + cents(line.amount), 0) === tx.cents
  }
  if (tx.splits.length === 0) return false
  const covered = new Map<string, Cents>()
  for (const line of lines) covered.set(line.splitId!, (covered.get(line.splitId!) ?? 0) + cents(line.amount))
  return covered.size === tx.splits.length && tx.splits.every(split => covered.get(split.id) === cents(split.amount))
}

export async function buildTaxCloseReport(userId: string, closeId: string): Promise<TaxCloseReport> {
  return (await loadReport(userId, closeId, prisma)).report
}

/** Live review hints, not final approval or changes to the saved checklist. */
export async function assessTaxClose(userId: string, closeId: string) {
  const { report, close, transactions, acceptedSets, movements, attributionBlocker } = await loadReport(userId, closeId, prisma, true)
  const accounts = await prisma.account.findMany({ where: { userId, id: { in: close.accountIds } }, select: { id: true, name: true } })
  const periods = new Map(report.reconciliation.periods.map(period => [`${period.accountId}:${period.period}`, period.status]))
  const activity = new Map<string, number>()
  for (const tx of transactions) {
    const key = `${tx.accountId}:${toIsoDate(tx.date).slice(0, 7)}`
    activity.set(key, (activity.get(key) ?? 0) + 1)
  }
  const statementTargets = accounts.map(account => {
    const months = Array.from({ length: 12 }, (_, index) => `${close.taxYear}-${String(index + 1).padStart(2, '0')}`)
      // Phase C: owner-attested months are covered-but-disclosed, like reconciled ones.
      .filter(month => { const status = periods.get(`${account.id}:${month}`); return status !== 'reconciled' && status !== 'owner_attested' })
    return { accountId: account.id, accountName: account.name, months,
      ledgerRowsInThoseMonths: months.reduce((sum, month) => sum + (activity.get(`${account.id}:${month}`) ?? 0), 0) }
  }).filter(account => account.months.length > 0).sort((a, b) => b.ledgerRowsInThoseMonths - a.ledgerRowsInThoseMonths ||
    b.months.length - a.months.length || a.accountId.localeCompare(b.accountId))

  const claimed = new Set(movements.flatMap(match => [match.fromTransactionId, match.toTransactionId]))
  const proposed = proposeMovementMatches(transactions.filter(tx => !claimed.has(tx.id)).map(tx => ({
    transactionId: tx.id, accountId: tx.accountId, date: toIsoDate(tx.date), currency: tx.account.currency,
    amountCents: centsFromDecimal(tx.amount), hasSplits: Boolean(tx.splits?.length),
    kind: tx.account.type === 'CREDIT_CARD' ? 'card_settlement' : 'unknown',
  })), { windowDays: 5 })
  const byId = new Map(transactions.map(tx => [tx.id, tx]))
  const refundLabelConflicts = proposed.matches.flatMap(match => {
    const tx = byId.get(match.toTransactionId)
    const category = tx?.categoryId ? (tx.categoryRef?.userId === userId ? tx.categoryRef.name : null) : tx?.category
    if (match.kind !== 'CARD_SETTLEMENT' || !tx || tx.account.type !== 'CREDIT_CARD' || !category || !/\brefund\b/i.test(category)) return []
    return [{ ...match, creditAccountId: tx.accountId, creditDate: toIsoDate(tx.date), category }]
  })

  const allocationLines = acceptedSets.flatMap(set => set.lines)
  const nextActions: { kind: string; action: string; reason: string; evidence: string[]; resolution: 'user_or_app' | 'mcp_review' }[] = []
  const unreadyMonths = statementTargets.reduce((sum, account) => sum + account.months.length, 0)
  if (unreadyMonths) nextActions.push({ kind: 'statement_coverage', action: 'Provide or review statements for the priority account first.',
    reason: `${unreadyMonths} expected account-months are neither bank-reconciled nor owner-attested; zero ledger rows do not prove inactivity.`,
    evidence: ['Bank or card statements for the listed months, or opening/closure evidence where applicable.'], resolution: 'user_or_app' })
  if (attributionBlocker || (!close.filingOwner?.trim() && report.unresolvedItems.length)) nextActions.push({ kind: 'filing_ownership',
    action: 'Review project attribution and confirm the filing owner for each rental in scope.',
    reason: attributionBlocker ?? 'This close has unresolved items and no close-level filing owner; confirm ownership before assigning them.',
    evidence: ['Property-to-owner list, ownership percentages, and any ownership changes during the tax year.'], resolution: 'user_or_app' })
  if (!report.bridge.ties || report.bridge.violations.length) nextActions.push({ kind: 'bridge_review', action: 'Review the bank-to-tax bridge before relying on candidate totals.',
    reason: 'The preview found bridge exceptions.', evidence: ['Source ledger and allocation detail for bridge exceptions.'], resolution: 'mcp_review' })
  if (report.depositUnsubstantiatedCount) nextActions.push({ kind: 'deposit_substantiation', action: 'Match refundable deposits to the lease and deposit events.',
    reason: `${report.depositUnsubstantiatedCount} deposit evidence item(s) need review.`, evidence: ['Lease terms, linked cash receipts and refunds, and opening or renewal-transfer evidence.'], resolution: 'user_or_app' })
  if (proposed.matches.length) nextActions.push({ kind: 'movement_review', action: 'Verify proposed transfers and card payments, starting with refund-label conflicts.',
    reason: `${proposed.matches.length} exact opposite-leg proposals are not verified matches.`,
    evidence: ['Statement evidence for both legs; amount and date alone do not prove a match.'], resolution: 'mcp_review' })
  if (report.unresolvedItems.length || allocationLines.some(line => line.treatment === 'REFUNDABLE_DEPOSIT')) nextActions.push({
    kind: 'allocation_review', action: 'Substantiate rent, deposits and expenses before assigning tax treatment.',
    reason: report.unresolvedItems.length ? `${report.unresolvedItems.length} allocation items are unresolved and excluded from candidate tax lines.` : 'Refundable deposit activity requires separate substantiation.',
    evidence: ['Rent rolls and deposit schedules', 'Property-tax and lender statements', 'Receipts and invoices for material expenses and improvements'], resolution: 'mcp_review' })

  // Read-only projection (MX-R2.3): never enters candidateTaxLines, the bridge,
  // or any snapshot. On an over-cap scan the preview keeps working without it,
  // mirroring the grouped-warnings unavailable degradation.
  let projectedSummary: Awaited<ReturnType<typeof loadProjectedCloseSummary>> | undefined
  if (report.unresolvedItems.length > 0) {
    try {
      projectedSummary = await loadProjectedCloseSummary(userId, closeId)
    } catch (error) {
      if (!(error instanceof TaxCloseServiceError)) throw error
    }
  }

  return { report, nextActions, ownerAttestedPeriods: report.reconciliation.counts.owner_attested,
    priorityStatementAccount: statementTargets[0] ?? null, movementReview: {
    proposedCount: proposed.matches.length, refundLabelConflictCount: refundLabelConflicts.length,
    refundLabelConflicts: refundLabelConflicts.slice(0, 10),
  }, ...(projectedSummary ? { projectedSummary } : {}) }
}

async function loadReport(userId: string, closeId: string, db: Prisma.TransactionClient, includeGuardrails = false) {
  const close = await db.taxClose.findFirst({ where: { id: closeId, userId } })
  if (!close) throw new TaxCloseServiceError('Record not found.', 404)

  const reconciliation = await getCloseStatus(userId, closeId, db)
  const [sets, movements, transactions, allDepositEvents, taxWarnings] = await Promise.all([
    db.allocationSet.findMany({ where: { closeId, userId, isActive: true }, orderBy: { id: 'asc' }, include: { lines: { orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }] } } }),
    db.movementMatch.findMany({ where: { closeId, userId }, orderBy: { id: 'asc' } }),
    db.transaction.findMany({
      where: closeTransactionScope(userId, close),
      orderBy: { id: 'asc' },
      select: { id: true, amount: true, accountId: true, date: true, updatedAt: true, category: true, categoryId: true, projectId: true,
        project: { select: { accountingRole: true } },
        splitRevision: true, splits: { select: { id: true, amount: true, categoryId: true, projectId: true, sortOrder: true,
          project: { select: { accountingRole: true } } } },
        categoryRef: { select: { name: true, userId: true } }, account: { select: { currency: true, type: true } } },
    }),
    loadDepositEvents(db, userId),
    includeGuardrails && closeVelocityEnabled() ? loadGroupedScopedTaxWarnings(db, userId, close.taxYear, close.accountIds) : undefined,
  ])

  const ledger = new Map(transactions.map(tx => [tx.id, { ...tx, cents: centsFromDecimal(tx.amount) }]))
  const lines: BridgeLineInput[] = []
  const unresolvedItems: UnresolvedItem[] = []
  const allocationVersions: Record<string, number> = {}

  // Both sides of a movement are balance-sheet activity. The underlying card
  // purchase is a separate ledger row and retains its own tax treatment.
  // Split legs are skipped here too (parity with the Financial Statements
  // loader, which drops a split+matched leg): a legacy split+match row is
  // not treated as matched by either reader.
  const matchedById = new Map<string, number>()
  const legCounts = new Map<string, number>()
  for (const { fromTransactionId, toTransactionId } of movements) {
    for (const id of [fromTransactionId, toTransactionId]) legCounts.set(id, (legCounts.get(id) ?? 0) + 1)
  }
  for (const movement of movements) {
    const from = ledger.get(movement.fromTransactionId)
    const to = ledger.get(movement.toTransactionId)
    if (!from || !to || from.splits?.length || to.splits?.length || from.accountId === to.accountId || from.account.currency !== to.account.currency ||
        from.cents * to.cents >= 0 || legCounts.get(from.id) !== 1 || legCounts.get(to.id) !== 1) continue
    const matchedCents = centsFromDecimal(movement.matchedAmount)
    if (matchedCents <= 0 || matchedCents > Math.min(Math.abs(from.cents), Math.abs(to.cents))) continue
    matchedById.set(from.id, Math.sign(from.cents) * matchedCents)
    matchedById.set(to.id, Math.sign(to.cents) * matchedCents)
  }

  const rejectedAllocations = new Map<string, string>()
  const acceptedSets = sets.filter(set => {
    const tx = ledger.get(set.transactionId)
    if (!tx) return false
    if (isStaleDerivedAllocation({ derivedCategoryId: set.derivedCategoryId, derivedWorkspaceId: set.derivedProjectId, sourceSplitRevision: set.sourceSplitRevision }, { categoryId: tx.categoryId, workspaceId: tx.projectId, splitRevision: tx.splitRevision })) {
      rejectedAllocations.set(tx.id, STALE_ALLOCATION_REASON)
      return false
    }
    if (!allocationCoversSource(set.lines, tx)) {
      rejectedAllocations.set(tx.id, 'allocation no longer sums to the source row')
      return false
    }
    const matched = matchedById.get(tx.id)
    if (matched === undefined) return true
    const excluded = set.lines.reduce((sum, line) => toTreatment(line.treatment) === 'excluded'
      ? sum + centsFromDecimal(line.amount) : sum, 0)
    if (Math.sign(excluded) === Math.sign(matched) && Math.abs(excluded) >= Math.abs(matched)) return true
    rejectedAllocations.set(tx.id, 'allocation conflicts with matched movement')
    return false
  })
  const allocatedIds = new Set(acceptedSets.map(set => set.transactionId))
  // Keep the stored allocation for the audit trail. A conflicting source line
  // cannot supply tax income/expenses even when allocated to another project.
  const personalConflicts = new Set<string>()
  const destinations = [...new Set(acceptedSets.flatMap(s => s.lines.flatMap(l => l.projectId ? [l.projectId] : [])))]
  const personalTargets = new Set(destinations.length ? (await db.project.findMany({
    where: { userId, id: { in: destinations } }, select: { id: true, accountingRole: true },
  })).filter(p => p.accountingRole === 'PERSONAL').map(p => p.id) : [])
  for (const set of acceptedSets) {
    const tx = ledger.get(set.transactionId)!
    for (const line of set.lines) {
      if (line.treatment !== 'RENT_INCOME' && line.treatment !== 'EXPENSE') continue
      const personal = tx.splits?.length
        ? tx.splits.some(s => (!line.splitId || line.splitId === s.id) && s.project?.accountingRole === 'PERSONAL')
        : tx.project?.accountingRole === 'PERSONAL'
      if (personal || (line.projectId && personalTargets.has(line.projectId))) personalConflicts.add(line.id)
    }
  }
  for (const set of acceptedSets) {
    allocationVersions[set.transactionId] = set.version
    for (const line of set.lines) {
      const treatment = personalConflicts.has(line.id) ? 'unresolved' : toTreatment(line.treatment)
      const amountCents = centsFromDecimal(line.amount)
      lines.push({ transactionId: set.transactionId, amountCents, treatment })
      if (treatment === 'unresolved') {
        unresolvedItems.push({ transactionId: set.transactionId, amountCents, reason: personalConflicts.has(line.id)
          ? 'allocation conflicts with a personal assignment' : 'unresolved allocation' })
      }
    }
  }

  for (const tx of ledger.values()) {
    if (allocatedIds.has(tx.id)) continue
    const conflict = rejectedAllocations.get(tx.id)
    const matched = conflict ? undefined : matchedById.get(tx.id)
    if (!conflict && matched === undefined) {
      const sources = tx.splits?.length ? tx.splits : [tx]
      if (sources.some(s => s.project?.accountingRole === 'PERSONAL')) {
        for (const source of sources) {
          const amountCents = centsFromDecimal(source.amount)
          const personal = source.project?.accountingRole === 'PERSONAL'
          lines.push({ transactionId: tx.id, amountCents, treatment: personal ? 'excluded' : 'unresolved' })
          if (!personal) unresolvedItems.push({ transactionId: tx.id, amountCents, reason: 'no allocation set' })
        }
        continue
      }
    }
    if (matched !== undefined) {
      lines.push({ transactionId: tx.id, amountCents: matched, treatment: 'excluded', isMatchedSettlement: true })
      if (matched === tx.cents) continue
    }
    const amountCents = tx.cents - (matched ?? 0)
    lines.push({ transactionId: tx.id, amountCents, treatment: 'unresolved' })
    const reason = conflict ?? (matched !== undefined ? 'unmatched movement remainder' : 'no allocation set')
    unresolvedItems.push({ transactionId: tx.id, amountCents, reason })
  }

  const bridge = buildBridge(lines, [...ledger.values()].reduce((sum, tx) => sum + tx.cents, 0))
  const effects = allocationEffects(acceptedSets.flatMap(set => set.lines.filter(line => !personalConflicts.has(line.id)).map(line => ({
    amountCents: centsFromDecimal(line.amount),
    treatment: toTreatment(line.treatment),
    workspaceId: line.projectId,
    depositRef: line.depositRef,
  }))))

  // ── Property-accounting feeds (R2): posted depreciation + mileage ────────
  // Guarded like the category lookup below so narrower test doubles without
  // these models read as empty. Their workspace ids join the project fetch
  // so a property whose only Schedule E activity is non-cash resolves a role.
  const taxYearStart = `${close.taxYear}-01-01`
  const taxYearEnd = `${close.taxYear}-12-31`
  const dayOf = (value: unknown): string => value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10)
  const assetSelect = { id: true, projectId: true, name: true, assetClass: true, currency: true,
    placedInServiceDate: true, costBasis: true, priorAccumulatedDepreciation: true,
    disposedDate: true, saleProceeds: true } as const
  const depreciationEntriesRaw = typeof db.depreciationEntry?.findMany === 'function'
    ? await db.depreciationEntry.findMany({
        where: { userId, month: { gte: `${close.taxYear}-01`, lte: `${close.taxYear}-12` } },
        select: { month: true, amount: true, basis: true, fixedAsset: { select: assetSelect } },
        orderBy: [{ month: 'asc' }, { id: 'asc' }],
      })
    : []
  const fixedAssetsRaw = typeof db.fixedAsset?.findMany === 'function'
    ? await db.fixedAsset.findMany({ where: { userId }, select: assetSelect, orderBy: { id: 'asc' } })
    : []
  const mileageTripsRaw = typeof db.mileageTrip?.findMany === 'function'
    ? await db.mileageTrip.findMany({
        where: { userId, date: { gte: new Date(`${taxYearStart}T00:00:00Z`), lt: new Date(`${close.taxYear + 1}-01-01T00:00:00Z`) } },
        select: { id: true, projectId: true, date: true, createdAt: true, origin: true, destination: true,
          purpose: true, miles: true, roundTrip: true, vehicleLabel: true, recordedAs: true },
        orderBy: [{ date: 'asc' }, { id: 'asc' }],
      })
    : []
  const legacyAccumRaw = typeof db.balanceItem?.findMany === 'function'
    ? await db.balanceItem.findMany({
        where: { userId, kind: 'ACCUMULATED_DEPRECIATION' },
        select: { id: true, projectId: true, date: true, amount: true },
        orderBy: [{ date: 'asc' }, { id: 'asc' }],
      })
    : []
  // PITI escrow disbursements (R3): non-cash Schedule E Lines 16/9/19.
  const escrowEntriesRaw = typeof db.escrowEntry?.findMany === 'function'
    ? await db.escrowEntry.findMany({
        where: { userId, date: { gte: new Date(`${taxYearStart}T00:00:00Z`), lt: new Date(`${close.taxYear + 1}-01-01T00:00:00Z`) } },
        select: { id: true, projectId: true, date: true, kind: true, amount: true },
        orderBy: [{ date: 'asc' }, { id: 'asc' }],
      })
    : []
  const projectIds = [...new Set([
    ...effects.propertyTotals.map(total => total.workspaceId),
    ...(depreciationEntriesRaw ?? []).map(entry => entry.fixedAsset?.projectId),
    ...(fixedAssetsRaw ?? []).map(asset => asset.projectId),
    ...(mileageTripsRaw ?? []).map(trip => trip.projectId),
    ...(legacyAccumRaw ?? []).map(item => item.projectId),
    ...(escrowEntriesRaw ?? []).map(entry => entry.projectId),
  ].filter((id): id is string => typeof id === 'string' && id.length > 0))]
  const projects = projectIds.length ? await db.project.findMany({ where: { userId, id: { in: projectIds } },
    select: { id: true, type: true, accountingRole: true,
      propertyProfile: { select: { propertyType: true, squareFootage: true, purchaseDate: true, disposedDate: true,
        units: { select: { squareFootage: true } } } },
    }, orderBy: { id: 'asc' } }) : []
  const projectById = new Map(projects.map(project => [project.id, project]))
  const sharedOverheadTotals = effects.propertyTotals.filter(total => isSharedOverhead(projectById.get(total.workspaceId)))
  const invalid = acceptedSets.flatMap(set => set.lines).filter(line => {
    if (personalConflicts.has(line.id)) return true
    if (line.treatment !== 'RENT_INCOME' && line.treatment !== 'EXPENSE') return false
    const project = line.projectId ? projectById.get(line.projectId) : undefined
    return (!isScheduleUnit(project) && !isSharedOverhead(project)) ||
      (close.projectId && line.projectId !== close.projectId) || !line.filingOwner?.trim()
  })
  const from = `${close.taxYear}-01-01`, through = `${close.taxYear}-12-31`
  const scopeAccounts = new Set(close.accountIds)
  const scopedEvents = allDepositEvents.filter(event => event.date <= through && (!close.projectId || event.workspaceId === close.projectId))
  const yearEvents = scopedEvents.filter(event => event.date >= from)
  const cashEvents = yearEvents.filter(event => event.transactionId && event.accountId && scopeAccounts.has(event.accountId))
  const cashLines = acceptedSets.flatMap(set => set.lines.flatMap(line => line.treatment === 'REFUNDABLE_DEPOSIT' ? [{ transactionId: set.transactionId,
    amountCents: centsFromDecimal(line.amount), workspaceId: line.projectId, leaseRef: line.depositRef,
    currency: ledger.get(set.transactionId)!.account.currency }] : []))
  const cashConflicts = new Set(depositCashConflicts(cashEvents, cashLines, true))
  for (const event of cashEvents) if (!event.cashValid || !event.propertyValid) cashConflicts.add(event.transactionId!)
  const scopedEventIds = new Set(scopedEvents.map(event => event.id))
  const invalidLeases = new Set(invalidDepositTransfers(allDepositEvents).filter(event => scopedEventIds.has(event.id)).map(event => event.leaseId))
  for (const [leaseId, events] of groupBy(scopedEvents, event => event.leaseId)) {
    if (events.some(event => !event.propertyValid) || rollDepositForward(events, from, through).negativeDays.length) invalidLeases.add(leaseId)
  }
  const depositUnsubstantiatedCount = cashConflicts.size + invalidLeases.size
  const eventCurrency = new Map(yearEvents.map(event => [event.id, event.currency]))
  const nonCashAdjustments = depositNonCashItems(yearEvents.filter(event => event.propertyValid), from, through)
    .map(item => ({ ...item, currency: eventCurrency.get(item.id)! }))

  // ── Schedule E workpaper (R1) ──────────────────────────────────────────
  // Category facts come from the source transaction (or split line): the
  // allocation line itself carries no category. Lookup is user-scoped so a
  // foreign-owned category row can never leak its name/group into a report.
  const categoryIds = new Set<string>()
  for (const tx of transactions) {
    if (tx.categoryId && tx.categoryRef?.userId === userId) categoryIds.add(tx.categoryId)
    for (const split of tx.splits ?? []) if (split.categoryId) categoryIds.add(split.categoryId)
  }
  type CategoryFacts = { name: string; groupName: string | null; scheduleELineOverride: string | null }
  const categoryById = new Map<string, CategoryFacts>()
  if (categoryIds.size && typeof db.category?.findMany === 'function') {
    const categories = await db.category.findMany({
      where: { userId, id: { in: [...categoryIds] } },
      select: { id: true, name: true, scheduleELineOverride: true, group: { select: { name: true } } },
    })
    for (const category of categories ?? []) {
      categoryById.set(category.id, {
        name: category.name,
        groupName: category.group?.name ?? null,
        scheduleELineOverride: category.scheduleELineOverride ?? null,
      })
    }
  }
  const scheduleRoleById = new Map<string, 'STANDARD' | 'SHARED_OVERHEAD' | 'OTHER'>()
  const roleOfWorkspace = (workspaceId: string) => {
    const cached = scheduleRoleById.get(workspaceId)
    if (cached) return cached
    const project = projectById.get(workspaceId)
    const role = isScheduleUnit(project) ? 'STANDARD' as const
      : isSharedOverhead(project) ? 'SHARED_OVERHEAD' as const : 'OTHER' as const
    scheduleRoleById.set(workspaceId, role)
    return role
  }
  const scheduleCashLines: ScheduleECashLineInput[] = []
  for (const set of acceptedSets) {
    const tx = ledger.get(set.transactionId)
    if (!tx) continue
    for (const line of set.lines) {
      const treatment = toTreatment(line.treatment)
      if (personalConflicts.has(line.id) || (treatment !== 'rent_income' && treatment !== 'expense') || !line.projectId) continue
      let facts: CategoryFacts | undefined
      let categoryName: string | null = null
      if (line.splitId) {
        const split = (tx.splits ?? []).find(entry => entry.id === line.splitId)
        if (split?.categoryId) facts = categoryById.get(split.categoryId)
        categoryName = facts?.name ?? null
      } else if (tx.categoryRef?.userId === userId && tx.categoryId) {
        facts = categoryById.get(tx.categoryId)
        categoryName = facts?.name ?? tx.categoryRef.name
      } else {
        categoryName = tx.category?.trim() ? tx.category : null
      }
      scheduleCashLines.push({
        workspaceId: line.projectId,
        treatment,
        amountCents: centsFromDecimal(line.amount),
        categoryName,
        groupName: facts?.groupName ?? null,
        scheduleELineOverride: facts?.scheduleELineOverride ?? null,
      })
    }
  }
  // R2 non-cash Schedule E feeds: posted depreciation (Line 18) and mileage
  // (Line 6). Both respect the close's single-property scope like deposit
  // events; unassigned (null-workspace) assets/trips never enter Schedule E.
  // Trips on dates without a published IRS rate are excluded (the mileage
  // service already rejects creating them, fail-closed).
  const inCloseScope = (workspaceId: string) => !close.projectId || workspaceId === close.projectId
  const isScheduleRole = (workspaceId: string) => {
    const role = roleOfWorkspace(workspaceId)
    return role === 'STANDARD' || role === 'SHARED_OVERHEAD'
  }
  const registerWorkspaceIds = new Set((fixedAssetsRaw ?? []).map(asset => asset.projectId ?? ''))
  const depreciationPostedByAsset = new Map<string, Cents>()
  const depreciationByWorkspace = new Map<string, Cents>()
  for (const entry of depreciationEntriesRaw ?? []) {
    const asset = entry.fixedAsset
    if (!asset) continue
    const cents = centsFromDecimal(entry.amount)
    depreciationPostedByAsset.set(asset.id, (depreciationPostedByAsset.get(asset.id) ?? 0) + cents)
    if (asset.projectId && inCloseScope(asset.projectId)) {
      depreciationByWorkspace.set(asset.projectId, (depreciationByWorkspace.get(asset.projectId) ?? 0) + cents)
    }
  }
  // Legacy fallback: Δ accumulated depreciation for workspaces with no
  // register assets (the single-source rule, mirroring the statements).
  const legacyDepreciationByWorkspace = new Map<string, Cents>()
  {
    const byWorkspace = new Map<string, typeof legacyAccumRaw>()
    for (const item of legacyAccumRaw ?? []) {
      const key = item.projectId ?? ''
      const list = byWorkspace.get(key) ?? []
      list.push(item)
      byWorkspace.set(key, list)
    }
    const latestAt = (items: typeof legacyAccumRaw, date: string): Cents => {
      let best: (typeof legacyAccumRaw)[number] | null = null
      for (const item of items) {
        const day = dayOf(item.date)
        if (day > date) continue
        if (!best || day > dayOf(best.date) || (day === dayOf(best.date) && item.id > best.id)) best = item
      }
      return best ? centsFromDecimal(best.amount) : 0
    }
    for (const [key, items] of byWorkspace) {
      if (!key || registerWorkspaceIds.has(key) || !inCloseScope(key)) continue
      const delta = latestAt(items, taxYearEnd) - latestAt(items, `${close.taxYear - 1}-12-31`)
      if (delta > 0) legacyDepreciationByWorkspace.set(key, delta)
    }
  }
  const publishedTrips = (mileageTripsRaw ?? []).filter(trip => {
    try { mileageRateForDate(dayOf(trip.date)); return true } catch { return false }
  })
  const mileageCalcInput = (trip: (typeof publishedTrips)[number]) => ({
    date: dayOf(trip.date),
    milesHundredths: milesToHundredths(String(trip.miles)),
    roundTrip: trip.roundTrip,
    workspaceId: trip.projectId,
  })
  const mileageByWorkspace = new Map<string, Cents>()
  if (publishedTrips.length) {
    for (const period of summarizeMileage(publishedTrips.map(mileageCalcInput)).periods) {
      if (!period.workspaceId || !inCloseScope(period.workspaceId)) continue
      mileageByWorkspace.set(period.workspaceId, (mileageByWorkspace.get(period.workspaceId) ?? 0) + period.deductionCents)
    }
  }
  // R3 escrow disbursements per (workspace, Schedule E kind, label):
  // positive magnitudes feed Lines 16/9/19 as non-cash. Contributions,
  // refunds and adjustments never touch Schedule E; null-workspace entries
  // are excluded like mileage trips.
  const escrowByWorkspaceKind = new Map<string, Cents>()
  for (const entry of escrowEntriesRaw ?? []) {
    if (!entry.projectId || !inCloseScope(entry.projectId)) continue
    if (!isEscrowDisbursement(entry.kind)) continue
    const kind = entry.kind === 'TAX_DISBURSEMENT' ? 'ESCROW_TAX'
      : entry.kind === 'INSURANCE_DISBURSEMENT' || entry.kind === 'PMI_DISBURSEMENT' ? 'ESCROW_INSURANCE'
      : 'ESCROW_OTHER'
    const key = `${entry.projectId}\u0000${kind}\u0000${escrowDisbursementLabel(entry.kind)}`
    escrowByWorkspaceKind.set(key, (escrowByWorkspaceKind.get(key) ?? 0) + centsFromDecimal(entry.amount))
  }
  const fixedAssets4562: FixedAssetWorkpaperRow[] = (fixedAssetsRaw ?? [])
    .filter(asset => {
      const placed = dayOf(asset.placedInServiceDate)
      const disposed = asset.disposedDate ? dayOf(asset.disposedDate) : null
      const activeInYear = (depreciationPostedByAsset.get(asset.id) ?? 0) > 0 ||
        (placed >= taxYearStart && placed <= taxYearEnd) ||
        (disposed !== null && disposed >= taxYearStart && disposed <= taxYearEnd)
      if (!activeInYear) return false
      if (asset.projectId === null) return !close.projectId
      return inCloseScope(asset.projectId) && isScheduleRole(asset.projectId)
    })
    .map(asset => ({
      assetId: asset.id,
      workspaceId: asset.projectId,
      name: asset.name,
      assetClass: asset.assetClass,
      placedInServiceDate: dayOf(asset.placedInServiceDate),
      costBasisCents: centsFromDecimal(asset.costBasis),
      priorAccumulatedDepreciationCents: centsFromDecimal(asset.priorAccumulatedDepreciation),
      postedInYearCents: depreciationPostedByAsset.get(asset.id) ?? 0,
      disposedDate: asset.disposedDate ? dayOf(asset.disposedDate) : null,
      saleProceedsCents: asset.saleProceeds === null || asset.saleProceeds === undefined ? null : centsFromDecimal(asset.saleProceeds),
      currency: asset.currency,
    }))
    .sort((a, b) => (a.workspaceId ?? '').localeCompare(b.workspaceId ?? '') ||
      a.placedInServiceDate.localeCompare(b.placedInServiceDate) || a.assetId.localeCompare(b.assetId))
  const mileageLog: MileageLogRow[] = publishedTrips
    .filter(trip => trip.projectId !== null && inCloseScope(trip.projectId) && isScheduleRole(trip.projectId))
    .map(trip => ({
      tripId: trip.id,
      workspaceId: trip.projectId,
      date: dayOf(trip.date),
      createdAt: trip.createdAt instanceof Date ? trip.createdAt.toISOString() : String(trip.createdAt),
      origin: trip.origin,
      destination: trip.destination,
      purpose: trip.purpose,
      miles: String(trip.miles),
      roundTrip: trip.roundTrip,
      vehicleLabel: trip.vehicleLabel,
      recordedAs: trip.recordedAs,
      deductionCents: tripDeductionCents(mileageCalcInput(trip)),
    }))

  const unproratedScheduleE = buildScheduleE({
    cashLines: scheduleCashLines,
    nonCashLines: [
      ...nonCashAdjustments
        .filter(item => item.kind === 'DEPOSIT_INCOME')
        .map(item => ({ workspaceId: item.workspaceId, kind: 'DEPOSIT_INCOME' as const, amountCents: item.amountCents, label: item.label })),
      ...[...mileageByWorkspace]
        .filter(([, cents]) => cents > 0)
        .map(([workspaceId, amountCents]) => ({ workspaceId, kind: 'MILEAGE' as const, amountCents, label: 'Standard mileage (IRS rate)' })),
      ...[...depreciationByWorkspace]
        .filter(([, cents]) => cents > 0)
        .map(([workspaceId, amountCents]) => ({ workspaceId, kind: 'DEPRECIATION' as const, amountCents, label: 'Depreciation (posted entries)' })),
      ...[...legacyDepreciationByWorkspace]
        .map(([workspaceId, amountCents]) => ({ workspaceId, kind: 'DEPRECIATION' as const, amountCents, label: 'Depreciation (legacy accumulated Δ)' })),
      ...[...escrowByWorkspaceKind]
        .filter(([, cents]) => cents > 0)
        .map(([key, amountCents]) => {
          const [workspaceId, kind, label] = key.split('\u0000')
          return {
            workspaceId,
            kind: kind as 'ESCROW_TAX' | 'ESCROW_INSURANCE' | 'ESCROW_OTHER',
            amountCents,
            label,
          }
        }),
    ],
    workspaceRole: roleOfWorkspace,
  })

  // Optional owner-saved proration policy: applied to presentation only.
  const policyRow = typeof db.overheadProrationPolicy?.findUnique === 'function'
    ? await db.overheadProrationPolicy.findUnique({ where: { taxCloseId: closeId } })
    : null
  let scheduleE = unproratedScheduleE
  let prorationSchedule: ProrationSchedule | undefined
  if (policyRow && policyRow.userId === userId) {
    try {
      // Targets with no candidate lines in this close still need their
      // property facts (units/sqft) for the weights.
      const missingTargetIds = policyRow.targetProjectIds.filter(id => !projectById.has(id))
      const extraProjects = missingTargetIds.length && typeof db.project?.findMany === 'function'
        ? await db.project.findMany({
            where: { userId, id: { in: missingTargetIds } },
            select: { id: true, type: true, accountingRole: true,
              propertyProfile: { select: { propertyType: true, squareFootage: true, purchaseDate: true, disposedDate: true,
                units: { select: { squareFootage: true } } } } },
            orderBy: { id: 'asc' },
          })
        : []
      for (const project of extraProjects ?? []) projectById.set(project.id, project)
      const targetInfoFor = (workspaceId: string): ProrationTargetInfo => {
        const profile = projectById.get(workspaceId)?.propertyProfile
        const unitSquareFootage = (profile?.units ?? []).reduce<number>((sum, unit) => sum + (unit.squareFootage ?? 0), 0)
        const line3 = unproratedScheduleE.properties
          .find(property => property.workspaceId === workspaceId)?.lines
          .find(entry => entry.lineCode === 'LINE_3_RENTS')
        const purchase = profile?.purchaseDate
        return {
          workspaceId,
          propertyType: profile?.propertyType ?? null,
          unitCount: profile?.units?.length ?? 0,
          squareFootage: unitSquareFootage > 0 ? unitSquareFootage : (profile?.squareFootage ?? null),
          grossRentCents: line3 ? line3.directCashCents + line3.directNonCashCents : 0,
          purchaseDate: purchase ? (purchase instanceof Date ? purchase.toISOString().slice(0, 10) : String(purchase).slice(0, 10)) : null,
          disposedDate: profile?.disposedDate ? (profile.disposedDate instanceof Date ? profile.disposedDate.toISOString().slice(0, 10) : String(profile.disposedDate).slice(0, 10)) : null,
        }
      }
      const customWeights = (() => {
        const raw = policyRow.customWeights
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
        const out: Record<string, number> = {}
        for (const [key, value] of Object.entries(raw)) if (typeof value === 'number') out[key] = value
        return out
      })()
      const result = prorateSharedOverhead({
        policy: {
          method: policyRow.method,
          targetWorkspaceIds: policyRow.targetProjectIds,
          customWeights,
          timeWeighted: policyRow.timeWeighted,
          includeLand: policyRow.includeLand,
        },
        targets: policyRow.targetProjectIds.map(targetInfoFor),
        pool: sharedOverheadPool(unproratedScheduleE),
        taxYear: close.taxYear,
      })
      // A target with no direct lines still gets its combined column.
      for (const allocation of result.allocations) {
        if (!unproratedScheduleE.properties.some(property => property.workspaceId === allocation.workspaceId)) {
          unproratedScheduleE.properties.push(emptyScheduleEProperty(allocation.workspaceId))
        }
      }
      unproratedScheduleE.properties.sort((a, b) => a.workspaceId.localeCompare(b.workspaceId))
      scheduleE = applyProration(unproratedScheduleE, result)
      prorationSchedule = { ...result, revision: policyRow.revision }
    } catch (error) {
      // A stale policy (deleted property, unusable weights) must not brick
      // the close: fall back to the unprorated workpaper and disclose.
      if (!(error instanceof ProrationError)) throw error
      prorationSchedule = { revision: policyRow.revision, method: policyRow.method, error: error.message }
    }
  }

  const attributionBlocker = invalid.length ? (() => {
    const { inflow, outflow } = invalid.reduce((totals, line) => {
      const cents = centsFromDecimal(line.amount)
      if (cents >= 0) totals.inflow += cents
      else totals.outflow -= cents
      return totals
    }, { inflow: 0, outflow: 0 })
    return `${invalid.length} candidate line(s) lack valid attribution (${centsToString(inflow)} inflows, ${centsToString(outflow)} outflows). ` +
      'Assign an in-scope standard property or eligible shared-overhead project and a filing owner, or correct the treatment for personal activity.'
  })() : null

  const report: TaxCloseReport = {
    closeId,
    taxYear: close.taxYear,
    workspaceId: close.projectId,
    generatedAt: new Date().toISOString(),
    reconciliation,
    bridge,
    propertyTotals: effects.propertyTotals.filter(total => isScheduleUnit(projectById.get(total.workspaceId))),
    ...(sharedOverheadTotals.length ? { sharedOverheadTotals } : {}),
    depositBalances: effects.depositBalances,
    ...(depositUnsubstantiatedCount ? { depositUnsubstantiatedCount } : {}),
    ...(nonCashAdjustments.length ? { nonCashAdjustments } : {}),
    ...(taxWarnings ? { taxWarnings } : {}),
    candidateTaxLines: { rentIncomeCents: bridge.candidateIncomeCents, expenseCents: bridge.candidateExpenseCents },
    scheduleE,
    ...(prorationSchedule ? { prorationSchedule } : {}),
    ...(fixedAssets4562.length ? { fixedAssets4562 } : {}),
    ...(mileageLog.length ? { mileageLog } : {}),
    unresolvedItems: unresolvedItems.sort((a, b) => a.transactionId.localeCompare(b.transactionId)),
    allocationVersions,
  }
  return { report, close, transactions, acceptedSets, movements, matchedById, attributionBlocker, projects, scopedEvents }
}

export type FrozenTaxClose = FrozenSnapshot & { id: string }

function snapshotPayload(report: TaxCloseReport): SnapshotPayload {
  return {
    scope: { closeId: report.closeId, taxYear: report.taxYear, workspaceId: report.workspaceId },
    sourceVersions: { reconciliation: report.reconciliation.counts, periods: report.reconciliation.periods },
    allocationVersions: report.allocationVersions,
    taxMapVersion: TAX_MAP_VERSION,
    totals: {
      rentIncomeCents: report.candidateTaxLines.rentIncomeCents,
      expenseCents: report.candidateTaxLines.expenseCents,
      bridge: report.bridge.buckets,
      propertyTotals: report.propertyTotals,
      ...(report.sharedOverheadTotals ? { sharedOverheadTotals: report.sharedOverheadTotals } : {}),
      depositBalances: report.depositBalances,
      ...(report.nonCashAdjustments ? { nonCashAdjustments: report.nonCashAdjustments } : {}),
      ...(report.depositUnsubstantiatedCount ? { depositUnsubstantiatedCount: report.depositUnsubstantiatedCount } : {}),
      // R1 (taxMapVersion 2026.1): present only on newly frozen snapshots;
      // stored 2025.1 snapshots have no scheduleE key and render unchanged.
      scheduleE: report.scheduleE,
      ...(report.prorationSchedule ? { prorationSchedule: report.prorationSchedule } : {}),
      // R2: present only on newly frozen snapshots carrying the detail rows;
      // stored snapshots without these keys render unchanged.
      ...(report.fixedAssets4562 ? { fixedAssets4562: report.fixedAssets4562 } : {}),
      ...(report.mileageLog ? { mileageLog: report.mileageLog } : {}),
    },
    unresolvedItems: report.unresolvedItems,
    evidenceRefs: [],
  }
}

function digest(value: unknown): string {
  return createHash('sha256').update(canonicalJson(value)).digest('hex')
}

async function loadFinalReview(db: Prisma.TransactionClient, userId: string, closeId: string, includeGuardrails = false) {
  const { report, close, transactions, acceptedSets, movements, matchedById, attributionBlocker, projects, scopedEvents } = await loadReport(userId, closeId, db, includeGuardrails)
  const periods = await db.statementPeriod.findMany({
    where: { closeId, userId }, orderBy: [{ accountId: 'asc' }, { period: 'asc' }],
    include: { lines: { orderBy: { id: 'asc' } }, timingItems: { orderBy: { id: 'asc' } } },
  })
  const ledgerByMonth = new Map<string, { id: string; date: string; amountCents: number }[]>()
  for (const tx of transactions) {
    const date = toIsoDate(tx.date)
    const key = `${tx.accountId}:${date.slice(0, 7)}`
    const entries = ledgerByMonth.get(key) ?? []
    entries.push({ id: tx.id, date, amountCents: centsFromDecimal(tx.amount) })
    ledgerByMonth.set(key, entries)
  }
  const expectedPeriods = new Set(close.accountIds.flatMap(accountId => Array.from({ length: 12 }, (_, index) =>
    `${accountId}:${close.taxYear}-${String(index + 1).padStart(2, '0')}`)))
  const statements = periods.map(period => {
    const statement = {
      accountId: period.accountId, period: period.period, currency: period.currency,
      openingBalanceCents: centsFromDecimal(period.openingBalance), closingBalanceCents: centsFromDecimal(period.closingBalance),
      lines: period.lines.map(line => ({ id: line.id, date: toIsoDate(line.date), amountCents: centsFromDecimal(line.amount),
        transactionId: line.transactionId, reference: line.reference, evidenceRef: line.evidenceRef })),
      timingItems: period.timingItems.map(item => ({ id: item.id, reason: item.reason, amountCents: centsFromDecimal(item.amount),
        clearedByTransactionId: item.clearedTransactionId })),
    }
    return { id: period.id, sourceEvidence: period.sourceEvidence?.trim() || null, updatedAt: period.updatedAt.toISOString(), status: period.status,
      // Phase C: attestation fields join the hashed statement selection, so
      // differing kinds/notes/balances never hash identically.
      attestationKind: period.attestationKind ?? null, attestationNote: period.attestationNote ?? null,
      attestedAt: period.attestedAt ? new Date(period.attestedAt).toISOString() : null,
      attestedVia: period.attestedVia ?? null, statement }
  })
  const accountCurrencies = await db.account.findMany({ where: { id: { in: close.accountIds }, userId },
    select: { id: true, currency: true, name: true }, orderBy: { id: 'asc' } })
  const currencyByAccount = new Map(accountCurrencies.map(account => [account.id, account.currency]))
  const accountNameByAccount = new Map(accountCurrencies.map(account => [account.id, account.name]))
  // Phase C counts/disclosure, computed from the expected set before it is
  // consumed below; identical in preview and approve (same loader).
  const expectedKeys = new Set(expectedPeriods)
  const isExpected = (row: typeof statements[number]) => expectedKeys.has(`${row.statement.accountId}:${row.statement.period}`)
  const reconciledCount = statements.filter(row => isExpected(row) && row.status === 'RECONCILED').length
  const ownerAttestedRows = statements.filter(row => isExpected(row) && row.status === 'OWNER_ATTESTED')
  const ownerAttestedCount = ownerAttestedRows.length
  const ownerAttestedPeriods = ownerAttestedRows.map(row => ({
    accountId: row.statement.accountId,
    accountName: accountNameByAccount.get(row.statement.accountId) ?? row.statement.accountId,
    period: row.statement.period, kind: row.attestationKind, note: row.attestationNote, attestedAt: row.attestedAt,
  }))
  let unreadyPeriods = 0
  for (const row of statements) {
    const key = `${row.statement.accountId}:${row.statement.period}`
    if (!expectedPeriods.delete(key)) { unreadyPeriods++; continue }
    const ledgerEntries = ledgerByMonth.get(key) ?? []
    let ready = false
    if (currencyByAccount.get(row.statement.accountId) === row.statement.currency) {
      if (row.status === 'RECONCILED') {
        ready = Boolean(row.sourceEvidence) &&
          reconcilePeriod({ statement: row.statement, ledgerEntries }).status === 'reconciled'
      } else if (row.status === 'OWNER_ATTESTED') {
        // Final-review bypass (§3.5B): no sourceEvidence / line re-derivation;
        // instead the stamp must be complete and still tie live (decision 2).
        const kind = row.attestationKind as StatementAttestationKind | null
        ready = Boolean(kind && row.attestationNote?.trim() && row.attestedAt) &&
          attestationTieHolds({
            kind: kind!,
            openingBalanceCents: row.statement.openingBalanceCents,
            closingBalanceCents: row.statement.closingBalanceCents,
            ledgerNetCents: ledgerEntries.reduce((sum, entry) => sum + entry.amountCents, 0),
            ledgerRowCount: ledgerEntries.length,
          })
      }
    }
    if (!ready) unreadyPeriods++
  }
  unreadyPeriods += expectedPeriods.size

  const allocationLines = acceptedSets.flatMap(set => set.lines)

  const blockers: string[] = []
  if (!close.accountIds.length || currencyByAccount.size !== close.accountIds.length || new Set(currencyByAccount.values()).size !== 1) {
    blockers.push('Final handoff requires at least one owned account and a single currency.')
  }
  if (unreadyPeriods) blockers.push(`${unreadyPeriods} account period(s) are missing or do not reconcile to current statement evidence.`)
  if (report.unresolvedItems.length) blockers.push(`${report.unresolvedItems.length} allocation item(s) remain unresolved.`)
  const ledgerGross = transactions.reduce((gross, tx) => {
    const cents = centsFromDecimal(tx.amount)
    if (cents >= 0) gross.inflow += cents
    else gross.outflow -= cents
    return gross
  }, { inflow: 0, outflow: 0 })
  const buckets = Object.values(report.bridge.buckets)
  if (!report.bridge.ties || buckets.reduce((total, bucket) => total + bucket.inflowCents, 0) !== ledgerGross.inflow ||
      buckets.reduce((total, bucket) => total + bucket.outflowCents, 0) !== ledgerGross.outflow) {
    blockers.push('The bank-to-tax bridge does not tie to ledger inflows and outflows.')
  }
  if (matchedById.size !== movements.length * 2) blockers.push('One or more stored movement matches need review.')
  if (attributionBlocker) blockers.push(attributionBlocker)
  if (report.depositUnsubstantiatedCount) blockers.push(`DEPOSIT_UNSUBSTANTIATED: ${report.depositUnsubstantiatedCount} deposit evidence item(s) need a verified lease, cash link, or roll-forward.`)
  if (report.nonCashAdjustments?.some(item => ![...currencyByAccount.values()].includes(item.currency))) blockers.push('Non-cash deposit activity does not share the close currency.')

  const base = snapshotPayload(report)
  const payload: SnapshotPayload = {
    ...base,
    scope: { closeId, taxYear: close.taxYear, workspaceId: close.projectId, filingOwner: close.filingOwner,
      accounts: accountCurrencies, regime: 'SCHEDULE_E', basis: 'CASH' },
    sourceVersions: {
      reconciliation: report.reconciliation.counts, periods: report.reconciliation.periods,
      statementCoverage: { reconciledCount, ownerAttestedCount },
      ledgerHash: digest(transactions.map(tx => [tx.id, tx.accountId, tx.date.toISOString(), tx.updatedAt.toISOString(), tx.amount.toString()])),
      statementsHash: digest(statements),
      projectRolesHash: digest(projects),
      ...(scopedEvents.length ? { depositEventsHash: digest(scopedEvents) } : {}),
      ...(report.fixedAssets4562?.length ? { fixedAssetsHash: digest(report.fixedAssets4562) } : {}),
      ...(report.mileageLog?.length ? { mileageHash: digest(report.mileageLog) } : {}),
      allocationsHash: digest(acceptedSets.map(set => [set.id, set.version, set.lines.map(line => [line.id, line.amount.toString(),
        line.treatment, line.projectId, line.filingOwner, line.tenantRef, line.depositRef, line.evidenceRef])])),
      movementsHash: digest(movements.map(match => [match.id, match.kind, match.fromTransactionId, match.toTransactionId,
        match.matchedAmount.toString(), match.remainderAmount.toString()])),
      inputFingerprints: fingerprintInputs({
        scope: [close.taxYear, close.projectId, close.filingOwner, accountCurrencies],
        ledger: transactions.map(tx => [tx.id, tx.accountId, toIsoDate(tx.date), tx.amount.toString(), tx.categoryId, tx.projectId]),
        projects, allocations: acceptedSets.map(set => [set.transactionId, set.version, set.lines.map(line => [line.amount.toString(),
          line.treatment, line.projectId, line.depositRef, line.filingOwner, line.tenantRef, line.evidenceRef])]),
        movements: movements.map(match => [match.id, match.kind, match.fromTransactionId, match.toTransactionId,
          match.matchedAmount.toString(), match.remainderAmount.toString()]), statements, deposits: scopedEvents,
        ...(report.fixedAssets4562?.length ? { fixedAssets4562: report.fixedAssets4562 } : {}),
        ...(report.mileageLog?.length ? { mileageLog: report.mileageLog } : {}),
      }),
    },
    evidenceRefs: [...new Set([...statements.map(row => row.sourceEvidence), ...allocationLines.map(line => line.evidenceRef)]
      .filter((ref): ref is string => Boolean(ref)))].sort(),
  }
  return { report, payload, blockers, unreadyPeriods, reconciledCount, ownerAttestedCount, ownerAttestedPeriods,
    previewHash: blockers.length ? null : computeSnapshotHash(payload) }
}

/** Snapshot writes lock the close's accounts before embedding their IDs in
 *  the frozen scope, so scope removal + account deletion cannot interleave. */
async function lockCloseAccountsForSnapshot(db: Prisma.TransactionClient, userId: string, closeId: string) {
  await lockOwnedClose(db, userId, closeId)
  const close = await db.taxClose.findFirst({ where: { id: closeId, userId }, select: { accountIds: true } })
  if (!close) throw new TaxCloseServiceError('Record not found.', 404)
  await lockCloseAccounts(db, userId, close.accountIds)
}

export async function previewFinalTaxClose(userId: string, closeId: string) {
  const { report, blockers, unreadyPeriods, reconciledCount, ownerAttestedCount, ownerAttestedPeriods, previewHash } = await prisma.$transaction(
    db => loadFinalReview(db, userId, closeId, true), { isolationLevel: 'RepeatableRead', timeout: 15_000 },
  )
  return { report, finalReview: { blockers, unreadyPeriods, reconciledCount, ownerAttestedCount, ownerAttestedPeriods, previewHash, regime: 'SCHEDULE_E', basis: 'CASH' } }
}

/** Called only by the app's attended, session-authenticated approval route. */
export async function approveFinalTaxClose(userId: string, closeId: string, previewHash: string, options: { lockThrough?: boolean; acknowledgeOwnerAttestedPeriods?: boolean } = {}): Promise<FrozenTaxClose> {
  try {
    return await prisma.$transaction(async db => {
      if (options.lockThrough) await acquirePeriodLockGate(db, userId, true)
      await lockCloseAccountsForSnapshot(db, userId, closeId)
      const review = await loadFinalReview(db, userId, closeId)
      if (review.blockers.length) throw new TaxCloseServiceError(`Final handoff is blocked. ${review.blockers.join(' ')}`, 409)
      if (review.previewHash !== previewHash) throw new TaxCloseServiceError('The close changed after preview. Reload and review it before approving.', 409)
      // Server-side enforcement of the sign-off disclosure (decision 1): the
      // UI checkbox is not the guard. The tick is deliberately not part of
      // the hashed payload above — the hash binds what was reviewed.
      if (review.ownerAttestedCount > 0 && options.acknowledgeOwnerAttestedPeriods !== true) {
        throw new TaxCloseServiceError(
          `${review.ownerAttestedCount} owner-attested period(s) are part of this handoff. Confirm them explicitly before approving.`,
          409, 'OWNER_ATTESTED_ACK_REQUIRED')
      }
      const existing = await db.closeSnapshot.findFirst({ where: { closeId, userId, contentHash: previewHash, isDraft: false } })
      if (options.lockThrough) await changePeriodLock(db, userId, { date: `${review.report.taxYear}-12-31`,
        source: 'TAX_CLOSE_APPROVAL', sourceId: closeId, reason: 'Owner locked the tax year when approving the rental close.' })
      if (existing) return { ...freezeSnapshot(review.payload, { revision: existing.revision, isDraft: false,
        createdByUserId: existing.createdByUserId, createdAt: existing.createdAt.toISOString() }), id: existing.id }
      return persistSnapshot(db, userId, closeId, review.payload, false, userId)
    }, { isolationLevel: 'Serializable', timeout: 15_000 })
  } catch (error) {
    if (isSerializationConflict(error) || (typeof error === 'object' && error && 'code' in error && error.code === 'P2002')) {
      throw new TaxCloseServiceError('The close was updated concurrently. Reload the preview and try again.', 409)
    }
    throw error
  }
}

export async function taxCloseInputFingerprints(db: Prisma.TransactionClient, userId: string, closeId: string) {
  const { payload } = await loadFinalReview(db, userId, closeId)
  return (payload.sourceVersions as { inputFingerprints: ReturnType<typeof fingerprintInputs> }).inputFingerprints
}

export async function freezeTaxClose(
  userId: string,
  closeId: string,
  options: { createdByUserId?: string | null; isDraft?: boolean } = {},
): Promise<FrozenTaxClose> {
  if (options.isDraft === false) {
    throw new TaxCloseServiceError('Final freeze requires preview-bound approval in the app.', 409)
  }
  return prisma.$transaction(async db => {
    await lockCloseAccountsForSnapshot(db, userId, closeId)
    const { report, payload: reviewed } = await loadFinalReview(db, userId, closeId)
    const payload = snapshotPayload(report)
    payload.sourceVersions = { ...(payload.sourceVersions as object), inputFingerprints: (reviewed.sourceVersions as { inputFingerprints: unknown }).inputFingerprints }
    return persistSnapshot(db, userId, closeId, payload, true, options.createdByUserId ?? null)
  }, { isolationLevel: 'Serializable', timeout: 15_000 }).catch(error => {
    if (isSerializationConflict(error)) {
      throw new TaxCloseServiceError('The close changed. Reload before freezing a draft.', 409)
    }
    throw error
  })
}

async function persistSnapshot(db: Prisma.TransactionClient, userId: string, closeId: string, payload: SnapshotPayload,
  isDraft: boolean, createdByUserId: string | null): Promise<FrozenTaxClose> {
  const last = await db.closeSnapshot.findFirst({
    where: { closeId, userId }, orderBy: { revision: 'desc' }, select: { revision: true },
  })
  const revision = (last?.revision ?? 0) + 1

  const frozen = freezeSnapshot(payload, {
    revision,
    createdByUserId,
    isDraft,
  })

  const row = await db.closeSnapshot.create({
    data: {
      userId,
      closeId,
      revision: frozen.revision,
      contentHash: frozen.contentHash,
      scope: payload.scope as Prisma.InputJsonValue,
      sourceVersions: payload.sourceVersions as Prisma.InputJsonValue,
      allocationVersions: payload.allocationVersions as Prisma.InputJsonValue,
      taxMapVersion: payload.taxMapVersion,
      totals: payload.totals as Prisma.InputJsonValue,
      unresolvedItems: payload.unresolvedItems as Prisma.InputJsonValue,
      evidenceRefs: payload.evidenceRefs as Prisma.InputJsonValue,
      isDraft: frozen.isDraft,
      createdByUserId: frozen.createdByUserId,
    },
  })

  return { ...frozen, id: row.id }
}

export type TaxCloseSnapshot = Awaited<ReturnType<typeof getTaxCloseSnapshot>>

export async function getTaxCloseSnapshot(userId: string, snapshotId: string) {
  const snapshot = await prisma.closeSnapshot.findFirst({ where: { id: snapshotId, userId } })
  if (!snapshot) throw new TaxCloseServiceError('Record not found.', 404)
  return snapshot
}

export function taxCloseExportPath(snapshotId: string): string {
  return `${TAX_CLOSE_EXPORT_PATH}?snapshotId=${encodeURIComponent(snapshotId)}`
}

// ── Workbook ────────────────────────────────────────────────────────────────

type Cell = XLSX.CellObject
const text = (value: unknown): Cell => ({ t: 's', v: value == null ? '' : String(value) })
const number = (value: number): Cell => ({ t: 'n', v: value })
const money2 = (cents: number): Cell => ({ t: 'n', v: Number((cents / 100).toFixed(2)) })

const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
const asArray = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])

/** Render a stored snapshot. Reads only persisted JSON so it is reproducible. */
export function buildTaxCloseWorkbook(snapshot: {
  id: string; revision: number; contentHash: string; isDraft: boolean; taxMapVersion: string
  createdAt: Date; scope: unknown; sourceVersions: unknown; totals: unknown; unresolvedItems: unknown
}): Buffer {
  const scope = asRecord(snapshot.scope)
  const totals = asRecord(snapshot.totals)
  const bridge = asRecord(totals.bridge)
  const workbook = XLSX.utils.book_new()

  const summary: Cell[][] = [
    [text('Snapshot ID'), text(snapshot.id)],
    [text('Revision'), number(snapshot.revision)],
    [text('Content hash'), text(snapshot.contentHash)],
    [text('Draft'), text(snapshot.isDraft)],
    [text('Tax-map version'), text(snapshot.taxMapVersion)],
    [text('Created at'), text(snapshot.createdAt.toISOString())],
    [text('Tax year'), text(scope.taxYear)],
    [text('Workspace'), text(scope.workspaceId)],
    [text('Rent income'), money2(Number(totals.rentIncomeCents ?? 0))],
    [text('Expense'), money2(Number(totals.expenseCents ?? 0))],
  ]
  // Phase C disclosure, only when owner-attested months exist so frozen
  // snapshots without them stay byte-identical.
  const coveragePeriods = asArray(asRecord(snapshot.sourceVersions).periods).map(asRecord)
  const ownerAttestedInWorkbook = coveragePeriods.filter(row => row.status === 'owner_attested').length
  if (ownerAttestedInWorkbook > 0) {
    summary.push(
      [text('Statement periods — bank-checked'), number(coveragePeriods.filter(row => row.status === 'reconciled').length)],
      [text('Statement periods — owner-attested'), number(ownerAttestedInWorkbook)],
    )
  }
  if (scope.regime) {
    const accounts = asArray(scope.accounts).map(asRecord)
    summary.push([text('Regime'), text(scope.regime)], [text('Basis'), text(scope.basis)],
      [text('Accounts'), number(accounts.length)], [text('Currency'), text(accounts[0]?.currency)],
      [text('Unresolved items'), number(asArray(snapshot.unresolvedItems).length)])
  }
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(summary), 'Summary')

  const bridgeRows: Cell[][] = [[text('Bucket'), text('Inflow'), text('Outflow'), text('Net'), text('Count')]]
  for (const bucket of ['candidate', 'excluded', 'unresolved'] as const) {
    const b = asRecord(bridge[bucket])
    bridgeRows.push([text(bucket), money2(Number(b.inflowCents ?? 0)), money2(Number(b.outflowCents ?? 0)), money2(Number(b.netCents ?? 0)), number(Number(b.count ?? 0))])
  }
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(bridgeRows), 'Bridge')

  const propertyRows: Cell[][] = [[text('Project ID'), text('Rent income'), text('Expense'), text('Refundable deposit')]]
  for (const item of asArray(totals.propertyTotals)) {
    const row = asRecord(item)
    propertyRows.push([text(row.workspaceId), money2(Number(row.rentIncomeCents ?? 0)), money2(Number(row.expenseCents ?? 0)), money2(Number(row.refundableDepositCents ?? 0))])
  }
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(propertyRows), 'Property totals')

  const shared = asArray(totals.sharedOverheadTotals)
  if (shared.length) {
    const rows: Cell[][] = [[text('Shared overhead — preparer allocates')], propertyRows[0]]
    for (const item of shared) {
      const row = asRecord(item)
      rows.push([text(row.workspaceId), money2(Number(row.rentIncomeCents ?? 0)), money2(Number(row.expenseCents ?? 0)), money2(Number(row.refundableDepositCents ?? 0))])
    }
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(rows), 'Shared overhead')
  }

  const depositRows: Cell[][] = [[text('Deposit ref'), text('Delta')]]
  for (const item of asArray(totals.depositBalances)) {
    const row = asRecord(item)
    depositRows.push([text(row.depositRef), money2(Number(row.deltaCents ?? 0))])
  }
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(depositRows), 'Deposits')

  const nonCash = asArray(totals.nonCashAdjustments)
  if (nonCash.length) {
    const rows: Cell[][] = [[text('Non-cash deposit income — excluded from the bank-to-tax bridge')],
      ['Date', 'Property', 'Event', 'Currency', 'Rent income'].map(text)]
    for (const item of nonCash) {
      const row = asRecord(item)
      rows.push([text(row.date), text(row.workspaceId), text(row.label), text(row.currency), money2(Number(row.amountCents ?? 0))])
    }
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(rows), 'Non-cash adjustments')
  }

  // R1 Schedule E sheets: appended only when the stored snapshot carries a
  // scheduleE workpaper, so 2025.1 snapshots render byte-identically.
  const scheduleE = asRecord(totals.scheduleE)
  const scheduleProperties = [...asArray(scheduleE.properties).map(asRecord)]
  const scheduleOverhead = asRecord(scheduleE.sharedOverhead)
  if (Object.keys(scheduleOverhead).length) scheduleProperties.push(scheduleOverhead)
  if (scheduleProperties.length || Object.keys(scheduleE).length) {
    const rows: Cell[][] = [
      [text('Candidate Schedule E workpaper — before Form 8582 / PAL limitations; preparer verifies.')],
      ['Property', 'Line', 'Description', 'Direct cash', 'Non-cash', 'Prorated overhead', 'Total'].map(text),
    ]
    for (const property of scheduleProperties) {
      const lines = asArray(property.lines).map(asRecord)
      for (const line of lines) {
        rows.push([
          text(property.workspaceId), number(Number(line.lineNumber ?? 0)), text(line.label),
          money2(Number(line.directCashCents ?? 0)), money2(Number(line.directNonCashCents ?? 0)),
          money2(Number(line.proratedOverheadCents ?? 0)), money2(Number(line.totalCents ?? 0)),
        ])
      }
      const expenseLines = lines.filter(line => Number(line.lineNumber) >= 5 && Number(line.lineNumber) <= 19)
      const sum = (key: string) => expenseLines.reduce((total, line) => total + Number(line[key] ?? 0), 0)
      rows.push([
        text(property.workspaceId), number(20), text('Total expenses'),
        money2(sum('directCashCents')), money2(sum('directNonCashCents')),
        money2(sum('proratedOverheadCents')), money2(Number(property.line20TotalExpensesCents ?? 0)),
      ])
      rows.push([
        text(property.workspaceId), number(21), text('Candidate net rental income/(loss)'),
        text(''), text(''), text(''), money2(Number(property.line21CandidateNetCents ?? 0)),
      ])
    }
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(rows), 'Schedule E')
  }

  const line19Rows: Cell[][] = [[text('Property'), text('Description'), text('Direct cash'), text('Non-cash'), text('Prorated overhead'), text('Total')]]
  for (const property of scheduleProperties) {
    for (const item of asArray(property.line19Detail)) {
      const row = asRecord(item)
      line19Rows.push([
        text(row.workspaceId ?? property.workspaceId), text(row.description),
        money2(Number(row.directCashCents ?? 0)), money2(Number(row.directNonCashCents ?? 0)),
        money2(Number(row.proratedOverheadCents ?? 0)), money2(Number(row.totalCents ?? 0)),
      ])
    }
  }
  if (line19Rows.length > 1) {
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(line19Rows), 'Line 19 Detail')
  }

  const proration = asRecord(totals.prorationSchedule)
  if (Object.keys(proration).length) {
    const rows: Cell[][] = [
      [text('Shared-overhead proration schedule')],
      [text('Policy revision'), number(Number(proration.revision ?? 0))],
      [text('Method'), text(proration.method)],
    ]
    if (proration.error) {
      rows.push([text('Proration error'), text(proration.error)])
    } else {
      rows.push(
        [text('Time-weighted'), text(proration.timeWeighted)],
        [text('Include LAND'), text(proration.includeLand)],
        ['Property', 'Weight', 'Days owned'].map(text),
      )
      for (const item of asArray(proration.weights)) {
        const row = asRecord(item)
        rows.push([text(row.workspaceId), text(row.weight), number(Number(row.daysOwned ?? 0))])
      }
      rows.push(['Schedule E line', 'Line 19 description', 'Property', 'Prorated amount'].map(text))
      for (const item of asArray(proration.allocations)) {
        const row = asRecord(item)
        rows.push([text(row.lineCode), text(row.description), text(row.workspaceId), money2(Number(row.amountCents ?? 0))])
      }
      for (const warning of asArray(proration.warnings)) rows.push([text('Warning'), text(warning)])
    }
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(rows), 'Proration Schedule')
  }

  // R2 detail sheets: appended only when the stored totals carry the keys,
  // so earlier snapshots render byte-identically.
  const fixedAssets4562 = asArray(totals.fixedAssets4562)
  if (fixedAssets4562.length) {
    const rows: Cell[][] = [
      [text('Fixed Assets (4562) — Recommended schedule — preparer’s Form 4562 governs.')],
      ['Property', 'Asset', 'Class', 'Placed', 'Cost basis', 'Prior accumulated', 'Posted in year', 'Disposed', 'Sale proceeds', 'Currency'].map(text),
    ]
    for (const item of fixedAssets4562) {
      const row = asRecord(item)
      rows.push([
        text(row.workspaceId), text(row.name), text(row.assetClass), text(row.placedInServiceDate),
        money2(Number(row.costBasisCents ?? 0)), money2(Number(row.priorAccumulatedDepreciationCents ?? 0)),
        money2(Number(row.postedInYearCents ?? 0)), text(row.disposedDate),
        row.saleProceedsCents === null || row.saleProceedsCents === undefined ? text('') : money2(Number(row.saleProceedsCents)),
        text(row.currency),
      ])
    }
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(rows), 'Fixed Assets (4562)')
  }

  const mileageLogRows = asArray(totals.mileageLog)
  if (mileageLogRows.length) {
    const rows: Cell[][] = [
      [text('Mileage Log — Schedule E Line 6 uses per-(property, rate-period) bucketed totals; per-trip deductions below may differ by a cent in aggregate.')],
      ['Date', 'Entered', 'Property', 'Origin', 'Destination', 'Purpose', 'Vehicle', 'Miles (one-way)', 'Round trip', 'Recorded as', 'Deduction'].map(text),
    ]
    for (const item of mileageLogRows) {
      const row = asRecord(item)
      rows.push([
        text(row.date), text(row.createdAt), text(row.workspaceId), text(row.origin), text(row.destination),
        text(row.purpose), text(row.vehicleLabel), text(row.miles), text(row.roundTrip),
        text(row.recordedAs), money2(Number(row.deductionCents ?? 0)),
      ])
    }
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(rows), 'Mileage Log')
  }

  const reconRows: Cell[][] = [[text('Account ID'), text('Period'), text('Currency'), text('Status')]]
  for (const item of asArray(asRecord(snapshot.sourceVersions).periods)) {
    const row = asRecord(item)
    reconRows.push([text(row.accountId), text(row.period), text(row.currency), text(row.status)])
  }
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(reconRows), 'Reconciliation')

  const unresolvedRows: Cell[][] = [[text('Transaction ID'), text('Amount'), text('Reason')]]
  for (const item of asArray(snapshot.unresolvedItems)) {
    const row = asRecord(item)
    unresolvedRows.push([text(row.transactionId), money2(Number(row.amountCents ?? 0)), text(row.reason)])
  }
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(unresolvedRows), 'Unresolved')

  return XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }) as Buffer
}
