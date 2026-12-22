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
import { money, toCents } from '@/lib/money'
import { financialStatementsEnabled } from '@/lib/financial-statements/config'
import { centsToString, STATEMENT_STEPS } from '@/lib/financial-statements/types'
import type { StatementsPreview } from '@/lib/financial-statements/types'
import {
  financialStatements, FinancialStatementsError, STATEMENTS_EXPORT_PATH,
  type AnchorInput, type BalanceItemDto, type DebtDto, type DebtInputDto, type PreviewResult, type StatementSetSummary,
} from '@/lib/financial-statements/service'
import { id, signedAmount } from './finance-data'
import { withAppUrl } from './app-url'
import { toLegacyProjectFields } from '@/lib/project-fields-v4'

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

/** Anchors and debt balances: `balanceCents` → fixed-2 `balance`. */
function balanceToWire<T extends { balanceCents: number }>(record: T) {
  const { balanceCents, ...rest } = record
  return { ...rest, balance: centsToString(balanceCents) }
}

/** Debts: cents numbers → fixed-2 strings under the contract's key names. */
function debtToWire(debt: DebtDto) {
  const { originalAmountCents, monthlyPaymentCents, balances, ...rest } = debt
  return {
    ...rest,
    originalAmount: originalAmountCents === null ? null : centsToString(originalAmountCents),
    monthlyPayment: monthlyPaymentCents === null ? null : centsToString(monthlyPaymentCents),
    balances: balances.map(balance => balanceToWire(balance)),
  }
}

/** Balance items: `amountCents` → fixed-2 `amount`. */
function itemToWire<T extends { amountCents: number }>(record: T) {
  const { amountCents, ...rest } = record
  return { ...rest, amount: centsToString(amountCents) }
}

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
  personalProjectIds: z.array(id).max(200).optional()
    .describe('Projects the owner says are personal/owner. Only owner-stated; their rows go to equity, never the P&L.'),
  personalWorkspaceIds: z.array(id).max(200).optional()
    .describe('Deprecated alias for personalProjectIds.'),
  comparatives: comparatives.optional(),
  includeDepreciation: z.boolean().optional(),
  idempotencyKey: z.string().trim().min(1).max(200).optional()
    .describe('Optional. A retry with the same entity, year and as-of date returns the existing set instead of creating a duplicate.'),
}).transform(toLegacyProjectFields)

export const updateFinancialStatementSetSchema = z.strictObject({
  setId: id,
  entityName: z.string().trim().min(1).max(200).optional(),
  fiscalYear: z.number().int().min(2000).max(2100).optional(),
  asOfDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  accountIds: z.array(id).min(1).max(200).optional(),
  personalProjectIds: z.array(id).max(200).optional()
    .describe('Projects the owner says are personal/owner. Only owner-stated; their rows go to equity, never the P&L.'),
  personalWorkspaceIds: z.array(id).max(200).optional()
    .describe('Deprecated alias for personalProjectIds.'),
  comparatives: comparatives.optional(),
  includeDepreciation: z.boolean().optional(),
  expectedUpdatedAt: z.string().optional()
    .describe('updatedAt from the last read; a stale value is rejected with 409.'),
}).transform(toLegacyProjectFields)

export const freezeFinancialStatementsSchema = z.strictObject({
  setId: id,
  isDraft: z.boolean().optional().describe('Defaults to true. Final issue is app-only; false is rejected.'),
})

export const exportFinancialStatementsSchema = z.strictObject({
  snapshotId: id.describe('Snapshot ID from freeze_financial_statements or list_financial_statement_sets.'),
})

// ── Phase 2 writes: anchors, debts and balance items ───────────────────────
// Mirrors the app's /api/finance routes; amounts are decimal strings. Balances
// entered through the agent are recorded with owner-declared provenance —
// statement-entered evidence stays in the app.

