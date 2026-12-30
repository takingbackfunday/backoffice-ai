import { clerkClient } from '@clerk/nextjs/server'
import { isClerkAuthInfo, requireAdditionalScopes } from '@clerk/mcp-tools/next'
import type { McpServer, StandardSchemaWithJSON } from '@modelcontextprotocol/server'
import { z } from 'zod/v4'
import { attributionPreviewInput } from '@/lib/attribution/contracts'
import { AttributionPreviewError, previewPropertyAttribution } from '@/lib/attribution/service'
import { taxWarningsInput } from '@/lib/tax-warnings/contracts'
import { listTaxWarnings, WarningScanError } from '@/lib/tax-warnings/service'
import { bulkAllocationPreviewInput, previewBulkAllocation } from '@/lib/tax-close/bulk-allocation-preview'
import { allocationBatchAction, allocationBatchId, allocationBatchProposal } from '@/lib/tax-close/allocation-batches'
import { allocationBatches } from '@/lib/tax-close/allocation-batch-server'
import { centsToString } from '@/lib/tax-close/types'
import { roleBatchApplyInput, roleBatchPreviewInput } from '@/lib/financial-statements/role-batch'
import { roleBatches } from '@/lib/financial-statements/role-batch-server'
import { depositLifecycleEnabled, depositRollforwardInput } from '@/lib/deposits/service'
import { deposits } from '@/lib/deposits/server'
import { lockedDateFromError, PeriodLockError, periodLockedMessage, periodLocksEnabled, requireLockedImpactConfirmation } from '@/lib/period-locks/guard'
import { periodLockStatus } from '@/lib/period-locks/status'
import { closeVelocityEnabled } from '@/lib/workspaces/close-velocity-config'
import { toCanonicalProjectFields } from '@/lib/project-fields-v4'
import { withProjectOutput } from './project-output'
import { changeSetOrigin } from '@/lib/finance/ledger-change-sets/config'
import { attributionProposalInput, LedgerChangeSetError, proposalId, proposalInput } from '@/lib/finance/ledger-change-sets/policy'
import { changeSets } from '@/lib/finance/ledger-change-sets/server'
import { propertyChangeEnabled } from '@/lib/finance/property-changes/config'
import { applyInput, previewInput, PropertyChangeError, stale as propertyStale } from '@/lib/finance/property-changes/policy'
import { propertyChanges } from '@/lib/finance/property-changes/server'
import { money } from '@/lib/money'
import { prisma } from '@/lib/prisma'
import { changeAccount } from '@/lib/accounts'
import { invalidateSnapshotCache } from '@/lib/agent/snapshot-cache'
import { DomainError } from '@/lib/domain/errors'
import { canUseFinance, FINANCE_WRITE, mcpDirectApprovalEnabled } from './finance-access'
import { requireVerifiedOAuthClientId, verifiedOAuthClientId, type ToolContext } from './tool-context'
import { toolOutputs, toolTitles } from './output-schemas'
import { buildFinanceExport, exportReadsEnabled, financeExportResult, previewFinanceExport } from './finance-report'
import { previewCategorizationRule, ruleChangeSetInput, rulePreviewSchema } from './finance-rule-preview'
import * as savedRules from './saved-rule-domain'
import { applyRuleChange, previewRuleChange } from './saved-rule-service'
import {
  getTransactionSplitsSchema, getTransactionSplitsTool, setTransactionSplitsSchema, setTransactionSplitsTool,
} from './ledger-splits-data'
import { SplitServiceError } from '@/lib/ledger/splits-service'
import { MatchedMovementEditError } from '@/lib/transactions/movement-edit-guard'
import { ledgerSplitsEnabled } from '@/lib/ledger/splits-config'
import { tax1099Enabled } from '@/lib/tax-1099/config'
import {
  createVendorSchema, createVendorTool,
  getVendorSchema, getVendorTool,
  linkPayeeToVendorSchema, linkPayeeToVendorTool,
  listVendorsSchema, listVendorsTool,
  preview1099ReadinessSchema, preview1099ReadinessTool,
  updateVendorTaxProfileSchema, updateVendorTaxProfileTool,
  VendorTaxProfileError,
} from './tax1099-data'
import {
  getDebtPaymentSplitBatchSchema, getDebtPaymentSplitBatchTool,
  getEscrowRollforwardSchema, getEscrowRollforwardTool,
  previewDebtPaymentSplitsSchema, previewDebtPaymentSplitsTool,
  proposeDebtPaymentSplitsSchema, proposeDebtPaymentSplitsTool,
  resolveDebtPaymentSplitBatchSchema, resolveDebtPaymentSplitBatchTool,
} from './debt-splits-data'
import { TaxCloseServiceError } from '@/lib/tax-close/service'
import { propertyAccountingEnabled } from '@/lib/tax-close/proration-service'
import { debtEscrowEnabled } from '@/lib/debts/escrow-config'
import {
  createFixedAssetSchema, createFixedAssetTool,
  listFixedAssetsSchema, listFixedAssetsTool,
  previewDepreciationScheduleSchema, previewDepreciationScheduleTool,
} from './fixed-assets-data'
import {
  createMileageTripSchema, createMileageTripTool,
  listMileageTripsSchema, listMileageTripsTool,
  summarizeMileageSchema, summarizeMileageTool,
} from './mileage-data'
import { FixedAssetServiceError } from '@/lib/fixed-assets/service'
import { MileageServiceError } from '@/lib/mileage/service'
import { EscrowServiceError } from '@/lib/debts/escrow-service'
import { DebtSplitError } from '@/lib/debts/policy'
import { NotFoundError } from '@/lib/not-found-error'
import { getTaxIntake, saveTaxIntake, taxIntakeEnabled } from './tax-intake-data'
import { getTaxIntakeSchema, saveTaxIntakeSchema } from './tax-intake-policy'
import {
  createBalanceAnchorSchema, createBalanceAnchorTool,
  createBalanceItemSchema, createBalanceItemTool,
  createDebtBalanceSchema, createDebtBalanceTool,
  createDebtSchema, createDebtTool,
  createFinancialStatementSetSchema, createFinancialStatementSetTool,
  deleteBalanceAnchorSchema, deleteBalanceAnchorTool,
  deleteBalanceItemSchema, deleteBalanceItemTool,
  deleteDebtBalanceSchema, deleteDebtBalanceTool,
  deleteDebtSchema, deleteDebtTool,
  exportFinancialStatementsSchema, exportFinancialStatementsTool,
  freezeFinancialStatementsSchema, freezeFinancialStatementsTool,
  listBalanceAnchorsSchema, listBalanceAnchorsTool,
  listBalanceItemsSchema, listBalanceItemsTool,
  listDebtsSchema, listDebtsTool,
  listFinancialStatementSetsSchema, listFinancialStatementSetsTool,
  previewFinancialStatementsSchema, previewFinancialStatementsTool,
  updateBalanceAnchorSchema, updateBalanceAnchorTool,
  updateBalanceItemSchema, updateBalanceItemTool,
  updateDebtSchema, updateDebtTool,
  updateFinancialStatementSetSchema, updateFinancialStatementSetTool,
  FinancialStatementsError,
} from './financial-statements-data'
import {
  applyAllocationSchema, applyAllocationTool, applyMovementMatchSchema, applyMovementMatchTool,
  attestStatementPeriodSchema, attestStatementPeriodTool, bulkAttestZeroActivityPeriodsSchema, bulkAttestZeroActivityPeriodsTool,
  createTaxCloseSchema, createTaxCloseTool, deleteTaxCloseSchema, deleteTaxCloseTool,
  exportTaxCloseSchema, exportTaxCloseTool,
  freezeTaxCloseSchema, freezeTaxCloseTool, getCloseReviewProgressTool, getCloseStatusSchema, getCloseStatusTool,
  getStatementPeriodDetailSchema, getStatementPeriodDetailTool, getTaxCloseWorkflowSchema, getTaxCloseWorkflowTool,
  listCloseSnapshotsSchema, listCloseSnapshotsTool, listCloseTransactionsSchema, listCloseTransactionsTool,
  listCloseUnresolvedItemsSchema, listCloseUnresolvedItemsTool,
  listTaxClosesSchema, listTaxClosesTool, triageTaxCloseScopeSchema, triageTaxCloseScopeTool,
  previewAllocationSchema, previewAllocationTool, previewTaxCloseSchema, previewTaxCloseTool,
  previewScheduleESchema, previewScheduleETool, previewOverheadProrationSchema, previewOverheadProrationTool,
  proposeCloseMovementsSchema, proposeCloseMovementsTool,
  setCloseReviewStageSchema, setCloseReviewStageTool,
  statementAttestationEnabled, taxCloseEnabled, updateTaxCloseSchema, updateTaxCloseTool,
} from './tax-close-data'
import {
  applyPayeeMerge, applyPayeeMergeSchema, PayeeMergeError, previewPayeeMerge, previewPayeeMergeSchema,
} from '@/lib/payees/merge'
import {
  billListSchema, createDirectBill, createDirectBillSchema, invoiceListSchema, listBills, listInvoices, listReceipts, listWorkOrders,
  obligationsReadsEnabled, receiptListSchema, workOrderListSchema,
} from './obligations-data'
import {
  accountSelect, amountFilters, categorySelect, createTransaction, currencyCode, dateFilters, FinanceInputError, groupSelect, id,
  institutionWhere, ledgerLineScopeWhere, name, paged, pagination, payeeSelect, projectSelect, requireCategory, requireGroup,
  requireOwnedAccount, requireOwnedCategoryFilter, requireOwnedGroup, requireOwnedPayee, requireOwnedProject,
  replaceDatesWithIsoStrings, serializeAccount, serializeTransactionList, transactionFields, transactionFilter,
  transactionListSelect, updateTransaction,
} from './finance-data'
import {
  getJob, getQuote, jobListSchema, listJobs, listQuotes, listTimeEntries, quoteListSchema, studioReadsEnabled,
  timeEntryListSchema,
} from './studio-data'
import { registerReviewTools } from './review-definitions'

