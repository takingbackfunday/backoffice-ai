import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { POST } from '@/app/mcp/route'
import { FINANCE_READ, FINANCE_WRITE } from './finance-access'
import { toolOutputs, toolTitles } from './output-schemas'
import { money } from '@/lib/money'
import { getReviewTool } from './review-tools'
import { getStatementPeriodDetailTool } from './tax-close-data'

const mocks = vi.hoisted(() => ({
  authenticateRequest: vi.fn(), verifyOpaque: vi.fn(), getUser: vi.fn(), listAccounts: vi.fn(),
  createAccount: vi.fn(), updateAccount: vi.fn(), findInstitution: vi.fn(),
  listSavedRules: vi.fn(),
  findAccount: vi.fn(), findCategory: vi.fn(), updateCategory: vi.fn(), findPayee: vi.fn(), findGroup: vi.fn(), createTransaction: vi.fn(), updateTransaction: vi.fn(),
  listTransactions: vi.fn(), groupTransactions: vi.fn(), listProjects: vi.fn(), findProject: vi.fn(), updateProject: vi.fn(), listImportBatches: vi.fn(),
  proposeChangeSet: vi.fn(), proposeRuleChangeSet: vi.fn(), getChangeSet: vi.fn(), reviewChangeSet: vi.fn(), resolveChangeSet: vi.fn(),
  previewPropertyChange: vi.fn(), reviewPropertyChange: vi.fn(), applyPropertyChange: vi.fn(), resolvePropertyChange: vi.fn(),
  listInvoices: vi.fn(), listBills: vi.fn(), listWorkOrders: vi.fn(), findWorkOrder: vi.fn(), findVendor: vi.fn(),
  listVendors: vi.fn(), updatePayee: vi.fn(), listPayees: vi.fn(),
  listReceipts: vi.fn(), listInvoiceLineItems: vi.fn(),
  listJobs: vi.fn(), findJob: vi.fn(), listTimeEntries: vi.fn(), listQuotes: vi.fn(), findQuote: vi.fn(),
  taxCloseFindMany: vi.fn(), taxCloseFindFirst: vi.fn(), taxCloseDeleteMany: vi.fn(),
  intakeFindUnique: vi.fn(), intakeFindFirst: vi.fn(), intakeCreate: vi.fn(), intakeUpdate: vi.fn(), intakeDelete: vi.fn(),
  reviewCreateMany: vi.fn(), reviewUpdateMany: vi.fn(),
  statementPeriodFindFirst: vi.fn(), statementPeriodFindMany: vi.fn(),
  allocationSetFindMany: vi.fn(), closeSnapshotFindMany: vi.fn(), closeSnapshotCount: vi.fn(),
  movementMatchFindMany: vi.fn(),
  readTransaction: vi.fn(), proposeAttribution: vi.fn(), proposeAllocationBatch: vi.fn(), reviewAllocationBatch: vi.fn(), resolveAllocationBatch: vi.fn(), previewRoleBatch: vi.fn(), applyRoleBatch: vi.fn(),
  splitFindMany: vi.fn(), splitCount: vi.fn(), splitCreateMany: vi.fn(), splitDeleteMany: vi.fn(),
  listFixedAssets: vi.fn(), findFixedAssetRow: vi.fn(), createFixedAssetRow: vi.fn(),
  listMileageTrips: vi.fn(), createMileageTripRow: vi.fn(),
  findTransaction: vi.fn(), updateManyTransactions: vi.fn(), findCategories: vi.fn(), listDebts: vi.fn(), findMatchedMovement: vi.fn(), countTransactions: vi.fn(),
  findDebt: vi.fn(), listEscrowEntries: vi.fn(), findUserPreference: vi.fn(),
  financialReviewFindMany: vi.fn(), financialReviewFindFirst: vi.fn(), reviewReceiptFindMany: vi.fn(),
  mockListReviews: vi.fn(), mockPreviewScope: vi.fn(), mockReviewDetail: vi.fn(), mockGetObservedCoverage: vi.fn(),
  changeAccount: vi.fn(), requireActiveAccount: vi.fn(), invalidateSnapshotCache: vi.fn(),
  readScopedStatementChecks: vi.fn(), readStatementChecks: vi.fn(), checkCommittedUpload: vi.fn(),
}))
vi.mock('@/lib/source-statements/read-checks', () => ({
  readScopedStatementChecks: mocks.readScopedStatementChecks,
  readStatementChecks: mocks.readStatementChecks,
  checkCommittedUpload: mocks.checkCommittedUpload,
}))
vi.mock('@/lib/accounts', () => ({ changeAccount: mocks.changeAccount, requireActiveAccount: mocks.requireActiveAccount }))
vi.mock('@/lib/agent/snapshot-cache', () => ({ invalidateSnapshotCache: mocks.invalidateSnapshotCache }))
vi.mock('@/lib/tax-close/allocation-batch-server', () => ({ allocationBatches: { propose: mocks.proposeAllocationBatch, review: mocks.reviewAllocationBatch, resolve: mocks.resolveAllocationBatch } }))
vi.mock('@/lib/domain/review-service', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/domain/review-service')>()),
  listReviews: mocks.mockListReviews,
  previewScope: mocks.mockPreviewScope,
  reviewDetail: mocks.mockReviewDetail,
}))
vi.mock('@/lib/domain/observed-coverage', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/domain/observed-coverage')>()),
  getObservedCoverage: mocks.mockGetObservedCoverage,
}))
vi.mock('@/lib/financial-statements/role-batch-server', () => ({ roleBatches: { preview: mocks.previewRoleBatch, apply: mocks.applyRoleBatch } }))
vi.mock('@/lib/finance/ledger-change-sets/server', () => ({ changeSets: { propose: mocks.proposeChangeSet, proposeAttribution: mocks.proposeAttribution, proposeRuleCategorization: mocks.proposeRuleChangeSet, status: mocks.getChangeSet, review: mocks.reviewChangeSet, resolve: mocks.resolveChangeSet } }))
vi.mock('@/lib/finance/property-changes/server', () => ({ propertyChanges: { preview: mocks.previewPropertyChange, review: mocks.reviewPropertyChange, applyWithApproval: mocks.applyPropertyChange, resolveBrowser: mocks.resolvePropertyChange } }))
vi.mock('@clerk/nextjs/server', () => ({ clerkClient: async () => ({
  authenticateRequest: mocks.authenticateRequest, users: { getUser: mocks.getUser },
  idPOAuthAccessToken: { verify: mocks.verifyOpaque },
}) }))
vi.mock('@/lib/prisma', () => ({ prisma: {
  $transaction: mocks.readTransaction,
  categorizationRule: { findMany: mocks.listSavedRules },
  $queryRaw: async () => [{ acquired: 1 }],
  periodLock: { findUnique: async () => null },
  account: { findMany: mocks.listAccounts, findFirst: mocks.findAccount, create: mocks.createAccount, update: mocks.updateAccount },
  institutionSchema: { findFirst: mocks.findInstitution },
  payee: { findFirst: mocks.findPayee, findMany: mocks.listPayees, update: mocks.updatePayee },
  category: { findFirst: mocks.findCategory, findMany: mocks.findCategories, update: mocks.updateCategory },
  categoryGroup: { findFirst: mocks.findGroup }, transaction: {
    create: mocks.createTransaction, update: mocks.updateTransaction, findFirst: mocks.findTransaction,
    findMany: mocks.listTransactions, groupBy: mocks.groupTransactions, updateMany: mocks.updateManyTransactions,
    count: mocks.countTransactions,
  },
  transactionSplit: {
    findMany: mocks.splitFindMany, count: mocks.splitCount,
    createMany: mocks.splitCreateMany, deleteMany: mocks.splitDeleteMany,
  },
  debt: { findMany: mocks.listDebts, findFirst: mocks.findDebt },
  escrowEntry: { findMany: mocks.listEscrowEntries },
  fixedAsset: { findMany: mocks.listFixedAssets, findFirst: mocks.findFixedAssetRow, create: mocks.createFixedAssetRow },
  mileageTrip: { findMany: mocks.listMileageTrips, create: mocks.createMileageTripRow },
  project: { findMany: mocks.listProjects, findFirst: mocks.findProject, update: mocks.updateProject },
  userPreference: { findUnique: mocks.findUserPreference },
  importBatch: { findMany: mocks.listImportBatches },
  invoice: { findMany: mocks.listInvoices },
  bill: { findMany: mocks.listBills },
  workOrder: { findMany: mocks.listWorkOrders, findFirst: mocks.findWorkOrder },
  vendor: { findFirst: mocks.findVendor, findMany: mocks.listVendors },
  receipt: { findMany: mocks.listReceipts },
  invoiceLineItem: { findMany: mocks.listInvoiceLineItems },
  job: { findMany: mocks.listJobs, findFirst: mocks.findJob },
  timeEntry: { findMany: mocks.listTimeEntries },
  quote: { findMany: mocks.listQuotes, findFirst: mocks.findQuote },
  taxClose: { findMany: mocks.taxCloseFindMany, findFirst: mocks.taxCloseFindFirst, deleteMany: mocks.taxCloseDeleteMany },
  taxIntakeProfile: {
    findUnique: mocks.intakeFindUnique, findFirst: mocks.intakeFindFirst, create: mocks.intakeCreate,
    update: mocks.intakeUpdate, deleteMany: mocks.intakeDelete,
  },
  taxCloseReviewProgress: { createMany: mocks.reviewCreateMany, updateMany: mocks.reviewUpdateMany },
  statementPeriod: { findFirst: mocks.statementPeriodFindFirst, findMany: mocks.statementPeriodFindMany },
  allocationSet: { findMany: mocks.allocationSetFindMany },
  securityDepositEvent: { findMany: async () => [] },
  movementMatch: { findMany: mocks.movementMatchFindMany, findFirst: mocks.findMatchedMovement },
  closeSnapshot: { findMany: mocks.closeSnapshotFindMany, count: mocks.closeSnapshotCount },
  financialReview: { findMany: mocks.financialReviewFindMany, findFirst: mocks.financialReviewFindFirst },
  reviewReceipt: { findMany: mocks.reviewReceiptFindMany },
} }))