const dayString = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
const unsignedAmount = z.string().regex(/^\d{1,10}(?:\.\d{1,2})?$/)
const debtKind = z.enum(['MORTGAGE', 'HELOC', 'TERM_LOAN', 'LINE_OF_CREDIT', 'VEHICLE', 'EQUIPMENT', 'OWNER_LOAN', 'OTHER'])
const debtStatus = z.enum(['CURRENT', 'PAST_DUE', 'PAID_OFF'])
const itemKind = z.enum(['FIXED_ASSET_COST', 'IMPROVEMENTS', 'ACCUMULATED_DEPRECIATION', 'OTHER_ASSET', 'OTHER_LIABILITY'])
const evidenceField = z.string().max(500).nullable().optional()
  .describe('Optional source note, e.g. "Nov 2026 statement". No long digit runs.')

export const createBalanceAnchorSchema = z.strictObject({
  accountId: id.describe('Owned account ID from list_accounts.'),
  date: dayString.describe('Balance date: the account balance at the END of this UTC day.'),
  balance: signedAmount.describe('Signed decimal string, e.g. "1234.56"; a card with an amount owed is negative.'),
  evidence: evidenceField,
})
export const updateBalanceAnchorSchema = z.strictObject({
  id,
  date: dayString.optional(),
  balance: signedAmount.optional(),
  evidence: evidenceField,
})
export const deleteBalanceAnchorSchema = z.strictObject({ id })

export const createDebtSchema = z.strictObject({
  creditor: z.string().trim().min(1).max(200),
  kind: debtKind,
  projectId: id.nullable().optional().describe('Owned property/project ID when the debt is tied to one.'),
  workspaceId: id.nullable().optional().describe('Deprecated alias for projectId.'),
  currency: z.string().regex(/^[A-Z]{3}$/).optional(),
  originalAmount: unsignedAmount.nullable().optional().describe('Decimal string, e.g. "250000.00".'),
  originationDate: dayString.nullable().optional(),
  interestRatePct: z.number().min(0).max(100).nullable().optional(),
  monthlyPayment: unsignedAmount.nullable().optional().describe('Decimal string, e.g. "1200.00".'),
  maturityDate: dayString.nullable().optional(),
  collateral: z.string().trim().max(200).nullable().optional(),
  status: debtStatus.optional(),
  toBeRefinanced: z.boolean().optional(),
}).transform(toLegacyProjectFields)
export const updateDebtSchema = z.strictObject({
  id,
  creditor: z.string().trim().min(1).max(200).optional(),
  kind: debtKind.optional(),
  projectId: id.nullable().optional().describe('Owned property/project ID when the debt is tied to one.'),
  workspaceId: id.nullable().optional().describe('Deprecated alias for projectId.'),
  currency: z.string().regex(/^[A-Z]{3}$/).optional(),
  originalAmount: unsignedAmount.nullable().optional(),
  originationDate: dayString.nullable().optional(),
  interestRatePct: z.number().min(0).max(100).nullable().optional(),
  monthlyPayment: unsignedAmount.nullable().optional(),
  maturityDate: dayString.nullable().optional(),
  collateral: z.string().trim().max(200).nullable().optional(),
  status: debtStatus.optional(),
  toBeRefinanced: z.boolean().optional(),
}).transform(toLegacyProjectFields)
export const deleteDebtSchema = z.strictObject({ id })
export const createDebtBalanceSchema = z.strictObject({
  debtId: id,
  date: dayString,
  balance: unsignedAmount.describe('Non-negative decimal string, e.g. "185000.00".'),
  evidence: evidenceField,
})
export const deleteDebtBalanceSchema = z.strictObject({ debtId: id, balanceId: id })