const pageSchema = z.strictObject(pagination)
const type = z.enum(['CREDIT_CARD', 'DEBIT_CARD', 'CHECKING', 'SAVINGS', 'BUSINESS_CHECKING', 'TRUST_ACCOUNT'])
const currency = currencyCode.default('USD')
const groupFields = {
  name, sortOrder: z.number().int().min(0).max(10000).optional(),
  taxType: z.enum(['income', 'expense', 'non_deductible']).nullable().optional(),
  scheduleRef: z.string().trim().max(100).nullable().optional(),
}
const statementRole = z.enum([
  'TRANSFER', 'CARD_PAYMENT', 'OWNER_DRAW', 'OWNER_CONTRIBUTION', 'LOAN_PROCEEDS',
  'LOAN_PRINCIPAL', 'DEPOSIT_HELD', 'DEPOSIT_RETURNED', 'CAPITAL_PURCHASE',
  'ASSET_SALE_PROCEEDS', 'ESCROW',
]).nullable().optional()
const categoryFields = { name, groupId: id, sortOrder: groupFields.sortOrder }
const categoryUpdateFields = { ...categoryFields, statementRole, is1099Trackable: z.boolean().optional() }
const payeeFields = {
  name, defaultCategoryId: id.nullable().optional(),
  networkDisposition: z.enum(['REPORTABLE', 'NETWORK']).nullable().optional(),
}
const accountingRole = z.enum(['STANDARD', 'SHARED_OVERHEAD', 'PERSONAL', 'UNATTRIBUTED'])
const projectUpdateFields = { name, isActive: z.boolean(), accountingRole }
const reviewVersionDigest = z.string().regex(/^[0-9a-f]{64}$/)
const institutionSelect = { id: true, name: true, country: true, isGlobal: true } as const
const filterFields = {
  workspaceId: id.nullable().optional().describe('Deprecated alias for projectId.'),
  ...dateFilters, ...amountFilters, accountId: id.optional(), payeeId: id.optional(),
  categoryId: id.nullable().optional().describe('Filter by current category ID. Pass null for no stored category ID (may still have a legacy category label).'),
  projectId: id.nullable().optional().describe('Filter to one project by ID. Pass null for unassigned transactions or omit to include both assigned and unassigned. For list_transactions this matches parent-level assignment only; summarize_transactions matches at ledger-line level.'),
}

function error(text: string) {
  return { isError: true, content: [{ type: 'text' as const, text }] }
}

async function requireTransactionFilterOwnership(userId: string, input: {
  accountId?: string; payeeId?: string; categoryId?: string | null; projectId?: string | null
}) {
  await Promise.all([
    requireOwnedAccount(userId, input.accountId),
    requireOwnedPayee(userId, input.payeeId),
    requireOwnedCategoryFilter(userId, input.categoryId),
    requireOwnedProject(userId, input.projectId),
  ])
}

function updateSchema<T extends z.ZodRawShape>(fields: T) {
  return z.strictObject({ id, changes: z.strictObject(fields).partial() })
}

function standardSchema<T extends z.ZodType>(schema: T): StandardSchemaWithJSON<unknown, z.output<T>> {
  // The repository uses Zod 3.25, whose bundled Zod 4 has validation but not Standard JSON Schema.
  return {
    '~standard': {
      ...schema['~standard'],
      jsonSchema: {
        input: () => z.toJSONSchema(schema, { io: 'input' }),
        output: () => z.toJSONSchema(schema, { io: 'output' }),
      },
    },
  }
}

// ToolContext lives in ./tool-context (shared with the review tools and
// their fail-closed client-id guard); re-exported here so handlers may
// import the context type and guard from the registrar module as well.
export { requireVerifiedOAuthClientId, verifiedOAuthClientId, type ToolContext }

type PropertyReviewPayload = Awaited<ReturnType<typeof propertyChanges.review>>['payload']

function describeProject(side: { projectId: string | null; projectName: string | null }) {
  return side.projectName ?? (side.projectId === null ? 'No project' : side.projectId)
}

function elicitationMessage(payload: PropertyReviewPayload) {
  const impact = payload.closeImpact.length === 0
    ? 'No owned DRAFT tax close includes this transaction.'
    : payload.closeImpact.map(entry => `Close ${entry.closeId} (${entry.taxYear}) allocation: ${
        entry.allocationProjects.length === 0 ? 'no project' : entry.allocationProjects.map(p => p.projectName ?? p.projectId).join(', ')
      }`).join('; ')
  return [
    `Approve this single-transaction property change?`,
    `Transaction ${payload.transactionId} in ${payload.accountName} on ${payload.date.slice(0, 10)} for ${payload.amount} ${payload.currency}.`,
    `Before: ${describeProject(payload.before)}. After: ${describeProject(payload.after)}.`,
    `${payload.sideEffects}. ${impact}`,
    `Choosing Approve applies exactly this move and nothing else. Choosing Decline applies nothing.`,
  ].join(' ')
}

async function elicitApproval(toolContext: ToolContext, payload: PropertyReviewPayload): Promise<'approve' | 'decline' | 'cancel' | 'unavailable'> {
  if (!toolContext.elicit) return 'unavailable'
  let result: { action: string; content?: Record<string, unknown> }
  try {
    result = await toolContext.elicit({
      mode: 'form',
      message: elicitationMessage(payload),
      requestedSchema: {
        type: 'object',
        properties: { decision: { type: 'string', enum: ['approve', 'decline'], description: 'Approve applies exactly this property move; decline applies nothing.' } },
        required: ['decision'],
      },
    })
  } catch {
    return 'unavailable'
  }
  if (result.action === 'decline') return 'decline'
  if (result.action === 'cancel') return 'cancel'
  if (result.action !== 'accept') return 'unavailable'
  return result.content?.decision === 'approve' ? 'approve' : 'decline'
}

type ToolDefinition<S extends z.ZodType> = {
  name: string
  title: string
  description: string
  input: S
  output?: z.ZodType
  run: (userId: string, input: z.output<S>, toolContext: ToolContext) => Promise<unknown>
} & (
  | { family: 'legacy'; write: boolean }
  | { family: 'review'; enabled: boolean; effect: 'read' | 'simulate' | 'store proposal' | 'direct edit' | 'apply' | 'resolve' | 'freeze' | 'delete'
      approvalPaths: readonly ('app' | 'elicitation' | 'owner-stated')[] }
)