const endpoint = 'https://backoffice.cv/mcp'
const issuer = 'https://clerk.backoffice.cv'
const userId = 'user_finance_owner'
const publishableKey = `pk_live_${Buffer.from(`${new URL(issuer).host}$`).toString('base64')}`
const keys = generateKeyPairSync('rsa', { modulusLength: 2048 })
// Exercise Clerk's real SDK verification without a network call. Use its CJS
// export because Vitest's native Node loader cannot resolve Clerk's ESM internals.
const { createClerkClient } = createRequire(import.meta.url)('@clerk/nextjs/server') as typeof import('@clerk/nextjs/server')
const clerk = createClerkClient({ publishableKey, secretKey: 'sk_live_test_fixture',
  jwtKey: keys.publicKey.export({ type: 'spki', format: 'pem' }).toString() })
let grantedToken: string

function rpc(method: string, params?: object, { token = grantedToken, origin, id = 1 }: { token?: string | false; origin?: string; id?: number } = {}) {
  return POST(new Request(endpoint, {
    method: 'POST',
    headers: {
      'content-type': 'application/json', accept: 'application/json, text/event-stream',
      'mcp-protocol-version': '2025-11-25',
      ...(token ? { authorization: `Bearer ${token}` } : {}), ...(origin ? { origin } : {}),
    },
    body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
  }))
}

function signedToken(claims: Record<string, unknown> = {}, type = 'at+jwt') {
  const now = Math.floor(Date.now() / 1000)
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url')
  const header = encode({ typ: type, alg: 'RS256', kid: 'finance-test-key' })
  const payload = encode({ iss: issuer, aud: endpoint, exp: now + 600, iat: now - 1,
    sub: userId, client_id: 'test-client', jti: 'test-token', scope: FINANCE_READ, ...claims })
  const signature = sign('sha256', Buffer.from(`${header}.${payload}`), keys.privateKey).toString('base64url')
  return `${header}.${payload}.${signature}`
}

function grant(...scopes: string[]) {
  grantedToken = signedToken({ scope: scopes.join(' ') })
}

async function rpcBody(response: Response) {
  const text = await response.text()
  const data = text.split('\n').find(line => line.startsWith('data: '))
  return JSON.parse(data?.slice(6) ?? text)
}


