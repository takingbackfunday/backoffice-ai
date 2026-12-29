import { z } from 'zod/v4'
import {
  applyAllocation, applyMovementMatch, attestStatementPeriod, bulkAttestZeroActivityPeriods, createTaxClose, deleteTaxClose,
  getCloseStatus, getStatementPeriodDetail, listCloseSnapshots,
  listCloseTransactions, listTaxCloses, previewAllocation, proposeCloseMovements, triageTaxCloseScope, updateTaxClose, TaxCloseServiceError,
} from '@/lib/tax-close/service'
import {
  assessTaxClose, buildTaxCloseReport, freezeTaxClose, getTaxCloseSnapshot, TaxCloseReport, taxCloseExportPath,
} from '@/lib/tax-close/report'
import { id } from './finance-data'
import { withAppUrl } from './app-url'
import { summarizeReviewProgress } from '@/lib/tax-close/review-progress'
import { getReviewProgress, setReviewStage } from '@/lib/tax-close/review-progress-data'
import { previewProration } from '@/lib/tax-close/proration-service'
import { PRORATION_METHODS } from '@/lib/tax-close/proration'
import { deriveLiveReview } from '@/lib/tax-close/review-live'
import { assertStageHasNoLiveBlockers, liveReviewInput, loadLiveReview } from '@/lib/tax-close/review-live-data'
import { toLegacyProjectFields } from '@/lib/project-fields-v4'

/**
 * Opt-in rental tax-year-close tools. Default off; the MCP endpoint already
 * requires MCP_RESOURCE_URL. Read tools are available on a read-only
 * connection; writes additionally require finance:write.
 */
export function taxCloseEnabled() {
  return process.env.MCP_TAX_CLOSE_ENABLED === '1'
}

/** Phase C owner-attestation writes: dark by default on top of the tax-close flag. */
export function statementAttestationEnabled() {
  return taxCloseEnabled() && process.env.MCP_STATEMENT_ATTESTATION_ENABLED === '1'
}

const treatment = z.enum(['rent_income', 'refundable_deposit', 'expense', 'excluded', 'unresolved'])
const allocationLine = z.strictObject({
  amountCents: z.number().int().min(-1_000_000_000_000).max(1_000_000_000_000),
  treatment,
  projectId: id.nullable().optional().describe('Project (property) this portion belongs to.'),
  workspaceId: id.nullable().optional().describe('Deprecated alias for projectId.'),
  filingOwner: z.string().trim().max(200).nullable().optional(),
  tenantRef: z.string().trim().max(200).nullable().optional(),
  depositRef: z.string().trim().max(200).nullable().optional().describe('Deposit bucket this portion credits.'),
  evidenceRef: z.string().trim().max(500).nullable().optional(),
}).transform(toLegacyProjectFields)

export const listTaxClosesSchema = z.strictObject({})
const propertyOwners = z.record(id, z.string().trim().min(1).max(200)).nullable().optional()
  .describe('Per-property filing-owner defaults keyed by project ID, stored on the close. A call-time ownerMap on bulk allocation still overrides these per batch; null clears them.')
