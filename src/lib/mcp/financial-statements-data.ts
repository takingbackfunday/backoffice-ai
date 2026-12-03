/**
 * Interim financial statements — MCP tools, behind
 * `FINANCIAL_STATEMENTS_ENABLED` (plus the optional owner allow-list).
 *
 * Reads return readiness, statements and schedules with **fixed-2 string**
 * amounts; raw ledger rows stay in `list_transactions`. Writes require
 * `finance:write`. Freeze is draft-only. Issuing is app-only and this module
 * can never issue.
 */

import { z } from 'zod/v4'
import { financialStatementsEnabled } from '@/lib/financial-statements/config'
import { centsToString, STATEMENT_STEPS } from '@/lib/financial-statements/types'
import type { StatementsPreview } from '@/lib/financial-statements/types'
import {
  financialStatements, FinancialStatementsError, STATEMENTS_EXPORT_PATH,
  type PreviewResult, type StatementSetSummary,
} from '@/lib/financial-statements/service'
import { id } from './finance-data'

function assertEnabled(userId: string) {
  if (!financialStatementsEnabled(userId)) throw new FinancialStatementsError('Record not found.', 404)
}

/** Every `*Cents` field becomes a fixed-2 string, at any nesting depth. */
function centsToFixedStrings(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(centsToFixedStrings)
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [key, entry] of Object.entries(value)) {
      out[key] = key.endsWith('Cents') && typeof entry === 'number' ? centsToString(entry) : centsToFixedStrings(entry)
    }
    return out
  }
  return value
}

const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}

function summarizeSet(set: StatementSetSummary) {
  return {
    id: set.id, entityName: set.entityName, basis: set.basis, fiscalYear: set.fiscalYear,
    asOfDate: set.asOfDate, currency: set.currency, accountIds: set.accountIds,
    personalWorkspaceIds: set.personalWorkspaceIds, comparatives: set.comparatives,
    includeDepreciation: set.includeDepreciation, status: set.status,
    latestRevision: set.latestRevision, updatedAt: set.updatedAt,
  }
}

const comparatives = z.array(z.enum(['PRIOR_YTD', 'PRIOR_FY'])).max(2)

export const listFinancialStatementSetsSchema = z.strictObject({})

export const previewFinancialStatementsSchema = z.strictObject({
  setId: id.describe('Statement set ID from list_financial_statement_sets.'),
})

export const listBalanceAnchorsSchema = z.strictObject({
  accountIds: z.array(id).min(1).max(200).optional().describe('Limit to these owned accounts.'),
})

export const listDebtsSchema = z.strictObject({})
export const listBalanceItemsSchema = z.strictObject({})

export const createFinancialStatementSetSchema = z.strictObject({
  entityName: z.string().trim().min(1).max(200)
    .describe('The entity name exactly as it appears on the loan application. Owner-stated; never infer it from ledger labels.'),
  basis: z.enum(['CASH']).optional(),
  fiscalYear: z.number().int().min(2000).max(2100),
  asOfDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).describe('A month-end inside the fiscal year.'),
  accountIds: z.array(id).min(1).max(200),
  personalWorkspaceIds: z.array(id).max(200).optional()
    .describe('Projects the owner says are personal/owner. Only owner-stated; their rows go to equity, never the P&L.'),
  comparatives: comparatives.optional(),
  includeDepreciation: z.boolean().optional(),
  idempotencyKey: z.string().trim().min(1).max(200).optional()
    .describe('Optional. A retry with the same entity, year and as-of date returns the existing set instead of creating a duplicate.'),
})

export const updateFinancialStatementSetSchema = z.strictObject({
  setId: id,
  entityName: z.string().trim().min(1).max(200).optional(),
  fiscalYear: z.number().int().min(2000).max(2100).optional(),
  asOfDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  accountIds: z.array(id).min(1).max(200).optional(),
  personalWorkspaceIds: z.array(id).max(200).optional(),
  comparatives: comparatives.optional(),
  includeDepreciation: z.boolean().optional(),
  expectedUpdatedAt: z.string().optional()
    .describe('updatedAt from the last read; a stale value is rejected with 409.'),
})

export const freezeFinancialStatementsSchema = z.strictObject({
  setId: id,
  isDraft: z.boolean().optional().describe('Defaults to true. Final issue is app-only; false is rejected.'),
})

export const exportFinancialStatementsSchema = z.strictObject({
  snapshotId: id.describe('Snapshot ID from freeze_financial_statements or list_financial_statement_sets.'),
})

export async function listFinancialStatementSetsTool(userId: string) {
  assertEnabled(userId)
  const sets = await financialStatements.listSets(userId)
  return { items: sets.map(summarizeSet), nextPage: null }
}

export function summarizeStatementsPreview(result: PreviewResult) {
  const preview: StatementsPreview = result.preview
  const bucketTotals = Object.fromEntries(
    Object.entries(preview.bucketTotals).map(([bucket, cents]) => [bucket, centsToString(cents)]),
  )
  return centsToFixedStrings({
    setId: result.set.id,
    entityName: result.set.entityName,
    basis: result.set.basis,
    fiscalYear: result.set.fiscalYear,
    asOfDate: result.set.asOfDate,
    currency: result.set.currency,
    status: result.set.status,
    latestRevision: result.set.latestRevision,
    ready: preview.readiness.ready,
    steps: STATEMENT_STEPS.map(step => ({
      step,
      blockers: preview.readiness.steps[step].blockers,
      warnings: preview.readiness.steps[step].warnings,
      nextActionCount: preview.readiness.nextActions.filter(action => action.step === step).length,
    })),
    nextActions: preview.readiness.nextActions,
    incomeStatement: preview.incomeStatement,
    balanceSheet: preview.balanceSheet,
    debtSchedule: preview.balanceSheet.debts,
    differenceAttribution: preview.balanceSheet.attribution,
    scope: preview.scope,
    bucketTotals,
    grossActivityCents: preview.grossActivityCents,
  }) as Record<string, unknown>
}