/**
 * M1 rigorous RPC catalog contract (SDD composable Finance MCP §2, §6).
 *
 * Baseline captured from `git archive HEAD` (a5106a2) before M1/M2 edits:
 * 128 tools, 71 read / 57 write, 349,954 compact bytes, 108 with output
 * schemas, 20 text-only exceptions. The fixture now stores per-tool schema
 * digests (plus name/title/readOnly/output-presence and byte lengths) of that
 * baseline instead of the full schemas; descriptions are omitted on purpose
 * (M1 rewrites them) and checked structurally — writes name `finance:write`
 * exactly once, reads never. M2 is required, not optional: with
 * `MCP_REVIEW_HANDOFF_ENABLED=1` + `MCP_REVIEW_READS_ENABLED=1` the catalog
 * MUST be 131 tools, with the scoped `list_reviews` schemas pinned in the
 * fixture. M3 adds `preview_review_decision` only when
 * `MCP_REVIEW_PREPARE_ENABLED=1` is also set (132 tools, 75 read / 57 write,
 * 112 with output schemas). M4 adds `request_review_confirmation` +
 * `apply_review_decision` only when `MCP_REVIEW_APPLY_ENABLED=1` is also set
 * (134 tools, 75 read / 59 write, 114 with output schemas). Parity
 * page/tool inventory lives in
 * finance.test.ts (all gates + R + P); this file owns the RPC
 * signature/gate contract.
 * The mocked RPC harness above is copied from finance.test.ts (vitest mocks
 * are per-file); only tools/list is exercised — handlers stay covered there.
 */

type ListedTool = {
  name: string
  title?: string
  description?: string
  inputSchema?: unknown
  outputSchema?: unknown
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean; openWorldHint?: boolean }
  [key: string]: unknown
}

type FixtureEntry = {
  name: string; title: string; ro: boolean; output: boolean
  inD: string; inB: number; outD: string | null; outB: number
}
const fixture = JSON.parse(readFileSync(new URL('./__fixtures__/finance-catalog-baseline.json', import.meta.url), 'utf8')) as {
  meta: { baselineToolCount: number; baselineCompactBytes: number; currentRoffCompactBytes: number; currentRonCompactBytes: number; currentRonPonCompactBytes: number; currentRonPonAonCompactBytes: number; baselineStrippedSha256: string; rOnStrippedSha256: string; rOnPOnStrippedSha256: string; rOnPOnAOnStrippedSha256: string; textOnly: string[] }
  tools: FixtureEntry[]
  reviewReads: FixtureEntry[]
  reviewPrepare: FixtureEntry[]
  reviewApply: FixtureEntry[]
  listReviewsScoped: { inD: string; inB: number; inProps: string[]; inRequired: string[]; outD: string; outB: number; outProps: string[] }
}
const fixtureByName = new Map([...fixture.tools, ...fixture.reviewReads, ...fixture.reviewPrepare, ...fixture.reviewApply].map(entry => [entry.name, entry]))

const FLAG_ENV = {
  CV: 'CLOSE_VELOCITY_ENABLED', TC: 'MCP_TAX_CLOSE_ENABLED', DA: 'MCP_DIRECT_APPROVAL_ENABLED',
  FS: 'FINANCIAL_STATEMENTS_ENABLED', LS: 'LEDGER_SPLITS_ENABLED', DE: 'DEBT_ESCROW_ENABLED',
  T1099: 'TAX_1099_ENABLED', SR: 'MCP_SAVED_RULES_ENABLED', CS: 'MCP_FINANCE_CHANGE_SETS_ENABLED',
  PC: 'MCP_FINANCE_PROPERTY_CHANGE_ENABLED', ER: 'MCP_FINANCE_EXPORT_READS_ENABLED',
  OR: 'MCP_OBLIGATIONS_READS_ENABLED', ST: 'MCP_STUDIO_READS_ENABLED', H: 'MCP_REVIEW_HANDOFF_ENABLED',
  R: 'MCP_REVIEW_READS_ENABLED', P: 'MCP_REVIEW_PREPARE_ENABLED', A: 'MCP_REVIEW_APPLY_ENABLED', TI: 'MCP_TAX_INTAKE_ENABLED', AT: 'MCP_STATEMENT_ATTESTATION_ENABLED',
  PA: 'PROPERTY_ACCOUNTING_ENABLED', DL: 'DEPOSIT_LIFECYCLE_ENABLED', PL: 'PERIOD_LOCKS_ENABLED',
} as const
type FlagKey = keyof typeof FLAG_ENV
type FlagSet = Record<FlagKey, boolean>
const ALL_FLAGS = Object.keys(FLAG_ENV) as FlagKey[]

const PREDICATES: Record<string, (f: FlagSet) => boolean> = {
  always: () => true,
  CV: f => f.CV,
  CV_TC: f => f.CV && f.TC,
  CV_TC_DA: f => f.CV && f.TC && f.DA,
  DL: f => f.DL,
  PL: f => f.PL,
  DA: f => f.DA,
  LS: f => f.LS,
  LS_DE: f => f.LS && f.DE,
  LS_DA: f => f.LS && f.DA,
  T1099: f => f.T1099,
  SR: f => f.SR,
  SR_DA: f => f.SR && f.DA,
  SR_CS: f => f.SR && f.CS,
  CS: f => f.CS,
  CS_CV: f => f.CS && f.CV,
  CS_DA: f => f.CS && f.DA,
  PC: f => f.PC,
  PC_DA: f => f.PC && f.DA,
  ER: f => f.ER,
  OR: f => f.OR,
  ST: f => f.ST,
  H: f => f.H,
  H_R: f => f.H && f.R,
  H_R_P: f => f.H && f.R && f.P,
  H_R_P_A: f => f.H && f.R && f.P && f.A,
  TI: f => f.TI,
  TC: f => f.TC,
  TC_AT: f => f.TC && f.AT,
  PA: f => f.PA,
  FS: f => f.FS,
  FS_CV: f => f.FS && f.CV,
  FS_CV_DA: f => f.FS && f.CV && f.DA,
}

