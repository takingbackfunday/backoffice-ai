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
import { freezeSnapshot, FrozenSnapshot, SnapshotPayload } from './snapshot'
import { getCloseStatus, CloseStatus, TaxCloseServiceError } from './service'
import { centsFromDecimal, Cents } from './types'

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
  const close = await prisma.taxClose.findFirst({ where: { id: closeId, userId } })
  if (!close) throw new TaxCloseServiceError('Record not found.', 404)

  const reconciliation = await getCloseStatus(userId, closeId)
  const from = new Date(Date.UTC(close.taxYear, 0, 1))
  const to = new Date(Date.UTC(close.taxYear + 1, 0, 1))

  const [sets, movements, transactions] = await Promise.all([
    prisma.allocationSet.findMany({ where: { closeId, userId, isActive: true }, include: { lines: true } }),
    prisma.movementMatch.findMany({ where: { closeId, userId } }),
    prisma.transaction.findMany({
      where: { account: { userId }, accountId: { in: close.accountIds }, date: { gte: from, lt: to } },
      select: { id: true, amount: true },
    }),
  ])

  const allocatedIds = new Set(sets.map(set => set.transactionId))
  const txAmount = new Map(transactions.map(tx => [tx.id, centsFromDecimal(tx.amount)]))
  const lines: BridgeLineInput[] = []
  const unresolvedItems: UnresolvedItem[] = []
  const allocationVersions: Record<string, number> = {}

  for (const set of sets) {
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

  // Matched movements are excluded (balance-sheet/other) unless an allocation
  // set already classifies them. A card settlement excludes the payment leg;
  // an internal transfer excludes both legs.
  const excludedIds = new Set<string>()
  for (const movement of movements) {
    const ids = movement.kind === 'TRANSFER'
      ? [movement.fromTransactionId, movement.toTransactionId]
      : [movement.toTransactionId]
    for (const id of ids) {
      if (allocatedIds.has(id) || excludedIds.has(id)) continue
      const amountCents = txAmount.get(id)
      if (amountCents === undefined) continue
      excludedIds.add(id)
      lines.push({ transactionId: id, amountCents, treatment: 'excluded', isMatchedSettlement: true })
    }
  }

  // Anything in scope with no allocation set and no movement match is visible
  // as unresolved — never silently dropped and never a candidate tax line.
  for (const tx of transactions) {
    if (allocatedIds.has(tx.id) || excludedIds.has(tx.id)) continue
    const amountCents = centsFromDecimal(tx.amount)
    lines.push({ transactionId: tx.id, amountCents, treatment: 'unresolved' })
    unresolvedItems.push({ transactionId: tx.id, amountCents, reason: 'no allocation set' })
  }

  const bridge = buildBridge(lines)
  const effects = allocationEffects(sets.flatMap(set => set.lines.map(line => ({
    amountCents: centsFromDecimal(line.amount),
    treatment: toTreatment(line.treatment),
    workspaceId: line.workspaceId,
    depositRef: line.depositRef,
  }))))

  return {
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
}

export type FrozenTaxClose = FrozenSnapshot & { id: string }

export async function freezeTaxClose(
  userId: string,
  closeId: string,
  options: { createdByUserId?: string | null; isDraft?: boolean } = {},
): Promise<FrozenTaxClose> {
  const report = await buildTaxCloseReport(userId, closeId)
  const last = await prisma.closeSnapshot.findFirst({
    where: { closeId, userId }, orderBy: { revision: 'desc' }, select: { revision: true },
  })
  const revision = (last?.revision ?? 0) + 1

  const payload: SnapshotPayload = {
    scope: { closeId, taxYear: report.taxYear, workspaceId: report.workspaceId },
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

  const frozen = freezeSnapshot(payload, {
    revision,
    createdByUserId: options.createdByUserId ?? null,
    isDraft: options.isDraft ?? report.unresolvedItems.length > 0,
  })

  const row = await prisma.closeSnapshot.create({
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
