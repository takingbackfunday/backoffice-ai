import { z } from 'zod/v4'
import {
  applyAllocation, applyMovementMatch, createTaxClose, getCloseStatus, getStatementPeriodDetail, listCloseSnapshots,
  listCloseTransactions, listTaxCloses, previewAllocation, proposeCloseMovements, TaxCloseServiceError,
} from '@/lib/tax-close/service'
import {
  assessTaxClose, freezeTaxClose, getTaxCloseSnapshot, TaxCloseReport, taxCloseExportPath,
} from '@/lib/tax-close/report'
import { id } from './finance-data'
import { summarizeReviewProgress } from '@/lib/tax-close/review-progress'
import { getReviewProgress } from '@/lib/tax-close/review-progress-data'

/**
 * Opt-in rental tax-year-close tools. Default off; the MCP endpoint already
 * requires MCP_RESOURCE_URL. Read tools are available on a read-only
 * connection; writes additionally require finance:write.
 */
export function taxCloseEnabled() {
  return process.env.MCP_TAX_CLOSE_ENABLED === '1'
}

const treatment = z.enum(['rent_income', 'refundable_deposit', 'expense', 'excluded', 'unresolved'])
const allocationLine = z.strictObject({
  amountCents: z.number().int().min(-1_000_000_000_000).max(1_000_000_000_000),
  treatment,
  workspaceId: id.nullable().optional().describe('Project (property) this portion belongs to.'),
  filingOwner: z.string().trim().max(200).nullable().optional(),
  tenantRef: z.string().trim().max(200).nullable().optional(),
  depositRef: z.string().trim().max(200).nullable().optional().describe('Deposit bucket this portion credits.'),
  evidenceRef: z.string().trim().max(500).nullable().optional(),
})

export const listTaxClosesSchema = z.strictObject({})
export const createTaxCloseSchema = z.strictObject({
  taxYear: z.number().int().min(2000).max(2100),
  workspaceId: id.nullable().optional().describe('Property (project) scope. Omit or pass null for an owner-level close.'),
  filingOwner: z.string().trim().max(200).nullable().optional(),
  accountIds: z.array(id).min(1).max(100),
})
export const getCloseStatusSchema = z.strictObject({ closeId: id })
export const previewAllocationSchema = z.strictObject({
  closeId: id, transactionId: id, lines: z.array(allocationLine).min(1).max(50),
})
export const applyAllocationSchema = z.strictObject({
  closeId: id, transactionId: id, lines: z.array(allocationLine).min(1).max(50),
  expectedRevision: z.number().int().min(0).describe('Revision returned by preview_allocation; a stale value is rejected.'),
  idempotencyKey: z.string().trim().min(1).max(200).describe('Unique per intended change; a repeat returns the applied set.'),
})
export const previewTaxCloseSchema = z.strictObject({ closeId: id })
export const listCloseTransactionsSchema = z.strictObject({
  closeId: id, limit: z.number().int().min(1).max(500).optional(),
})
export const proposeCloseMovementsSchema = z.strictObject({
  closeId: id, windowDays: z.number().int().min(1).max(60).optional(),
})
export const listCloseSnapshotsSchema = z.strictObject({ closeId: id })
export const getStatementPeriodDetailSchema = z.strictObject({ periodId: id })
export const applyMovementMatchSchema = z.strictObject({
  closeId: id,
  kind: z.enum(['TRANSFER', 'CARD_SETTLEMENT']),
  fromTransactionId: id,
  toTransactionId: id,
  matchedCents: z.number().int().min(1).max(1_000_000_000_000),
  remainderCents: z.number().int().min(-1_000_000_000_000).max(1_000_000_000_000).optional(),
  idempotencyKey: z.string().trim().min(1).max(200).describe('Unique per intended match; a retry of the same match returns the applied row.'),
})
export const freezeTaxCloseSchema = z.strictObject({
  closeId: id, isDraft: z.boolean().optional().describe('Defaults to true. Final approval is app-only; false is rejected.'),
})
export const exportTaxCloseSchema = z.strictObject({ snapshotId: id })