/** Registration order (finance-tools.ts), verified against the capture. */
const SPEC: Array<[string, string]> = []
function addSpec(predicate: string, ...names: string[]) {
  for (const name of names) SPEC.push([name, predicate])
}
addSpec('always', 'list_institutions', 'list_accounts', 'create_account', 'update_account', 'list_import_batches', 'list_projects', 'get_project', 'update_project')
addSpec('CV', 'suggest_property_attribution', 'list_tax_warnings')
addSpec('CV_TC', 'preview_bulk_allocation', 'propose_bulk_allocation')
addSpec('CV_TC_DA', 'get_bulk_allocation_batch', 'resolve_bulk_allocation_batch')
addSpec('DL', 'get_deposit_rollforward')
addSpec('PL', 'get_period_lock')
addSpec('always', 'list_category_groups', 'create_category_group', 'update_category_group', 'list_categories', 'create_category', 'update_category', 'list_payees', 'create_payee', 'update_payee', 'preview_payee_merge')
addSpec('DA', 'apply_payee_merge')
addSpec('always', 'list_transactions', 'create_transaction', 'update_transaction')
addSpec('LS', 'get_transaction_splits', 'set_transaction_splits', 'preview_debt_payment_splits')
addSpec('LS_DE', 'get_escrow_rollforward')
addSpec('LS', 'propose_debt_payment_splits')
addSpec('LS_DA', 'get_debt_payment_split_batch', 'resolve_debt_payment_split_batch')
addSpec('T1099', 'preview_1099_readiness', 'link_payee_to_vendor', 'update_vendor_tax_profile', 'create_vendor', 'list_vendors', 'get_vendor')
addSpec('SR', 'list_categorization_rules', 'preview_rule_change')
addSpec('SR_DA', 'apply_rule_change')
addSpec('SR_CS', 'propose_saved_rule_run')
addSpec('CS', 'propose_transaction_change_set', 'propose_categorization_rule_change_set', 'get_transaction_change_set')
addSpec('CS_CV', 'propose_property_attribution')
addSpec('CS_DA', 'get_transaction_change_set_review', 'resolve_transaction_change_set')
addSpec('PC', 'preview_transaction_property_change', 'apply_transaction_property_change')
addSpec('PC_DA', 'discard_transaction_property_change')
addSpec('always', 'summarize_transactions', 'preview_categorization_rule', 'preview_finance_export')
addSpec('ER', 'get_finance_export')
addSpec('OR', 'list_invoices', 'list_bills', 'create_direct_bill', 'list_work_orders', 'list_receipts')
addSpec('ST', 'list_jobs', 'get_job', 'list_time_entries', 'list_quotes', 'get_quote')
addSpec('H', 'list_reviews', 'get_review', 'get_observed_coverage', 'get_review_receipts')
addSpec('H_R', 'get_review_status', 'list_review_items', 'get_review_item')
addSpec('H_R_P', 'preview_review_decision')
addSpec('H_R_P_A', 'request_review_confirmation', 'apply_review_decision')
addSpec('TI', 'get_tax_intake', 'save_tax_intake')
addSpec('TC', 'list_tax_closes', 'create_tax_close', 'update_tax_close', 'get_close_status', 'get_close_review_progress', 'set_close_review_stage', 'preview_allocation', 'preview_tax_close', 'preview_schedule_e', 'get_tax_close_workflow', 'triage_tax_close_scope', 'list_close_transactions', 'list_close_unresolved_items', 'propose_close_movements', 'list_close_snapshots', 'get_statement_period_detail')
addSpec('TC_AT', 'attest_statement_period', 'bulk_attest_zero_activity_periods')
addSpec('TC', 'export_tax_close', 'apply_allocation', 'freeze_tax_close', 'apply_movement_match', 'delete_tax_close')
addSpec('PA', 'preview_overhead_proration', 'list_fixed_assets', 'preview_depreciation_schedule', 'create_fixed_asset', 'list_mileage_trips', 'summarize_mileage', 'create_mileage_trip')
addSpec('FS_CV', 'preview_statement_roles')
addSpec('FS_CV_DA', 'apply_statement_roles')
addSpec('FS', 'list_financial_statement_sets', 'preview_financial_statements', 'list_balance_anchors', 'list_debts', 'list_balance_items', 'create_financial_statement_set', 'update_financial_statement_set', 'freeze_financial_statements', 'export_financial_statements', 'create_balance_anchor', 'update_balance_anchor', 'delete_balance_anchor', 'create_debt', 'update_debt', 'delete_debt', 'create_debt_balance', 'delete_debt_balance', 'create_balance_item', 'update_balance_item', 'delete_balance_item')

const REVIEW_R_TOOLS = ['get_review_status', 'list_review_items', 'get_review_item'] as const
const REVIEW_PREPARE_TOOLS = ['preview_review_decision'] as const
const REVIEW_APPLY_TOOLS = ['request_review_confirmation', 'apply_review_decision'] as const
/** Descriptor-owned Review family: titles/outputs live in review-definitions, not the legacy maps. */
const REVIEW_FAMILY = ['list_reviews', 'get_review', 'get_observed_coverage', 'get_review_receipts', ...REVIEW_R_TOOLS, ...REVIEW_PREPARE_TOOLS, ...REVIEW_APPLY_TOOLS] as const

/** Named text-only exceptions (SDD §2): 2 reads + 18 writes = 20. */
const TEXT_ONLY = [
  'update_project', 'create_category_group', 'update_category_group', 'create_category',
  'update_category', 'create_payee', 'update_payee', 'create_transaction', 'update_transaction',
  'propose_transaction_change_set', 'get_transaction_change_set', 'apply_transaction_property_change',
  'create_tax_close', 'export_tax_close', 'apply_allocation', 'freeze_tax_close',
  'apply_movement_match', 'create_financial_statement_set', 'update_financial_statement_set',
  'freeze_financial_statements',
] as const

function flagSet(enabled: FlagKey[] = []): FlagSet {
  return Object.fromEntries(ALL_FLAGS.map(key => [key, enabled.includes(key)])) as FlagSet
}

function applyFlags(flags: FlagSet) {
  for (const key of ALL_FLAGS) vi.stubEnv(FLAG_ENV[key], flags[key] ? '1' : undefined)
}

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
  if (value && typeof value === 'object') {
    return `{${Object.keys(value as Record<string, unknown>).sort()
      .map(key => `${JSON.stringify(key)}:${stableStringify((value as Record<string, unknown>)[key])}`).join(',')}}`
  }
  return JSON.stringify(value) ?? 'null'
}

function canonical(tool: ListedTool): unknown {
  const rest: ListedTool = { ...tool }
  delete rest.description
  return rest
}

/** Top-level schema summary used only to make digest failures diagnosable. */
function schemaSummary(schema: unknown): string {
  if (!schema || typeof schema !== 'object') return String(schema)
  const record = schema as { type?: unknown; properties?: Record<string, unknown>; required?: unknown; anyOf?: unknown }
  const props = record.properties ? Object.keys(record.properties).sort().join(',') : '-'
  const required = Array.isArray(record.required) ? record.required.join(',') : '-'
  const branches = Array.isArray(record.anyOf) ? ` anyOf=${record.anyOf.length}` : ''
  return `type=${String(record.type ?? '-')} props=[${props}] required=[${required}]${branches}`
}

function schemaDigest(schema: unknown): { digest: string; bytes: number } {
  const text = stableStringify(schema ?? null)
  return { digest: createHash('sha256').update(text).digest('hex'), bytes: Buffer.byteLength(text, 'utf8') }
}