export function registerFinanceTools(server: McpServer) {
  function register<S extends z.ZodType>(spec: ToolDefinition<S>) {
    if (spec.family !== 'legacy' && !spec.enabled) return
    const write = spec.family === 'legacy' ? spec.write : spec.effect !== 'read' && spec.effect !== 'simulate'
    const { name: toolName, title, description, input: inputSchema, output, run } = spec
    // Writes stay published so clients can discover them; the scope check
    // below + scopeChallenge steer read-only tokens to re-authenticate.
    server.registerTool(toolName, {
      title,
      description: write ? `${description} Requires finance:write.` : description,
      inputSchema: standardSchema(inputSchema),
      ...(output ? { outputSchema: standardSchema(output) } : {}),
      annotations: { readOnlyHint: !write, destructiveHint: write, openWorldHint: false },
      ...(write ? { scopeChallenge: requireAdditionalScopes(FINANCE_WRITE) } : {}),
    }, async (args, ctx) => {
      const auth = ctx.http?.authInfo
      if (!isClerkAuthInfo(auth)) return error('Sign in to Backoffice to use Finance tools.')
      if (write && !auth.scopes.includes(FINANCE_WRITE)) return error('Reconnect with the finance:write permission to make changes.')
      const userId = auth.extra.userId
      try {
        const user = await (await clerkClient()).users.getUser(userId)
        if (!canUseFinance(auth.scopes, write, user.publicMetadata.role)) return error('Finance access denied.')
        const elicitation = (ctx as unknown as { mcpReq?: { elicitInput?: ToolContext['elicit'] } }).mcpReq?.elicitInput
        const client = typeof (server as unknown as { getClientVersion?: () => { name: string; version: string } | undefined }).getClientVersion === 'function'
          ? (server as unknown as { getClientVersion: () => { name: string; version: string } | undefined }).getClientVersion()
          : undefined
        // `auth` passed isClerkAuthInfo above, so its clientId is the
        // Clerk-verified OAuth client id. It is null when absent/blank;
        // only M4 act handlers fail closed on that (via
        // requireVerifiedOAuthClientId) — existing tools are unaffected.
        // clientName/clientVersion stay self-declared clientInfo, display only.
        const oauthClientId = verifiedOAuthClientId(auth)
        const rawData = await run(userId, args, {
          elicit: typeof elicitation === 'function' ? elicitation : undefined,
          clientName: client?.name ?? null, clientVersion: client?.version ?? null,
          oauthClientId, clientId: oauthClientId,
        })
        // No raw Date may cross the MCP boundary (output schemas are strings).
        const data = withProjectOutput(toolName, replaceDatesWithIsoStrings(rawData))
        const structured = output && data && typeof data === 'object' && !Array.isArray(data)
          ? data as Record<string, unknown>
          : undefined
        return {
          content: [{ type: 'text' as const, text: JSON.stringify(data) }],
          ...(structured ? { structuredContent: structured } : {}),
        }
      } catch (cause) {
        const lockedDate = lockedDateFromError(cause)
        if (lockedDate) return error(`PERIOD_LOCKED: ${periodLockedMessage(lockedDate)}`)
        if (cause instanceof PeriodLockError) return error(cause.message)
        if (cause instanceof DomainError && cause.code === 'ACCOUNT_ARCHIVED') return error('Restore this account in Bank Accounts first.')
        if (cause instanceof DomainError) return error(cause.message)
        // Vendor/debt lookups throw NotFoundError / DebtSplitError(404) for
        // missing or foreign IDs; mask both uniformly, never probe foreign records.
        if (cause instanceof NotFoundError) return error('Record not found.')
        if (cause instanceof DebtSplitError && cause.status === 404) return error('Record not found.')
        if (cause instanceof FinanceInputError || cause instanceof LedgerChangeSetError || cause instanceof PropertyChangeError || cause instanceof TaxCloseServiceError || cause instanceof FinancialStatementsError || cause instanceof AttributionPreviewError || cause instanceof WarningScanError || cause instanceof SplitServiceError || cause instanceof MatchedMovementEditError || cause instanceof VendorTaxProfileError || cause instanceof PayeeMergeError || cause instanceof FixedAssetServiceError || cause instanceof MileageServiceError || cause instanceof EscrowServiceError || cause instanceof DebtSplitError) return error(cause.message)
        const code = cause && typeof cause === 'object' && 'code' in cause ? cause.code : undefined
        if (code === 'P2025') return error('Record not found.')
        if (code === 'P2002') return error('A record with these details already exists.')
        // Do not return raw database errors or log financial payloads.
        console.error('[finance-mcp] tool failed', toolName)
        return error('Backoffice could not complete the operation.')
      }
    })
  }

  function tool<S extends z.ZodType>(name: string, description: string, input: S, write: boolean, run: ToolDefinition<S>['run']) {
    register({ family: 'legacy', name, title: toolTitles[name], description, input, output: toolOutputs[name], write, run })
  }

  function edit<S extends z.ZodRawShape>(toolName: string, description: string, fields: S, run: (userId: string, input: z.output<ReturnType<typeof updateSchema<S>>>) => Promise<unknown>) {
    tool(toolName, description, updateSchema(fields), true, (userId, args) => {
      if (!Object.keys(args.changes).length) throw new FinanceInputError('Provide at least one change.')
      return run(userId, args)
    })
  }

  tool('list_institutions', "Which institutions can I pick for a new bookkeeping account? List institutions available when creating an account. Accounts created here are bookkeeping records, not live bank connections.", pageSchema, false, (userId, input) =>
    paged(input, window => prisma.institutionSchema.findMany({ where: institutionWhere(userId), select: institutionSelect, orderBy: [{ name: 'asc' }, { id: 'asc' }], ...window })))

  tool('list_accounts', "Which accounts do I have, including archived ones? List your finance accounts and currencies, including archived accounts (isActive: false). For a new entry choose an active account (isActive: true) across all pages; archived accounts remain valid for historical questions and can be restored in Bank Accounts. Returns no bank credentials.", pageSchema, false, async (userId, input) => {
    const result = await paged(input, window => prisma.account.findMany({ where: { userId }, select: accountSelect, orderBy: [{ name: 'asc' }, { id: 'asc' }], ...window }))
    return { ...result, items: result.items.map(serializeAccount) }
  })

  tool('create_account', "Create a bookkeeping account (not a live bank connection) in one of your institutions. New accounts are active.", z.strictObject({ name, type, currency, institutionSchemaId: id }), true, async (userId, input) => {
    if (!await prisma.institutionSchema.findFirst({ where: { ...institutionWhere(userId), id: input.institutionSchemaId }, select: { id: true } })) {
      throw new FinanceInputError('Institution not found.')
    }
    const created = serializeAccount(await prisma.account.create({ data: { ...input, userId }, select: accountSelect }))
    invalidateSnapshotCache(userId)
    return created
  })

  edit('update_account', "Rename a bookkeeping account without changing its currency or bank connection. Only active accounts can be renamed; restore an archived account in Bank Accounts first. Rules that match an account name may behave differently on future imports.", { name }, async (userId, { id, changes }) =>
    serializeAccount(await changeAccount(prisma, userId, id, { name: changes.name! })))

  tool('list_import_batches', "When did I import into this account? List recorded import batches for one owned account, newest first, with import timestamps and stored row and skip counts. This is import history only; it does not return filenames or establish which periods are covered or reconciled.",
    z.strictObject({ ...pagination, accountId: id }), false, async (userId, input) => {
      const { accountId } = input
      if (!await prisma.account.findFirst({ where: { id: accountId, userId }, select: { id: true } })) {
        throw new FinanceInputError('Record not found.')
      }
      const result = await paged(input, window => prisma.importBatch.findMany({
        where: { accountId, account: { userId } },
        select: { id: true, accountId: true, createdAt: true, rowCount: true, skippedCount: true },
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], ...window,
      }))
      return { ...result, items: result.items.map(row => ({ ...row, createdAt: row.createdAt.toISOString() })) }
    })

  tool('list_projects', "Which projects do I have? List your projects with ID, name, slug, type, active status and accounting role. Read-only discovery; no contacts, addresses or tenant data.",
    z.strictObject({ ...pagination, isActive: z.boolean().optional().describe('Omit to include both active and inactive projects.') }), false, (userId, input) =>
    paged(input, window => prisma.project.findMany({
      where: { userId, ...(input.isActive === undefined ? {} : { isActive: input.isActive }) },
      select: projectSelect, orderBy: [{ name: 'asc' }, { id: 'asc' }], ...window,
    })))
  tool('get_project', "Get one of your projects by ID, with its name, slug, type, active status and accounting role only.",
    z.strictObject({ id }), false, async (userId, input) => {
      const project = await prisma.project.findFirst({ where: { id: input.id, userId }, select: projectSelect })
      if (!project) throw new FinanceInputError('Record not found.')
      return project
    })
  edit('update_project', "Update one of your projects: rename it, activate or archive it, or change its accounting role (STANDARD, SHARED_OVERHEAD, PERSONAL, UNATTRIBUTED). Confirm accounting-role changes with the owner first.",
    projectUpdateFields, async (userId, { id, changes }) => {
      if (changes.accountingRole !== undefined && !closeVelocityEnabled()) {
        throw new FinanceInputError('Changing accountingRole is not enabled.')
      }
      return prisma.project.update({ where: { id, userId }, data: changes, select: projectSelect })
    })

  if (closeVelocityEnabled()) {
    tool('suggest_property_attribution', "Which transactions probably belong to which property? Preview likely property assignments for a calendar year from memo and prior payee evidence, with bounded suggestions, exceptions and exact total counts. Suggestions are unverified and this tool writes nothing.",
      attributionPreviewInput, false, previewPropertyAttribution)
    tool('list_tax_warnings', "What bookkeeping warnings should I review for a year? Read paginated warnings for an owned calendar year, grouped by code with dollar-materiality tiers (HIGH/MEDIUM/DE_MINIMIS) ranked by absolute dollars by default; pass grouped: false for legacy flat rows, or code to drill into one group. Findings are clues for owner or preparer review, not filing determinations, and change nothing. For tax-prep context start with get_tax_intake when available.",
      taxWarningsInput, false, (userId, input) => listTaxWarnings(userId, { ...input, grouped: input.grouped ?? true }))
    if (taxCloseEnabled()) {
      tool('preview_bulk_allocation', "Preview how candidate close allocations group by treatment, property and category, with signed offsets and exceptions kept separate. Read only: saves and applies nothing, and does not establish filing ownership.",
        bulkAllocationPreviewInput, false, previewBulkAllocation)
      tool('propose_bulk_allocation', "Save an allocation intent for 1-200 explicit rows from an owned close. This writes only a proposal and changes no allocations until resolved. Confirm the selection and any filing-owner overrides with the owner, then present the relative review path for browser approval (or resolve via MCP when enabled).",
        allocationBatchProposal, true, (userId, input) => allocationBatches.propose(userId, input))
      if (mcpDirectApprovalEnabled()) {
        tool('get_bulk_allocation_batch', "Inspect one owned bulk allocation batch, including its reviewVersion, staleness status, grouped totals and exceptions. Use reviewVersion with resolve_bulk_allocation_batch.",
          z.strictObject({ closeId: id, batchId: allocationBatchId }), false, async (userId, input) => {
            const reviewed = await allocationBatches.review(userId, input.closeId, input.batchId)
            return {
              summary: reviewed.summary,
              reviewVersion: reviewed.reviewVersion,
              isStale: reviewed.isStale,
              groups: reviewed.groups.map(({ signedCents, ...group }) => ({ ...group, signedAmount: centsToString(signedCents) })),
              exceptions: reviewed.exceptions.map(({ amountCents, ...item }) => ({ ...item, amount: centsToString(amountCents) })),
            }
          })
        tool('resolve_bulk_allocation_batch', "Apply, discard or revert one owned bulk allocation batch using its reviewVersion from get_bulk_allocation_batch. Confirm with the owner before resolving; browser review remains available at reviewPath.",
          z.strictObject({ closeId: id, batchId: allocationBatchId, reviewVersion: reviewVersionDigest, action: allocationBatchAction }), true,
          (userId, input) => allocationBatches.resolve(userId, input.closeId, input.batchId, input.reviewVersion, input.action))
      }
    }
  }
  if (depositLifecycleEnabled()) {
    tool('get_deposit_rollforward', "What happened to lease L's deposit this year? Read one owned lease's calendar-year deposit roll-forward, showing evidence source, currency, activity and any mismatch. Does not record events or return evidence documents, tenant data, or cash-row memos.",
      depositRollforwardInput, false, (userId, input) => deposits.rollforward(userId, input))
  }
  if (periodLocksEnabled()) {
    tool('get_period_lock', "What is my bookkeeping lock date, and what changed since a frozen snapshot? Read the owner's lock date and which live input groups changed since a frozen snapshot; may flag earlier snapshots that lack a comparable fingerprint. Never locks or unlocks.",
      z.strictObject({}), false, userId => periodLockStatus(userId))
  }

  tool('list_category_groups', "Which category groups do I have? List your finance category groups, ordered by sort order then ID. Groups are the top level of the category tree; use list_categories with a groupId to read one group's categories.", pageSchema, false, (userId, input) =>
    paged(input, window => prisma.categoryGroup.findMany({ where: { userId }, select: groupSelect, orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }], ...window })))
  tool('create_category_group', "Create a finance category group at the top of your category tree.", z.strictObject(groupFields), true, (userId, input) =>
    prisma.categoryGroup.create({ data: { ...input, userId }, select: groupSelect }))
  edit('update_category_group', "Update a finance category group. Changes affecting rows in locked periods must be confirmed in the app.", groupFields, (userId, { id, changes }) =>
    changes.taxType === undefined && changes.name === undefined ? prisma.categoryGroup.update({ where: { id, userId }, data: changes, select: groupSelect }) :
      prisma.$transaction(async tx => {
        await requireLockedImpactConfirmation(tx, userId, { categoryRef: { groupId: id, userId } })
        return tx.categoryGroup.update({ where: { id, userId }, data: changes, select: groupSelect })
      }))

  tool('list_categories', "Which categories belong to group G? List your finance categories, optionally for one category group, ordered by sort order then ID.", z.strictObject({ ...pagination, groupId: id.optional() }), false, async (userId, input) => {
    await requireOwnedGroup(userId, input.groupId)
    return paged(input, window => prisma.category.findMany({ where: { userId, groupId: input.groupId }, select: categorySelect, orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }], ...window }))
  })
  tool('create_category', "Create a category in one of your finance category groups.", z.strictObject(categoryFields), true, async (userId, input) => {
    await requireGroup(userId, input.groupId)
    return prisma.category.create({ data: { ...input, userId }, select: categorySelect })
  })
  edit('update_category', "Rename, reorder or move a finance category, set its statement role for the financial statements flow, or toggle its 1099-trackable tag. Pass null to clear the statement role.", categoryUpdateFields, async (userId, { id, changes }) => {
    await requireGroup(userId, changes.groupId)
    if (changes.statementRole === undefined && changes.is1099Trackable === undefined && changes.groupId === undefined && changes.name === undefined) {
      return prisma.category.update({ where: { id, userId }, data: changes, select: categorySelect })
    }
    return prisma.$transaction(async tx => {
      await requireLockedImpactConfirmation(tx, userId, { categoryId: id })
      return tx.category.update({ where: { id, userId }, data: changes, select: categorySelect })
    })
  })

  tool('list_payees', "Which payees do I have? List your transaction payees, ordered by name then ID. A payee may carry a default category; resolve defaultCategoryId with list_categories.", pageSchema, false, (userId, input) =>
    paged(input, window => prisma.payee.findMany({ where: { userId }, select: payeeSelect, orderBy: [{ name: 'asc' }, { id: 'asc' }], ...window })))
  tool('create_payee', "Create a payee, optionally with a default category.", z.strictObject(payeeFields), true, async (userId, input) => {
    await requireCategory(userId, input.defaultCategoryId)
    return prisma.payee.create({ data: { ...input, userId }, select: payeeSelect })
  })
  edit('update_payee', "Rename a payee, change its default category, or set its 1099 payment-method disposition (REPORTABLE or NETWORK). Pass null to clear the default category or the disposition (null means infer from the payment rail). Link a vendor with link_payee_to_vendor.", payeeFields, async (userId, { id, changes }) => {
    await requireCategory(userId, changes.defaultCategoryId)
    return prisma.payee.update({ where: { id, userId }, data: changes, select: payeeSelect })
  })

  tool('preview_payee_merge', "What would merging duplicate payee P into Q affect? Preview merging 1-10 duplicate source payees into one owned target payee: per-source transaction counts and date ranges, locked-period exposure, vendor-link conflicts, rule and suggestion counts, and what vendor/category the target would inherit. Read-only; writes nothing. Returns a deterministic previewHash for apply_payee_merge.",
    previewPayeeMergeSchema, false, previewPayeeMerge)
  if (mcpDirectApprovalEnabled()) {
    tool('apply_payee_merge', "Owner-stated: merge duplicate source payees into the target after preview_payee_merge, only after confirming the exact preview (counts, dates, blockers) with the owner in this conversation. Re-points transactions, categorization rules and rule suggestions, inherits vendor/category only when the target lacks them and sources agree, deletes the sources, and stores a receipt in the same transaction. A stale preview, locked-period rows, or conflicting vendor links are refused; a retry with the same idempotency key and previewHash returns the stored receipt.",
      applyPayeeMergeSchema, true, applyPayeeMerge)
  }

  tool('list_transactions', "Which transactions match, including unassigned ones? List finance transactions by ID filters, description substring, inclusive UTC dates, or signed amount in one currency. Pass projectId: null for unassigned parent transactions, but a parent can have assigned split lines, so check its splits before calling it unassigned; summarize_transactions totals match split (ledger) lines, not parents. Split rows return their lines as splits; the parent is uncategorized while split. Invoice-payment and bill-linked rows are included; linkage flags show evidence, not edit eligibility.",
    z.strictObject({ ...pagination, ...filterFields, search: z.string().trim().min(1).max(200).optional() }).transform(toCanonicalProjectFields), false, async (userId, input) => {
      await requireTransactionFilterOwnership(userId, input)
      const where = transactionFilter(userId, input)
      const result = await paged(input, window => prisma.transaction.findMany({ where, select: transactionListSelect(userId), orderBy: [{ date: 'desc' }, { id: 'asc' }], ...window }))
      return { ...result, items: result.items.map(row => serializeTransactionList(userId, row)) }
    })
  tool('create_transaction', "Record one manual finance transaction into an active account. Dates use YYYY-MM-DD and amounts are signed decimal strings. Does not move money.",
    z.strictObject({ accountId: id, ...transactionFields }), true, createTransaction)
  edit('update_transaction', "Edit one transaction, including category, payee, tags and notes. Pass null to clear nullable fields. Category and amount edits are refused on split transactions; use set_transaction_splits instead.",
    transactionFields, (userId, { id, changes }) =>
    updateTransaction(userId, id, changes))

  if (ledgerSplitsEnabled()) {
    tool('get_transaction_splits', "Show the split lines for transaction T. Read one owned transaction's split lines with splitRevision, per-line amounts, categories, projects and debts. An unsplit transaction returns an empty list. Read-only.",
      getTransactionSplitsSchema, false, getTransactionSplitsTool)
    tool('set_transaction_splits', "Owner-stated ledger split: replace one owned transaction's split lines in a single write. 2-50 non-zero lines must sum to the transaction amount exactly (mixed signs allowed); one line unsplits when it equals the transaction amount. Pass expectedSplitRevision from get_transaction_splits; a stale revision conflicts and writes nothing. Category and project edits to split parents go through this tool.",
      setTransactionSplitsSchema, true, setTransactionSplitsTool)
    tool('preview_debt_payment_splits', "Preview principal and interest for one owned debt's payments. Simulate statement-driven principal/interest splits from its payment rule and dated lender balances; read only, never invents a balance, and refuses windows that do not reconcile. Requires the debt payment rule to exist (app/API). When the rule configures PITI escrow and DEBT_ESCROW_ENABLED is on, escrow is carved out of each payment first (principal stays lender-anchor-derived; the Form 1098 true-up touches interest only).",
      previewDebtPaymentSplitsSchema, false, previewDebtPaymentSplitsTool)
    if (debtEscrowEnabled()) {
      tool('get_escrow_rollforward', "What is the escrow rollforward for debt D this year? Read the calendar-year PITI escrow roll-forward for one owned debt: opening reserve, contributions, servicer disbursements by kind (tax/insurance/PMI/HOA/other), refunds, signed adjustments and closing reserve, from the escrow entry ledger including split-linked contributions, with servicer-balance anchor comparisons (latest anchor on/before year-end plus every anchor compared at its own date, each with a signed mismatch). Read-only; recording entries and anchors stays in the app.",
        getEscrowRollforwardSchema, false, getEscrowRollforwardTool)
    }
    tool('propose_debt_payment_splits', "Save a debt payment-split proposal for browser approval (or MCP resolution when enabled). This writes only a proposal; no ledger rows change until it is applied. Present the relative review path so the owner can approve it there.",
      proposeDebtPaymentSplitsSchema, true, proposeDebtPaymentSplitsTool)
    if (mcpDirectApprovalEnabled()) {
      tool('get_debt_payment_split_batch', "Inspect one owned debt payment-split batch, including its reviewVersion and staleness status. Use reviewVersion with resolve_debt_payment_split_batch.",
        getDebtPaymentSplitBatchSchema, false, getDebtPaymentSplitBatchTool)
      tool('resolve_debt_payment_split_batch', "Apply or discard one owned debt payment-split batch using its reviewVersion from get_debt_payment_split_batch. Confirm with the owner before resolving; browser review remains available at reviewPath.",
        resolveDebtPaymentSplitBatchSchema, true, resolveDebtPaymentSplitBatchTool)
    }
  }

  if (tax1099Enabled()) {
    tool('preview_1099_readiness', "Which vendors are 1099-NEC candidates for a tax year? Preview candidate totals, statuses and TIN presence per vendor (or unlinked payee) for one tax year. Candidates only — the preparer determines reportability. Never includes TIN digits, addresses, document names or URLs. Read-only.",
      preview1099ReadinessSchema, false, preview1099ReadinessTool)
    tool('link_payee_to_vendor', "Owner-stated: link one owned payee to one owned vendor (or pass null to unlink) so 1099 candidates resolve to that vendor.",
      linkPayeeToVendorSchema, true, linkPayeeToVendorTool)
    tool('update_vendor_tax_profile', "Owner-stated: update one owned vendor's 1099 tax profile (classification, attorney flag, trackable flag, mailing address). There is deliberately no TIN field — TIN entry is app-only.",
      updateVendorTaxProfileSchema, true, updateVendorTaxProfileTool)
    tool('create_vendor', "Owner-stated: create one owned vendor (name, classification, attorney/trackable flags, mailing address, specialty, notes) and optionally link one owned payee atomically. There is deliberately no TIN field — TIN entry is app-only and tinStatus returns MISSING until entered in the app. Duplicate names are rejected unless allowDuplicateName is true.",
      createVendorSchema, true, createVendorTool)
    tool('list_vendors', "Which vendors do I have? List your vendors with 1099 tax classification, attorney and trackable flags, and TIN presence (PRESENT | MISSING). Never returns TIN digits or mailing addresses. Read-only.",
      listVendorsSchema, false, listVendorsTool)
    tool('get_vendor', "Get one owned vendor's 1099 tax profile, including mailing address and TIN presence. Never returns TIN digits. Missing or foreign IDs return 'Record not found.' Read-only.",
      getVendorSchema, false, getVendorTool)
  }

  if (process.env.MCP_SAVED_RULES_ENABLED === '1') {
    tool('list_categorization_rules', "Show my saved rules, including paused ones. Read saved categorization rules with full definitions and revisions. Active rules run in ascending priority then ID order; only the first matching rule supplies actions. Filter by ruleId for one definition.",
      savedRules.listInput, false, savedRules.listRules)
    tool('preview_rule_change', "Preview creating, editing, toggling, reprioritizing or deleting one saved rule. Reuse the draftId for a create. Optional scope compares ledger and importEquivalent results on the same entries; it does NOT restrict where the saved rule runs. For future imports show importEquivalent matches, wins, competing rules and action changes. Show the exact diff, priority, reach and warnings before confirmation. Writes nothing.",
      savedRules.previewInput, false, previewRuleChange)
    if (mcpDirectApprovalEnabled()) {
      tool('apply_rule_change', "Persist one rule change for future evaluations, only after the owner confirms the exact preview in this conversation. Repeat the same change and scope with previewHash, expiresAt and a fresh requestId; reuse requestId for identical retries. Never edits historical transactions.",
        savedRules.applyInput, true, applyRuleChange)
    }
    if (changeSetOrigin()) {
      tool('propose_saved_rule_run', "Propose applying one active category-only rule to past transactions, only where it wins against all active rules. Freezes up to 200 eligible edits for separate owner review via the change-set review path. Neither saves a rule nor edits transactions; historical edits are a separate reviewed proposal.",
        savedRules.runInput, true, (userId, input) => changeSets.proposeSavedRuleRun(userId, input))
    }
  }

  if (changeSetOrigin()) {
    tool('propose_transaction_change_set', "Save a proposal for one category and/or project patch across 1-200 explicit owned transactions. Does not edit the ledger. Present the relative review path on the configured Backoffice origin so the signed-in owner can review and approve it there (or resolve via MCP when enabled).",
      proposalInput, true, (userId, input) => changeSets.propose(userId, input))
    tool('propose_categorization_rule_change_set', "Save a proposal to re-categorize every transaction matching a categorization rule (same scope and conditions as preview_categorization_rule) into one target category, up to 200 rows per proposal. Split, locked, already-in-target and billing-linked rows are skipped and reported as exceptions. Does not edit the ledger. Present the relative review path so the signed-in owner can review and approve it there (or resolve via MCP when enabled).",
      ruleChangeSetInput, true, (userId, input) => changeSets.proposeRuleCategorization(userId, input))
    tool('get_transaction_change_set', "Check the status of one owned ledger change set. Returns metadata, not the changes. Open the relative review path in Backoffice to review or see a receipt.",
      z.strictObject({ id: proposalId }), false, (userId, { id }) => changeSets.status(userId, id))
    if (closeVelocityEnabled()) {
      tool('propose_property_attribution', "Save a project-only proposal for 1-200 explicit assignments from suggest_property_attribution. Does not edit transactions or run invoice matching. Present the relative review path for the signed-in owner to review and approve in Backoffice (or resolve via MCP when enabled).",
        attributionProposalInput, true, (userId, input) => changeSets.proposeAttribution(userId, input))
    }
    if (mcpDirectApprovalEnabled()) {
      tool('get_transaction_change_set_review', "Inspect one owned ledger change set or property attribution proposal, including its reviewVersion, staleness status and before/after rows. Use reviewVersion with resolve_transaction_change_set.",
        z.strictObject({ id: proposalId }), false, (userId, { id }) => changeSets.review(userId, id))
      tool('resolve_transaction_change_set', "Apply or discard one owned ledger change set or property attribution proposal using its reviewVersion from get_transaction_change_set_review. Confirm with the owner before resolving; browser review remains available at reviewPath.",
        z.strictObject({ id: proposalId, reviewVersion: reviewVersionDigest, action: z.enum(['apply', 'discard']) }), true,
        (userId, input) => changeSets.resolve(userId, input.id, input.reviewVersion, input.action))
    }
  }

  if (propertyChangeEnabled()) {
    tool('preview_transaction_property_change', "Preview moving one owned transaction to one owned active project, or clearing its project. Stores a short-lived intent (this preview itself writes that intent) and shows exact before/after values, side effects (none: invoice matching is not run) and tax-close impact. Does not edit the ledger. Present the exact before/after values and the review path so the owner can approve in this conversation or at the Backoffice review page.",
      previewInput, true, (userId, input) => propertyChanges.preview(userId, input))
    tool('apply_transaction_property_change', "Apply one previewed property move by ID only. Uses an MCP approval prompt when the client supports it; otherwise applies directly when MCP direct approval is enabled or returns a Backoffice review link (pending_approval). Applies only if the row has not changed since the preview, changes only the project, and never runs invoice matching.",
      applyInput, true, async (userId, { intentId }, toolContext) => {
        const current = await propertyChanges.review(userId, intentId)
        const context = {
          intentId,
          expiresAt: current.summary.expiresAt,
          reviewPath: current.summary.reviewPath,
          appUrl: current.summary.appUrl,
          before: current.payload.before, after: current.payload.after,
          transactionId: current.payload.transactionId,
          accountLabel: current.payload.accountName, date: current.payload.date.slice(0, 10),
          amount: current.payload.amount, currency: current.payload.currency,
        }
        if (current.summary.status === 'applied') {
          return {
            status: 'applied', ...context, receiptId: intentId,
            approvalChannel: current.summary.approvalChannel, resolvedAt: current.summary.resolvedAt,
          }
        }
        if (current.summary.status === 'discarded') throw new PropertyChangeError(409, 'This property change has already been resolved.')
        if (current.summary.status === 'expired') throw new PropertyChangeError(410, 'This property change expired. Nothing was applied.')
        if (current.isStale) throw propertyStale()

        const decision = await elicitApproval(toolContext, current.payload)
        if (decision === 'approve') {
          return propertyChanges.applyWithApproval(userId, intentId, {
            channel: 'mcp_elicitation', clientName: toolContext.clientName, clientVersion: toolContext.clientVersion,
          })
        }
        if (decision === 'decline' || decision === 'cancel') {
          return { status: decision === 'decline' ? 'declined' : 'cancelled', ...context }
        }
        if (mcpDirectApprovalEnabled()) {
          return propertyChanges.applyWithApproval(userId, intentId, {
            channel: 'mcp_direct', clientName: toolContext.clientName, clientVersion: toolContext.clientVersion,
          })
        }
        return {
          status: 'pending_approval', ...context,
          sideEffects: current.payload.sideEffects, closeImpact: current.payload.closeImpact,
        }
      })
    if (mcpDirectApprovalEnabled()) {
      tool('discard_transaction_property_change', "Discard one pending previewed property change by ID without editing the transaction.",
        applyInput, true, async (userId, { intentId }) => {
          const current = await propertyChanges.review(userId, intentId)
          return propertyChanges.resolveBrowser(userId, intentId, current.reviewVersion, 'discard')
        })
    }
  }

  tool('summarize_transactions', "March inflow, outflow and net for an account? Return bank movement (inflows, outflows as a positive magnitude, net and count) per currency for an inclusive date range. Includes transfers between your own accounts, so this is movement — not profit, net worth, or a formal cash-flow statement. Optionally filter signed amounts in one currency, or by ledger line: split lines are expanded so category and project totals match the other reports.",
    z.strictObject({ ...filterFields, dateFrom: z.iso.date(), dateTo: z.iso.date() }).transform(toCanonicalProjectFields), false, async (userId, input) => {
      await requireTransactionFilterOwnership(userId, input)
      const accounts = await prisma.account.findMany({ where: { userId, id: input.accountId }, select: { id: true, currency: true } })
      const currencyByAccount = new Map(accounts.map(a => [a.id, a.currency]))
      const totals = new Map<string, { inflow: ReturnType<typeof money>; outflow: ReturnType<typeof money>; count: number }>()
      const add = (code: string, amount: ReturnType<typeof money>) => {
        const item = totals.get(code) ?? { inflow: money(0), outflow: money(0), count: 0 }
        if (amount.gte(0)) item.inflow = item.inflow.plus(amount)
        else item.outflow = item.outflow.plus(amount.abs())
        totals.set(code, item)
      }
      if (input.categoryId === undefined && input.projectId === undefined) {
        const where = transactionFilter(userId, input)
        const group = (positive: boolean) => {
          const sign = { amount: positive ? { gte: 0 } : { lt: 0 } }
          return prisma.transaction.groupBy({
            by: ['accountId'], where: where.amount ? { AND: [where, sign] } : { ...where, ...sign },
            _sum: { amount: true }, _count: { _all: true },
          })
        }
        const [inflows, outflows] = await Promise.all([group(true), group(false)])
        for (const [kind, rows] of [['inflow', inflows], ['outflow', outflows]] as const) {
          for (const row of rows) {
            const code = currencyByAccount.get(row.accountId)
            if (!code) continue
            const item = totals.get(code) ?? { inflow: money(0), outflow: money(0), count: 0 }
            item[kind] = item[kind].plus(money(row._sum.amount ?? 0).abs())
            item.count += row._count._all
            totals.set(code, item)
          }
        }
      } else {
        // Line-level filters: expand splits and match category/project per
        // ledger line, so totals agree with the statements, export and pivot.
        const { categoryId, projectId, ...rest } = input
        const rows = await prisma.transaction.findMany({
          where: { AND: [transactionFilter(userId, rest), ...ledgerLineScopeWhere({ categoryId, projectId })] },
          select: {
            accountId: true, amount: true, categoryId: true, projectId: true,
            splits: { select: { amount: true, categoryId: true, projectId: true } },
          },
          take: 50_001,
        })
        if (rows.length > 50_000) throw new FinanceInputError('Too many matching rows to summarize (over 50,000). Narrow the filters.')
        for (const row of rows) {
          const code = currencyByAccount.get(row.accountId)
          if (!code) continue
          const lines = row.splits.length
            ? row.splits.map(split => ({ amount: split.amount, categoryId: split.categoryId, projectId: split.projectId }))
            : [{ amount: row.amount, categoryId: row.categoryId, projectId: row.projectId }]
          const matched = lines.filter(line =>
            (categoryId === undefined || line.categoryId === categoryId) &&
            (projectId === undefined || line.projectId === projectId))
          if (!matched.length) continue
          for (const line of matched) add(code, money(line.amount))
          totals.get(code)!.count += 1
        }
      }
      return { dateFrom: input.dateFrom, dateTo: input.dateTo, currencies: [...totals].sort(([a], [b]) => a.localeCompare(b)).map(([currency, item]) => ({
        currency, inflow: item.inflow.toFixed(2), outflow: item.outflow.toFixed(2), net: item.inflow.minus(item.outflow).toFixed(2), count: item.count,
      })) }
    })

  tool('preview_categorization_rule', "How many entries match this proposed condition? Preview one proposed categorization condition over owned transactions in explicit accounts and dates, optionally limited to genuinely uncategorized transactions using the same category resolution as accountant export. Returns an exact match count and up to 20 examples, or fails when scope exceeds 2,000 candidates. Tests the predicate only; does not save or apply a rule.",
    rulePreviewSchema, false, previewCategorizationRule)

  const accountantExportScope = z.strictObject({
    dateFrom: z.iso.date(), dateTo: z.iso.date(),
    accountIds: z.array(id).min(1).max(50).describe('1-50 distinct owned account IDs. There is no implicit all-accounts export.'),
    projectId: id.nullable().optional().describe('Filter to one owned project by ID. Pass null for unassigned ledger lines (split lines match their own assignment) or omit to include both.'),
    workspaceId: id.nullable().optional().describe('Deprecated alias for projectId.'),
    businessOnly: z.boolean().optional().describe('Restrict to owned STANDARD (including archived) and SHARED_OVERHEAD projects; excludes PERSONAL and unresolved lines.'),
  }).transform(toCanonicalProjectFields)

  tool('preview_finance_export', "Preview an accountant export (workbook) for explicit owned accounts and an inclusive UTC date range. Returns scope, per-currency gross and categorized-transfer-excluded totals, account coverage and a relative authenticated download path; it returns no ledger rows or descriptions. The XLSX workbook holds the raw Transactions tab plus computed pivot tabs (Category by Month, Project by Category, Project by Month, one currency block each) and a Summary, Coverage and Exceptions tab. Use the configured Backoffice app origin for the path, do not fetch the file yourself or forward it to third parties. The workbook is recomputed on download and may differ if the books change.",
    accountantExportScope, false, (userId, input) => buildFinanceExport(userId, input).then(previewFinanceExport))

  if (exportReadsEnabled()) {
    tool('get_finance_export', "Read the Category by Month workbook table (and other computed tables) for explicit owned accounts and an inclusive UTC date range: per-currency gross and categorized-transfer-excluded totals, category totals, the Category by Month, Project by Category and Project by Month pivot tables, account coverage, warnings and exceptions. Excludes raw ledger rows (use list_transactions) and the XLSX bytes (the file stays behind the authenticated download path returned by preview_finance_export). Read-only; nothing is written or sent.",
      accountantExportScope, false, async (userId, input) => financeExportResult(await buildFinanceExport(userId, input)))
  }

  if (obligationsReadsEnabled()) {
    tool('list_invoices', "Which invoices have an outstanding balance? List owned invoice summaries with status, issue and due dates, currency, line-item total, non-voided payments, outstanding balance and an overdue flag. Returns no line items, notes or contact details, and does not reconcile invoices to bank activity.",
      invoiceListSchema, false, listInvoices)
    tool('list_bills', "Which bills are linked to bank entries, and what do I owe? List owned bills with status, amounts and dates. Returns a linked bank transaction ID only when that transaction is owned. Bill currency is not recorded, so amounts are unaggregated and are not a currency total.",
      billListSchema, false, listBills)
    tool('create_direct_bill', "Record a vendor bill as payable evidence without a work order, for one owned vendor and project. Amount is a positive decimal string; the bill starts as RECEIVED. Only the bill's payment row affects cash-basis reporting; the bill itself does not.",
      createDirectBillSchema, true, createDirectBill)
    tool('list_work_orders', "Which work orders do I have, and are they assigned a vendor? List owned work orders with status, vendor ID and name, agreed cost and schedule dates. Returns no description or document links.",
      workOrderListSchema, false, listWorkOrders)
    tool('list_receipts', "List owned receipt metadata. Reports OCR presence as a boolean only; never returns OCR text, extracted fields, hashes, thumbnails or file URLs. Linked transaction and invoice IDs are returned only when owned.",
      receiptListSchema, false, listReceipts)
  }

  if (studioReadsEnabled()) {
    tool('list_jobs', "Which client jobs do I have? List owned client jobs with status, budget, dates, billing type and rate. Returns the client business name only; no contact details, addresses or job description.",
      jobListSchema, false, listJobs)
    tool('get_job', "Get one owned client job by ID, including its description.",
      z.strictObject({ id }), false, getJob)
    tool('list_time_entries', "Show January time for job J. List owned time entries with date, minutes, billable flag and rate, optionally by date range, job or project. A job link from another owner is omitted from the row.",
      timeEntryListSchema, false, listTimeEntries)
    tool('list_quotes', "Which quotes do I have? List owned quotes with status, version, currency and the stored client-facing total. Internal cost, margin and manual-pricing fields are never returned.",
      quoteListSchema, false, listQuotes)
    tool('get_quote', "Show quote Q with its line items. Get one owned quote with its sections and line items: description, quantity, unit and unit price. Internal cost, margin, risk and notes are never returned.",
      z.strictObject({ id }), false, getQuote)
  }

  registerReviewTools(register, taxCloseEnabled())

  if (taxIntakeEnabled()) {
    tool('get_tax_intake', 'Start here for tax prep, readiness and accountant handoff. For the requested year, scan owned accounts and projects for bookkeeping clues, read the saved intake and surface prioritized questions. Prior-year suggestions and ledger signals are not confirmed facts or filing determinations. Read-only.',
      getTaxIntakeSchema, false, getTaxIntake)
    tool('save_tax_intake', 'Replace or erase one year of non-executing tax intake memory. First show the exact answers to retain or remove and obtain explicit user consent to save them in Backoffice. Do not store inferences, taxpayer identifiers, street addresses, account numbers, documents or credentials. Rejects stale revisions. Does not alter the ledger or any tax close.',
      saveTaxIntakeSchema, true, saveTaxIntake)
  }

  if (taxCloseEnabled()) {
    tool('list_tax_closes', "Which rental closes do I have for a tax year? List owned rental closes, newest first, with their account scope. For tax prep, start with get_tax_intake if available, then get the live tax close workflow for the applicable close without waiting for a separate request; if closes overlap, keep their scopes separate and never pool their totals. A rental close is not a full return.",
      listTaxClosesSchema, false, listTaxClosesTool)
    tool('create_tax_close', "Create one owned rental tax close and seed one unverified statement period per month per selected account. Omit or pass null for projectId for an owner-level close. Optionally store per-property filing-owner defaults (propertyOwners keyed by project ID) so later bulk allocations need no call-time ownerMap. Does not mutate the ledger.",
      createTaxCloseSchema, true, createTaxCloseTool)
    tool('update_tax_close', "Owner-stated: edit one owned DRAFT or NEEDS_REVIEW close in place — filing owner, per-property filing-owner defaults (propertyOwners), property scope and account scope — without deleting it or its frozen snapshots. Pass expectedUpdatedAt from list_tax_closes; stale writes are rejected. Adding accounts seeds unverified periods; removing an account with reconciled periods, active allocations or movement matches is refused naming the blockers. Changing property scope is refused while active allocation sets exist.",
      updateTaxCloseSchema, true, updateTaxCloseTool)
    tool('get_close_status', "Was January bank-reconciled or owner-attested in close C? Report the reconciliation status of every account period in one owned rental tax close, with explicit per-period statuses (unverified, reconciled, owner_attested, needs_review, mismatched) and side-by-side counts. Owner-attested is kept separate from reconciled; a missing statement stays unverified even in a zero-activity month.",
      getCloseStatusSchema, false, getCloseStatusTool)
    tool('get_close_review_progress', "Read the saved draft checklist for one owned rental close: next stage and counts of pending and preparer-deferred items. Does not return notes or imply bank reconciliation or final approval. Use get_tax_close_workflow to merge saved progress with live blockers.",
      getCloseStatusSchema, false, getCloseReviewProgressTool)
    tool('set_close_review_stage', "Mark one saved checklist stage reviewed or reopened. Refuses to mark a stage reviewed while the live books still report a blocker for that stage or the saved checklist still has pending items, and rejects a stale revision. The saved checklist records human review; live blockers are reported by get_tax_close_workflow.",
      setCloseReviewStageSchema, true, setCloseReviewStageTool)
    tool('preview_allocation', "Preview splitting one owned transaction into rent, refundable deposits, expenses or an explicit unresolved remainder. Returns the current revision, whether the parts sum to the source row to the cent, and the change to property totals and deposit balances. Does not write.",
      previewAllocationSchema, false, previewAllocationTool)
    tool('preview_tax_close', "Read-only assessment for preparing a rental tax-year handoff. Returns reconciliation, bridge, property and deposit totals, candidate tax lines, unresolved items, the owner-attested period count (separate from reconciled), and a prioritized nextActions queue with a statement target and possible card-payment refund label conflicts. Surface the first concrete evidence requests; proposals are not verified matches. Does not approve, reconcile, or write.",
      previewTaxCloseSchema, false, previewTaxCloseTool)
    tool('preview_schedule_e', "Read-only per-property IRS Schedule E Part I workpaper (Lines 3–21, itemized Line 19 detail, cash vs non-cash split) for one owned rental close, including any saved shared-overhead proration. Candidate figures before Form 8582 / PAL limitations — the preparer verifies; never present as filing figures. Does not write.",
      previewScheduleESchema, false, previewScheduleETool)
    tool('get_tax_close_workflow', "Which live blockers are left in close C? Get one guided view of a rental tax-close handoff: saved checklist progress, live per-stage blockers, readiness (unreconciled counts exclude owner-attested periods, reported separately), unresolved counts, and prioritized next actions. Saved stage completion never suppresses a live blocker. Read-only.",
      getTaxCloseWorkflowSchema, false, getTaxCloseWorkflowTool)
    tool('triage_tax_close_scope', "Read-only pre-close scope triage for a tax year: partitions owned accounts into active (at least 5 rows), low-activity (1-4 rows, with sample dates) and zero-activity, recommends the active accounts as the close scope, and flags project hygiene clues. Clues only — never auto-excludes an account. Writes nothing.",
      triageTaxCloseScopeSchema, false, triageTaxCloseScopeTool)
    tool('list_close_transactions', "List in-scope transactions for one owned close with their active allocation split (if any), newest first, fully paginated with offset/limit/totalCount/nextOffset. allocationState filters to allocated rows or rows with no active set and no matched movement.",
      listCloseTransactionsSchema, false, listCloseTransactionsTool)
    tool('list_close_unresolved_items', "Page through every unresolved item of one owned close (the authoritative report view), with totalCount and nextOffset. Use after preview_tax_close, whose embedded unresolvedItems are capped.",
      listCloseUnresolvedItemsSchema, false, listCloseUnresolvedItemsTool)
    tool('propose_close_movements', "Propose unique exact opposite-leg movements between different accounts in the same currency, simulating matches without persisting anything. Amount and date alone do not prove a match; review the source evidence before using apply_movement_match.",
      proposeCloseMovementsSchema, false, proposeCloseMovementsTool)
    tool('list_close_snapshots', "List frozen snapshots for one owned close, most recent revision first. Use IDs with export_tax_close.",
      listCloseSnapshotsSchema, false, listCloseSnapshotsTool)
    tool('get_statement_period_detail', "Inspect one statement period directly. Get one owned statement period with its lines, timing items, statuses, balances, attestation kind/note/time when owner-attested, and in-scope ledger entries for reconciliation.",
      getStatementPeriodDetailSchema, false, getStatementPeriodDetailTool)
    if (statementAttestationEnabled()) {
      tool('attest_statement_period', "Owner-stated: stamp one owned statement period as owner-attested (never reconciled) — ZERO_ACTIVITY or CLOSED_ACCOUNT for a genuinely empty month (refused when ledger rows exist), or BALANCE_DECLARED with opening/closing balances read from the owner's statement, which must tie opening + ledger activity = closing to the cent; a mismatch is saved as mismatched with the exact difference. Never overwrites a reconciled period, a finalized close, or a locked month. Confirm the kind, balances and note with the owner first.",
        attestStatementPeriodSchema, true, attestStatementPeriodTool)
      tool('bulk_attest_zero_activity_periods', "Owner-stated: stamp every unverified, genuinely empty month (no ledger rows, no statement lines) for up to 50 owned accounts in one close as zero-activity or closed-account, with one shared note. Skipped months are counted by reason. All-or-nothing in one transaction; locked months refuse the batch. Confirm the accounts and note with the owner first.",
        bulkAttestZeroActivityPeriodsSchema, true, bulkAttestZeroActivityPeriodsTool)
    }
    tool('export_tax_close', "Return a stored, reproducible tax-close snapshot by ID: revision, content hash, totals and a relative authenticated download path. Preview and download agree to the cent even after later edits. Use the configured Backoffice origin for the path and do not fetch or forward the file yourself.",
      exportTaxCloseSchema, false, exportTaxCloseTool)
    tool('apply_allocation', "Replace the active split of one owned transaction, assigning each portion a treatment, property and filing owner. Pass the expected revision from preview_allocation and an idempotency key; a stale revision is rejected without changing the books.",
      applyAllocationSchema, true, applyAllocationTool)
    tool('freeze_tax_close', "Freeze the current rental tax close into an immutable draft workpaper, returning a snapshot ID, revision, content hash and download path. Final approval is app-only.",
      freezeTaxCloseSchema, true, (userId, input) => freezeTaxCloseTool(userId, input, userId))
    tool('apply_movement_match', "Persist one movement match between the two legs of a transfer or card settlement. Pass expectedUpdatedAt from list_tax_closes or the previous write to save a new match; an omitted or stale revision is refused. A retry of the same saved legs and amounts is read-only and returns the existing match; reusing a leg for a different match conflicts and writes nothing.",
      applyMovementMatchSchema, true, applyMovementMatchTool)
    tool('delete_tax_close', "Permanently delete one owned rental tax close and its dependent rows. Refuses when frozen snapshots exist unless force is true, because snapshots are immutable evidence.",
      deleteTaxCloseSchema, true, deleteTaxCloseTool)
  }

  if (propertyAccountingEnabled()) {
    tool('preview_overhead_proration', "Read-only simulation of shared-overhead proration for one owned rental close: preview the saved policy, or pass a method (EQUAL, UNIT_COUNT, SQUARE_FOOTAGE, GROSS_RENT_SHARE, CUSTOM_WEIGHTS) with targetProjectIds to simulate ad hoc. Returns exact cent allocations, weights, days owned and warnings. Writes nothing — saving a policy is app-only in Backoffice.",
      previewOverheadProrationSchema, false, previewOverheadProrationTool)
    tool('list_fixed_assets', "Which fixed assets do I have? List owned fixed assets (land, buildings, personal property) with basis, elections, prior accumulated depreciation and disposal status, optionally for one property. Read-only. Promotion, posting, disposal and legacy conversion are app-only.",
      listFixedAssetsSchema, false, listFixedAssetsTool)
    tool('preview_depreciation_schedule', "Show the suggested depreciation schedule for asset X. Read the recommended MACRS schedule for one owned fixed asset, including the reasoned basis, remaining annual rows, total scheduled depreciation and the MID_QUARTER_REQUIRED check over assets placed in the same year and currency. Recommended schedule — the preparer's Form 4562 governs; never present as filing figures. Does not write.",
      previewDepreciationScheduleSchema, false, previewDepreciationScheduleTool)
    tool('create_fixed_asset', "Onboard one existing fixed asset from the owner's prior Form 4562 (placed-in-service date, cost basis, §179/bonus elections, prior accumulated depreciation). Confirm the figures with the owner first; the asset is stamped provenance OWNER_STATED. Promoting ledger lines, posting depreciation, disposals and legacy conversion stay app-only.",
      createFixedAssetSchema, true, createFixedAssetTool)
    tool('list_mileage_trips', "Which mileage trips do I have? List owned mileage trips (date, route, purpose, one-way miles, round-trip flag, vehicle label, contemporaneous vs reconstructed), optionally filtered by property, year or vehicle. Read-only.",
      listMileageTripsSchema, false, listMileageTripsTool)
    tool('summarize_mileage', "Summarize my mileage by property for a year. Read the IRS standard-rate mileage summary: deduction cents bucketed per (property, rate period) with effective miles and trip counts — the Schedule E Line 6 figure source. Dates without a published IRS rate are rejected. Does not write.",
      summarizeMileageSchema, false, summarizeMileageTool)
    tool('create_mileage_trip', "Log one business mileage trip the owner reports (date, origin, destination, purpose, one-way miles, round-trip flag, vehicle label). Always stamped provenance OWNER_STATED and recordedAs RECONSTRUCTED — never contemporaneous. Confirm the trip with the owner first.",
      createMileageTripSchema, true, createMileageTripTool)
  }

  if (process.env.FINANCIAL_STATEMENTS_ENABLED === '1') {
    if (closeVelocityEnabled()) {
      tool('preview_statement_roles', "Project the impact of each suggested statement role on one owned set, including lease and deposit warnings and the number of affected locked rows. Each impact is calculated on its own. Read-only.",
        roleBatchPreviewInput, false, (userId, input) => roleBatches.preview(userId, input))
      if (mcpDirectApprovalEnabled()) {
        tool('apply_statement_roles', "Apply 1-50 reviewed statement role suggestions from preview_statement_roles using each category's expectedUpdatedAt and expectedLockedRowCount. Confirm with the owner before applying; browser approval remains available.",
          z.strictObject({ changes: roleBatchApplyInput }), true, (userId, input) => roleBatches.apply(userId, input.changes))
      }
    }
    tool('list_financial_statement_sets', "Start here for a P&L (profit and loss), income statement, balance sheet or lender package. List owned interim financial statement sets with entity, year, as-of date, status and latest revision, then preview the chosen set with preview_financial_statements. Amounts elsewhere are fixed-2 strings; no raw ledger rows are returned.",
      listFinancialStatementSetsSchema, false, listFinancialStatementSetsTool)
    tool('preview_financial_statements', "Show my P&L and balance sheet for one statement set. Read readiness, steps, nextActions, income statement, balance sheet, debt schedule and difference attribution for one owned set. Never call the figures audited, reviewed, or tax-return figures; drafts are drafts. Lead with the top two nextActions, naming accounts and months. Does not write and never issues.",
      previewFinancialStatementsSchema, false, previewFinancialStatementsTool)
    tool('list_balance_anchors', "Which dated balances back the statements? List dated balance anchors for owned statement accounts, with evidence text returned as data. Anchors are balances at the end of their day; entered tax-close statement periods are read through automatically and do not appear here.",
      listBalanceAnchorsSchema, false, listBalanceAnchorsTool)
    tool('list_debts', "Which debts belong on the lender debt schedule? List owned debts with their dated balances. Credit cards are not debts here; their balances come from account anchors.",
      listDebtsSchema, false, listDebtsTool)
    tool('list_balance_items', "Which balance items (assets/liabilities) do I have for the balance sheet? List owned balance items: fixed asset cost, improvements, accumulated depreciation, other assets and other liabilities. Point-in-time, carried forward until superseded.",
      listBalanceItemsSchema, false, listBalanceItemsTool)
    tool('create_financial_statement_set', "Create an interim statement set (year-to-date income statement and balance sheet). Confirm the entity name and personal project scope with the owner. When omitted, personal projects default to projects already marked PERSONAL by the owner, never inferred from labels. A retry with the same entity, year and as-of date returns the existing set.",
      createFinancialStatementSetSchema, true, createFinancialStatementSetTool)
    tool('update_financial_statement_set', "Update the scope of an owned statement set. Pass expectedUpdatedAt from the last read to reject a stale write.",
      updateFinancialStatementSetSchema, true, updateFinancialStatementSetTool)
    tool('freeze_financial_statements', "Freeze the current statements into an immutable draft snapshot and return its ID, revision, content hash and download path. Issuing is app-only; isDraft:false is rejected.",
      freezeFinancialStatementsSchema, true, (userId, input) => freezeFinancialStatementsTool(userId, input))
    tool('export_financial_statements', "Return totals and a relative authenticated download path for a stored statement snapshot. Preview and download agree to the cent even after later edits. Use the configured Backoffice origin; do not fetch or forward the file yourself.",
      exportFinancialStatementsSchema, false, exportFinancialStatementsTool)
    tool('create_balance_anchor', "Record one dated account balance (an anchor) for the lender statements. Balances written through the agent are recorded with owner-declared provenance; statement-entered evidence belongs in the app.",
      createBalanceAnchorSchema, true, createBalanceAnchorTool)
    tool('update_balance_anchor', "Update one owned balance anchor. Changing the balance or date through the agent re-records it as owner-declared.",
      updateBalanceAnchorSchema, true, updateBalanceAnchorTool)
    tool('delete_balance_anchor', "Delete one owned balance anchor.",
      deleteBalanceAnchorSchema, true, deleteBalanceAnchorTool)
    tool('create_debt', "Record one debt for the lender debt schedule (creditor, kind, terms, collateral).",
      createDebtSchema, true, createDebtTool)
    tool('update_debt', "Update one owned debt's terms or status. Pass null to clear nullable fields.",
      updateDebtSchema, true, updateDebtTool)
    tool('delete_debt', "Delete one owned debt and its dated balances.",
      deleteDebtSchema, true, deleteDebtTool)
    tool('create_debt_balance', "Record one dated balance for an owned debt.",
      createDebtBalanceSchema, true, createDebtBalanceTool)
    tool('delete_debt_balance', "Delete one dated balance from an owned debt.",
      deleteDebtBalanceSchema, true, deleteDebtBalanceTool)
    tool('create_balance_item', "Record one balance item (fixed asset cost, improvements, accumulated depreciation, other asset or liability) for the balance sheet.",
      createBalanceItemSchema, true, createBalanceItemTool)
    tool('update_balance_item', "Update one owned balance item. Pass null to clear nullable fields.",
      updateBalanceItemSchema, true, updateBalanceItemTool)
    tool('delete_balance_item', "Delete one owned balance item.",
      deleteBalanceItemSchema, true, deleteBalanceItemTool)
  }
}