export const createBalanceItemSchema = z.strictObject({
  kind: itemKind,
  label: z.string().trim().min(1).max(200).describe('e.g. "Rockbluff purchase price" or "2025 Form 4562 depreciation".'),
  date: dayString,
  amount: unsignedAmount.describe('Non-negative decimal string, e.g. "250000.00".'),
  projectId: id.nullable().optional().describe('Owned property ID when the item belongs to one property.'),
  workspaceId: id.nullable().optional().describe('Deprecated alias for projectId.'),
  evidence: evidenceField,
}).transform(toLegacyProjectFields)
export const updateBalanceItemSchema = z.strictObject({
  id,
  kind: itemKind.optional(),
  label: z.string().trim().min(1).max(200).optional(),
  date: dayString.optional(),
  amount: unsignedAmount.optional(),
  projectId: id.nullable().optional().describe('Owned property ID when the item belongs to one property.'),
  workspaceId: id.nullable().optional().describe('Deprecated alias for projectId.'),
  evidence: evidenceField,
}).transform(toLegacyProjectFields)
export const deleteBalanceItemSchema = z.strictObject({ id })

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
  const summary = centsToFixedStrings({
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
    scopeDisclosure: preview.scopeDisclosure,
    bucketTotals,
    grossActivityCents: preview.grossActivityCents,
    ...(preview.comparatives ? { comparatives: preview.comparatives } : {}),
  }) as Record<string, unknown>
  return { ...summary, ...(result.taxWarnings ? { taxWarnings: result.taxWarnings } : {}) }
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
    items: debts.map(debt => debtToWire(debt)),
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
    appUrl: frozen.appUrl ?? withAppUrl(frozen.downloadPath),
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
  const downloadPath = `${STATEMENTS_EXPORT_PATH}?snapshotId=${encodeURIComponent(snapshot.id)}&format=pdf`
  return {
    snapshotId: snapshot.id,
    revision: snapshot.revision,
    contentHash: snapshot.contentHash,
    isDraft: snapshot.isDraft,
    createdAt: snapshot.createdAt.toISOString(),
    downloadPath,
    appUrl: withAppUrl(downloadPath),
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

// ── Phase 2 write tools ───────────────────────────────────────────────────

const amountToCents = (value: string): number => toCents(money(value))

export async function createBalanceAnchorTool(userId: string, input: z.infer<typeof createBalanceAnchorSchema>) {
  assertEnabled(userId)
  return balanceToWire(await financialStatements.createAnchor(userId, {
    accountId: input.accountId, date: input.date, balanceCents: amountToCents(input.balance),
    source: 'OWNER_DECLARED', evidence: input.evidence,
  }))
}

export async function updateBalanceAnchorTool(userId: string, input: z.infer<typeof updateBalanceAnchorSchema>) {
  assertEnabled(userId)
  const changes: Partial<AnchorInput> = {}
  if (input.date !== undefined) changes.date = input.date
  if (input.balance !== undefined) changes.balanceCents = amountToCents(input.balance)
  if (input.evidence !== undefined) changes.evidence = input.evidence
  // A changed balance or date is no longer statement evidence.
  if (input.balance !== undefined || input.date !== undefined) changes.source = 'OWNER_DECLARED'
  if (Object.keys(changes).length === 0) throw new FinancialStatementsError('Provide at least one change.', 400)
  return balanceToWire(await financialStatements.updateAnchor(userId, input.id, changes))
}

export async function deleteBalanceAnchorTool(userId: string, input: z.infer<typeof deleteBalanceAnchorSchema>) {
  assertEnabled(userId)
  return financialStatements.deleteAnchor(userId, input.id)
}

export async function createDebtTool(userId: string, input: z.infer<typeof createDebtSchema>) {
  assertEnabled(userId)
  return debtToWire(await financialStatements.createDebt(userId, {
    creditor: input.creditor, kind: input.kind, workspaceId: input.workspaceId, currency: input.currency,
    originalAmountCents: input.originalAmount === undefined || input.originalAmount === null ? input.originalAmount : amountToCents(input.originalAmount),
    originationDate: input.originationDate, interestRatePct: input.interestRatePct,
    monthlyPaymentCents: input.monthlyPayment === undefined || input.monthlyPayment === null ? input.monthlyPayment : amountToCents(input.monthlyPayment),
    maturityDate: input.maturityDate, collateral: input.collateral, status: input.status, toBeRefinanced: input.toBeRefinanced,
  }))
}

export async function updateDebtTool(userId: string, input: z.infer<typeof updateDebtSchema>) {
  assertEnabled(userId)
  const changes: Partial<DebtInputDto> = {}
  if (input.creditor !== undefined) changes.creditor = input.creditor
  if (input.kind !== undefined) changes.kind = input.kind
  if (input.workspaceId !== undefined) changes.workspaceId = input.workspaceId
  if (input.currency !== undefined) changes.currency = input.currency
  if (input.originalAmount !== undefined) changes.originalAmountCents = input.originalAmount === null ? null : amountToCents(input.originalAmount)
  if (input.originationDate !== undefined) changes.originationDate = input.originationDate
  if (input.interestRatePct !== undefined) changes.interestRatePct = input.interestRatePct
  if (input.monthlyPayment !== undefined) changes.monthlyPaymentCents = input.monthlyPayment === null ? null : amountToCents(input.monthlyPayment)
  if (input.maturityDate !== undefined) changes.maturityDate = input.maturityDate
  if (input.collateral !== undefined) changes.collateral = input.collateral
  if (input.status !== undefined) changes.status = input.status
  if (input.toBeRefinanced !== undefined) changes.toBeRefinanced = input.toBeRefinanced
  if (Object.keys(changes).length === 0) throw new FinancialStatementsError('Provide at least one change.', 400)
  return debtToWire(await financialStatements.updateDebt(userId, input.id, changes))
}

export async function deleteDebtTool(userId: string, input: z.infer<typeof deleteDebtSchema>) {
  assertEnabled(userId)
  return financialStatements.deleteDebt(userId, input.id)
}

export async function createDebtBalanceTool(userId: string, input: z.infer<typeof createDebtBalanceSchema>) {
  assertEnabled(userId)
  return balanceToWire(await financialStatements.createDebtBalance(userId, input.debtId, {
    date: input.date, balanceCents: amountToCents(input.balance), evidence: input.evidence,
  }))
}

export async function deleteDebtBalanceTool(userId: string, input: z.infer<typeof deleteDebtBalanceSchema>) {
  assertEnabled(userId)
  return financialStatements.deleteDebtBalance(userId, input.debtId, input.balanceId)
}

export async function createBalanceItemTool(userId: string, input: z.infer<typeof createBalanceItemSchema>) {
  assertEnabled(userId)
  return itemToWire(await financialStatements.createItem(userId, {
    workspaceId: input.workspaceId, kind: input.kind, label: input.label, date: input.date,
    amountCents: amountToCents(input.amount), evidence: input.evidence,
  }))
}

export async function updateBalanceItemTool(userId: string, input: z.infer<typeof updateBalanceItemSchema>) {
  assertEnabled(userId)
  const changes: Partial<BalanceItemDto> = {}
  if (input.kind !== undefined) changes.kind = input.kind
  if (input.label !== undefined) changes.label = input.label
  if (input.date !== undefined) changes.date = input.date
  if (input.amount !== undefined) changes.amountCents = amountToCents(input.amount)
  if (input.workspaceId !== undefined) changes.workspaceId = input.workspaceId
  if (input.evidence !== undefined) changes.evidence = input.evidence
  if (Object.keys(changes).length === 0) throw new FinancialStatementsError('Provide at least one change.', 400)
  return itemToWire(await financialStatements.updateItem(userId, input.id, changes))
}

export async function deleteBalanceItemTool(userId: string, input: z.infer<typeof deleteBalanceItemSchema>) {
  assertEnabled(userId)
  return financialStatements.deleteItem(userId, input.id)
}

export { FinancialStatementsError }