export const createTaxCloseSchema = z.strictObject({
  taxYear: z.number().int().min(2000).max(2100),
  projectId: id.nullable().optional().describe('Property (project) scope. Omit or pass null for an owner-level close.'),
  workspaceId: id.nullable().optional().describe('Deprecated alias for projectId.'),
  filingOwner: z.string().trim().max(200).nullable().optional(),
  propertyOwners,
  accountIds: z.array(id).min(1).max(100),
}).transform(toLegacyProjectFields)
export const updateTaxCloseSchema = z.strictObject({
  closeId: id,
  expectedUpdatedAt: z.iso.datetime({ precision: 3 }).describe('updatedAt from list_tax_closes or the last write; a stale value is rejected.'),
  filingOwner: z.string().trim().min(1).max(200).nullable().optional(),
  propertyOwners,
  projectId: id.nullable().optional().describe('Property (project) scope. Omit or pass null for an owner-level close.'),
  workspaceId: id.nullable().optional().describe('Deprecated alias for projectId.'),
  accountIds: z.array(id).min(1).max(100).optional(),
}).transform(toLegacyProjectFields)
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
export const previewScheduleESchema = z.strictObject({ closeId: id })
export const previewOverheadProrationSchema = z.strictObject({
  closeId: id,
  method: z.enum(PRORATION_METHODS).optional()
    .describe('Simulate this method instead of the saved policy. Omit to preview the saved policy.'),
  targetProjectIds: z.array(id).min(1).max(200).optional()
    .describe('Property (project) IDs to prorate shared overhead across.'),
  targetWorkspaceIds: z.array(id).min(1).max(200).optional()
    .describe('Deprecated alias for targetProjectIds.'),
  customWeights: z.record(z.string(), z.number().int().positive()).optional(),
  timeWeighted: z.boolean().optional(),
  includeLand: z.boolean().optional(),
}).transform(toLegacyProjectFields)
export const listCloseTransactionsSchema = z.strictObject({
  closeId: id, limit: z.number().int().min(1).max(500).optional(),
  offset: z.number().int().min(0).max(200_000).optional(),
  allocationState: z.enum(['all', 'allocated', 'unresolved']).optional()
    .describe("'unresolved' here means no active allocation set and no matched movement; use list_close_unresolved_items for the authoritative report view."),
})
export const triageTaxCloseScopeSchema = z.strictObject({
  taxYear: z.number().int().min(2000).max(2100),
})
export const listCloseUnresolvedItemsSchema = z.strictObject({
  closeId: id, limit: z.number().int().min(1).max(500).optional(), offset: z.number().int().min(0).max(200_000).optional(),
})
export const proposeCloseMovementsSchema = z.strictObject({
  closeId: id, windowDays: z.number().int().min(1).max(60).optional(),
  includeMatched: z.boolean().optional().describe('Defaults to false: legs already in a saved MovementMatch are excluded, matching preview_tax_close.movementReview.'),
})
export const listCloseSnapshotsSchema = z.strictObject({ closeId: id })
export const getStatementPeriodDetailSchema = z.strictObject({ periodId: id })
export const applyMovementMatchSchema = z.strictObject({
  closeId: id,
  expectedUpdatedAt: z.iso.datetime({ precision: 3 }).optional().describe('updatedAt from list_tax_closes or the previous write. Required to save a new match; an exact replay of an existing match writes nothing and needs no fresh revision.'),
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
export const deleteTaxCloseSchema = z.strictObject({
  closeId: id,
  force: z.boolean().optional().describe('Also delete frozen snapshots. Refused by default because snapshots are immutable evidence.'),
})
export const setCloseReviewStageSchema = z.strictObject({
  closeId: id,
  stage: z.enum(['scope', 'rent', 'expenses', 'handoff']),
  reviewed: z.boolean(),
  revision: z.number().int().min(0).optional().describe('Current review revision. A stale revision is rejected.'),
})
export const getTaxCloseWorkflowSchema = z.strictObject({ closeId: id })
export const attestStatementPeriodSchema = z.strictObject({
  periodId: id,
  kind: z.enum(['ZERO_ACTIVITY', 'CLOSED_ACCOUNT', 'BALANCE_DECLARED']),
  openingBalanceCents: z.number().int().min(-1_000_000_000_000).max(1_000_000_000_000).optional()
    .describe('Required for BALANCE_DECLARED: balance read from the owner\'s statement.'),
  closingBalanceCents: z.number().int().min(-1_000_000_000_000).max(1_000_000_000_000).optional()
    .describe('Required for BALANCE_DECLARED: must equal opening + ledger activity for the month, to the cent.'),
  note: z.string().trim().min(3).max(500).describe('Owner-stated source, e.g. "Confirmed zero activity from Dec 2025 statement" or "Account closed in 2024".'),
})
export const bulkAttestZeroActivityPeriodsSchema = z.strictObject({
  closeId: id,
  accountIds: z.array(id).min(1).max(50),
  kind: z.enum(['ZERO_ACTIVITY', 'CLOSED_ACCOUNT']),
  note: z.string().trim().min(3).max(500).describe('One shared owner-stated note copied to every attested period in the batch.'),
})

export const listTaxClosesTool = async (userId: string, input: z.infer<typeof listTaxClosesSchema>) => {
  void input
  return { items: await listTaxCloses(userId), nextPage: null }
}

export const createTaxCloseTool = (userId: string, input: z.infer<typeof createTaxCloseSchema>) =>
  createTaxClose(userId, input)

export const updateTaxCloseTool = (userId: string, input: z.infer<typeof updateTaxCloseSchema>) =>
  updateTaxClose(userId, input)

export const getCloseStatusTool = (userId: string, input: z.infer<typeof getCloseStatusSchema>) =>
  getCloseStatus(userId, input.closeId)

export async function getCloseReviewProgressTool(userId: string, input: z.infer<typeof getCloseStatusSchema>) {
  const { state } = await getReviewProgress(userId, input.closeId)
  return { closeId: input.closeId, ...summarizeReviewProgress(state) }
}

/**
 * Mark one saved checklist stage reviewed or reopened. The saved checklist
 * records human review; the live books can still block a sign-off. Marking a
 * stage reviewed is refused while the assessment still reports a live blocker
 * for it, and `setReviewStage` independently refuses saved pending items and a
 * stale revision.
 */
export async function setCloseReviewStageTool(userId: string, input: z.infer<typeof setCloseReviewStageSchema>) {
  if (input.reviewed) {
    assertStageHasNoLiveBlockers(await loadLiveReview(userId, input.closeId), input.stage)
  }
  return setReviewStage(userId, input.closeId, {
    stage: input.stage, reviewed: input.reviewed, revision: input.revision,
  })
}

export const deleteTaxCloseTool = (userId: string, input: z.infer<typeof deleteTaxCloseSchema>) =>
  deleteTaxClose(userId, input.closeId, { force: input.force })

export const listCloseTransactionsTool = async (userId: string, input: z.infer<typeof listCloseTransactionsSchema>) =>
  listCloseTransactions(userId, input.closeId, {
    limit: input.limit ?? 100, offset: input.offset ?? 0, allocationState: input.allocationState ?? 'all',
  })

export const triageTaxCloseScopeTool = (userId: string, input: z.infer<typeof triageTaxCloseScopeSchema>) =>
  triageTaxCloseScope(userId, input.taxYear)

export const listCloseUnresolvedItemsTool = async (userId: string, input: z.infer<typeof listCloseUnresolvedItemsSchema>) => {
  const limit = input.limit ?? 100
  const offset = input.offset ?? 0
  const report = await buildTaxCloseReport(userId, input.closeId)
  const items = report.unresolvedItems.slice(offset, offset + limit)
  const totalCount = report.unresolvedItems.length
  const nextOffset = offset + items.length < totalCount ? offset + limit : null
  return { items, count: items.length, totalCount, limit, offset, nextOffset, truncated: nextOffset !== null }
}

export const proposeCloseMovementsTool = async (userId: string, input: z.infer<typeof proposeCloseMovementsSchema>) => {
  const result = await proposeCloseMovements(userId, input.closeId, input.windowDays ?? 5, {
    includeMatched: input.includeMatched ?? false,
  })
  // Keep the published MCP output contract unchanged while the owner UI uses
  // the enriched service response (R2-v1).
  return {
    matches: result.matches.map(({ kind, fromTransactionId, toTransactionId, matchedCents, remainderCents }) => ({
      kind, fromTransactionId, toTransactionId, matchedCents, remainderCents,
    })),
    unmatchedTransactionIds: result.unmatchedTransactionIds,
    alreadyMatchedPairCount: result.alreadyMatchedPairCount,
  }
}

export const listCloseSnapshotsTool = async (userId: string, input: z.infer<typeof listCloseSnapshotsSchema>) => {
  const items = await listCloseSnapshots(userId, input.closeId)
  return { items, nextPage: null }
}

export async function getStatementPeriodDetailTool(userId: string, input: z.infer<typeof getStatementPeriodDetailSchema>) {
  const detail = await getStatementPeriodDetail(userId, input.periodId)
  // F4: `sourceChecks` is owner-UI only — explicitly strip it (and with it
  // any source-only memo text) so no bank-check data leaks into MCP. The
  // formal preview/status fields are returned untouched.
  const { sourceChecks: _sourceChecks, ...rest } = detail
  void _sourceChecks
  return rest
}

export const attestStatementPeriodTool = (userId: string, input: z.infer<typeof attestStatementPeriodSchema>) =>
  attestStatementPeriod(userId, { ...input, attestedVia: 'MCP' })

export const bulkAttestZeroActivityPeriodsTool = (userId: string, input: z.infer<typeof bulkAttestZeroActivityPeriodsSchema>) =>
  bulkAttestZeroActivityPeriods(userId, { ...input, attestedVia: 'MCP' })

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
    ...(report.sharedOverheadTotals ? { sharedOverheadTotals: report.sharedOverheadTotals } : {}),
    depositBalances: report.depositBalances,
    ...(report.nonCashAdjustments ? { nonCashAdjustments: report.nonCashAdjustments } : {}),
    ...(report.depositUnsubstantiatedCount ? { depositUnsubstantiatedCount: report.depositUnsubstantiatedCount } : {}),
    ...(report.taxWarnings ? { taxWarnings: report.taxWarnings } : {}),
    scheduleE: report.scheduleE,
    ...(report.prorationSchedule ? { prorationSchedule: report.prorationSchedule } : {}),
    candidateTaxLines: report.candidateTaxLines,
    unresolvedItems: report.unresolvedItems.slice(0, limit),
    unresolvedCount: report.unresolvedItems.length,
  }
}

