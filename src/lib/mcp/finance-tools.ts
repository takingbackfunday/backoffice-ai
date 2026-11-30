import { clerkClient } from '@clerk/nextjs/server'
import { isClerkAuthInfo, requireAdditionalScopes } from '@clerk/mcp-tools/next'
import type { McpServer, StandardSchemaWithJSON } from '@modelcontextprotocol/server'
import { z } from 'zod/v4'
import { changeSetOrigin } from '@/lib/finance/ledger-change-sets/config'
import { LedgerChangeSetError, proposalId, proposalInput } from '@/lib/finance/ledger-change-sets/policy'
import { changeSets } from '@/lib/finance/ledger-change-sets/server'
import { money } from '@/lib/money'
import { prisma } from '@/lib/prisma'
import { canUseFinance, FINANCE_WRITE } from './finance-access'
import { toolOutputs, toolTitles } from './output-schemas'
import { buildFinanceExport, previewFinanceExport } from './finance-report'
import { previewCategorizationRule, rulePreviewSchema } from './finance-rule-preview'
import { TaxCloseServiceError } from '@/lib/tax-close/service'
import {
  applyAllocationSchema, applyAllocationTool, applyMovementMatchSchema, applyMovementMatchTool,
  createTaxCloseSchema, createTaxCloseTool,
  exportTaxCloseSchema, exportTaxCloseTool,
  freezeTaxCloseSchema, freezeTaxCloseTool, getCloseReviewProgressTool, getCloseStatusSchema, getCloseStatusTool,
  getStatementPeriodDetailSchema, getStatementPeriodDetailTool,
  listCloseSnapshotsSchema, listCloseSnapshotsTool, listCloseTransactionsSchema, listCloseTransactionsTool,
  listTaxClosesSchema, listTaxClosesTool,
  previewAllocationSchema, previewAllocationTool, previewTaxCloseSchema, previewTaxCloseTool,
  proposeCloseMovementsSchema, proposeCloseMovementsTool,
  taxCloseEnabled,
} from './tax-close-data'
import {
  billListSchema, invoiceListSchema, listBills, listInvoices, listReceipts, listWorkOrders,
  obligationsReadsEnabled, receiptListSchema, workOrderListSchema,
} from './obligations-data'
import {
  accountSelect, amountFilters, categorySelect, createTransaction, currencyCode, dateFilters, FinanceInputError, groupSelect, id,
  institutionWhere, name, paged, pagination, payeeSelect, projectSelect, requireCategory, requireGroup,
  requireOwnedAccount, requireOwnedCategoryFilter, requireOwnedGroup, requireOwnedPayee, requireOwnedProject,
  serializeTransactionList, transactionFields, transactionFilter, transactionListSelect, updateTransaction,
} from './finance-data'
import {
  getJob, getQuote, jobListSchema, listJobs, listQuotes, listTimeEntries, quoteListSchema, studioReadsEnabled,
  timeEntryListSchema,
} from './studio-data'

