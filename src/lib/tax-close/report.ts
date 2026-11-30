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
import { allocationEffects, AllocationEffects, AllocationTreatment } from './allocate'
import { buildBridge, BridgeLineInput, BridgeResult } from './bridge'
import { canonicalJson, computeSnapshotHash, freezeSnapshot, FrozenSnapshot, SnapshotPayload } from './snapshot'
import { closeTransactionScope, getCloseStatus, CloseStatus, TaxCloseServiceError, toIsoDate } from './service'
import { reconcilePeriod } from './reconcile'
import { createHash } from 'node:crypto'
import { centsFromDecimal, Cents } from './types'
import { proposeMovementMatches } from './movements'

/** Tax-line mapping version recorded on every snapshot. */
export const TAX_MAP_VERSION = '2025.1'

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
  depositBalances: AllocationEffects['depositBalances']
  candidateTaxLines: { rentIncomeCents: Cents; expenseCents: Cents }
  unresolvedItems: UnresolvedItem[]
  allocationVersions: Record<string, number>
}

const toTreatment = (value: string): AllocationTreatment => value.toLowerCase() as AllocationTreatment

export async function buildTaxCloseReport(userId: string, closeId: string): Promise<TaxCloseReport> {
  return (await loadReport(userId, closeId, prisma)).report
}

/** Live review hints, not final approval or changes to the saved checklist. */
export async function assessTaxClose(userId: string, closeId: string) {
  const { report, close, transactions, acceptedSets, movements } = await loadReport(userId, closeId, prisma)
  const accounts = await prisma.account.findMany({ where: { userId, id: { in: close.accountIds } }, select: { id: true, name: true } })
  const periods = new Map(report.reconciliation.periods.map(period => [`${period.accountId}:${period.period}`, period.status]))
  const activity = new Map<string, number>()
  for (const tx of transactions) {
    const key = `${tx.accountId}:${toIsoDate(tx.date).slice(0, 7)}`
    activity.set(key, (activity.get(key) ?? 0) + 1)
  }
  const statementTargets = accounts.map(account => {
    const months = Array.from({ length: 12 }, (_, index) => `${close.taxYear}-${String(index + 1).padStart(2, '0')}`)
      .filter(month => periods.get(`${account.id}:${month}`) !== 'reconciled')
    return { accountId: account.id, accountName: account.name, months,
      ledgerRowsInThoseMonths: months.reduce((sum, month) => sum + (activity.get(`${account.id}:${month}`) ?? 0), 0) }
  }).filter(account => account.months.length > 0).sort((a, b) => b.ledgerRowsInThoseMonths - a.ledgerRowsInThoseMonths ||
    b.months.length - a.months.length || a.accountId.localeCompare(b.accountId))

  const claimed = new Set(movements.flatMap(match => [match.fromTransactionId, match.toTransactionId]))
  const proposed = proposeMovementMatches(transactions.filter(tx => !claimed.has(tx.id)).map(tx => ({
    transactionId: tx.id, accountId: tx.accountId, date: toIsoDate(tx.date), currency: tx.account.currency,
    amountCents: centsFromDecimal(tx.amount), kind: tx.account.type === 'CREDIT_CARD' ? 'card_settlement' : 'unknown',
  })), { windowDays: 5 })
  const byId = new Map(transactions.map(tx => [tx.id, tx]))
  const refundLabelConflicts = proposed.matches.flatMap(match => {
    const tx = byId.get(match.toTransactionId)
    const category = tx?.categoryId ? (tx.categoryRef?.userId === userId ? tx.categoryRef.name : null) : tx?.category
    if (match.kind !== 'CARD_SETTLEMENT' || !tx || tx.account.type !== 'CREDIT_CARD' || !category || !/\brefund\b/i.test(category)) return []
    return [{ ...match, creditAccountId: tx.accountId, creditDate: toIsoDate(tx.date), category }]
  })

  const allocationLines = acceptedSets.flatMap(set => set.lines)
  const missingAttribution = allocationLines.filter(line => ['RENT_INCOME', 'EXPENSE'].includes(line.treatment) &&
    (!line.workspaceId || !line.filingOwner?.trim())).length
  const nextActions: { kind: string; action: string; reason: string; evidence: string[]; resolution: 'user_or_app' | 'mcp_review' }[] = []
  const unreadyMonths = statementTargets.reduce((sum, account) => sum + account.months.length, 0)
  if (unreadyMonths) nextActions.push({ kind: 'statement_coverage', action: 'Provide or review statements for the priority account first.',
    reason: `${unreadyMonths} expected account-months are not marked reconciled; zero ledger rows do not prove inactivity.`,
    evidence: ['Bank or card statements for the listed months, or opening/closure evidence where applicable.'], resolution: 'user_or_app' })
  if (missingAttribution || (!close.filingOwner?.trim() && report.unresolvedItems.length)) nextActions.push({ kind: 'filing_ownership',
    action: 'Confirm the filing owner and ownership share for each rental in scope.',
    reason: missingAttribution ? `${missingAttribution} candidate lines are missing a property or filing owner.` : 'This close has unresolved items and no close-level filing owner; confirm ownership before assigning them.',
    evidence: ['Property-to-owner list, ownership percentages, and any ownership changes during the tax year.'], resolution: 'user_or_app' })
  if (!report.bridge.ties || report.bridge.violations.length) nextActions.push({ kind: 'bridge_review', action: 'Review the bank-to-tax bridge before relying on candidate totals.',
    reason: 'The preview found bridge exceptions.', evidence: ['Source ledger and allocation detail for bridge exceptions.'], resolution: 'mcp_review' })
  if (proposed.matches.length) nextActions.push({ kind: 'movement_review', action: 'Verify proposed transfers and card payments, starting with refund-label conflicts.',
    reason: `${proposed.matches.length} exact opposite-leg proposals are not verified matches.`,
    evidence: ['Statement evidence for both legs; amount and date alone do not prove a match.'], resolution: 'mcp_review' })
  if (report.unresolvedItems.length || allocationLines.some(line => line.treatment === 'REFUNDABLE_DEPOSIT')) nextActions.push({
    kind: 'allocation_review', action: 'Substantiate rent, deposits and expenses before assigning tax treatment.',
    reason: report.unresolvedItems.length ? `${report.unresolvedItems.length} allocation items are unresolved and excluded from candidate tax lines.` : 'Refundable deposit activity requires separate substantiation.',
    evidence: ['Rent rolls and deposit schedules', 'Property-tax and lender statements', 'Receipts and invoices for material expenses and improvements'], resolution: 'mcp_review' })

  return { report, nextActions, priorityStatementAccount: statementTargets[0] ?? null, movementReview: {
    proposedCount: proposed.matches.length, refundLabelConflictCount: refundLabelConflicts.length,
    refundLabelConflicts: refundLabelConflicts.slice(0, 10),
  } }
}