export async function previewTaxCloseTool(userId: string, input: z.infer<typeof previewTaxCloseSchema>) {
  const { report, ...assessment } = await assessTaxClose(userId, input.closeId)
  return { ...summarizeTaxClose(report), ...assessment }
}

/** Per-property IRS Schedule E Lines 3–21 workpaper (candidate; preparer verifies). */
export async function previewScheduleETool(userId: string, input: z.infer<typeof previewScheduleESchema>) {
  const report = await buildTaxCloseReport(userId, input.closeId)
  return {
    closeId: report.closeId,
    taxYear: report.taxYear,
    scheduleE: report.scheduleE,
    ...(report.prorationSchedule ? { prorationSchedule: report.prorationSchedule } : {}),
  }
}

/**
 * Simulate shared-overhead proration (saved policy or an ad-hoc method)
 * without writing. Saving a policy stays app-only.
 */
export async function previewOverheadProrationTool(
  userId: string,
  input: z.infer<typeof previewOverheadProrationSchema>,
) {
  const override = input.method
    ? {
        method: input.method,
        targetWorkspaceIds: input.targetWorkspaceIds ?? [],
        customWeights: input.customWeights ?? null,
        timeWeighted: input.timeWeighted,
        includeLand: input.includeLand,
      }
    : undefined
  const { policy, result, error } = await previewProration(userId, input.closeId, override)
  return { closeId: input.closeId, policy, result, error }
}