async function listTools(): Promise<ListedTool[]> {
  const response = await rpc('tools/list')
  expect(response.status).toBe(200)
  const reply = await rpcBody(response)
  return reply.result.tools as ListedTool[]
}

function expectedNames(flags: FlagSet): string[] {
  return SPEC.filter(([, predicate]) => PREDICATES[predicate]!(flags)).map(([name]) => name)
}

/**
 * Structural description check: M1 rewrites text, but the scope wording is
 * appended exactly once by the registrar — writes name it once, reads never.
 */
function expectDescriptions(tools: ListedTool[]) {
  for (const tool of tools) {
    expect(typeof tool.description, tool.name).toBe('string')
    expect(tool.description!.length, tool.name).toBeGreaterThan(0)
    expect(tool.description!.length, tool.name).toBeLessThanOrEqual(2000)
    const scopeMentions = tool.description!.split('finance:write').length - 1
    if (tool.annotations?.readOnlyHint === false) {
      expect(scopeMentions, `${tool.name} finance:write mentions`).toBe(1)
    } else {
      expect(scopeMentions, `${tool.name} finance:write mentions`).toBe(0)
    }
    const keys = Object.keys(tool).sort()
    expect(keys, tool.name).toEqual(
      ['annotations', 'description', 'inputSchema', 'name', 'title', ...(tool.outputSchema ? ['outputSchema'] : [])].sort(),
    )
    expect(tool.title, tool.name).toBeTruthy()
  }
}

/**
 * Exact signature check against the digest fixture for every tool: title,
 * read/write annotation triple, output-schema presence and input/output
 * schema digests. Under H+R, `list_reviews` is pinned to its scoped digests
 * instead of the legacy baseline digests; everything else always uses the
 * baseline (or M2, for the three new Review reads) digests.
 */
function expectSignatures(actual: ListedTool[], flags: FlagSet) {
  for (const tool of actual) {
    const expected = fixtureByName.get(tool.name)
    expect(expected, `${tool.name} in fixture`).toBeDefined()
    const entry = expected!
    expect(tool.title, tool.name).toBe(entry.title)
    expect(tool.annotations, tool.name).toEqual({
      readOnlyHint: entry.ro,
      destructiveHint: !entry.ro,
      openWorldHint: false,
    })
    expect('outputSchema' in tool, tool.name).toBe(entry.output)
    const scoped = flags.H && flags.R && tool.name === 'list_reviews'
    const input = schemaDigest(tool.inputSchema)
    expect(input.digest, `${tool.name} input digest (${schemaSummary(tool.inputSchema)})`).toBe(
      scoped ? fixture.listReviewsScoped.inD : entry.inD,
    )
    expect(input.bytes, tool.name).toBe(scoped ? fixture.listReviewsScoped.inB : entry.inB)
    if (entry.output) {
      const output = schemaDigest(tool.outputSchema)
      expect(output.digest, `${tool.name} output digest (${schemaSummary(tool.outputSchema)})`).toBe(
        scoped ? fixture.listReviewsScoped.outD : entry.outD,
      )
      expect(output.bytes, tool.name).toBe(scoped ? fixture.listReviewsScoped.outB : entry.outB)
    }
  }
}

async function expectCatalog(enabled: FlagKey[], flags?: FlagSet): Promise<ListedTool[]> {
  const resolved = flags ?? flagSet(enabled)
  applyFlags(resolved)
  const actual = await listTools()
  const names = actual.map(tool => tool.name)
  // M2 is explicit: H+R requires the three Review reads (131 with all gates);
  // any other combination requires none of them. No partial/pre-M2 state.
  expect(names).toEqual(expectedNames(resolved))
  expect(new Set(names).size).toBe(names.length)
  expectSignatures(actual, resolved)
  expectDescriptions(actual)
  return actual
}