async function loadReport(userId: string, closeId: string, db: Prisma.TransactionClient) {
  const close = await db.taxClose.findFirst({ where: { id: closeId, userId } })
  if (!close) throw new TaxCloseServiceError('Record not found.', 404)

  const reconciliation = await getCloseStatus(userId, closeId, db)
  const [sets, movements, transactions] = await Promise.all([
    db.allocationSet.findMany({ where: { closeId, userId, isActive: true }, orderBy: { id: 'asc' }, include: { lines: { orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }] } } }),
    db.movementMatch.findMany({ where: { closeId, userId }, orderBy: { id: 'asc' } }),
    db.transaction.findMany({
      where: closeTransactionScope(userId, close),
      orderBy: { id: 'asc' },
      select: { id: true, amount: true, accountId: true, date: true, updatedAt: true, category: true, categoryId: true,
        categoryRef: { select: { name: true, userId: true } }, account: { select: { currency: true, type: true } } },
    }),
  ])

  const ledger = new Map(transactions.map(tx => [tx.id, { ...tx, cents: centsFromDecimal(tx.amount) }]))
  const lines: BridgeLineInput[] = []
  const unresolvedItems: UnresolvedItem[] = []
  const allocationVersions: Record<string, number> = {}

  // Both sides of a movement are balance-sheet activity. The underlying card
  // purchase is a separate ledger row and retains its own tax treatment.
  const matchedById = new Map<string, number>()
  const legCounts = new Map<string, number>()
  for (const { fromTransactionId, toTransactionId } of movements) {
    for (const id of [fromTransactionId, toTransactionId]) legCounts.set(id, (legCounts.get(id) ?? 0) + 1)
  }
  for (const movement of movements) {
    const from = ledger.get(movement.fromTransactionId)
    const to = ledger.get(movement.toTransactionId)
    if (!from || !to || from.accountId === to.accountId || from.account.currency !== to.account.currency ||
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
    if (set.lines.length === 0 || set.lines.reduce((sum, line) => sum + centsFromDecimal(line.amount), 0) !== tx.cents) {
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
  for (const set of acceptedSets) {
    allocationVersions[set.transactionId] = set.version
    for (const line of set.lines) {
      const treatment = toTreatment(line.treatment)
      const amountCents = centsFromDecimal(line.amount)
      lines.push({ transactionId: set.transactionId, amountCents, treatment })
      if (treatment === 'unresolved') {
        unresolvedItems.push({ transactionId: set.transactionId, amountCents, reason: 'unresolved allocation' })
      }
    }
  }

  for (const tx of ledger.values()) {
    if (allocatedIds.has(tx.id)) continue
    const conflict = rejectedAllocations.get(tx.id)
    const matched = conflict ? undefined : matchedById.get(tx.id)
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
  const effects = allocationEffects(acceptedSets.flatMap(set => set.lines.map(line => ({
    amountCents: centsFromDecimal(line.amount),
    treatment: toTreatment(line.treatment),
    workspaceId: line.workspaceId,
    depositRef: line.depositRef,
  }))))

  const report: TaxCloseReport = {
    closeId,
    taxYear: close.taxYear,
    workspaceId: close.workspaceId,
    generatedAt: new Date().toISOString(),
    reconciliation,
    bridge,
    propertyTotals: effects.propertyTotals,
    depositBalances: effects.depositBalances,
    candidateTaxLines: { rentIncomeCents: bridge.candidateIncomeCents, expenseCents: bridge.candidateExpenseCents },
    unresolvedItems: unresolvedItems.sort((a, b) => a.transactionId.localeCompare(b.transactionId)),
    allocationVersions,
  }
  return { report, close, transactions, acceptedSets, movements, matchedById }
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
      depositBalances: report.depositBalances,
    },
    unresolvedItems: report.unresolvedItems,
    evidenceRefs: [],
  }
}

function digest(value: unknown): string {
  return createHash('sha256').update(canonicalJson(value)).digest('hex')
}

async function loadFinalReview(db: Prisma.TransactionClient, userId: string, closeId: string) {
  const { report, close, transactions, acceptedSets, movements, matchedById } = await loadReport(userId, closeId, db)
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
    return { id: period.id, sourceEvidence: period.sourceEvidence?.trim() || null, updatedAt: period.updatedAt.toISOString(), status: period.status, statement }
  })
  const accountCurrencies = await db.account.findMany({ where: { id: { in: close.accountIds }, userId },
    select: { id: true, currency: true }, orderBy: { id: 'asc' } })
  const currencyByAccount = new Map(accountCurrencies.map(account => [account.id, account.currency]))
  let unreadyPeriods = 0
  for (const row of statements) {
    const key = `${row.statement.accountId}:${row.statement.period}`
    if (!expectedPeriods.delete(key) || row.status !== 'RECONCILED' || !row.sourceEvidence ||
        currencyByAccount.get(row.statement.accountId) !== row.statement.currency ||
        reconcilePeriod({ statement: row.statement, ledgerEntries: ledgerByMonth.get(key) ?? [] }).status !== 'reconciled') {
      unreadyPeriods++
    }
  }
  unreadyPeriods += expectedPeriods.size

  const allocationLines = acceptedSets.flatMap(set => set.lines)
  const candidateLines = allocationLines.filter(line => line.treatment === 'RENT_INCOME' || line.treatment === 'EXPENSE')
  const propertyIds = [...new Set(candidateLines.flatMap(line => line.workspaceId ? [line.workspaceId] : []))].sort()
  const properties = propertyIds.length ? await db.workspace.findMany({ where: { id: { in: propertyIds }, userId, type: 'PROPERTY' },
    select: { id: true }, orderBy: { id: 'asc' } }) : []
  const ownedProperties = new Set(properties.map(property => property.id))
  const unattributed = candidateLines.filter(line => !line.workspaceId || !ownedProperties.has(line.workspaceId) ||
    (close.workspaceId && line.workspaceId !== close.workspaceId) || !line.filingOwner?.trim()).length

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
  if (unattributed) blockers.push(`${unattributed} candidate line(s) lack a valid property or filing owner.`)
  if (allocationLines.some(line => line.treatment === 'REFUNDABLE_DEPOSIT')) {
    blockers.push('Deposit activity needs documented substantiation; final handoff for deposits is not available yet.')
  }

  const base = snapshotPayload(report)
  const payload: SnapshotPayload = {
    ...base,
    scope: { closeId, taxYear: close.taxYear, workspaceId: close.workspaceId, filingOwner: close.filingOwner,
      accounts: accountCurrencies, regime: 'SCHEDULE_E', basis: 'CASH' },
    sourceVersions: {
      reconciliation: report.reconciliation.counts, periods: report.reconciliation.periods,
      ledgerHash: digest(transactions.map(tx => [tx.id, tx.accountId, tx.date.toISOString(), tx.updatedAt.toISOString(), tx.amount.toString()])),
      statementsHash: digest(statements),
      allocationsHash: digest(acceptedSets.map(set => [set.id, set.version, set.lines.map(line => [line.id, line.amount.toString(),
        line.treatment, line.workspaceId, line.filingOwner, line.tenantRef, line.depositRef, line.evidenceRef])])),
      movementsHash: digest(movements.map(match => [match.id, match.kind, match.fromTransactionId, match.toTransactionId,
        match.matchedAmount.toString(), match.remainderAmount.toString()])),
    },
    evidenceRefs: [...new Set([...statements.map(row => row.sourceEvidence), ...allocationLines.map(line => line.evidenceRef)]
      .filter((ref): ref is string => Boolean(ref)))].sort(),
  }
  return { report, payload, blockers, unreadyPeriods, previewHash: blockers.length ? null : computeSnapshotHash(payload) }
}