/**
 * One guided view for a tax-close handoff: saved checklist progress, live
 * per-stage blockers, readiness, and the prioritized next actions. The saved
 * checklist records human review; live blockers always reflect the books.
 */
export async function getTaxCloseWorkflowTool(userId: string, input: z.infer<typeof getTaxCloseWorkflowSchema>) {
  const [assessment, progress, snapshots] = await Promise.all([
    assessTaxClose(userId, input.closeId),
    getReviewProgress(userId, input.closeId),
    listCloseSnapshots(userId, input.closeId),
  ])
  const { report, nextActions, priorityStatementAccount, movementReview, projectedSummary } = assessment
  const saved = summarizeReviewProgress(progress.state)
  const live = deriveLiveReview(liveReviewInput(assessment, snapshots.length))
  // Phase C: unreconciled excludes owner-attested months, which are reported
  // separately so the CPA disclosure is always explicit.
  const unreconciledPeriods = report.reconciliation.periods
    .filter(period => period.status !== 'reconciled' && period.status !== 'owner_attested').length
  const ownerAttestedPeriods = report.reconciliation.counts.owner_attested
  return {
    closeId: input.closeId,
    taxYear: report.taxYear,
    status: report.reconciliation.status,
    readiness: {
      readyForHandoff: live.readyForHandoff,
      unresolvedCount: report.unresolvedItems.length,
      unreconciledPeriods,
      ownerAttestedPeriods,
      candidateIncomeCents: report.candidateTaxLines.rentIncomeCents,
      candidateExpenseCents: report.candidateTaxLines.expenseCents,
      snapshotCount: snapshots.length,
      latestSnapshot: snapshots[0] ?? null,
    },
    saved: { revision: progress.revision, ...saved },
    live,
    nextActions,
    priorityStatementAccount,
    ...(report.taxWarnings ? { taxWarnings: report.taxWarnings } : {}),
    ...(projectedSummary ? { projectedSummary } : {}),
    movementReview: {
      proposedCount: movementReview.proposedCount,
      refundLabelConflictCount: movementReview.refundLabelConflictCount,
    },
  }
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
    appUrl: withAppUrl(taxCloseExportPath(frozen.id)),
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
    appUrl: withAppUrl(taxCloseExportPath(snapshot.id)),
    totals: snapshot.totals,
  }
}

export { TaxCloseServiceError }