describe('finance MCP catalog contract (M1 baseline)', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    vi.stubEnv('MCP_RESOURCE_URL', endpoint)
    for (const key of ALL_FLAGS) vi.stubEnv(FLAG_ENV[key], undefined)
    vi.stubEnv('NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY', publishableKey)
    mocks.authenticateRequest.mockImplementation(clerk.authenticateRequest)
    grant(FINANCE_READ, FINANCE_WRITE)
    mocks.getUser.mockResolvedValue({ publicMetadata: {} })
    mocks.listAccounts.mockResolvedValue([])
  })
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  it('fixture spec and registration order agree (134 names, M4 tools after preview_review_decision)', () => {
    const baselineOrder = fixture.tools.map(entry => entry.name)
    const expectedOrder = baselineOrder.flatMap(name =>
      name === 'get_review_receipts'
        ? [name, ...REVIEW_R_TOOLS, ...REVIEW_PREPARE_TOOLS, ...REVIEW_APPLY_TOOLS]
        : [name])
    expect(SPEC.map(([name]) => name)).toEqual(expectedOrder)
    expect(fixture.meta.baselineToolCount).toBe(128)
    expect(fixture.tools.filter(entry => entry.output)).toHaveLength(108)
    expect(fixture.reviewReads.map(entry => entry.name)).toEqual([...REVIEW_R_TOOLS])
    expect(fixture.reviewReads.every(entry => entry.output && entry.ro)).toBe(true)
    expect(fixture.reviewPrepare.map(entry => entry.name)).toEqual([...REVIEW_PREPARE_TOOLS])
    expect(fixture.reviewPrepare.every(entry => entry.output && entry.ro)).toBe(true)
    expect(fixture.reviewApply.map(entry => entry.name)).toEqual([...REVIEW_APPLY_TOOLS])
    expect(fixture.reviewApply.every(entry => entry.output && !entry.ro)).toBe(true)
    expect(fixture.meta.textOnly).toEqual(fixture.tools.filter(entry => !entry.output).map(entry => entry.name))
    expect(new Set([...fixture.tools, ...fixture.reviewReads, ...fixture.reviewPrepare, ...fixture.reviewApply].map(entry => entry.title)).size).toBe(134)
  })

  it('pins the all-enabled R-off catalog exactly (names, order, titles, annotations, schemas)', async () => {
    const tools = await expectCatalog(ALL_FLAGS.filter(key => key !== 'R'))
    expect(tools).toHaveLength(128)
    expect(tools.filter(tool => tool.annotations?.readOnlyHint)).toHaveLength(71)
    expect(tools.filter(tool => tool.annotations?.readOnlyHint === false)).toHaveLength(57)
    for (const tool of tools) {
      expect(tool.annotations, tool.name).toEqual(
        tool.annotations?.readOnlyHint
          ? { readOnlyHint: true, destructiveHint: false, openWorldHint: false }
          : { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
      )
    }
    const strippedHash = createHash('sha256')
      .update(stableStringify(tools.map(tool => canonical(tool)))).digest('hex')
    expect(strippedHash).toBe(fixture.meta.baselineStrippedSha256)
  })

  it('pins the all-enabled R-on/P-off catalog at exactly 131 tools (74 read / 57 write)', async () => {
    const tools = await expectCatalog(ALL_FLAGS.filter(key => key !== 'P'))
    expect(tools).toHaveLength(131)
    expect(tools.filter(tool => tool.annotations?.readOnlyHint)).toHaveLength(74)
    expect(tools.filter(tool => tool.annotations?.readOnlyHint === false)).toHaveLength(57)
    expect(tools.filter(tool => tool.outputSchema)).toHaveLength(111)
    const strippedHash = createHash('sha256')
      .update(stableStringify(tools.map(tool => canonical(tool)))).digest('hex')
    expect(strippedHash).toBe(fixture.meta.rOnStrippedSha256)
  })

  it('pins the all-enabled R-on/P-on/A-off catalog at exactly 132 tools (75 read / 57 write, 112 with output schemas)', async () => {
    const tools = await expectCatalog(ALL_FLAGS.filter(key => key !== 'A'))
    expect(tools).toHaveLength(132)
    expect(tools.filter(tool => tool.annotations?.readOnlyHint)).toHaveLength(75)
    expect(tools.filter(tool => tool.annotations?.readOnlyHint === false)).toHaveLength(57)
    expect(tools.filter(tool => tool.outputSchema)).toHaveLength(112)
    const preview = tools.find(tool => tool.name === 'preview_review_decision')!
    expect(preview.annotations).toEqual({
      readOnlyHint: true, destructiveHint: false, openWorldHint: false,
    })
    expect(preview.description!.length).toBeLessThanOrEqual(2000)
    expect(preview.description).not.toContain('finance:write')
    const strippedHash = createHash('sha256')
      .update(stableStringify(tools.map(tool => canonical(tool)))).digest('hex')
    expect(strippedHash).toBe(fixture.meta.rOnPOnStrippedSha256)
  })

  it('pins the all-enabled R-on/P-on/A-on catalog at exactly 134 tools (75 read / 59 write, 114 with output schemas)', async () => {
    const tools = await expectCatalog(ALL_FLAGS)
    const output = (name: string) => tools.find(tool => tool.name === name)?.outputSchema
    expect(output('get_statement_period_detail')).toHaveProperty('properties.preview.properties.unexplainedLedgerEntryIds')
    // F4: automatic bank-check data is owner-UI only — never in MCP schemas.
    expect(output('get_statement_period_detail')).not.toHaveProperty('properties.sourceChecks')
    expect(output('get_review')).not.toHaveProperty('properties.sourceChecks')
    for (const name of ['get_review', 'get_review_status', 'get_observed_coverage']) {
      const row = 'properties.coverage.items.properties'
      expect(output(name)).toHaveProperty(`${row}.statementEvidence.properties.ownerAttested`)
      expect(output(name)).toHaveProperty(`${row}.overlappingCloses`)
      expect(output(name)).toHaveProperty(`${row}.evidenceBasisUnavailable`)
    }
    expect(tools).toHaveLength(134)
    expect(tools.filter(tool => tool.annotations?.readOnlyHint)).toHaveLength(75)
    expect(tools.filter(tool => tool.annotations?.readOnlyHint === false)).toHaveLength(59)
    expect(tools.filter(tool => tool.outputSchema)).toHaveLength(114)
    for (const name of REVIEW_APPLY_TOOLS) {
      const tool = tools.find(candidate => candidate.name === name)!
      expect(tool.annotations, name).toEqual({
        readOnlyHint: false, destructiveHint: true, openWorldHint: false,
      })
      expect(tool.description!.length, name).toBeLessThanOrEqual(2000)
      // Served description carries the registrar-appended scope text exactly once.
      expect(tool.description!.split('Requires finance:write.').length - 1, name).toBe(1)
      // App-only attended approval: no elicitation/owner-stated path is advertised.
      expect(tool.description, name).not.toContain('elicitation')
    }
    expect(tools.map(tool => tool.name).slice(
      tools.findIndex(tool => tool.name === 'preview_review_decision'),
      tools.findIndex(tool => tool.name === 'preview_review_decision') + 3,
    )).toEqual(['preview_review_decision', ...REVIEW_APPLY_TOOLS])
    const strippedHash = createHash('sha256')
      .update(stableStringify(tools.map(tool => canonical(tool)))).digest('hex')
    expect(strippedHash).toBe(fixture.meta.rOnPOnAOnStrippedSha256)
  })

  it('keeps exactly the 20 named text-only exceptions (2 reads, 18 writes) with R off and on', async () => {
    for (const enabled of [ALL_FLAGS.filter(key => key !== 'R'), ALL_FLAGS.filter(key => key !== 'P'), ALL_FLAGS.filter(key => key !== 'A'), ALL_FLAGS]) {
      applyFlags(flagSet(enabled))
      const tools = await listTools()
      const textOnly = tools.filter(tool => !tool.outputSchema).map(tool => tool.name)
      expect(textOnly).toEqual([...TEXT_ONLY])
      expect(textOnly.filter(name => fixtureByName.get(name)?.ro))
        .toEqual(['get_transaction_change_set', 'export_tax_close'])
    }
  })

  it('reports catalog sizes within +/-10% of baseline and bounds descriptor bloat', async () => {
    const cases: Array<{ label: string; enabled: FlagKey[]; baselineBytes: number }> = [
      { label: 'base', enabled: [], baselineBytes: 41727 },
      { label: 'statements-only', enabled: ['FS'], baselineBytes: 77029 },
      { label: 'nine-switch', enabled: ['SR', 'CS', 'PC', 'DA', 'OR', 'ST', 'TI', 'CV', 'H'], baselineBytes: 162219 },
      { label: 'all-enabled', enabled: ALL_FLAGS.filter(key => key !== 'R'), baselineBytes: 349954 },
      { label: 'all-enabled+R', enabled: ALL_FLAGS.filter(key => key !== 'P'), baselineBytes: 369913 },
      { label: 'all-enabled+R+P', enabled: ALL_FLAGS.filter(key => key !== 'A'), baselineBytes: 384631 },
      { label: 'all-enabled+R+P+A', enabled: ALL_FLAGS, baselineBytes: 413821 },
    ]
    for (const { label, enabled, baselineBytes } of cases) {
      applyFlags(flagSet(enabled))
      const tools = await listTools()
      const bytes = Buffer.byteLength(JSON.stringify(tools), 'utf8')
      expect(bytes, label).toBeGreaterThanOrEqual(Math.floor(baselineBytes * 0.9))
      expect(bytes, label).toBeLessThanOrEqual(Math.ceil(baselineBytes * 1.1))
      const largest = Math.max(...tools.map(tool => Buffer.byteLength(JSON.stringify(tool), 'utf8')))
      expect(largest, label).toBeLessThan(21000)
      const descriptionBytes = tools.reduce((sum, tool) => sum + Buffer.byteLength(tool.description ?? '', 'utf8'), 0)
      expect(descriptionBytes, label).toBeLessThan(60000)
      if (label.startsWith('all-enabled')) expect(descriptionBytes, label).toBeGreaterThan(15000)
    }
  })

  it('publishes the base 24 with 13 reads / 11 writes in registration order', async () => {
    const tools = await expectCatalog([])
    expect(tools).toHaveLength(24)
    expect(tools.filter(tool => tool.annotations?.readOnlyHint)).toHaveLength(13)
    expect(tools.filter(tool => tool.annotations?.readOnlyHint === false)).toHaveLength(11)
  })

  it.each(ALL_FLAGS.map(key => [key] as const))('individual switch %s alone matches its gate delta', async key => {
    await expectCatalog([key])
  })

  it('nested-only switches alone add nothing (DE, AT, R, P, A)', async () => {
    for (const key of ['DE', 'AT', 'R', 'P', 'A'] as FlagKey[]) {
      const tools = await expectCatalog([key])
      expect(tools.map(tool => tool.name)).toEqual(expectedNames(flagSet([])))
    }
  })

  it.each([
    ['CV', ['CV']], ['CV+TC', ['CV', 'TC']], ['CV+TC+DA', ['CV', 'TC', 'DA']],
    ['TC+DA', ['TC', 'DA']], ['TC+AT', ['TC', 'AT']], ['FS+CV', ['FS', 'CV']],
    ['FS+CV+DA', ['FS', 'CV', 'DA']], ['LS+DE', ['LS', 'DE']], ['LS+DA', ['LS', 'DA']],
    ['LS+DE+DA', ['LS', 'DE', 'DA']], ['SR+DA', ['SR', 'DA']], ['SR+CS', ['SR', 'CS']],
    ['SR+CS+DA', ['SR', 'CS', 'DA']], ['CS+CV', ['CS', 'CV']], ['CS+DA', ['CS', 'DA']],
    ['CS+CV+DA', ['CS', 'CV', 'DA']], ['PC+DA', ['PC', 'DA']],
    ['nine-switch parity fixture', ['SR', 'CS', 'PC', 'DA', 'OR', 'ST', 'TI', 'CV', 'H']],
  ] as Array<[string, FlagKey[]]>)('combination %s matches the gate spec', async (_label, enabled) => {
    await expectCatalog(enabled)
  })

  it('Close Velocity x Tax Close x direct approval: all 8 combinations', async () => {
    for (const cv of [false, true]) for (const tc of [false, true]) for (const da of [false, true]) {
      const enabled = [...(cv ? ['CV' as FlagKey] : []), ...(tc ? ['TC' as FlagKey] : []), ...(da ? ['DA' as FlagKey] : [])]
      await expectCatalog(enabled)
    }
  })

  it('Review handoff x reads x prepare x apply: all 16 combinations (apply requires H+R+P+A)', async () => {
    for (const h of [false, true]) for (const r of [false, true]) for (const p of [false, true]) for (const a of [false, true]) {
      const enabled = [
        ...(h ? ['H' as FlagKey] : []), ...(r ? ['R' as FlagKey] : []),
        ...(p ? ['P' as FlagKey] : []), ...(a ? ['A' as FlagKey] : []),
      ]
      const tools = await expectCatalog(enabled)
      const names = tools.map(tool => tool.name)
      const reviewTools = names.filter(name => REVIEW_FAMILY.includes(name as typeof REVIEW_FAMILY[number]))
      if (!h) expect(reviewTools).toEqual([])
      else if (!r) expect(reviewTools).toEqual(['list_reviews', 'get_review', 'get_observed_coverage', 'get_review_receipts'])
      else if (!p) expect(reviewTools).toEqual([
        'list_reviews', 'get_review', 'get_observed_coverage', 'get_review_receipts', ...REVIEW_R_TOOLS,
      ])
      else if (!a) expect(reviewTools).toEqual([
        'list_reviews', 'get_review', 'get_observed_coverage', 'get_review_receipts',
        ...REVIEW_R_TOOLS, ...REVIEW_PREPARE_TOOLS,
      ])
      else expect(reviewTools).toEqual([...REVIEW_FAMILY])
      const label = JSON.stringify(enabled)
      expect(names.includes('preview_review_decision'), label).toBe(h && r && p)
      expect(names.includes('request_review_confirmation'), label).toBe(h && r && p && a)
      expect(names.includes('apply_review_decision'), label).toBe(h && r && p && a)
    }
  })

  it('result-only switches do not change discovery', async () => {
    const baseline = expectedNames(flagSet(['H']))
    for (const interval of ['0', '1']) for (const pilot of ['0', '1']) {
      vi.stubEnv('STATEMENT_INTERVAL_COVERAGE_ENABLED', interval)
      vi.stubEnv('REVIEW_PILOT_ENABLED', pilot)
      applyFlags(flagSet(['H']))
      const tools = await listTools()
      expect(tools.map(tool => tool.name)).toEqual(baseline)
    }
  })

  it('scoped list_reviews (H+R): object-root input, all props optional, strict', async () => {
    for (const enabled of [['H', 'R'] as FlagKey[], ALL_FLAGS]) {
      applyFlags(flagSet(enabled))
      const tools = await listTools()
      const listReviews = tools.find(tool => tool.name === 'list_reviews')!
      const input = listReviews.inputSchema as {
        type?: unknown; properties?: Record<string, { type?: unknown; format?: unknown; minimum?: unknown; maximum?: unknown; minLength?: unknown; maxLength?: unknown }>
        required?: unknown; additionalProperties?: unknown
      }
      expect(input.type).toBe('object')
      expect(Object.keys(input.properties ?? {}).sort()).toEqual(fixture.listReviewsScoped.inProps)
      expect(input.required ?? []).toEqual(fixture.listReviewsScoped.inRequired)
      expect(input.additionalProperties).toBe(false)
      expect(input.properties?.periodStart).toMatchObject({ type: 'string', format: 'date' })
      expect(input.properties?.periodEnd).toMatchObject({ type: 'string', format: 'date' })
      expect(input.properties?.cursor).toMatchObject({ type: 'string', minLength: 1, maxLength: 2048 })
      expect(input.properties?.limit).toMatchObject({ type: 'integer', minimum: 1, maximum: 50 })
      const output = listReviews.outputSchema as { type?: unknown; properties?: Record<string, unknown> }
      expect(output.type).toBe('object')
      expect(Object.keys(output.properties ?? {}).sort()).toEqual(fixture.listReviewsScoped.outProps)
    }
    // R off: the legacy input stays an empty strict object, output unscoped.
    applyFlags(flagSet(['H']))
    const legacy = (await listTools()).find(tool => tool.name === 'list_reviews')!
    const legacyInput = legacy.inputSchema as { type?: unknown; properties?: Record<string, unknown>; required?: unknown; additionalProperties?: unknown }
    expect(legacyInput.type).toBe('object')
    expect(legacyInput.properties).toEqual({})
    expect(legacyInput.required ?? []).toEqual([])
    expect(legacyInput.additionalProperties).toBe(false)
    const legacyOutput = legacy.outputSchema as { properties?: Record<string, unknown> }
    expect(Object.keys(legacyOutput.properties ?? {}).sort()).toEqual(['accounts', 'reviews', 'statusNote', 'suggested'])
  })

  it('legacy title/output maps have no orphans and exclude the descriptor-owned Review family', async () => {
    const all134 = expectedNames(flagSet(ALL_FLAGS))
    expect(all134).toHaveLength(134)
    const nonReview = all134.filter(name => !REVIEW_FAMILY.includes(name as typeof REVIEW_FAMILY[number]))
    expect(Object.keys(toolTitles).sort()).toEqual([...nonReview].sort())
    expect(Object.keys(toolOutputs).sort()).toEqual(
      nonReview.filter(name => !TEXT_ONLY.includes(name as typeof TEXT_ONLY[number])).sort(),
    )
    for (const name of REVIEW_FAMILY) {
      expect(toolTitles, name).not.toHaveProperty(name)
      expect(toolOutputs, name).not.toHaveProperty(name)
    }
    // Wire cross-check: non-Review titles/output presence come from the maps.
    applyFlags(flagSet(ALL_FLAGS))
    for (const tool of await listTools()) {
      if (REVIEW_FAMILY.includes(tool.name as typeof REVIEW_FAMILY[number])) continue
      expect(tool.title, tool.name).toBe(toolTitles[tool.name])
      expect('outputSchema' in tool, tool.name).toBe(tool.name in toolOutputs)
    }
  })

  it('read-only and read+write grants discover the identical 134 catalog', async () => {
    applyFlags(flagSet(ALL_FLAGS))
    const readWrite = await listTools()
    grant(FINANCE_READ)
    const readOnly = await listTools()
    expect(readOnly).toEqual(readWrite)
    expect(readOnly).toHaveLength(134)
    expect(readOnly.some(tool => tool.name === 'create_transaction')).toBe(true)
    expect(readOnly.some(tool => tool.name === 'get_review_status')).toBe(true)
    expect(readOnly.some(tool => tool.name === 'preview_review_decision')).toBe(true)
    expect(readOnly.some(tool => tool.name === 'request_review_confirmation')).toBe(true)
    expect(readOnly.some(tool => tool.name === 'apply_review_decision')).toBe(true)
  })

  it('strips sourceChecks from get_review and get_statement_period_detail even when services return it (F4)', async () => {
    const secret = 'SOURCE-ONLY-MEMO-SECRET-DO-NOT-LEAK'
    const sourceChecks = {
      asOf: '2026-12-28T10:15:00.000Z',
      checks: [{
        status: 'difference', batchId: 'b1', accountId: 'acct-1', asOf: '2026-12-28T10:15:00.000Z',
        currency: 'USD', currencyBasis: 'ACCOUNT', basis: 'DECLARED_PERIOD',
        from: '2025-01-01', to: '2025-01-31', limit: null, matched: 0, netDifference: null,
        missing: [{ date: '2025-01-05', amount: '-1.00', ordinal: 0, description: secret }],
        changed: [], extra: [], groups: [], discrepancies: [], deliveryCount: 1,
      }],
    }

    // get_review: underlying reviewDetail returns sourceChecks.
    mocks.mockReviewDetail.mockResolvedValue({
      id: 'review-1', status: 'IN_PROGRESS', gapCount: 1, sourceChecks,
    })
    const review = await getReviewTool(userId, { reviewId: 'review-1' })
    expect(review).not.toHaveProperty('sourceChecks')
    expect(JSON.stringify(review)).not.toContain(secret)
    expect(JSON.stringify(review)).not.toContain('sourceChecks')
    expect(review).toMatchObject({ id: 'review-1', gapCount: 1, reviewPath: '/review/review-1' })

    // get_statement_period_detail: underlying service attaches sourceChecks
    // (flag on, scoped loader mocked to return a check carrying the memo).
    vi.stubEnv('SOURCE_STATEMENT_CHECK_ENABLED', '1')
    mocks.readScopedStatementChecks.mockResolvedValue(sourceChecks)
    mocks.statementPeriodFindFirst.mockResolvedValue({
      id: 'period-1', userId, closeId: 'close-1', accountId: 'acct-1', period: '2025-01', currency: 'USD',
      status: 'UNVERIFIED', openingBalance: money('0.00'), closingBalance: money('0.00'),
      statementActivity: money('0.00'), sourceEvidence: null, lines: [], timingItems: [],
      attestationKind: null, attestationNote: null, attestedAt: null, attestedVia: null,
    })
    mocks.listTransactions.mockResolvedValue([])
    const detail = await getStatementPeriodDetailTool(userId, { periodId: 'period-1' })
    expect(mocks.readScopedStatementChecks).toHaveBeenCalledWith(
      expect.anything(), userId, 'acct-1', { dateFrom: '2025-01-01', dateTo: '2025-01-31' },
    )
    expect(detail).not.toHaveProperty('sourceChecks')
    expect(JSON.stringify(detail)).not.toContain(secret)
    expect(JSON.stringify(detail)).not.toContain('sourceChecks')
    // Formal preview/status pass through untouched.
    expect(detail).toMatchObject({ periodId: 'period-1', status: 'unverified' })
  })

  // Parity page/tool inventory (134, all gates + R + P + A) is owned by the
  // consolidated test in finance.test.ts — not duplicated here.
})