export async function previewFinancialStatementsTool(userId: string, input: z.infer<typeof previewFinancialStatementsSchema>) {
  assertEnabled(userId)
  const result = await financialStatements.previewStatements(userId, input.setId)
  return summarizeStatementsPreview(result)
}

export async function listBalanceAnchorsTool(userId: string, input: z.infer<typeof listBalanceAnchorsSchema>) {
  assertEnabled(userId)
  const anchors = await financialStatements.listAnchors(userId, input.accountIds)
  return {
    items: anchors.map(anchor => {
      const { balanceCents, ...rest } = anchor
      return { ...rest, balance: centsToString(balanceCents) }
    }),
    nextPage: null,
  }
}

export async function listDebtsTool(userId: string) {
  assertEnabled(userId)
  const debts = await financialStatements.listDebts(userId)
  return {
    items: debts.map(debt => centsToFixedStrings(debt)),
    nextPage: null,
  }
}

export async function listBalanceItemsTool(userId: string) {
  assertEnabled(userId)
  const items = await financialStatements.listItems(userId)
  return {
    items: items.map(item => {
      const { amountCents, ...rest } = item
      return { ...rest, amount: centsToString(amountCents) }
    }),
    nextPage: null,
  }
}

/**
 * Create a set idempotently by natural key (entity, fiscal year, as-of date):
 * a retry cannot create a duplicate. Entity name and personal projects must be
 * owner-stated.
 */
export async function createFinancialStatementSetTool(userId: string, input: z.infer<typeof createFinancialStatementSetSchema>) {
  assertEnabled(userId)
  const existing = (await financialStatements.listSets(userId)).find(set =>
    set.entityName === input.entityName.trim() && set.fiscalYear === input.fiscalYear && set.asOfDate === input.asOfDate)
  if (existing) return { ...summarizeSet(existing), idempotent: true }
  const created = await financialStatements.createSet(userId, input)
  return { ...summarizeSet(created), idempotent: false }
}

export async function updateFinancialStatementSetTool(userId: string, input: z.infer<typeof updateFinancialStatementSetSchema>) {
  assertEnabled(userId)
  if (input.expectedUpdatedAt) {
    const current = await financialStatements.getSet(userId, input.setId)
    if (current.updatedAt !== input.expectedUpdatedAt) {
      throw new FinancialStatementsError('The set changed after it was read. Reload it and try again.', 409)
    }
  }
  const { setId, expectedUpdatedAt, ...changes } = input
  void expectedUpdatedAt
  const updated = await financialStatements.updateSet(userId, setId, changes)
  return summarizeSet(updated)
}

export async function freezeFinancialStatementsTool(userId: string, input: z.infer<typeof freezeFinancialStatementsSchema>) {
  assertEnabled(userId)
  const frozen = await financialStatements.freezeStatements(userId, input.setId, { createdByUserId: userId, isDraft: input.isDraft })
  return {
    snapshotId: frozen.id,
    revision: frozen.revision,
    contentHash: frozen.contentHash,
    isDraft: frozen.isDraft,
    createdAt: frozen.createdAt,
    downloadPath: frozen.downloadPath,
  }
}

/** Totals and the relative path only; the agent never fetches the file. */
export async function exportFinancialStatementsTool(userId: string, input: z.infer<typeof exportFinancialStatementsSchema>) {
  assertEnabled(userId)
  const snapshot = await financialStatements.getSnapshot(userId, input.snapshotId)
  const payload = asRecord(snapshot.payload)
  const statement = asRecord(payload.incomeStatement)
  const sheet = asRecord(payload.balanceSheet)
  const sum = (value: unknown) => (Array.isArray(value) ? value : []).reduce<number>((total, entry) => total + Number(asRecord(entry).amountCents ?? 0), 0)
  return {
    snapshotId: snapshot.id,
    revision: snapshot.revision,
    contentHash: snapshot.contentHash,
    isDraft: snapshot.isDraft,
    createdAt: snapshot.createdAt.toISOString(),
    downloadPath: `${STATEMENTS_EXPORT_PATH}?snapshotId=${encodeURIComponent(snapshot.id)}&format=pdf`,
    totals: {
      revenue: centsToString(sum(statement.revenue)),
      operatingExpenses: centsToString(sum(statement.operatingExpenses)),
      netIncome: centsToString(Number(statement.netIncomeCents ?? 0)),
      totalAssets: centsToString(Number(sheet.totalAssetsCents ?? 0)),
      totalLiabilities: centsToString(Number(sheet.totalLiabilitiesCents ?? 0)),
      netAssets: centsToString(Number(sheet.netAssetsCents ?? 0)),
      debtScheduleTotal: centsToString(Number(sheet.scheduleTotalCents ?? 0)),
      unreconciledDifference: centsToString(Number(sheet.unreconciledDifferenceCents ?? 0)),
    },
  }
}

export { FinancialStatementsError }