export async function previewFinalTaxClose(userId: string, closeId: string) {
  const { report, blockers, unreadyPeriods, previewHash } = await prisma.$transaction(
    db => loadFinalReview(db, userId, closeId), { isolationLevel: 'RepeatableRead', timeout: 15_000 },
  )
  return { report, finalReview: { blockers, unreadyPeriods, previewHash, regime: 'SCHEDULE_E', basis: 'CASH' } }
}

/** Called only by the app's attended, session-authenticated approval route. */
export async function approveFinalTaxClose(userId: string, closeId: string, previewHash: string): Promise<FrozenTaxClose> {
  try {
    return await prisma.$transaction(async db => {
      const review = await loadFinalReview(db, userId, closeId)
      if (review.blockers.length) throw new TaxCloseServiceError(`Final handoff is blocked. ${review.blockers.join(' ')}`, 409)
      if (review.previewHash !== previewHash) throw new TaxCloseServiceError('The close changed after preview. Reload and review it before approving.', 409)
      const existing = await db.closeSnapshot.findFirst({ where: { closeId, userId, contentHash: previewHash, isDraft: false } })
      if (existing) return { ...freezeSnapshot(review.payload, { revision: existing.revision, isDraft: false,
        createdByUserId: existing.createdByUserId, createdAt: existing.createdAt.toISOString() }), id: existing.id }
      return persistSnapshot(db, userId, closeId, review.payload, false, userId)
    }, { isolationLevel: 'Serializable', timeout: 15_000 })
  } catch (error) {
    if (typeof error === 'object' && error && 'code' in error && (error.code === 'P2034' || error.code === 'P2002')) {
      throw new TaxCloseServiceError('The close was updated concurrently. Reload the preview and try again.', 409)
    }
    throw error
  }
}

export async function freezeTaxClose(
  userId: string,
  closeId: string,
  options: { createdByUserId?: string | null; isDraft?: boolean } = {},
): Promise<FrozenTaxClose> {
  if (options.isDraft === false) {
    throw new TaxCloseServiceError('Final freeze requires preview-bound approval in the app.', 409)
  }
  const report = await buildTaxCloseReport(userId, closeId)
  return persistSnapshot(prisma, userId, closeId, snapshotPayload(report), true, options.createdByUserId ?? null)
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

  const depositRows: Cell[][] = [[text('Deposit ref'), text('Delta')]]
  for (const item of asArray(totals.depositBalances)) {
    const row = asRecord(item)
    depositRows.push([text(row.depositRef), money2(Number(row.deltaCents ?? 0))])
  }
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(depositRows), 'Deposits')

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