const pageSchema = z.strictObject(pagination)
const type = z.enum(['CREDIT_CARD', 'DEBIT_CARD', 'CHECKING', 'SAVINGS', 'BUSINESS_CHECKING', 'TRUST_ACCOUNT'])
const currency = currencyCode.default('USD')
const groupFields = {
  name, sortOrder: z.number().int().min(0).max(10000).optional(),
  taxType: z.enum(['income', 'expense', 'non_deductible']).nullable().optional(),
  scheduleRef: z.string().trim().max(100).nullable().optional(),
}
const categoryFields = { name, groupId: id, sortOrder: groupFields.sortOrder }
const payeeFields = { name, defaultCategoryId: id.nullable().optional() }
const institutionSelect = { id: true, name: true, country: true, isGlobal: true } as const
const filterFields = {
  ...dateFilters, ...amountFilters, accountId: id.optional(), payeeId: id.optional(),
  categoryId: id.nullable().optional().describe('Filter by current category ID. Pass null for no stored category ID (may still have a legacy category label).'),
  projectId: id.nullable().optional().describe('Filter to one project by ID. Pass null for unassigned transactions or omit to include both assigned and unassigned.'),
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

export function registerFinanceTools(server: McpServer) {
  function tool<S extends z.ZodType>(toolName: string, description: string, inputSchema: S, write: boolean, run: (userId: string, input: z.output<S>) => Promise<unknown>) {
    // Writes stay published so clients can discover them; the scope check
    // below + scopeChallenge steer read-only tokens to re-authenticate.
    const output = toolOutputs[toolName]
    server.registerTool(toolName, {
      title: toolTitles[toolName],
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
        const data = await run(userId, args)
        const structured = output && data && typeof data === 'object' && !Array.isArray(data)
          ? data as Record<string, unknown>
          : undefined
        return {
          content: [{ type: 'text' as const, text: JSON.stringify(data) }],
          ...(structured ? { structuredContent: structured } : {}),
        }
      } catch (cause) {
        if (cause instanceof FinanceInputError || cause instanceof LedgerChangeSetError || cause instanceof TaxCloseServiceError) return error(cause.message)
        const code = cause && typeof cause === 'object' && 'code' in cause ? cause.code : undefined
        if (code === 'P2025') return error('Record not found.')
        if (code === 'P2002') return error('A record with these details already exists.')
        // Do not return raw database errors or log financial payloads.
        console.error('[finance-mcp] tool failed', toolName)
        return error('Backoffice could not complete the operation.')
      }
    })
  }

  function edit<S extends z.ZodRawShape>(toolName: string, description: string, fields: S, run: (userId: string, input: z.output<ReturnType<typeof updateSchema<S>>>) => Promise<unknown>) {
    tool(toolName, description, updateSchema(fields), true, (userId, args) => {
      if (!Object.keys(args.changes).length) throw new FinanceInputError('Provide at least one change.')
      return run(userId, args)
    })
  }

  tool('list_institutions', 'List institutions available when creating a bookkeeping account.', pageSchema, false, (userId, input) =>
    paged(input, window => prisma.institutionSchema.findMany({ where: institutionWhere(userId), select: institutionSelect, orderBy: [{ name: 'asc' }, { id: 'asc' }], ...window })))

  tool('list_accounts', 'List your finance accounts and their currencies. Does not return bank credentials.', pageSchema, false, (userId, input) =>
    paged(input, window => prisma.account.findMany({ where: { userId }, select: accountSelect, orderBy: [{ name: 'asc' }, { id: 'asc' }], ...window })))

  tool('create_account', 'Create a bookkeeping account, not a live bank connection.', z.strictObject({ name, type, currency, institutionSchemaId: id }), true, async (userId, input) => {
    if (!await prisma.institutionSchema.findFirst({ where: { ...institutionWhere(userId), id: input.institutionSchemaId }, select: { id: true } })) {
      throw new FinanceInputError('Institution not found.')
    }
    return prisma.account.create({ data: { ...input, userId }, select: accountSelect })
  })

  edit('update_account', 'Rename a bookkeeping account without changing its currency or bank connection.', { name }, (userId, { id, changes }) =>
    prisma.account.update({ where: { id, userId }, data: changes, select: accountSelect }))

  tool('list_import_batches', 'List recorded transaction import batches for one owned account, newest first. Returns import timestamps and stored row/skip counts, not filenames, statement coverage, or reconciliation evidence.',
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

  tool('list_projects', 'List your projects (workspaces) with their ID, name, slug, type and active status. Read-only discovery; no contacts, addresses or tenant data.',
    z.strictObject({ ...pagination, isActive: z.boolean().optional().describe('Omit to include both active and inactive projects.') }), false, (userId, input) =>
    paged(input, window => prisma.workspace.findMany({
      where: { userId, ...(input.isActive === undefined ? {} : { isActive: input.isActive }) },
      select: projectSelect, orderBy: [{ name: 'asc' }, { id: 'asc' }], ...window,
    })))
  tool('get_project', 'Get one of your projects (workspaces) by ID. Returns ID, name, slug, type and active status only.',
    z.strictObject({ id }), false, async (userId, input) => {
      const project = await prisma.workspace.findFirst({ where: { id: input.id, userId }, select: projectSelect })
      if (!project) throw new FinanceInputError('Record not found.')
      return project
    })

  tool('list_category_groups', 'List your finance category groups, ordered by sort order then ID. Groups are the top level of the category tree; use list_categories with a groupId to read one group\'s categories.', pageSchema, false, (userId, input) =>
    paged(input, window => prisma.categoryGroup.findMany({ where: { userId }, select: groupSelect, orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }], ...window })))
  tool('create_category_group', 'Create a finance category group.', z.strictObject(groupFields), true, (userId, input) =>
    prisma.categoryGroup.create({ data: { ...input, userId }, select: groupSelect }))
  edit('update_category_group', 'Update a finance category group.', groupFields, (userId, { id, changes }) =>
    prisma.categoryGroup.update({ where: { id, userId }, data: changes, select: groupSelect }))

  tool('list_categories', 'List your finance categories, optionally by category group. Ordered by sort order then ID.', z.strictObject({ ...pagination, groupId: id.optional() }), false, async (userId, input) => {
    await requireOwnedGroup(userId, input.groupId)
    return paged(input, window => prisma.category.findMany({ where: { userId, groupId: input.groupId }, select: categorySelect, orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }], ...window }))
  })
  tool('create_category', 'Create a category in one of your finance category groups.', z.strictObject(categoryFields), true, async (userId, input) => {
    await requireGroup(userId, input.groupId)
    return prisma.category.create({ data: { ...input, userId }, select: categorySelect })
  })
  edit('update_category', 'Rename, reorder or move a finance category.', categoryFields, async (userId, { id, changes }) => {
    await requireGroup(userId, changes.groupId)
    return prisma.category.update({ where: { id, userId }, data: changes, select: categorySelect })
  })

  tool('list_payees', 'List your transaction payees, ordered by name then ID. A payee may carry a default category; resolve defaultCategoryId with list_categories.', pageSchema, false, (userId, input) =>
    paged(input, window => prisma.payee.findMany({ where: { userId }, select: payeeSelect, orderBy: [{ name: 'asc' }, { id: 'asc' }], ...window })))
  tool('create_payee', 'Create a payee, optionally with a default category.', z.strictObject(payeeFields), true, async (userId, input) => {
    await requireCategory(userId, input.defaultCategoryId)
    return prisma.payee.create({ data: { ...input, userId }, select: payeeSelect })
  })
  edit('update_payee', 'Rename a payee or change its default category. Pass null to clear it.', payeeFields, async (userId, { id, changes }) => {
    await requireCategory(userId, changes.defaultCategoryId)
    return prisma.payee.update({ where: { id, userId }, data: changes, select: payeeSelect })
  })

  tool('list_transactions', 'List finance transactions with their project ID and name. Filter by IDs, description substring, inclusive UTC dates, or signed amount in one currency. Invoice-payment and bill-linked rows are included; linkage flags report visible evidence, not edit eligibility.',
    z.strictObject({ ...pagination, ...filterFields, search: z.string().trim().min(1).max(200).optional() }), false, async (userId, input) => {
      await requireTransactionFilterOwnership(userId, input)
      const where = transactionFilter(userId, input)
      const result = await paged(input, window => prisma.transaction.findMany({ where, select: transactionListSelect(userId), orderBy: [{ date: 'desc' }, { id: 'asc' }], ...window }))
      return { ...result, items: result.items.map(row => serializeTransactionList(userId, row)) }
    })
  tool('create_transaction', 'Record one manual finance transaction. Dates use YYYY-MM-DD and amounts are signed decimal strings. Does not move money.',
    z.strictObject({ accountId: id, ...transactionFields }), true, createTransaction)
  edit('update_transaction', 'Edit one transaction, including category, payee, tags and notes. Pass null to clear nullable fields.', transactionFields, (userId, { id, changes }) =>
    updateTransaction(userId, id, changes))

  if (changeSetOrigin()) {
    tool('propose_transaction_change_set', 'Save a proposal for one category and/or project patch across 1–25 explicit owned transactions. Does not edit the ledger. Present the relative review path on the configured Backoffice origin so the signed-in owner can review and approve it there; do not fetch or approve it yourself.',
      proposalInput, true, changeSets.propose)
    tool('get_transaction_change_set', 'Check the status of one owned ledger change set. Returns metadata, not the changes. Open the relative review path in Backoffice to review or see a receipt.',
      z.strictObject({ id: proposalId }), false, (userId, { id }) => changeSets.status(userId, id))
  }

  tool('summarize_transactions', 'Return transaction inflows, outflows (positive magnitude), net and count per currency for an inclusive date range. Optionally filter signed amounts within one currency. Includes transfers and is not a profit or net-worth report.',
    z.strictObject({ ...filterFields, dateFrom: z.iso.date(), dateTo: z.iso.date() }), false, async (userId, input) => {
      await requireTransactionFilterOwnership(userId, input)
      const where = transactionFilter(userId, input)
      const group = (positive: boolean) => {
        const sign = { amount: positive ? { gte: 0 } : { lt: 0 } }
        return prisma.transaction.groupBy({
          by: ['accountId'], where: where.amount ? { AND: [where, sign] } : { ...where, ...sign },
          _sum: { amount: true }, _count: { _all: true },
        })
      }
      const [inflows, outflows, accounts] = await Promise.all([
        group(true), group(false), prisma.account.findMany({ where: { userId, id: input.accountId }, select: { id: true, currency: true } }),
      ])
      const currencies = new Map(accounts.map(a => [a.id, a.currency]))
      const totals = new Map<string, { inflow: ReturnType<typeof money>; outflow: ReturnType<typeof money>; count: number }>()
      for (const [kind, rows] of [['inflow', inflows], ['outflow', outflows]] as const) {
        for (const row of rows) {
          const code = currencies.get(row.accountId)
          if (!code) continue
          const item = totals.get(code) ?? { inflow: money(0), outflow: money(0), count: 0 }
          item[kind] = item[kind].plus(money(row._sum.amount ?? 0).abs())
          item.count += row._count._all
          totals.set(code, item)
        }
      }
      return { dateFrom: input.dateFrom, dateTo: input.dateTo, currencies: [...totals].sort(([a], [b]) => a.localeCompare(b)).map(([currency, item]) => ({
        currency, inflow: item.inflow.toFixed(2), outflow: item.outflow.toFixed(2), net: item.inflow.minus(item.outflow).toFixed(2), count: item.count,
      })) }
    })

  tool('preview_categorization_rule', 'Preview one proposed categorization condition over owned transactions in explicit accounts and dates. Optionally limit to genuinely uncategorized transactions, using the same category resolution as accountant export. Returns an exact match count and up to 20 examples, or fails when scope exceeds 2,000 candidates. Does not save or apply a rule.',
    rulePreviewSchema, false, previewCategorizationRule)

  tool('preview_finance_export', 'Preview an accountant export for explicit owned accounts and an inclusive UTC date range. Returns scope, per-currency gross and categorized-transfer-excluded totals, account coverage and a relative authenticated download path; it returns no ledger rows or descriptions. Use the configured Backoffice app origin for the path, do not fetch the file yourself or forward it to third parties. The workbook is recomputed on download and may differ if the books change.',
    z.strictObject({
      dateFrom: z.iso.date(), dateTo: z.iso.date(),
      accountIds: z.array(id).min(1).max(50).describe('1-50 distinct owned account IDs. There is no implicit all-accounts export.'),
      projectId: id.nullable().optional().describe('Filter to one owned project by ID. Pass null for physically unassigned transactions or omit to include both.'),
    }), false, (userId, input) => buildFinanceExport(userId, input).then(previewFinanceExport))

  if (obligationsReadsEnabled()) {
    tool('list_invoices', 'List owned invoice summaries: status, issue and due dates, currency, line-item total, non-voided payments, outstanding balance and an overdue flag. Returns no line items, notes or contact details, and does not reconcile invoices to bank activity.',
      invoiceListSchema, false, listInvoices)
    tool('list_bills', 'List owned bills with status, amounts and dates. Returns a linked bank transaction ID only when that transaction is owned. Bill currency is not recorded, so amounts are unaggregated and are not a currency total.',
      billListSchema, false, listBills)
    tool('list_work_orders', 'List owned work orders with status, vendor ID and name, agreed cost and schedule dates. Returns no description or document links.',
      workOrderListSchema, false, listWorkOrders)
    tool('list_receipts', 'List owned receipt metadata. Reports OCR presence as a boolean only; never returns OCR text, extracted fields, hashes, thumbnails or file URLs. Linked transaction and invoice IDs are returned only when owned.',
      receiptListSchema, false, listReceipts)
  }

  if (studioReadsEnabled()) {
    tool('list_jobs', 'List owned client jobs with status, budget, dates, billing type and rate. Returns the client business name only; no contact details, addresses or job description.',
      jobListSchema, false, listJobs)
    tool('get_job', 'Get one owned client job, including its description. Identifiers are derived from the signed-in token.',
      z.strictObject({ id }), false, getJob)
    tool('list_time_entries', 'List owned time entries with date, minutes, billable flag and rate, optionally by date range, job or project. A job link from another owner is omitted from the row.',
      timeEntryListSchema, false, listTimeEntries)
    tool('list_quotes', 'List owned quotes with status, version, currency and the stored client-facing total. Internal cost, margin and manual-pricing fields are never returned.',
      quoteListSchema, false, listQuotes)
    tool('get_quote', 'Get one owned quote with its sections and line items: description, quantity, unit and unit price. Internal cost, margin, risk and notes are never returned.',
      z.strictObject({ id }), false, getQuote)
  }

  if (taxCloseEnabled()) {
    tool('list_tax_closes', 'List your owned rental tax-year closes, newest first. Use the returned IDs with the other tax-close tools.',
      listTaxClosesSchema, false, listTaxClosesTool)
    tool('create_tax_close', 'Create one owned rental tax close and seed one unverified statement period per month per selected account. Omit or pass null for workspaceId for an owner-level close. Does not mutate the ledger.',
      createTaxCloseSchema, true, createTaxCloseTool)
    tool('get_close_status', 'Report the reconciliation status of every account period in one owned rental tax close. Returns explicit per-period statuses (unverified, reconciled, needs_review, mismatched) and counts; a missing statement stays unverified even in a zero-activity month.',
      getCloseStatusSchema, false, getCloseStatusTool)
    tool('get_close_review_progress', 'Read the saved draft checklist for one owned rental close: the next stage and counts of pending and preparer-deferred items. Does not return notes or imply bank reconciliation or final approval.',
      getCloseStatusSchema, false, getCloseReviewProgressTool)
    tool('preview_allocation', 'Preview a proposed split of one owned transaction into rent, refundable deposits, expenses or an explicit unresolved remainder. Returns the current revision, whether the parts sum to the source row to the cent, and the change to property totals and deposit balances. Does not write.',
      previewAllocationSchema, false, previewAllocationTool)
    tool('preview_tax_close', 'Summarize one owned rental tax close: reconciliation statuses, the disjoint bridge, property totals, deposit balances, candidate tax lines and unresolved items. Unresolved items stay visible and are excluded from candidate tax lines.',
      previewTaxCloseSchema, false, previewTaxCloseTool)
    tool('list_close_transactions', 'List in-scope transactions for one owned close with their active allocation split (if any), newest first. Returns at most limit rows (max 500); truncated is true when the result hits the limit.',
      listCloseTransactionsSchema, false, listCloseTransactionsTool)
    tool('propose_close_movements', 'Propose movement matches for in-scope transactions — opposite-leg transfers and card settlements within the date window. Persists nothing; writing a match uses apply_movement_match.',
      proposeCloseMovementsSchema, false, proposeCloseMovementsTool)
    tool('list_close_snapshots', 'List frozen snapshots for one owned close, most recent revision first. Use IDs with export_tax_close.',
      listCloseSnapshotsSchema, false, listCloseSnapshotsTool)
    tool('get_statement_period_detail', 'Get one owned statement period with its lines, timing items, statuses, balances, and in-scope ledger entries for reconciliation.',
      getStatementPeriodDetailSchema, false, getStatementPeriodDetailTool)
    tool('export_tax_close', 'Return a stored, reproducible tax-close snapshot by ID: revision, content hash, totals and a relative authenticated download path. Preview and download agree to the cent even after later edits. Use the configured Backoffice origin for the path and do not fetch or forward the file yourself.',
      exportTaxCloseSchema, false, exportTaxCloseTool)
    tool('apply_allocation', 'Replace the active split of one owned transaction, assigning each portion a treatment, property and filing owner. Requires finance:write, the expected revision from preview_allocation, and an idempotency key; a stale revision is rejected without changing the books.',
      applyAllocationSchema, true, applyAllocationTool)
    tool('freeze_tax_close', 'Freeze the current rental tax close into an immutable snapshot for the preparer. Requires finance:write. Returns the snapshot ID, revision, content hash and download path.',
      freezeTaxCloseSchema, true, (userId, input) => freezeTaxCloseTool(userId, input, userId))
    tool('apply_movement_match', 'Persist one movement match between the two legs of a transfer or card settlement. Requires finance:write. A retry of the same legs and amounts returns the applied match; reusing a leg for a different match conflicts and writes nothing.',
      applyMovementMatchSchema, true, applyMovementMatchTool)
  }
}