export const listTaxClosesTool = async (userId: string, input: z.infer<typeof listTaxClosesSchema>) => {
  void input
  return { items: await listTaxCloses(userId), nextPage: null }
}

export const createTaxCloseTool = (userId: string, input: z.infer<typeof createTaxCloseSchema>) =>
  createTaxClose(userId, input)

export const getCloseStatusTool = (userId: string, input: z.infer<typeof getCloseStatusSchema>) =>
  getCloseStatus(userId, input.closeId)

export async function getCloseReviewProgressTool(userId: string, input: z.infer<typeof getCloseStatusSchema>) {
  const { state } = await getReviewProgress(userId, input.closeId)
  return { closeId: input.closeId, ...summarizeReviewProgress(state) }
}

export const listCloseTransactionsTool = async (userId: string, input: z.infer<typeof listCloseTransactionsSchema>) => {
  const limit = input.limit ?? 500
  const items = await listCloseTransactions(userId, input.closeId, limit)
  return { items, count: items.length, limit, truncated: items.length === limit }
}

export const proposeCloseMovementsTool = (userId: string, input: z.infer<typeof proposeCloseMovementsSchema>) =>
  proposeCloseMovements(userId, input.closeId, input.windowDays ?? 5)

export const listCloseSnapshotsTool = async (userId: string, input: z.infer<typeof listCloseSnapshotsSchema>) => {
  const items = await listCloseSnapshots(userId, input.closeId)
  return { items, nextPage: null }
}

export const getStatementPeriodDetailTool = (userId: string, input: z.infer<typeof getStatementPeriodDetailSchema>) =>
  getStatementPeriodDetail(userId, input.periodId)

export const applyMovementMatchTool = (userId: string, input: z.infer<typeof applyMovementMatchSchema>) =>
  applyMovementMatch(userId, input)

export const previewAllocationTool = (userId: string, input: z.infer<typeof previewAllocationSchema>) =>
  previewAllocation(userId, input)

export const applyAllocationTool = (userId: string, input: z.infer<typeof applyAllocationSchema>) =>
  applyAllocation(userId, input)

/** A bounded summary of the report: unresolved items are capped, never dropped. */
export function summarizeTaxClose(report: TaxCloseReport, limit = 100) {
  return {
    closeId: report.closeId,
    taxYear: report.taxYear,
    workspaceId: report.workspaceId,
    generatedAt: report.generatedAt,
    reconciliation: report.reconciliation,
    bridge: report.bridge,
    propertyTotals: report.propertyTotals,
    depositBalances: report.depositBalances,
    candidateTaxLines: report.candidateTaxLines,
    unresolvedItems: report.unresolvedItems.slice(0, limit),
    unresolvedCount: report.unresolvedItems.length,
  }
}

export async function previewTaxCloseTool(userId: string, input: z.infer<typeof previewTaxCloseSchema>) {
  const { report, ...assessment } = await assessTaxClose(userId, input.closeId)
  return { ...summarizeTaxClose(report), ...assessment }
}

export async function freezeTaxCloseTool(userId: string, input: z.infer<typeof freezeTaxCloseSchema>, createdByUserId: string | null) {
  const frozen = await freezeTaxClose(userId, input.closeId, { createdByUserId, isDraft: input.isDraft })
  return {
    snapshotId: frozen.id,
    revision: frozen.revision,
    contentHash: frozen.contentHash,
    isDraft: frozen.isDraft,
    taxMapVersion: frozen.taxMapVersion,
    createdAt: frozen.createdAt,
    downloadPath: taxCloseExportPath(frozen.id),
  }
}

export async function exportTaxCloseTool(userId: string, input: z.infer<typeof exportTaxCloseSchema>) {
  const snapshot = await getTaxCloseSnapshot(userId, input.snapshotId)
  return {
    snapshotId: snapshot.id,
    revision: snapshot.revision,
    contentHash: snapshot.contentHash,
    isDraft: snapshot.isDraft,
    taxMapVersion: snapshot.taxMapVersion,
    createdAt: snapshot.createdAt.toISOString(),
    downloadPath: taxCloseExportPath(snapshot.id),
    totals: snapshot.totals,
  }
}

export { TaxCloseServiceError }
