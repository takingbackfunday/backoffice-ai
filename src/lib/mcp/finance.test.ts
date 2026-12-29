import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { generateKeyPairSync, sign } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { sep } from 'node:path'
import { POST } from '@/app/mcp/route'
import { GET as getResourceMetadata } from '@/app/.well-known/oauth-protected-resource/mcp/route'
import { GET as getAuthorizationMetadata } from '@/app/.well-known/oauth-authorization-server/route'
import { money } from '@/lib/money'
import { DomainError, missing } from '@/lib/domain/errors'
import { FINANCE_READ, FINANCE_WRITE } from './finance-access'
import { PropertyChangeError } from '@/lib/finance/property-changes/policy'
import { escapeLike, invoiceOwnerWhere, transactionFilter } from './finance-data'
import { billOwnerWhere, invoiceStrictOwnerWhere, workOrderOwnerWhere } from './obligations-data'
import { jobOwnerWhere, quoteOwnerWhere } from './studio-data'
import { RULE_PREVIEW_ROW_LIMIT } from './finance-rule-preview'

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
  allocationSetFindMany: vi.fn(), closeSnapshotFindMany: vi.fn(), closeSnapshotFindFirst: vi.fn(), closeSnapshotCount: vi.fn(),
  movementMatchFindMany: vi.fn(),
  readTransaction: vi.fn(), proposeAttribution: vi.fn(), proposeAllocationBatch: vi.fn(), reviewAllocationBatch: vi.fn(), resolveAllocationBatch: vi.fn(), previewRoleBatch: vi.fn(), applyRoleBatch: vi.fn(),
  splitFindMany: vi.fn(), splitCount: vi.fn(), splitCreateMany: vi.fn(), splitDeleteMany: vi.fn(),
  listFixedAssets: vi.fn(), findFixedAssetRow: vi.fn(), createFixedAssetRow: vi.fn(),
  listMileageTrips: vi.fn(), createMileageTripRow: vi.fn(),
  findTransaction: vi.fn(), updateManyTransactions: vi.fn(), findCategories: vi.fn(), listDebts: vi.fn(), findMatchedMovement: vi.fn(), queryRaw: vi.fn(), countTransactions: vi.fn(),
  findDebt: vi.fn(), listEscrowEntries: vi.fn(), findUserPreference: vi.fn(),
  financialReviewFindMany: vi.fn(), financialReviewFindFirst: vi.fn(), reviewReceiptFindMany: vi.fn(),
  mockListReviews: vi.fn(), mockPreviewScope: vi.fn(), mockReviewDetail: vi.fn(), mockGetObservedCoverage: vi.fn(),
  changeAccount: vi.fn(), requireActiveAccount: vi.fn(), invalidateSnapshotCache: vi.fn(),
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
  $queryRaw: mocks.queryRaw,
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
  closeSnapshot: { findMany: mocks.closeSnapshotFindMany, findFirst: mocks.closeSnapshotFindFirst, count: mocks.closeSnapshotCount },
  financialReview: { findMany: mocks.financialReviewFindMany, findFirst: mocks.financialReviewFindFirst },
  reviewReceipt: { findMany: mocks.reviewReceiptFindMany },
} }))

const endpoint = 'https://backoffice.cv/mcp'
const issuer = 'https://clerk.backoffice.cv'
const resourceMetadataUrl = 'https://backoffice.cv/.well-known/oauth-protected-resource/mcp'
const userId = 'user_finance_owner'
const project = { id: 'project-1', name: 'Main Street', userId }
const transaction = { id: 'tx', date: new Date('2026-11-26'), amount: money('-2.10'), account: { currency: 'EUR' } }
const listed = (overrides: Record<string, unknown> = {}) => ({
  ...transaction, description: 'Coffee shop', categoryId: null, category: null,
  accountId: 'acc', payeeId: null, notes: null, tags: [], splits: [],
  invoicePayment: null, invoicePaymentSuggestions: [], bill: null, ...overrides,
})
const noLinkage = { invoicePayment: false, pendingInvoicePaymentSuggestion: false, bill: false }
const previewArgs = {
  accountIds: ['acc'], dateFrom: '2026-11-01', dateTo: '2026-11-30',
  conditions: { op: 'and', defs: [{ field: 'description', operator: 'contains', value: 'coffee' }] },
}
const previewRow = (overrides: Record<string, unknown> = {}) => ({
  ...transaction, accountId: 'acc', description: 'COFFEE SHOP', tags: ['work'],
  account: { name: 'EUR account', currency: 'EUR' }, payee: null, category: null, categoryId: null, categoryRef: null, ...overrides,
})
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

async function rpcBodyForTool(name: string, args: object) {
  return rpcBody(await rpc('tools/call', { name, arguments: args }))
}

function coverageInventory() {
  const doc = readFileSync(new URL('../../../docs/mcp-product-parity.md', import.meta.url), 'utf8')
  const table = doc.split('<!-- mcp-inventory:start -->')[1].split('<!-- mcp-inventory:end -->')[0]
  const rows = table.trim().split('\n').slice(2).map(row => row.split('|'))
  const values = (column: number) => rows.flatMap(row => [...row[column].matchAll(/`([^`]+)`/g)].map(match => match[1]))
  return { pages: values(2).sort(), tools: values(3).sort() }
}

describe('finance MCP', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    vi.stubEnv('MCP_RESOURCE_URL', endpoint)
    vi.stubEnv('MCP_FINANCE_CHANGE_SETS_ENABLED', undefined)
    vi.stubEnv('MCP_SAVED_RULES_ENABLED', undefined)
    vi.stubEnv('MCP_FINANCE_PROPERTY_CHANGE_ENABLED', undefined)
    vi.stubEnv('MCP_DIRECT_APPROVAL_ENABLED', undefined)
    vi.stubEnv('MCP_OBLIGATIONS_READS_ENABLED', undefined)
    vi.stubEnv('MCP_STUDIO_READS_ENABLED', undefined)
    vi.stubEnv('MCP_TAX_INTAKE_ENABLED', undefined)
    vi.stubEnv('FINANCIAL_STATEMENTS_ENABLED', undefined)
    vi.stubEnv('CLOSE_VELOCITY_ENABLED', undefined)
    vi.stubEnv('DEPOSIT_LIFECYCLE_ENABLED', undefined)
    vi.stubEnv('PERIOD_LOCKS_ENABLED', undefined)
    vi.stubEnv('LEDGER_SPLITS_ENABLED', undefined)
    vi.stubEnv('TAX_1099_ENABLED', undefined)
    vi.stubEnv('MCP_REVIEW_HANDOFF_ENABLED', undefined)
    vi.stubEnv('MCP_REVIEW_READS_ENABLED', undefined)
    vi.stubEnv('MCP_REVIEW_PREPARE_ENABLED', undefined)
    vi.stubEnv('MCP_REVIEW_APPLY_ENABLED', undefined)
    vi.stubEnv('NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY', publishableKey)
    mocks.authenticateRequest.mockImplementation(clerk.authenticateRequest)
    grant(FINANCE_READ, FINANCE_WRITE)
    mocks.getUser.mockResolvedValue({ publicMetadata: {} })
    mocks.listAccounts.mockResolvedValue([])
    mocks.requireActiveAccount.mockResolvedValue({
      id: 'acc', name: 'Checking', type: 'CHECKING', currency: 'USD',
      institutionSchemaId: 'inst', lastImportAt: null, archivedAt: null, updatedAt: new Date('2026-11-26'),
    })
    mocks.splitFindMany.mockResolvedValue([])
    mocks.splitCount.mockResolvedValue(0)
    mocks.queryRaw.mockImplementation(async (...args: unknown[]) => {
      const ids = args.at(-1)
      return Array.isArray(ids) ? ids.map(id => ({ id })) : [{ acquired: 1 }]
    })
  })
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  it('is disabled by default', async () => {
    vi.stubEnv('MCP_RESOURCE_URL', undefined)
    expect((await rpc('tools/list')).status).toBe(404)
  })

  it('challenges anonymous clients and rejects foreign origins', async () => {
    const response = await rpc('tools/list', undefined, { token: false })
    expect(response.status).toBe(401)
    expect(response.headers.get('www-authenticate')).toContain(`resource_metadata="${resourceMetadataUrl}"`)
    expect((await rpc('tools/list', undefined, { origin: 'https://other.example' })).status).toBe(403)
    expect(mocks.authenticateRequest).not.toHaveBeenCalled()
  })

  it('exposes public resource metadata and relays discovery from the configured Clerk issuer', async () => {
    const response = getResourceMetadata(new Request(resourceMetadataUrl))
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ resource: endpoint, authorization_servers: [issuer],
      bearer_methods_supported: ['header'], scopes_supported: [FINANCE_READ, FINANCE_WRITE] })
    const issuerDocument = { issuer, authorization_endpoint: `${issuer}/oauth/authorize`, token_endpoint: `${issuer}/oauth/token` }
    const fetchDiscovery = vi.fn().mockResolvedValue(Response.json(issuerDocument))
    vi.stubGlobal('fetch', fetchDiscovery)
    expect(await (await getAuthorizationMetadata()).json()).toEqual(issuerDocument)
    expect(fetchDiscovery).toHaveBeenCalledWith(`${issuer}/.well-known/oauth-authorization-server`, expect.anything())
    expect(mocks.authenticateRequest).not.toHaveBeenCalled()
  })

  it.each([
    ['expired', () => signedToken({ exp: Math.floor(Date.now() / 1000) - 1 })],
    ['wrong audience', () => signedToken({ aud: `${endpoint}/other` })],
    ['trailing slash audience', () => signedToken({ aud: `${endpoint}/` })],
    ['missing audience', () => signedToken({ aud: undefined })],
    ['wrong issuer with a valid signature', () => signedToken({ iss: 'https://unexpected.example' })],
    ['session token', () => signedToken({ sid: 'sess_test' }, 'JWT')],
    ['bad signature', () => `${signedToken().split('.').slice(0, 2).join('.')}.AAAA`],
  ] as const)('rejects invalid OAuth credentials: %s', async (_label, token) => {
    const response = await rpc('tools/call', { name: 'list_accounts', arguments: {} }, { token: token() })
    expect(response.status).toBe(401)
    expect(response.headers.get('www-authenticate')).toContain('error="invalid_token"')
    expect(response.headers.get('www-authenticate')).toContain(`resource_metadata="${resourceMetadataUrl}"`)
    expect(mocks.listAccounts).not.toHaveBeenCalled()
  })

  it('only accepts opaque tokens that Clerk verifies for this resource and has not expired or revoked', async () => {
    const token = 'oat_test'
    const call = { name: 'list_accounts', arguments: {} }
    const verified = { id: 'oat_id', subject: userId, clientId: 'test-client', scopes: [FINANCE_READ], aud: [endpoint], revoked: false, expired: false }
    mocks.verifyOpaque.mockResolvedValueOnce(verified)
    expect((await rpcBody(await rpc('tools/call', call, { token }))).result.isError).not.toBe(true)
    expect(mocks.verifyOpaque).toHaveBeenCalledWith(token, { audience: endpoint })
    for (const change of [{ expired: true }, { revoked: true }, { aud: ['https://somewhere.example/mcp'] }, { aud: undefined }]) {
      mocks.verifyOpaque.mockResolvedValueOnce({ ...verified, ...change })
      expect((await rpc('tools/call', call, { token })).status).toBe(401)
    }
    // This is the SDK's rejection when the introspection response has no matching audience.
    mocks.verifyOpaque.mockRejectedValueOnce(Object.assign(new Error('OAuth audience mismatch'), { reason: 'token-verification-failed' }))
    expect((await rpc('tools/call', call, { token })).status).toBe(401)
    expect(mocks.listAccounts).toHaveBeenCalledTimes(1)
  })

  it('handles repeated and overlapping signed-in requests without sharing user or session state', async () => {
    const users = [userId, 'user_other_finance_owner']
    const call = { name: 'list_accounts', arguments: {} }
    mocks.listAccounts.mockImplementation(async ({ where }) => {
      await new Promise(resolve => setTimeout(resolve, where.userId === users[0] ? 10 : 1))
      return [{
        id: `account_${where.userId}`, name: 'Checking', type: 'CHECKING', currency: 'USD',
        institutionSchemaId: 'inst', lastImportAt: new Date('2026-04-25T13:01:39.039Z'), archivedAt: null,
      }]
    })
    const tokens = users.map(sub => signedToken({ sub }))
    const checkCall = async (index: number, id: number) => {
      const response = await rpc('tools/call', call, { id, token: tokens[index] })
      expect(response.status).toBe(200)
      expect(response.headers.get('mcp-session-id')).toBeNull()
      const reply = await rpcBody(response)
      expect(reply.id).toBe(id)
      expect(JSON.parse(reply.result.content[0].text).items).toEqual([{
        id: `account_${users[index]}`, name: 'Checking', type: 'CHECKING', currency: 'USD',
        institutionSchemaId: 'inst', lastImportAt: '2026-04-25T13:01:39.039Z', isActive: true,
      }])
      expect(reply.result.structuredContent.items).toEqual(JSON.parse(reply.result.content[0].text).items)
    }
    await checkCall(0, 11)
    await Promise.all([checkCall(0, 12), checkCall(1, 13), checkCall(0, 14)])
    await checkCall(1, 15)
  })

  it('serializes a non-null lastImportAt Date on list_accounts, create_account and update_account', async () => {
    const { prisma } = await import('@/lib/prisma')
    const account = {
      id: 'acc-1', name: 'Checking', type: 'CHECKING', currency: 'USD',
      institutionSchemaId: 'inst', lastImportAt: new Date('2026-04-25T13:01:39.039Z'),
      archivedAt: null, updatedAt: new Date('2026-05-02T13:01:39.039Z'),
    }
    const serialized = {
      id: 'acc-1', name: 'Checking', type: 'CHECKING', currency: 'USD',
      institutionSchemaId: 'inst', lastImportAt: '2026-04-25T13:01:39.039Z', isActive: true,
    }
    mocks.listAccounts.mockResolvedValue([account])
    mocks.findInstitution.mockResolvedValue({ id: 'inst' })
    mocks.createAccount.mockResolvedValue(account)
    mocks.changeAccount.mockResolvedValue(account)

    const listed = await rpcBodyForTool('list_accounts', {})
    expect(listed.result.isError).not.toBe(true)
    expect(listed.result.structuredContent).toEqual({ items: [serialized], nextPage: null })
    expect(mocks.listAccounts).toHaveBeenCalledWith(expect.objectContaining({ select: expect.objectContaining({ archivedAt: true }) }))

    const created = await rpcBodyForTool('create_account', {
      name: 'Checking', type: 'CHECKING', currency: 'USD', institutionSchemaId: 'inst',
    })
    expect(created.result.isError).not.toBe(true)
    expect(created.result.structuredContent).toEqual(serialized)
    expect(mocks.invalidateSnapshotCache).toHaveBeenCalledTimes(1)
    expect(mocks.invalidateSnapshotCache).toHaveBeenCalledWith(userId)

    const updated = await rpcBodyForTool('update_account', { id: 'acc-1', changes: { name: 'Checking' } })
    expect(updated.result.isError).not.toBe(true)
    expect(updated.result.structuredContent).toEqual(serialized)
    expect(mocks.changeAccount).toHaveBeenCalledWith(prisma, userId, 'acc-1', { name: 'Checking' })
    expect(mocks.updateAccount).not.toHaveBeenCalled()
    // changeAccount invalidates the snapshot itself; MCP must not double-invalidate.
    expect(mocks.invalidateSnapshotCache).toHaveBeenCalledTimes(1)
  })

  it('lists archived same-name accounts with isActive false and no lifecycle fields', async () => {
    const stamp = new Date('2026-05-02T13:01:39.039Z')
    const active = {
      id: 'acc-1', name: 'Checking', type: 'CHECKING', currency: 'USD',
      institutionSchemaId: 'inst', lastImportAt: null, archivedAt: null, updatedAt: stamp,
    }
    const archived = { ...active, id: 'acc-2', archivedAt: new Date('2026-05-01T13:01:39.039Z') }
    mocks.listAccounts.mockResolvedValue([active, archived])

    const reply = await rpcBodyForTool('list_accounts', {})
    expect(reply.result.isError).not.toBe(true)
    const items = reply.result.structuredContent.items
    expect(items).toEqual([
      { id: 'acc-1', name: 'Checking', type: 'CHECKING', currency: 'USD', institutionSchemaId: 'inst', lastImportAt: null, isActive: true },
      { id: 'acc-2', name: 'Checking', type: 'CHECKING', currency: 'USD', institutionSchemaId: 'inst', lastImportAt: null, isActive: false },
    ])
    for (const item of items) {
      expect(item).not.toHaveProperty('archivedAt')
      expect(item).not.toHaveProperty('updatedAt')
    }
  })

  it('rejects create_transaction against a cached archived ID and a missing or foreign ID', async () => {
    const { prisma } = await import('@/lib/prisma')
    mocks.readTransaction.mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) => fn(prisma))
    const args = { accountId: 'acc-cached', date: '2026-11-26', amount: '-2.10', description: 'Coffee' }

    // Read-only tokens never reach the account guard.
    grant(FINANCE_READ)
    const denied = await rpc('tools/call', { name: 'create_transaction', arguments: args })
    expect(denied.status).toBe(403)
    expect(denied.headers.get('www-authenticate')).toContain(FINANCE_WRITE)
    expect(mocks.requireActiveAccount).not.toHaveBeenCalled()
    expect(mocks.createTransaction).not.toHaveBeenCalled()

    grant(FINANCE_READ, FINANCE_WRITE)
    mocks.requireActiveAccount.mockRejectedValueOnce(
      new DomainError('Restore this account in Bank Accounts first.', 409, 'ACCOUNT_ARCHIVED'))
    const archived = await rpcBodyForTool('create_transaction', args)
    expect(archived.result.isError).toBe(true)
    expect(archived.result.content[0].text).toContain('Restore this account in Bank Accounts first.')
    expect(mocks.requireActiveAccount).toHaveBeenCalledWith(prisma, userId, 'acc-cached')
    expect(mocks.createTransaction).not.toHaveBeenCalled()

    mocks.requireActiveAccount.mockRejectedValueOnce(missing())
    const gone = await rpcBodyForTool('create_transaction', args)
    expect(gone.result.isError).toBe(true)
    expect(gone.result.content[0].text).toContain('Record not found.')
    expect(mocks.createTransaction).not.toHaveBeenCalled()
  })

  it('rejects update_account rename against archived and missing or foreign IDs', async () => {
    grant(FINANCE_READ, FINANCE_WRITE)
    mocks.changeAccount.mockRejectedValueOnce(
      new DomainError('Restore this account in Bank Accounts first.', 409, 'ACCOUNT_ARCHIVED'))
    const archived = await rpcBodyForTool('update_account', { id: 'acc-cached', changes: { name: 'Renamed' } })
    expect(archived.result.isError).toBe(true)
    expect(archived.result.content[0].text).toContain('Restore this account in Bank Accounts first.')

    mocks.changeAccount.mockRejectedValueOnce(missing())
    const gone = await rpcBodyForTool('update_account', { id: 'acc-cached', changes: { name: 'Renamed' } })
    expect(gone.result.isError).toBe(true)
    expect(gone.result.content[0].text).toContain('Record not found.')
    expect(mocks.updateAccount).not.toHaveBeenCalled()
  })

  it('negotiates legacy MCP and advertises strict finance-only tools', async () => {
    const init = await rpcBody(await rpc('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test', version: '1' } }))
    expect(init.result.serverInfo.name).toBe('backoffice-finance')
    expect(init.result.instructions).toContain('run the read-only assessment by default')
    expect(init.result.instructions).toContain('start with get_tax_intake when available')
    expect(init.result.instructions).toContain('wait for explicit consent before calling save_tax_intake')
    expect(init.result.instructions).toContain('Ask before creating a close')
    expect(init.result.instructions).toContain('do not present candidate totals as filing figures')
    const listedTools = await rpcBody(await rpc('tools/list'))
    const tools = listedTools.result.tools as { name: string; inputSchema: Record<string, unknown>; annotations: Record<string, unknown> }[]
    expect(tools.map(x => x.name).sort()).toEqual([
      'create_account', 'create_category', 'create_category_group', 'create_payee', 'create_transaction',
      'get_project', 'list_accounts', 'list_categories', 'list_category_groups', 'list_import_batches', 'list_institutions',
      'list_payees', 'list_projects', 'list_transactions', 'preview_categorization_rule', 'preview_finance_export', 'preview_payee_merge', 'summarize_transactions',
      'update_account', 'update_category', 'update_category_group', 'update_payee', 'update_project', 'update_transaction',
    ])
    expect(tools.find(x => x.name === 'create_transaction')?.inputSchema).toMatchObject({ required: expect.arrayContaining(['amount', 'accountId']) })
    for (const name of ['preview_categorization_rule', 'list_import_batches']) {
      expect(tools.find(x => x.name === name)?.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false })
    }
    expect(mocks.authenticateRequest).toHaveBeenCalledWith(expect.any(Request), { acceptsToken: 'oauth_token', audience: endpoint })
  })

  it('routes owner questions to the preferred first read in tool descriptions (CAP1)', async () => {
    vi.stubEnv('FINANCIAL_STATEMENTS_ENABLED', '1')
    vi.stubEnv('MCP_OBLIGATIONS_READS_ENABLED', '1')
    vi.stubEnv('LEDGER_SPLITS_ENABLED', '1')
    vi.stubEnv('TAX_1099_ENABLED', '1')
    vi.stubEnv('MCP_SAVED_RULES_ENABLED', '1')
    vi.stubEnv('MCP_FINANCE_CHANGE_SETS_ENABLED', '1')
    vi.stubEnv('MCP_TAX_INTAKE_ENABLED', '1')
    type Listed = { name: string; description?: string; annotations: { readOnlyHint: boolean } }
    const tools = (await rpcBody(await rpc('tools/list'))).result.tools as Listed[]
    const byName = new Map(tools.map(tool => [tool.name, tool]))
    const desc = (name: string) => byName.get(name)?.description ?? ''
    const firstSentence = (name: string) => desc(name).split('.')[0]

    // Preferred reads own the owner's literal vocabulary in the first sentence.
    expect(desc('list_financial_statement_sets')).toContain('Start here for a P&L (profit and loss), income statement, balance sheet or lender package')
    expect(firstSentence('list_categorization_rules')).toContain('saved rules, including paused ones')
    expect(desc('get_tax_intake')).toContain('Start here for tax prep')
    expect(firstSentence('preview_debt_payment_splits')).toContain('principal and interest')
    expect(desc('preview_1099_readiness')).toContain('1099-NEC candidates')
    expect(desc('get_vendor')).toContain('Record not found')
    expect(desc('list_transactions')).toContain('projectId: null')
    expect(desc('list_transactions')).toContain('unassigned parent transactions')
    expect(desc('list_transactions')).toContain('summarize_transactions totals match split (ledger) lines, not parents')
    expect(desc('summarize_transactions')).toContain('bank movement')

    // Tools that are not the answer must not attract the search with an exclusion.
    const bill = desc('create_direct_bill').toLowerCase()
    expect(bill).toContain('payable evidence without a work order')
    expect(bill).toContain("only the bill's payment row affects cash-basis reporting")
    for (const term of ['p&l', 'tax close', 'cash flow']) expect(bill).not.toContain(term)
    expect(desc('list_import_batches').toLowerCase()).not.toContain('statement coverage')
    expect(desc('list_import_batches')).toContain('import history only')
    expect(desc('propose_saved_rule_run').toLowerCase()).not.toContain('saved rules')
    expect(desc('summarize_transactions').toLowerCase()).not.toContain('profit and loss')

    // Scope wording is generated exactly once, by the registrar, for writes only.
    for (const tool of tools) {
      const mentions = (tool.description ?? '').split('finance:write').length - 1
      expect(mentions, tool.name).toBeLessThanOrEqual(1)
      if (!tool.annotations.readOnlyHint) expect(mentions, tool.name).toBe(1)
    }

    // Cross-tool constraints live in server instructions, not in a required chain.
    const init = await rpcBody(await rpc('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test', version: '1' } }))
    expect(init.result.instructions).toContain('never execute one implicitly')
    expect(init.result.instructions).toContain('Treat a preview, proposal, or handoff link as not applied')
    expect(init.result.instructions).toContain('Never fetch authenticated download paths')
  })

  it('maps debt not-found to Record not found. and keeps unexpected failures generic (CAP1)', async () => {
    vi.stubEnv('LEDGER_SPLITS_ENABLED', '1')
    mocks.findDebt.mockResolvedValue(null)
    const debt = await rpcBodyForTool('preview_debt_payment_splits', { debtId: 'debt-foreign' })
    expect(debt.result).toMatchObject({ isError: true, content: [{ text: 'Record not found.' }] })

    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    mocks.listAccounts.mockRejectedValueOnce(new Error('postgres://user:secret@host/db failed'))
    const boom = await rpcBodyForTool('list_accounts', {})
    expect(boom.result).toMatchObject({ isError: true, content: [{ text: 'Backoffice could not complete the operation.' }] })
    expect(boom.result.content[0].text).not.toContain('secret')
    expect(logged).toHaveBeenCalledWith('[finance-mcp] tool failed', 'list_accounts')
    logged.mockRestore()
  })

  it('publishes the full catalog so read-only clients can discover writes and re-authenticate', async () => {
    const names = async () => (await rpcBody(await rpc('tools/list'))).result.tools.map((tool: { name: string }) => tool.name)
    grant(FINANCE_READ)
    const readOnly = await names()
    expect(readOnly).toHaveLength(24)
    for (const write of ['create_transaction', 'update_transaction', 'create_payee', 'update_account', 'update_project']) {
      expect(readOnly).toContain(write)
    }
    grant(FINANCE_READ, FINANCE_WRITE)
    expect(await names()).toHaveLength(24)

    // The financial-statements catalog stays out until the feature flag is on;
    // turning it on adds exactly the statements tools (gate 13).
    vi.stubEnv('FINANCIAL_STATEMENTS_ENABLED', '1')
    const statements = await names()
    expect(statements).toHaveLength(44)
    for (const name of [
      'list_financial_statement_sets', 'preview_financial_statements', 'list_balance_anchors', 'list_debts',
      'list_balance_items', 'create_financial_statement_set', 'update_financial_statement_set',
      'freeze_financial_statements', 'export_financial_statements',
      'create_balance_anchor', 'update_balance_anchor', 'delete_balance_anchor',
      'create_debt', 'update_debt', 'delete_debt', 'create_debt_balance', 'delete_debt_balance',
      'create_balance_item', 'update_balance_item', 'delete_balance_item',
    ]) {
      expect(statements).toContain(name)
    }
    vi.stubEnv('FINANCIAL_STATEMENTS_ENABLED', undefined)
  })

  it('sets a category statement role through update_category for the statements flow', async () => {
    const { prisma } = await import('@/lib/prisma')
    mocks.readTransaction.mockImplementation(async fn => fn(prisma))
    grant(FINANCE_READ, FINANCE_WRITE)
    mocks.updateCategory.mockResolvedValue({
      id: 'cat-1', name: 'Rents received', groupId: 'group-1', sortOrder: 0, statementRole: 'OWNER_DRAW',
    })
    const reply = await rpcBodyForTool('update_category', { id: 'cat-1', changes: { statementRole: 'OWNER_DRAW' } })
    expect(reply.result.isError).not.toBe(true)
    expect(mocks.updateCategory).toHaveBeenCalledWith({
      where: { id: 'cat-1', userId },
      data: { statementRole: 'OWNER_DRAW' },
      select: expect.objectContaining({ statementRole: true }),
    })
    expect(JSON.parse(reply.result.content[0].text)).toMatchObject({ statementRole: 'OWNER_DRAW' })

    mocks.updateCategory.mockResolvedValue({
      id: 'cat-1', name: 'Rents received', groupId: 'group-1', sortOrder: 0, statementRole: null,
    })
    const cleared = await rpcBodyForTool('update_category', { id: 'cat-1', changes: { statementRole: null } })
    expect(JSON.parse(cleared.result.content[0].text)).toMatchObject({ statementRole: null })

    mocks.updateCategory.mockClear()
    const invalid = await rpcBodyForTool('update_category', { id: 'cat-1', changes: { statementRole: 'RENT' } })
    expect(invalid.result.isError).toBe(true)
    expect(mocks.updateCategory).not.toHaveBeenCalled()
  })

  it('advertises titles and typed output schemas for read tools', async () => {
    const listedTools = await rpcBody(await rpc('tools/list'))
    const tools = listedTools.result.tools as {
      name: string; title?: string; outputSchema?: Record<string, unknown>
    }[]
    expect(tools.find(tool => tool.name === 'list_transactions')).toMatchObject({
      title: 'List transactions',
      outputSchema: { type: 'object', properties: { items: { type: 'array' }, nextPage: {} } },
    })
    expect(tools.find(tool => tool.name === 'create_transaction')?.outputSchema).toBeUndefined()
    for (const tool of tools.filter(tool => /^(list|get|summarize|preview)_/.test(tool.name))) {
      expect(tool.outputSchema, tool.name).toBeDefined()
      expect(tool.title, tool.name).toBeTruthy()
    }

    const projectRow = { id: 'project-1', name: 'Main Street', slug: 'main-street', type: 'CLIENT', isActive: true, accountingRole: 'STANDARD' }
    mocks.listProjects.mockResolvedValue([projectRow])
    const reply = await rpcBody(await rpc('tools/call', { name: 'list_projects', arguments: {} }))
    expect(reply.result.structuredContent).toEqual({ items: [projectRow], nextPage: null })
    expect(JSON.parse(reply.result.content[0].text)).toEqual(reply.result.structuredContent)
  })

  it('assigns every registered tool and app page exactly one home in the parity inventory', async () => {
    // All registration gates + M2 Review reads + M3 prepare + M4 apply: the
    // full 134-tool catalog (132 with MCP_REVIEW_APPLY_ENABLED off, 131 with
    // MCP_REVIEW_PREPARE_ENABLED also off).
    // (RPC signature/gate contract lives in finance-catalog-contract.test.ts;
    // this test solely owns tool+page inventory against the parity doc.)
    vi.stubEnv('MCP_SAVED_RULES_ENABLED', '1')
    vi.stubEnv('MCP_FINANCE_CHANGE_SETS_ENABLED', '1')
    vi.stubEnv('MCP_FINANCE_PROPERTY_CHANGE_ENABLED', '1')
    vi.stubEnv('MCP_DIRECT_APPROVAL_ENABLED', '1')
    vi.stubEnv('MCP_OBLIGATIONS_READS_ENABLED', '1')
    vi.stubEnv('MCP_STUDIO_READS_ENABLED', '1')
    vi.stubEnv('MCP_TAX_INTAKE_ENABLED', '1')
    vi.stubEnv('CLOSE_VELOCITY_ENABLED', '1')
    vi.stubEnv('MCP_REVIEW_HANDOFF_ENABLED', '1')
    vi.stubEnv('MCP_REVIEW_READS_ENABLED', '1')
    vi.stubEnv('MCP_REVIEW_PREPARE_ENABLED', '1')
    vi.stubEnv('MCP_REVIEW_APPLY_ENABLED', '1')
    vi.stubEnv('MCP_TAX_CLOSE_ENABLED', '1')
    vi.stubEnv('MCP_STATEMENT_ATTESTATION_ENABLED', '1')
    vi.stubEnv('MCP_FINANCE_EXPORT_READS_ENABLED', '1')
    vi.stubEnv('FINANCIAL_STATEMENTS_ENABLED', '1')
    vi.stubEnv('LEDGER_SPLITS_ENABLED', '1')
    vi.stubEnv('DEBT_ESCROW_ENABLED', '1')
    vi.stubEnv('TAX_1099_ENABLED', '1')
    vi.stubEnv('PROPERTY_ACCOUNTING_ENABLED', '1')
    vi.stubEnv('DEPOSIT_LIFECYCLE_ENABLED', '1')
    vi.stubEnv('PERIOD_LOCKS_ENABLED', '1')
    grant(FINANCE_READ)
    const pages = readdirSync(new URL('../../app/', import.meta.url), { encoding: 'utf8', recursive: true })
      .map(path => path.split(sep))
      .filter(segments => segments.at(-1) === 'page.tsx')
      .map(segments => '/' + segments.slice(0, -1).filter(segment => !segment.startsWith('(')).join('/'))
    const listedTools = await rpcBody(await rpc('tools/list'))
    const tools = listedTools.result.tools.map((tool: { name: string }) => tool.name)
    expect(tools).toHaveLength(134)
    expect(tools).toContain('preview_review_decision')
    expect(tools).toContain('request_review_confirmation')
    expect(tools).toContain('apply_review_decision')
    expect(coverageInventory()).toEqual({ pages: pages.sort(), tools: tools.sort() })

    // With apply off (all other gates still on) the catalog is unchanged at
    // the 132-tool M3 total and the M4 tools are absent.
    vi.stubEnv('MCP_REVIEW_APPLY_ENABLED', undefined)
    const withoutApply = (await rpcBody(await rpc('tools/list'))).result.tools
      .map((tool: { name: string }) => tool.name)
    expect(withoutApply).toHaveLength(132)
    expect(withoutApply).toContain('preview_review_decision')
    expect(withoutApply).not.toContain('request_review_confirmation')
    expect(withoutApply).not.toContain('apply_review_decision')

    // With prepare also off (all other gates still on) the catalog is
    // unchanged at the 131-tool M2 total and the M3 tool is absent.
    vi.stubEnv('MCP_REVIEW_PREPARE_ENABLED', undefined)
    const withoutPrepare = (await rpcBody(await rpc('tools/list'))).result.tools
      .map((tool: { name: string }) => tool.name)
    expect(withoutPrepare).toHaveLength(131)
    expect(withoutPrepare).not.toContain('preview_review_decision')
  })

  it('exposes attribution only when enabled, with read scope and owner-scoped queries', async () => {
    grant(FINANCE_READ)
    const before = await rpcBody(await rpc('tools/list'))
    expect(before.result.tools.some((tool: { name: string }) => tool.name === 'suggest_property_attribution')).toBe(false)
    vi.stubEnv('CLOSE_VELOCITY_ENABLED', '1')
    mocks.readTransaction.mockImplementation(async (queries: Promise<unknown>[]) => Promise.all(queries))
    mocks.listProjects.mockResolvedValue([{ ...project, type: 'PROPERTY', accountingRole: 'STANDARD', propertyProfile: { address: '321 Main Street' } }])
    mocks.listTransactions.mockResolvedValue([{ ...listed({ description: 'work at 321 Main Street' }), projectId: null,
      project: null, payee: null, _count: { invoicePaymentSuggestions: 0 } }])

    const preview = await rpcBodyForTool('suggest_property_attribution', { year: 2026 })
    expect(preview.result.structuredContent).toMatchObject({ year: 2026, suggestionCount: 1, exceptionCount: 0, nextOffset: null,
      suggestions: [{ transactionId: 'tx', targetWorkspaceId: project.id, confidence: 'HIGH', amount: '-2.10', currency: 'EUR' }],
    })
    expect(JSON.stringify(preview)).not.toContain('321 Main Street')
    expect(mocks.listProjects).toHaveBeenCalledWith(expect.objectContaining({ where: { userId, type: 'PROPERTY', accountingRole: 'STANDARD', isActive: true } }))
    expect(mocks.listTransactions).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ account: { userId } }) }))
    expect(mocks.createTransaction).not.toHaveBeenCalled()
    expect(mocks.updateTransaction).not.toHaveBeenCalled()
    expect(mocks.proposeChangeSet).not.toHaveBeenCalled()
  })

  it('scans owned bookkeeping clues and asks current-year questions without saving prior suggestions', async () => {
    vi.stubEnv('MCP_TAX_INTAKE_ENABLED', '1')
    grant(FINANCE_READ)
    const otherUser = 'user_tax_intake_other'
    const token = signedToken({ sub: otherUser })
    const revision = 'e786b4c1-79e2-4375-94dd-4d08f97f57ba'
    const updatedAt = new Date('2025-08-20T00:00:00Z')
    const answer = (summary: string) => ({ status: 'confirmed', summary })
    mocks.intakeFindUnique.mockResolvedValue({ taxYear: 2025, revision, updatedAt, answers: {
      filing_scope: answer('2025 accountant handoff'), people_and_payments: { status: 'unknown' },
    } })
    mocks.intakeFindFirst.mockResolvedValue({ taxYear: 2024, revision, updatedAt, answers: {
      activities: answer('Design consultancy'), taxes_and_registrations: answer('Old registrations'),
    } })
    mocks.listAccounts.mockResolvedValue(Array.from({ length: 26 }, (_, i) => ({
      id: `account-${i}`, name: 'Checking', type: 'BUSINESS_CHECKING', currency: 'USD', _count: { transactions: 3 },
    })))
    mocks.listProjects.mockResolvedValue([{
      id: 'property', name: 'Rental', type: 'PROPERTY', isActive: false, _count: { transactions: 8 },
      propertyProfile: { city: 'Boston', state: 'MA', country: 'US' },
    }])
    const reply = await rpcBody(await rpc('tools/call', { name: 'get_tax_intake', arguments: { taxYear: 2025 } }, { token }))
    expect(reply.result.isError).toBeUndefined()
    const intake = reply.result.structuredContent
    expect(intake.profile).toMatchObject({ revision, answers: { filing_scope: answer('2025 accountant handoff') } })
    expect(intake.profile.answers.activities).toBeUndefined()
    expect(intake.nextQuestions.map((q: { dimension: string }) => q.dimension)).toEqual(['activities', 'entities'])
    expect(intake.suggestedFollowUps).toEqual([])
    expect(intake.questions).toEqual(expect.arrayContaining([
      expect.objectContaining({ dimension: 'activities', status: 'unanswered', priorSuggestion: { taxYear: 2024, summary: 'Design consultancy' } }),
      expect.objectContaining({ dimension: 'taxes_and_registrations', priorSuggestion: null }),
      expect.objectContaining({ dimension: 'people_and_payments', status: 'unknown' }),
    ]))
    expect(intake.observations).toMatchObject({
      dateFrom: '2025-01-01', dateTo: '2025-12-31', accountsTruncated: false, projectsTruncated: false,
      projects: [expect.objectContaining({ ledgerRows: 8, propertyLocation: { city: 'Boston', state: 'MA', country: 'US' } })],
    })
    expect(intake.observations.accounts).toHaveLength(26)
    const date = { gte: new Date('2025-01-01'), lt: new Date('2026-01-01') }
    expect(mocks.listAccounts).toHaveBeenCalledWith(expect.objectContaining({ where: { userId: otherUser } }))
    expect(mocks.listProjects).toHaveBeenCalledWith(expect.objectContaining({ where: { userId: otherUser }, select: expect.objectContaining({
      _count: { select: { transactions: { where: { date, account: { userId: otherUser } } } } },
      propertyProfile: { select: { city: true, state: true, country: true } },
    }) }))
    expect(mocks.intakeFindUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { userId_taxYear: { userId: otherUser, taxYear: 2025 } } }))
    expect(mocks.intakeFindFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { userId: otherUser, taxYear: { lt: 2025 } } }))
    expect(mocks.intakeCreate).not.toHaveBeenCalled()
    expect(mocks.intakeUpdate).not.toHaveBeenCalled()
  })

  it('requires write scope for tax intake memory and guards create, replace and erase by revision and owner', async () => {
    vi.stubEnv('MCP_TAX_INTAKE_ENABLED', '1')
    const args = { taxYear: 2025, expectedRevision: null, answers: { activities: { status: 'confirmed', summary: 'Design consultancy' } } }
    grant(FINANCE_READ)
    const denied = await rpc('tools/call', { name: 'save_tax_intake', arguments: args })
    expect(denied.status).toBe(403)
    expect(denied.headers.get('www-authenticate')).toContain(FINANCE_WRITE)
    expect(mocks.intakeCreate).not.toHaveBeenCalled()
    grant(FINANCE_READ, FINANCE_WRITE)
    for (const invalid of [
      { ...args, userId: 'other' },
      { ...args, answers: { activities: { status: 'not_applicable' } } },
      { ...args, answers: { activities: { status: 'confirmed', summary: '  ' } } },
    ]) {
      const reply = await rpcBodyForTool('save_tax_intake', invalid)
      expect(reply.error ?? reply.result.isError).toBeTruthy()
    }
    expect(mocks.intakeCreate).not.toHaveBeenCalled()
    const row = ({ data }: { data: Record<string, unknown> }) => ({ taxYear: 2025, ...data, updatedAt: new Date('2026-01-01') })
    mocks.intakeCreate.mockImplementation(({ data }) => row({ data: { revision: data.revision, answers: data.answers } }))
    mocks.intakeUpdate.mockImplementation(row)
    const created = (await rpcBodyForTool('save_tax_intake', args)).result.structuredContent.profile
    expect(mocks.intakeCreate).toHaveBeenCalledWith(expect.objectContaining({ data: { userId, taxYear: 2025, answers: args.answers, revision: created.revision } }))
    mocks.intakeCreate.mockRejectedValueOnce({ code: 'P2002' })
    expect((await rpcBodyForTool('save_tax_intake', args)).result.content[0].text).toContain('Tax intake changed')
    const replacement = { ...args, expectedRevision: created.revision, answers: { annual_changes: { status: 'not_applicable' } } }
    const updated = (await rpcBodyForTool('save_tax_intake', replacement)).result.structuredContent.profile
    expect(mocks.intakeUpdate).toHaveBeenCalledWith(expect.objectContaining({
      where: { userId_taxYear: { userId, taxYear: 2025 }, revision: created.revision }, data: { revision: updated.revision, answers: replacement.answers },
    }))
    expect(updated.revision).not.toBe(created.revision)
    mocks.intakeUpdate.mockRejectedValueOnce({ code: 'P2025' })
    expect((await rpcBodyForTool('save_tax_intake', replacement)).result.content[0].text).toContain('Tax intake changed')
    const erase = { ...args, expectedRevision: updated.revision, answers: {} }
    mocks.intakeDelete.mockResolvedValueOnce({ count: 0 }).mockResolvedValueOnce({ count: 1 })
    expect((await rpcBodyForTool('save_tax_intake', erase)).result.content[0].text).toContain('Tax intake changed')
    expect((await rpcBodyForTool('save_tax_intake', erase)).result.structuredContent).toEqual({ taxYear: 2025, profile: null })
    expect(mocks.intakeDelete).toHaveBeenCalledWith({ where: { userId, taxYear: 2025, revision: updated.revision } })
  })

  it('gates proposals by read/write consent and exposes only owner-scoped metadata, never an apply tool', async () => {
    vi.stubEnv('MCP_FINANCE_CHANGE_SETS_ENABLED', '1')
    const id = '12345678-abcd-4333-8444-1234567890ab'
    const requestId = '12345678-ABCD-4333-8444-1234567890AA'
    const args = { requestId, transactionIds: [' tx-1 ', 'tx-2'], changes: { categoryId: null, projectId: 'new-project' } }
    const expected = { id, status: 'pending', selectedCount: 2, changedCount: 2, createdAt: '2026-11-28T10:00:00.000Z',
      expiresAt: '2026-11-28T10:30:00.000Z', resolvedAt: null, reviewPath: `/transactions/change-sets/${id}` }
    const tools = (await rpcBody(await rpc('tools/list'))).result.tools as { name: string; annotations: object; inputSchema: object }[]
    expect(tools.filter(tool => tool.name.includes('change_set')).map(tool => tool.name).sort()).toEqual([
      'get_transaction_change_set', 'propose_categorization_rule_change_set', 'propose_transaction_change_set',
    ])
    expect(tools.find(tool => tool.name === 'propose_transaction_change_set')).toMatchObject({
      annotations: { readOnlyHint: false }, inputSchema: { additionalProperties: false, properties: { changes: { additionalProperties: false } } },
    })
    expect(tools.find(tool => tool.name === 'get_transaction_change_set')).toMatchObject({ annotations: { readOnlyHint: true } })
    const call = { name: 'propose_transaction_change_set', arguments: args }
    grant(FINANCE_READ)
    const names = (await rpcBody(await rpc('tools/list'))).result.tools.map((tool: { name: string }) => tool.name)
    expect(names).toContain('propose_transaction_change_set')
    const denied = await rpc('tools/call', call)
    expect(denied.status).toBe(403)
    expect(denied.headers.get('www-authenticate')).toContain(FINANCE_WRITE)
    expect(mocks.proposeChangeSet).not.toHaveBeenCalled()

    grant(FINANCE_WRITE)
    const missingRead = await rpc('tools/call', call)
    expect(missingRead.status).toBe(403)
    expect(await missingRead.json()).toMatchObject({
      error: 'insufficient_scope',
      error_description: expect.stringContaining('WWW-Authenticate'),
    })
    grant(FINANCE_READ, FINANCE_WRITE)
    for (const invalid of [{ ...args, confirmed: true }, { ...args, transactionIds: ['tx-1', ' tx-1 '] }]) {
      await rpcBodyForTool(call.name, invalid)
    }
    expect(mocks.proposeChangeSet).not.toHaveBeenCalled()
    mocks.proposeChangeSet.mockResolvedValue(expected)
    const approvedScope = await rpcBodyForTool(call.name, args)
    expect(JSON.parse(approvedScope.result.content[0].text)).toEqual(expected)
    expect(mocks.proposeChangeSet).toHaveBeenCalledWith(userId, { ...args, requestId: requestId.toLowerCase(), transactionIds: ['tx-1', 'tx-2'] })
    grant(FINANCE_READ)
    mocks.getChangeSet.mockResolvedValue(expected)
    const lookup = await rpcBodyForTool('get_transaction_change_set', { id: id.toUpperCase() })
    expect(JSON.parse(lookup.result.content[0].text)).toEqual(expected)
    expect(mocks.getChangeSet).toHaveBeenCalledWith(userId, id)

    mocks.getUser.mockResolvedValue({ publicMetadata: { role: 'tenant' } })
    grant(FINANCE_READ, FINANCE_WRITE)
    for (const [name, params] of [[call.name, args], ['get_transaction_change_set', { id }]] as const) {
      expect((await rpcBodyForTool(name, params)).result).toMatchObject({ isError: true, content: [{ text: 'Finance access denied.' }] })
    }
    expect(mocks.proposeChangeSet).toHaveBeenCalledTimes(1)
    expect(mocks.getChangeSet).toHaveBeenCalledTimes(1)
  })

  it('allows MCP to stage attribution with write consent, but never offers attribution approval', async () => {
    vi.stubEnv('MCP_FINANCE_CHANGE_SETS_ENABLED', '1')
    vi.stubEnv('CLOSE_VELOCITY_ENABLED', '1')
    const requestId = '12345678-abcd-4333-8444-1234567890ab'
    const args = { requestId, year: 2026, assignments: [{ transactionId: 'tx', targetWorkspaceId: 'project' }] }
    const receipt = { id: requestId, status: 'pending', selectedCount: 1, changedCount: 1, createdAt: '2026-12-04T00:00:00.000Z',
      expiresAt: '2026-12-04T00:30:00.000Z', resolvedAt: null, reviewPath: `/transactions/change-sets/${requestId}` }
    const name = 'propose_property_attribution'
    const names = (await rpcBody(await rpc('tools/list'))).result.tools.map((tool: { name: string }) => tool.name)
    expect(names.filter((tool: string) => tool.includes('attribution')).sort()).toEqual([name, 'suggest_property_attribution'])
    grant(FINANCE_READ)
    expect((await rpc('tools/call', { name, arguments: args })).status).toBe(403)
    expect(mocks.proposeAttribution).not.toHaveBeenCalled()
    grant(FINANCE_READ, FINANCE_WRITE)
    mocks.proposeAttribution.mockResolvedValue(receipt)
    expect((await rpcBodyForTool(name, args)).result.structuredContent).toEqual(receipt)
    expect(mocks.proposeAttribution).toHaveBeenCalledWith(userId, args)
    expect(mocks.updateTransaction).not.toHaveBeenCalled()
  })

  it('scopes allocation previews to the owned close and leaves warnings, conflicting allocations, and totals read-only', async () => {
    vi.stubEnv('CLOSE_VELOCITY_ENABLED', '1')
    vi.stubEnv('MCP_TAX_CLOSE_ENABLED', '1')
    grant(FINANCE_READ)
    const { prisma } = await import('@/lib/prisma')
    mocks.readTransaction.mockImplementation(async fn => fn(prisma))
    mocks.taxCloseFindFirst.mockResolvedValueOnce(null)
    expect((await rpcBodyForTool('preview_bulk_allocation', { closeId: 'foreign' })).result.isError).toBe(true)
    expect(mocks.listTransactions).not.toHaveBeenCalled()

    const tax = { id: 'property-tax', name: 'Property taxes', statementRole: null, userId,
      group: { userId, name: 'Property costs', taxType: 'expense' } }
    const workspace = { ...project, type: 'PROPERTY', accountingRole: 'STANDARD' }
    const base = { accountId: 'bank', updatedAt: transaction.date, projectId: project.id, project: workspace, categoryRef: tax, payee: null }
    mocks.listTransactions.mockResolvedValue([
      listed({ ...base, id: 'property-tax-a', description: 'private memo text' }),
      listed({ ...base, id: 'property-tax-b', projectId: null, project: null }),
      listed({ ...base, id: 'already-allocated' }),
    ])
    mocks.taxCloseFindFirst.mockResolvedValue({ taxYear: 2026, projectId: null, accountIds: ['bank'], filingOwner: 'Private owner' })
    mocks.movementMatchFindMany.mockResolvedValue([])
    mocks.allocationSetFindMany.mockResolvedValue([{ transactionId: 'already-allocated', version: 2 }])
    const result = await rpcBodyForTool('preview_bulk_allocation', { closeId: 'close' })
    expect(result.result.structuredContent).toMatchObject({ selectedCount: 1, exceptionCount: 2, groups: [{ signedAmount: '-2.10', currency: 'EUR' }],
      exceptions: [{ reason: 'ACTIVE_ALLOCATION' }, { reason: 'GUARDRAIL', warningCodes: ['PROPERTY_TAX_UNATTRIBUTED'] }] })
    expect(mocks.listTransactions).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ account: { userId }, accountId: { in: ['bank'] } }) }))
    expect(JSON.stringify(result)).not.toMatch(/Private owner|private memo text/)
    expect(mocks.updateTransaction).not.toHaveBeenCalled()
    const warnings = await rpcBodyForTool('list_tax_warnings', { year: 2026 })
    expect(warnings.result.structuredContent).toMatchObject({ warningCount: 2, groupCount: 2, groups: expect.arrayContaining([
      expect.objectContaining({ code: 'PROPERTY_TAX_UNATTRIBUTED', sampleTransactionIds: ['property-tax-b'], transactionCount: 1 }),
    ]) })
    expect(warnings.result.structuredContent.groups[0].code).toBe('PROPERTY_TAX_TIMING')
    const flat = await rpcBodyForTool('list_tax_warnings', { year: 2026, grouped: false, code: 'PROPERTY_TAX_UNATTRIBUTED' })
    expect(flat.result.structuredContent).toMatchObject({ warningCount: 1, warnings: [
      expect.objectContaining({ code: 'PROPERTY_TAX_UNATTRIBUTED', transactionIds: ['property-tax-b'] }),
    ] })
  })

  it('only exposes allocation proposals behind both flags and requires write scope', async () => {
    vi.stubEnv('CLOSE_VELOCITY_ENABLED', '1')
    const names = async () => (await rpcBody(await rpc('tools/list'))).result.tools.map((tool: { name: string }) => tool.name)
    expect(await names()).not.toContain('propose_bulk_allocation')
    vi.stubEnv('MCP_TAX_CLOSE_ENABLED', '1')
    expect((await names()).filter((name: string) => name.includes('bulk_allocation')).sort()).toEqual(['preview_bulk_allocation', 'propose_bulk_allocation'])
    const input = { closeId: 'close', requestId: '12345678-abcd-4333-8444-1234567890ab', selection: ['transaction'] }
    grant(FINANCE_READ)
    expect((await rpc('tools/call', { name: 'propose_bulk_allocation', arguments: input })).status).toBe(403)
    expect(mocks.proposeAllocationBatch).not.toHaveBeenCalled()
    grant(FINANCE_READ, FINANCE_WRITE)
    const result = { id: input.requestId, closeId: input.closeId, status: 'pending', selectedCount: 1, exceptionCount: 0,
      reviewPath: `/tax-close/close/batches/${input.requestId}`, expiresAt: '2026-12-04T00:30:00.000Z', resolvedAt: null, revertedAt: null, groups: [] }
    mocks.proposeAllocationBatch.mockResolvedValue(result)
    expect((await rpcBodyForTool('propose_bulk_allocation', input)).result.structuredContent).toEqual(result)
    expect(mocks.proposeAllocationBatch).toHaveBeenCalledWith(userId, input)
  })

  it('separates saved rule reads, direct saves and C2 proposals, including cached calls', async () => {
    const names = async () => (await rpcBody(await rpc('tools/list'))).result.tools.map((tool: { name: string }) => tool.name)
    const change = { op: 'delete', ruleId: 'rule1', expectedRevision: 'a'.repeat(64) }
    const requestId = '12345678-abcd-4333-8444-1234567890ab'
    const apply = { name: 'apply_rule_change', arguments: { change, requestId, previewHash: 'b'.repeat(64), expiresAt: '2026-12-18T12:00:00.000Z' } }
    expect(await names()).not.toContain('list_categorization_rules')
    vi.stubEnv('MCP_SAVED_RULES_ENABLED', '1')
    const readNames = await names()
    expect(readNames).toEqual(expect.arrayContaining(['list_categorization_rules', 'preview_rule_change']))
    expect(readNames).not.toContain(apply.name)
    expect(readNames).not.toContain('propose_saved_rule_run')
    grant(FINANCE_READ)
    mocks.listSavedRules.mockResolvedValue([{
      id: 'rule1', userId, name: 'Hosting', priority: 40, isActive: true,
      conditions: { all: [{ field: 'description', operator: 'contains', value: 'ACME' }] },
      categoryId: 'software', categoryName: 'Software', payeeId: null, projectId: null,
      setNotes: null, addTags: [], createdAt: new Date(0), updatedAt: new Date(0),
    }])
    const listed = (await rpcBodyForTool('list_categorization_rules', {})).result.structuredContent
    expect(listed.items[0]).toMatchObject({ id: 'rule1', revision: expect.stringMatching(/^[a-f0-9]{64}$/), editable: true })
    expect(listed.items[0]).not.toHaveProperty('userId')
    expect(mocks.listSavedRules).toHaveBeenCalledWith(expect.objectContaining({ where: { userId } }))
    expect((await rpcBodyForTool('list_categorization_rules', { userId: 'foreign' })).result.isError).toBe(true)
    vi.stubEnv('MCP_FINANCE_CHANGE_SETS_ENABLED', '1')
    expect(await names()).toContain('propose_saved_rule_run')
    expect(await names()).not.toContain(apply.name)
    vi.stubEnv('MCP_DIRECT_APPROVAL_ENABLED', '1')
    grant(FINANCE_READ)
    expect(await names()).toContain(apply.name)
    expect((await rpc('tools/call', apply)).status).toBe(403)
    expect((await rpc('tools/call', { name: 'propose_saved_rule_run', arguments: {
      requestId, ruleId: change.ruleId, expectedRevision: change.expectedRevision,
      scope: { accountIds: ['a'], dateFrom: '2026-11-01', dateTo: '2026-11-30' },
    } })).status).toBe(403)
    grant(FINANCE_READ, FINANCE_WRITE)
    vi.stubEnv('MCP_SAVED_RULES_ENABLED', undefined)
    const hidden = await rpcBody(await rpc('tools/call', apply))
    expect(hidden.error ?? hidden.result?.isError).toBeTruthy()
  })

  it('exposes Phase C attestation tools only behind both flags, and payee-merge apply only with direct approval', async () => {
    const names = async () => (await rpcBody(await rpc('tools/list'))).result.tools.map((tool: { name: string }) => tool.name)
    // preview_payee_merge is read-only and always on; its write counterpart is not.
    expect(await names()).toContain('preview_payee_merge')
    expect(await names()).not.toContain('apply_payee_merge')
    expect(await names()).not.toContain('attest_statement_period')
    vi.stubEnv('MCP_TAX_CLOSE_ENABLED', '1')
    expect(await names()).not.toContain('attest_statement_period')
    expect(await names()).not.toContain('bulk_attest_zero_activity_periods')
    vi.stubEnv('MCP_STATEMENT_ATTESTATION_ENABLED', '1')
    const namesOn = await names()
    expect(namesOn).toContain('attest_statement_period')
    expect(namesOn).toContain('bulk_attest_zero_activity_periods')
    vi.stubEnv('MCP_DIRECT_APPROVAL_ENABLED', '1')
    expect(await names()).toContain('apply_payee_merge')
  })

  it('exposes read-only statement-role impact when both flags are on', async () => {
    vi.stubEnv('FINANCIAL_STATEMENTS_ENABLED', '1')
    const names = async () => (await rpcBody(await rpc('tools/list'))).result.tools.map((tool: { name: string }) => tool.name)
    expect(await names()).not.toContain('preview_statement_roles')
    vi.stubEnv('CLOSE_VELOCITY_ENABLED', '1')
    expect((await names()).filter((name: string) => name.includes('statement_roles'))).toEqual(['preview_statement_roles'])
    grant(FINANCE_READ)
    const result = { setId: 'set-1', currency: 'USD', lockedThroughDate: null, suggestions: [] }
    mocks.previewRoleBatch.mockResolvedValue(result)
    expect((await rpcBodyForTool('preview_statement_roles', { setId: 'set-1' })).result.structuredContent).toEqual(result)
    expect(mocks.previewRoleBatch).toHaveBeenCalledWith(userId, { setId: 'set-1' })
    expect(mocks.updateCategory).not.toHaveBeenCalled()
  })

  it('gates property preview/apply by flag, write consent, owner role and strict IDs', async () => {
    const intentId = '12345678-abcd-4333-8444-1234567890ab'
    const preview = {
      intentId, expiresAt: '2026-11-28T10:10:00.000Z',
      before: { projectId: 'business', projectName: 'Business' },
      after: { projectId: 'rockbluff', projectName: 'Rockbluff' },
      transactionId: 'tx-1', accountLabel: 'EUR account', date: '2026-11-02', amount: '-20.00', currency: 'EUR',
      sideEffects: 'none: invoice matching is not run', closeImpact: [], reviewPath: `/transactions/property-changes/${intentId}`,
    }
    const payload = {
      version: 1, transactionId: 'tx-1', accountId: 'acc', accountName: 'EUR account', currency: 'EUR',
      date: '2026-11-02T00:00:00.000Z', amount: '-20.00',
      before: preview.before, after: preview.after, sideEffects: preview.sideEffects, closeImpact: [],
    }
    const pendingReview = {
      summary: { id: intentId, status: 'pending', createdAt: '2026-11-28T10:00:00.000Z', expiresAt: preview.expiresAt,
        resolvedAt: null, approvalChannel: null, reviewPath: preview.reviewPath },
      reviewVersion: 'a'.repeat(64), payload, isStale: false,
    }

    let names = (await rpcBody(await rpc('tools/list'))).result.tools.map((tool: { name: string }) => tool.name)
    expect(names).not.toContain('preview_transaction_property_change')
    expect(names).not.toContain('apply_transaction_property_change')

    vi.stubEnv('MCP_FINANCE_PROPERTY_CHANGE_ENABLED', '1')
    names = (await rpcBody(await rpc('tools/list'))).result.tools.map((tool: { name: string }) => tool.name)
    expect(names).toContain('preview_transaction_property_change')
    expect(names).toContain('apply_transaction_property_change')
    const listed = (await rpcBody(await rpc('tools/list'))).result.tools as {
      name: string; title?: string; annotations: object; outputSchema?: unknown; inputSchema: object
    }[]
    expect(listed.find(tool => tool.name === 'preview_transaction_property_change')).toMatchObject({
      title: 'Preview transaction property change', annotations: { readOnlyHint: false, destructiveHint: true },
      inputSchema: { additionalProperties: false, properties: { transactionId: {}, projectId: {} } },
    })
    expect(listed.find(tool => tool.name === 'preview_transaction_property_change')?.outputSchema).toBeDefined()
    expect(listed.find(tool => tool.name === 'apply_transaction_property_change')).toMatchObject({
      title: 'Apply transaction property change', annotations: { readOnlyHint: false, destructiveHint: true },
      inputSchema: { additionalProperties: false, properties: { intentId: {} } },
    })
    expect(listed.find(tool => tool.name === 'apply_transaction_property_change')?.outputSchema).toBeUndefined()

    grant(FINANCE_READ)
    for (const name of ['preview_transaction_property_change', 'apply_transaction_property_change']) {
      const denied = await rpc('tools/call', { name, arguments: name.startsWith('preview') ? { transactionId: 'tx-1', projectId: null } : { intentId } })
      expect(denied.status).toBe(403)
      expect(denied.headers.get('www-authenticate')).toContain(FINANCE_WRITE)
    }
    expect(mocks.previewPropertyChange).not.toHaveBeenCalled()
    expect(mocks.reviewPropertyChange).not.toHaveBeenCalled()

    grant(FINANCE_READ, FINANCE_WRITE)
    for (const invalid of [
      { transactionId: 'tx-1', projectId: null, confirmed: true },
      { transactionId: 'tx-1', projectId: null, userId: 'another' },
      { transactionId: 'tx-1' },
    ]) await rpcBodyForTool('preview_transaction_property_change', invalid as object)
    for (const invalid of [
      { intentId, confirmed: true }, { intentId, projectId: 'p' }, { intentId, userId: 'another' },
      { intentId, changes: { projectId: 'p' } },
    ]) await rpcBodyForTool('apply_transaction_property_change', invalid as object)
    expect(mocks.previewPropertyChange).not.toHaveBeenCalled()
    expect(mocks.reviewPropertyChange).not.toHaveBeenCalled()

    mocks.previewPropertyChange.mockResolvedValue(preview)
    const previewed = await rpcBodyForTool('preview_transaction_property_change', { transactionId: 'tx-1', projectId: 'rockbluff' })
    expect(JSON.parse(previewed.result.content[0].text)).toEqual(preview)
    expect(previewed.result.structuredContent).toEqual(preview)
    expect(mocks.previewPropertyChange).toHaveBeenCalledWith(userId, { transactionId: 'tx-1', projectId: 'rockbluff' })

    mocks.reviewPropertyChange.mockResolvedValue(pendingReview)
    const pendingCall = await rpcBodyForTool('apply_transaction_property_change', { intentId })
    expect(JSON.parse(pendingCall.result.content[0].text)).toMatchObject({ status: 'pending_approval', intentId })
    expect(mocks.applyPropertyChange).not.toHaveBeenCalled()

    mocks.reviewPropertyChange.mockResolvedValue({
      ...pendingReview,
      summary: { ...pendingReview.summary, status: 'applied', resolvedAt: '2026-11-28T10:01:00.000Z', approvalChannel: 'mcp_elicitation' },
    })
    const replay = await rpcBodyForTool('apply_transaction_property_change', { intentId })
    expect(JSON.parse(replay.result.content[0].text)).toMatchObject({ status: 'applied', receiptId: intentId, approvalChannel: 'mcp_elicitation' })
    expect(mocks.applyPropertyChange).not.toHaveBeenCalled()

    mocks.reviewPropertyChange.mockRejectedValueOnce(new PropertyChangeError(404, 'Record not found.'))
    const missing = await rpcBodyForTool('apply_transaction_property_change', { intentId })
    expect(missing.result).toMatchObject({ isError: true, content: [{ text: 'Record not found.' }] })

    mocks.getUser.mockResolvedValue({ publicMetadata: { role: 'tenant' } })
    grant(FINANCE_READ, FINANCE_WRITE)
    for (const [name, params] of [
      ['preview_transaction_property_change', { transactionId: 'tx-1', projectId: null }],
      ['apply_transaction_property_change', { intentId }],
    ] as const) {
      expect((await rpcBodyForTool(name, params as object)).result).toMatchObject({ isError: true, content: [{ text: 'Finance access denied.' }] })
    }
    expect(mocks.previewPropertyChange).toHaveBeenCalledTimes(1)
  })

  it('gets the owner from the token, and rejects a supplied user ID', async () => {
    const ok = await rpcBody(await rpc('tools/call', { name: 'list_accounts', arguments: {} }))
    expect(ok.result.isError).not.toBe(true)
    expect(mocks.listAccounts).toHaveBeenCalledWith(expect.objectContaining({ where: { userId }, take: 26 }))
    mocks.listAccounts.mockClear()
    await rpcBody(await rpc('tools/call', { name: 'list_accounts', arguments: { userId: 'another-user' } }))
    expect(mocks.listAccounts).not.toHaveBeenCalled()
  })

  it('publishes writes and challenges read-only tokens to re-authenticate', async () => {
    const call = { name: 'create_transaction', arguments: { accountId: 'acc', date: '2026-11-26', amount: '-2.10', description: 'Coffee' } }
    grant(FINANCE_READ)
    const names = (await rpcBody(await rpc('tools/list'))).result.tools.map((tool: { name: string }) => tool.name)
    expect(names).toContain('create_transaction')
    const denied = await rpc('tools/call', call)
    expect(denied.status).toBe(403)
    expect(denied.headers.get('www-authenticate')).toContain(FINANCE_WRITE)
    expect(mocks.createTransaction).not.toHaveBeenCalled()
    grant(FINANCE_READ, FINANCE_WRITE)
    mocks.getUser.mockResolvedValue({ publicMetadata: { role: 'tenant' } })
    const tenant = await rpcBody(await rpc('tools/call', call))
    expect(tenant.result.isError).toBe(true)
    expect(mocks.findAccount).not.toHaveBeenCalled()
  })

  describe('ledger splits', () => {
    beforeEach(() => vi.stubEnv('LEDGER_SPLITS_ENABLED', '1'))

    const splitParent = (overrides: Record<string, unknown> = {}) => ({
      id: 'tx-split', amount: money('1600.00'), date: new Date('2026-11-10T00:00:00Z'),
      categoryId: null, category: null, projectId: null, splitRevision: 2,
      account: { currency: 'USD' }, ...overrides,
    })
    const storedLine = (overrides: Record<string, unknown> = {}) => ({
      id: 'sp-1', amount: money('1800.00'), categoryId: 'cat-rent', projectId: 'ws-property',
      debtId: null, sortOrder: 0, notes: null, ...overrides,
    })

    async function runThroughPrisma() {
      const { prisma } = await import('@/lib/prisma')
      mocks.readTransaction.mockImplementation(async fn => fn(prisma))
    }

    it('is absent unless the flag is exactly 1 and then adds exactly the two split tools', async () => {
      type Listed = { name: string; title?: string; outputSchema?: unknown; annotations: { readOnlyHint: boolean; destructiveHint: boolean } }
      const tools = async () => (await rpcBody(await rpc('tools/list'))).result.tools as Listed[]
      vi.stubEnv('LEDGER_SPLITS_ENABLED', undefined)
      const off = await tools()
      expect(off).toHaveLength(24)
      expect(off.map(tool => tool.name)).not.toContain('get_transaction_splits')

      vi.stubEnv('LEDGER_SPLITS_ENABLED', '1')
      const on = await tools()
      expect(on).toHaveLength(28)
      expect(on.map(tool => tool.name).filter(name => name.includes('split')).sort())
        .toEqual(['get_transaction_splits', 'preview_debt_payment_splits', 'propose_debt_payment_splits', 'set_transaction_splits'])
      expect(on.find(tool => tool.name === 'get_transaction_splits')).toMatchObject({
        title: 'Get transaction splits', annotations: { readOnlyHint: true, destructiveHint: false },
      })
      expect(on.find(tool => tool.name === 'set_transaction_splits')).toMatchObject({
        title: 'Set transaction splits', annotations: { readOnlyHint: false, destructiveHint: true },
      })
      expect(on.find(tool => tool.name === 'get_transaction_splits')?.outputSchema).toBeDefined()
      expect(on.find(tool => tool.name === 'set_transaction_splits')?.outputSchema).toBeDefined()

      vi.stubEnv('LEDGER_SPLITS_ENABLED', 'true')
      expect((await tools()).map(tool => tool.name)).toHaveLength(24)
    })

    it('reads one owned transaction, ordered by sortOrder, and hides foreign ids', async () => {
      await runThroughPrisma()
      mocks.findTransaction.mockResolvedValue(null)
      const foreign = await rpcBodyForTool('get_transaction_splits', { transactionId: 'tx-foreign' })
      expect(foreign.result).toMatchObject({ isError: true, content: [{ text: 'Record not found.' }] })
      expect(mocks.findTransaction).toHaveBeenCalledWith({
        where: { id: 'tx-foreign', account: { userId } }, select: expect.anything(),
      })
      expect(mocks.splitFindMany).not.toHaveBeenCalled()

      mocks.findTransaction.mockResolvedValue(splitParent())
      mocks.splitFindMany.mockResolvedValue([
        storedLine({ id: 'sp-2', amount: money('-200.00'), categoryId: 'cat-repair', projectId: 'foreign',
          project: { userId: 'other-owner' }, sortOrder: 1 }),
        storedLine({ project: { userId } }),
      ])
      const reply = await rpcBodyForTool('get_transaction_splits', { transactionId: 'tx-split' })
      expect(reply.result.isError).not.toBe(true)
      expect(reply.result.structuredContent).toEqual({
        transactionId: 'tx-split', splitRevision: 2, currency: 'USD', amount: '1600.00',
        splits: [
          { id: 'sp-1', lineId: 'tx-split:sp-1', amount: '1800.00', categoryId: 'cat-rent', projectId: 'ws-property', workspaceId: 'ws-property', debtId: null, sortOrder: 0, notes: null },
          { id: 'sp-2', lineId: 'tx-split:sp-2', amount: '-200.00', categoryId: 'cat-repair', projectId: null, workspaceId: null, debtId: null, sortOrder: 1, notes: null },
        ],
      })
      expect(JSON.parse(reply.result.content[0].text)).toEqual(reply.result.structuredContent)
    })

    it('replaces the lines in one CAS write that clears the parent', async () => {
      await runThroughPrisma()
      mocks.findTransaction.mockResolvedValue(splitParent())
      mocks.findMatchedMovement.mockResolvedValue(null)
      mocks.findCategories.mockResolvedValue([{ id: 'cat-rent' }])
      mocks.findUserPreference.mockResolvedValue({ businessType: 'property' })
      mocks.listProjects.mockResolvedValue([{ id: 'ws-property', type: 'PROPERTY', isActive: true, accountingRole: 'STANDARD' }])
      mocks.updateManyTransactions.mockResolvedValue({ count: 1 })
      mocks.splitDeleteMany.mockResolvedValue({ count: 1 })
      mocks.splitCreateMany.mockResolvedValue({ count: 2 })
      mocks.splitFindMany.mockResolvedValue([
        storedLine(),
        storedLine({ id: 'sp-2', amount: money('-200.00'), categoryId: null, projectId: null, sortOrder: 1 }),
      ])
      const reply = await rpcBodyForTool('set_transaction_splits', {
        transactionId: 'tx-split', expectedSplitRevision: 2, idempotencyKey: 'split-write-1',
        lines: [{ amount: '1800.00', categoryId: 'cat-rent', workspaceId: 'ws-property' }, { amount: '-200.00' }],
      })
      expect(reply.result.isError).not.toBe(true)
      expect(reply.result.structuredContent).toMatchObject({ transactionId: 'tx-split', splitRevision: 3, amount: '1600.00' })
      expect(mocks.updateManyTransactions).toHaveBeenCalledWith({
        where: { id: 'tx-split', splitRevision: 2, account: { userId } },
        data: { splitRevision: { increment: 1 }, categoryId: null, category: null, projectId: null },
      })
      expect(mocks.splitDeleteMany).toHaveBeenCalledWith({ where: { transactionId: 'tx-split' } })
      expect(mocks.splitCreateMany).toHaveBeenCalledWith({ data: [
        { transactionId: 'tx-split', userId, sortOrder: 0, amount: '1800.00', categoryId: 'cat-rent', projectId: 'ws-property', debtId: null, notes: null },
        { transactionId: 'tx-split', userId, sortOrder: 1, amount: '-200.00', categoryId: null, projectId: null, debtId: null, notes: null },
      ] })
    })

    it('rejects a stale revision with the current one and writes nothing', async () => {
      await runThroughPrisma()
      mocks.findTransaction.mockResolvedValue(splitParent({ splitRevision: 3 }))
      mocks.splitFindMany.mockResolvedValue([storedLine({ amount: money('1600.00'), categoryId: null, projectId: null })])
      const reply = await rpcBodyForTool('set_transaction_splits', {
        transactionId: 'tx-split', expectedSplitRevision: 2, idempotencyKey: 'split-write-stale',
        lines: [{ amount: '1000.00' }, { amount: '600.00' }],
      })
      expect(reply.result).toMatchObject({ isError: true })
      expect(reply.result.content[0].text).toContain('Splits changed since revision 2; the current revision is 3.')
      expect(mocks.updateManyTransactions).not.toHaveBeenCalled()
      expect(mocks.splitDeleteMany).not.toHaveBeenCalled()
      expect(mocks.splitCreateMany).not.toHaveBeenCalled()
    })

    it('converges an identical retry that still carries the previous revision', async () => {
      await runThroughPrisma()
      mocks.findTransaction.mockResolvedValue(splitParent({ splitRevision: 3 }))
      mocks.findUserPreference.mockResolvedValue({ businessType: 'property' })
      mocks.listProjects.mockResolvedValue([{ id: 'ws-property', type: 'PROPERTY', isActive: true, accountingRole: 'STANDARD' }])
      mocks.splitFindMany.mockResolvedValue([
        storedLine(),
        storedLine({ id: 'sp-2', amount: money('-200.00'), categoryId: 'cat-repair', projectId: null, sortOrder: 1 }),
      ])
      const reply = await rpcBodyForTool('set_transaction_splits', {
        transactionId: 'tx-split', expectedSplitRevision: 2, idempotencyKey: 'split-write-1',
        lines: [
          { amount: '1800.00', categoryId: 'cat-rent', workspaceId: 'ws-property' },
          { amount: '-200.00', categoryId: 'cat-repair' },
        ],
      })
      expect(reply.result.isError).not.toBe(true)
      expect(reply.result.structuredContent).toMatchObject({
        transactionId: 'tx-split', splitRevision: 3,
        splits: [{ lineId: 'tx-split:sp-1' }, { lineId: 'tx-split:sp-2' }],
      })
      expect(mocks.updateManyTransactions).not.toHaveBeenCalled()
      expect(mocks.splitDeleteMany).not.toHaveBeenCalled()
    })

    it('unsplits when a single line equals the transaction amount and promotes it to the parent', async () => {
      await runThroughPrisma()
      mocks.findTransaction.mockResolvedValue(splitParent())
      mocks.findMatchedMovement.mockResolvedValue(null)
      mocks.findCategories.mockResolvedValue([{ id: 'cat-rent' }])
      mocks.findUserPreference.mockResolvedValue({ businessType: 'property' })
      mocks.listProjects.mockResolvedValue([{ id: 'ws-property', type: 'PROPERTY', isActive: true, accountingRole: 'STANDARD' }])
      mocks.updateManyTransactions.mockResolvedValue({ count: 1 })
      mocks.splitDeleteMany.mockResolvedValue({ count: 1 })
      mocks.splitFindMany.mockResolvedValue([])
      const reply = await rpcBodyForTool('set_transaction_splits', {
        transactionId: 'tx-split', expectedSplitRevision: 2, idempotencyKey: 'unsplit-1',
        lines: [{ amount: '1600.00', categoryId: 'cat-rent', workspaceId: 'ws-property' }],
      })
      expect(reply.result.isError).not.toBe(true)
      expect(reply.result.structuredContent).toEqual({ transactionId: 'tx-split', splitRevision: 3, currency: 'USD', amount: '1600.00', splits: [] })
      expect(mocks.updateManyTransactions).toHaveBeenCalledWith({
        where: { id: 'tx-split', splitRevision: 2, account: { userId } },
        data: { splitRevision: { increment: 1 }, categoryId: 'cat-rent', category: null, projectId: 'ws-property' },
      })
      expect(mocks.splitCreateMany).not.toHaveBeenCalled()
    })

    it('refuses foreign category, workspace and debt ids without leaking them', async () => {
      await runThroughPrisma()
      mocks.findUserPreference.mockResolvedValue({ businessType: 'property' })
      mocks.findTransaction.mockResolvedValue(splitParent())
      mocks.findMatchedMovement.mockResolvedValue(null)
      mocks.findCategories.mockResolvedValue([{ id: 'cat-rent' }])
      mocks.listProjects.mockResolvedValue([])
      mocks.listDebts.mockResolvedValue([])
      const reply = await rpcBodyForTool('set_transaction_splits', {
        transactionId: 'tx-split', expectedSplitRevision: 2, idempotencyKey: 'split-write-foreign',
        lines: [
          { amount: '1800.00', categoryId: 'cat-rent' },
          { amount: '-200.00', workspaceId: 'ws-foreign', debtId: 'debt-foreign' },
        ],
      })
      expect(reply.result).toMatchObject({ isError: true, content: [{ text: 'Record not found.' }] })
      expect(reply.result.content[0].text).not.toContain('ws-foreign')
      expect(mocks.updateManyTransactions).not.toHaveBeenCalled()
    })

    it('refuses category and amount edits on a split transaction through update_transaction', async () => {
      mocks.findCategory.mockResolvedValue({ id: 'cat-1' })
      mocks.splitCount.mockResolvedValue(1)
      for (const changes of [{ categoryId: 'cat-1' }, { amount: '10.00' }]) {
        const reply = await rpcBodyForTool('update_transaction', { id: 'tx-split', changes })
        expect(reply.result).toMatchObject({ isError: true })
        expect(reply.result.content[0].text).toContain('split editor')
      }
      expect(mocks.updateTransaction).not.toHaveBeenCalled()
    })

    it('refuses amount and date edits on a matched movement leg through update_transaction', async () => {
      const { prisma } = await import('@/lib/prisma')
      mocks.readTransaction.mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) => fn(prisma))
      mocks.splitCount.mockResolvedValue(0)
      for (const changes of [{ amount: '10.00' }, { date: '2026-01-02' }]) {
        mocks.findMatchedMovement.mockResolvedValueOnce({ id: 'match-1' })
        const reply = await rpcBodyForTool('update_transaction', { id: 'tx-matched', changes })
        expect(reply.result).toMatchObject({ isError: true })
        expect(reply.result.content[0].text).toContain('Unmatch it in Tax Close before changing its amount or date')
        expect(reply.result.content[0].text).toContain('finalized closes and locked periods cannot be changed')
      }
      expect(mocks.readTransaction).toHaveBeenCalledTimes(2)
      expect(mocks.updateTransaction).not.toHaveBeenCalled()
      mocks.findMatchedMovement.mockResolvedValueOnce({ id: 'match-1' })
      mocks.updateTransaction.mockResolvedValueOnce({
        id: 'tx-matched', date: new Date('2026-01-01T00:00:00.000Z'), amount: money('10.00'),
        description: 'Synthetic', categoryId: null, category: null, accountId: 'acc', payeeId: null,
        notes: 'still allowed', tags: [], account: { currency: 'USD' }, project: null,
      })
      const notes = await rpcBodyForTool('update_transaction', { id: 'tx-matched', changes: { notes: 'still allowed' } })
      expect(notes.result.isError).not.toBe(true)
      expect(mocks.readTransaction).toHaveBeenCalledTimes(2)
      expect(mocks.updateTransaction).toHaveBeenCalledOnce()
    })

    it('rejects an accountId change through update_transaction without updating', async () => {
      const reply = await rpcBodyForTool('update_transaction', { id: 'tx', changes: { accountId: 'acc-2' } })
      expect(reply.result?.isError ?? !!reply.error).toBe(true)
      expect(mocks.readTransaction).not.toHaveBeenCalled()
      expect(mocks.updateTransaction).not.toHaveBeenCalled()
    })

    it('maps an exhausted edit conflict to a safe MCP error without updating', async () => {
      mocks.splitCount.mockResolvedValue(0)
      mocks.readTransaction.mockRejectedValue(Object.assign(new Error('serialization failure'), { code: 'P2034' }))
      const reply = await rpcBodyForTool('update_transaction', { id: 'tx', changes: { amount: '10.00' } })
      expect(reply.result).toMatchObject({
        isError: true, content: [{ text: 'The transaction changed while saving. Refresh and try again.' }],
      })
      expect(mocks.readTransaction).toHaveBeenCalledTimes(3)
      expect(mocks.updateTransaction).not.toHaveBeenCalled()
    })

    it('maps a row missing under lock to Record not found. without updating', async () => {
      const { prisma } = await import('@/lib/prisma')
      mocks.readTransaction.mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) => fn(prisma))
      mocks.queryRaw.mockResolvedValueOnce([])
      const reply = await rpcBodyForTool('update_transaction', { id: 'tx-missing', changes: { date: '2026-01-02' } })
      expect(reply.result).toMatchObject({ isError: true, content: [{ text: 'Record not found.' }] })
      expect(mocks.updateTransaction).not.toHaveBeenCalled()
    })

    it('serializes split lines on list rows with owned project names and redacts foreign projects', async () => {
      mocks.listTransactions.mockResolvedValue([listed({
        id: 'tx-split',
        splits: [
          { id: 'sp-1', amount: money('1800.00'), categoryId: 'cat-rent', projectId: 'ws-own', project: { id: 'ws-own', name: 'Rockbluff', userId }, debtId: null, sortOrder: 0, notes: null },
          { id: 'sp-2', amount: money('-200.00'), categoryId: null, projectId: 'ws-other', project: { id: 'ws-other', name: 'Foreign', userId: 'user_other' }, debtId: null, sortOrder: 1, notes: null },
        ],
      })])
      const reply = await rpcBodyForTool('list_transactions', {})
      const item = JSON.parse(reply.result.content[0].text).items[0]
      expect(item.splits).toEqual([
        { id: 'sp-1', lineId: 'tx-split:sp-1', amount: '1800.00', categoryId: 'cat-rent', projectId: 'ws-own', projectName: 'Rockbluff', debtId: null, sortOrder: 0, notes: null },
        { id: 'sp-2', lineId: 'tx-split:sp-2', amount: '-200.00', categoryId: null, projectId: null, projectName: null, debtId: null, sortOrder: 1, notes: null },
      ])
    })
  })

  it('exposes tax-close catalog when enabled and challenges read-only create_tax_close', async () => {
    vi.stubEnv('MCP_TAX_CLOSE_ENABLED', '1')
    grant(FINANCE_READ)
    const tools = (await rpcBody(await rpc('tools/list'))).result.tools as { name: string; annotations: object; outputSchema?: unknown; title?: string }[]
    for (const name of ['list_tax_closes', 'create_tax_close', 'get_close_status', 'preview_allocation', 'preview_tax_close', 'export_tax_close', 'apply_allocation', 'freeze_tax_close', 'list_close_transactions', 'propose_close_movements', 'list_close_snapshots', 'get_statement_period_detail', 'apply_movement_match', 'delete_tax_close', 'set_close_review_stage', 'get_tax_close_workflow']) {
      expect(tools.map(tool => tool.name)).toContain(name)
    }
    expect(tools.find(tool => tool.name === 'list_tax_closes')).toMatchObject({ annotations: { readOnlyHint: true, destructiveHint: false }, title: 'List tax closes' })
    expect(tools.find(tool => tool.name === 'get_close_review_progress')).toMatchObject({ annotations: { readOnlyHint: true }, title: 'Get close review progress' })
    expect(tools.find(tool => tool.name === 'create_tax_close')).toMatchObject({ annotations: { readOnlyHint: false, destructiveHint: true }, title: 'Create tax close' })
    expect(tools.find(tool => tool.name === 'apply_movement_match')).toMatchObject({ annotations: { readOnlyHint: false, destructiveHint: true }, title: 'Apply movement match' })
    expect(tools.find(tool => tool.name === 'delete_tax_close')).toMatchObject({ annotations: { readOnlyHint: false, destructiveHint: true }, title: 'Delete tax close' })
    expect(tools.find(tool => tool.name === 'set_close_review_stage')).toMatchObject({ annotations: { readOnlyHint: false, destructiveHint: true }, title: 'Set close review stage' })
    expect(tools.find(tool => tool.name === 'get_tax_close_workflow')).toMatchObject({ annotations: { readOnlyHint: true, destructiveHint: false }, title: 'Get tax close workflow' })
    expect(tools.find(tool => tool.name === 'list_tax_closes')?.outputSchema).toBeDefined()
    expect(tools.find(tool => tool.name === 'create_tax_close')?.outputSchema).toBeUndefined()

    const denied = await rpc('tools/call', { name: 'create_tax_close', arguments: { taxYear: 2025, accountIds: ['acc'] } })
    expect(denied.status).toBe(403)
    expect(denied.headers.get('www-authenticate')).toContain(FINANCE_WRITE)

    const deniedMatch = await rpc('tools/call', { name: 'apply_movement_match', arguments: { closeId: 'close-1', kind: 'TRANSFER', fromTransactionId: 'tx-a', toTransactionId: 'tx-b', matchedCents: 100, idempotencyKey: 'key-1' } })
    expect(deniedMatch.status).toBe(403)
    expect(deniedMatch.headers.get('www-authenticate')).toContain(FINANCE_WRITE)

    grant(FINANCE_READ, FINANCE_WRITE)
    mocks.taxCloseFindMany.mockResolvedValue([{
      id: 'close-1', userId, taxYear: 2025, projectId: null, filingOwner: null,
      accountIds: ['acc'], status: 'DRAFT', createdAt: new Date('2026-11-29T00:00:00.000Z'), updatedAt: new Date('2026-11-29T00:00:00.000Z'),
    }])
    const listed = await rpcBodyForTool('list_tax_closes', {})
    expect(mocks.taxCloseFindMany).toHaveBeenCalledWith(expect.objectContaining({ where: { userId } }))
    expect(JSON.parse(listed.result.content[0].text)).toMatchObject({ items: [{ id: 'close-1', taxYear: 2025 }], nextPage: null })
  })

  it('exposes the property-accounting catalog only when PROPERTY_ACCOUNTING_ENABLED=1', async () => {
    mocks.listProjects.mockResolvedValue([{ id: 'prop' }])
    const catalogNames = ['list_fixed_assets', 'preview_depreciation_schedule', 'create_fixed_asset', 'list_mileage_trips', 'summarize_mileage', 'create_mileage_trip']
    grant(FINANCE_READ)
    const offTools = (await rpcBody(await rpc('tools/list'))).result.tools as { name: string }[]
    for (const name of catalogNames) expect(offTools.map(tool => tool.name)).not.toContain(name)

    vi.stubEnv('PROPERTY_ACCOUNTING_ENABLED', '1')
    const tools = (await rpcBody(await rpc('tools/list'))).result.tools as { name: string; annotations: object; outputSchema?: unknown; title?: string }[]
    for (const name of catalogNames) expect(tools.map(tool => tool.name)).toContain(name)
    expect(tools.find(tool => tool.name === 'list_fixed_assets')).toMatchObject({ annotations: { readOnlyHint: true, destructiveHint: false }, title: 'List fixed assets' })
    expect(tools.find(tool => tool.name === 'create_fixed_asset')).toMatchObject({ annotations: { readOnlyHint: false, destructiveHint: true }, title: 'Create fixed asset' })
    expect(tools.find(tool => tool.name === 'create_mileage_trip')).toMatchObject({ annotations: { readOnlyHint: false, destructiveHint: true }, title: 'Create mileage trip' })
    for (const name of catalogNames) expect(tools.find(tool => tool.name === name)?.outputSchema).toBeDefined()

    const denied = await rpc('tools/call', { name: 'create_fixed_asset', arguments: { name: 'Land', assetClass: 'LAND', placedInServiceDate: '2020-01-01', costBasisCents: 5_000_000 } })
    expect(denied.status).toBe(403)
    expect(denied.headers.get('www-authenticate')).toContain(FINANCE_WRITE)

    grant(FINANCE_READ, FINANCE_WRITE)
    const { prisma } = await import('@/lib/prisma')
    mocks.readTransaction.mockImplementation(async fn => fn(prisma))
    const day = (value: string) => new Date(`${value}T00:00:00Z`)
    const assetRow = {
      id: 'fa-1', userId, projectId: 'prop', name: 'Boiler', assetClass: 'RENTAL_PERSONAL_PROPERTY',
      method: 'DB200', convention: 'HALF_YEAR', recoveryMonths: 60, currency: 'USD',
      placedInServiceDate: day('2025-01-15'), costBasis: money('1000.00'), bonusPct: 0, section179: money('0.00'),
      electionSource: null, priorAccumulatedDepreciation: money('0.00'), priorAsOfDate: null,
      disposedDate: null, saleProceeds: null, provenance: 'APP', evidence: null,
      createdAt: new Date('2026-01-01T00:00:00.000Z'), updatedAt: new Date('2026-01-01T00:00:00.000Z'),
      _count: { depreciationEntries: 0 },
    }
    mocks.listFixedAssets.mockResolvedValue([assetRow])
    const listedAssets = await rpcBodyForTool('list_fixed_assets', {})
    expect(JSON.parse(listedAssets.result.content[0].text)).toMatchObject({
      items: [{ id: 'fa-1', name: 'Boiler', costBasisCents: 100_000, placedInServiceDate: '2025-01-15', depreciationEntryCount: 0 }],
      nextPage: null,
    })

    // Preview: same-year/currency rows feed the mid-quarter check.
    mocks.findFixedAssetRow.mockResolvedValue(assetRow)
    mocks.listFixedAssets.mockResolvedValue([{
      assetClass: assetRow.assetClass, placedInServiceDate: assetRow.placedInServiceDate,
      costBasis: assetRow.costBasis, section179: assetRow.section179, bonusPct: 0,
    }])
    const preview = await rpcBodyForTool('preview_depreciation_schedule', { assetId: 'fa-1' })
    const previewData = JSON.parse(preview.result.content[0].text)
    expect(previewData.schedule.rows[0]).toEqual({ year: 2025, amountCents: 20_000 })
    expect(previewData.schedule.disclaimer).toContain('Form 4562 governs')
    expect(previewData.midQuarter).toMatchObject({ required: false, code: null })

    // Owner-stated creation is stamped OWNER_STATED by the tool layer.
    mocks.createFixedAssetRow.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
      ...data, id: 'fa-new', costBasis: money('50000.00'), section179: money('0.00'),
      priorAccumulatedDepreciation: money('0.00'),
      // The service already stores day fields as Date objects.
      disposedDate: null, saleProceeds: null,
      createdAt: new Date('2026-01-01T00:00:00.000Z'), updatedAt: new Date('2026-01-01T00:00:00.000Z'),
      currency: data.currency ?? 'USD', projectId: data.projectId ?? null,
      electionSource: data.electionSource ?? null, evidence: data.evidence ?? null,
    }))
    const createdAsset = await rpcBodyForTool('create_fixed_asset', {
      name: 'Land parcel', assetClass: 'LAND', placedInServiceDate: '2020-01-01', costBasisCents: 5_000_000,
    })
    expect(JSON.parse(createdAsset.result.content[0].text)).toMatchObject({ id: 'fa-new', provenance: 'OWNER_STATED', method: 'NONE', costBasisCents: 5_000_000 })
    expect(mocks.createFixedAssetRow.mock.calls[0][0].data).toMatchObject({ provenance: 'OWNER_STATED' })

    const tripRow = {
      id: 'trip-1', userId, projectId: 'prop', date: day('2025-06-15'), origin: 'Office', destination: 'Property',
      purpose: 'Inspection', miles: money('10.00'), roundTrip: false, vehicleLabel: 'Truck',
      recordedAs: 'CONTEMPORANEOUS', provenance: 'APP', notes: null,
      createdAt: new Date('2025-06-15T12:00:00.000Z'), updatedAt: new Date('2025-06-15T12:00:00.000Z'),
    }
    mocks.listMileageTrips.mockResolvedValue([tripRow])
    const listedTrips = await rpcBodyForTool('list_mileage_trips', { year: 2025 })
    expect(JSON.parse(listedTrips.result.content[0].text)).toMatchObject({
      items: [{ id: 'trip-1', vehicleLabel: 'Truck', miles: '10.00', date: '2025-06-15' }], nextPage: null,
    })
    const summary = await rpcBodyForTool('summarize_mileage', { year: 2025 })
    expect(JSON.parse(summary.result.content[0].text)).toMatchObject({ totalCents: 700, tripCount: 1 })

    mocks.createMileageTripRow.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
      ...data, id: 'trip-new', miles: money(String(data.miles)),
      createdAt: new Date('2025-06-16T12:00:00.000Z'), updatedAt: new Date('2025-06-16T12:00:00.000Z'),
    }))
    const createdTrip = await rpcBodyForTool('create_mileage_trip', {
      date: '2025-06-15', origin: 'Office', destination: 'Property', purpose: 'Inspection', miles: '10.00', vehicleLabel: 'Truck',
    })
    expect(JSON.parse(createdTrip.result.content[0].text)).toMatchObject({ id: 'trip-new', provenance: 'OWNER_STATED', recordedAs: 'RECONSTRUCTED' })
    expect(mocks.createMileageTripRow.mock.calls[0][0].data).toMatchObject({ provenance: 'OWNER_STATED', recordedAs: 'RECONSTRUCTED' })
  })

  it('exposes read-only review handoff tools only behind MCP_REVIEW_HANDOFF_ENABLED, over the shared review domain', async () => {
    grant(FINANCE_READ)
    const names = async () => ((await rpcBody(await rpc('tools/list'))).result.tools as { name: string }[]).map(tool => tool.name)
    expect(await names()).not.toContain('list_reviews')

    vi.stubEnv('MCP_REVIEW_HANDOFF_ENABLED', '1')
    const tools = (await rpcBody(await rpc('tools/list'))).result.tools as { name: string; title?: string; outputSchema?: unknown; annotations: object }[]
    for (const name of ['list_reviews', 'get_review', 'get_observed_coverage', 'get_review_receipts']) {
      expect(tools.map(tool => tool.name)).toContain(name)
    }
    expect(tools.find(tool => tool.name === 'list_reviews')).toMatchObject({ title: 'List reviews', annotations: { readOnlyHint: true, destructiveHint: false } })
    for (const name of ['list_reviews', 'get_review', 'get_observed_coverage', 'get_review_receipts']) {
      expect(tools.find(tool => tool.name === name)?.outputSchema, name).toBeDefined()
      expect(tools.find(tool => tool.name === name)?.title, name).toBeTruthy()
    }
    expect(tools.map(tool => tool.name).filter(name =>
      ['get_observed_coverage', 'get_review', 'get_review_receipts', 'list_reviews'].includes(name)).sort())
      .toEqual(['get_observed_coverage', 'get_review', 'get_review_receipts', 'list_reviews'])

    // list_reviews: domain result, Dates serialized, owner-scoped.
    mocks.listAccounts.mockResolvedValue([{ id: 'acc-1', name: 'Checking' }])
    mocks.mockListReviews.mockResolvedValue({
      accounts: [{ id: 'acc-1', name: 'Checking · Bank · Checking · USD · ref abc123 · Archived', currency: 'USD' }],
      reviews: [{
        id: 'rev-1', periodStart: '2026-11-01', periodEnd: '2026-11-30', periodLabel: '2026-11',
        accountIds: ['acc-1'], status: 'IN_PROGRESS',
        completedAt: null, updatedAt: new Date('2026-11-30T10:00:00.000Z'),
      }],
      suggested: { periodStart: '2026-12-01', periodEnd: '2026-12-31', periodLabel: 'December 2026' },
    })
    mocks.mockPreviewScope.mockResolvedValue({
      periodStart: '2026-12-01', periodEnd: '2026-12-31',
      accounts: [{ id: 'acc-1', rowCount: 1, previous: false, suggested: true }],
    })
    const listed = await rpcBodyForTool('list_reviews', {})
    expect(listed.result.isError).not.toBe(true)
    expect(listed.result.structuredContent).toMatchObject({
      accounts: [{ id: 'acc-1', name: 'Checking', currency: 'USD' }],
      reviews: [{ id: 'rev-1', periodStart: '2026-11-01', status: 'IN_PROGRESS', lastReviewedAt: null, updatedAt: '2026-11-30T10:00:00.000Z' }],
      suggested: { periodStart: '2026-12-01', periodLabel: 'December 2026', accountIds: ['acc-1'] },
      statusNote: 'status is as of lastReviewedAt; call get_review for current status.',
    })
    expect(mocks.mockListReviews).toHaveBeenCalledWith(expect.anything(), userId)
    expect(mocks.mockPreviewScope).toHaveBeenCalledWith(expect.anything(), userId,
      { periodStart: '2026-12-01', periodEnd: '2026-12-31', periodLabel: 'December 2026' })
    expect(mocks.listAccounts).toHaveBeenCalledWith({ where: { userId }, select: { id: true, name: true } })

    // get_review: shared detail (domain omits the raw Prisma row + bank rows).
    mocks.mockReviewDetail.mockResolvedValue({
      id: 'rev-1', periodStart: '2026-11-01', periodEnd: '2026-11-30', periodLabel: '2026-11',
      accountIds: ['acc-1'], status: 'IN_PROGRESS', businessType: 'personal', preparedVersion: 'v1',
      canComplete: false, openItems: 1, deferred: 0, gapCount: 0,
      coverage: [], totals: [], categories: [],
      queue: { groups: [], exceptions: [], personal: [], alreadyCategorized: [], undecided: [], total: 0, truncated: false, warning: null },
      receipts: [], importBatchIds: [], features: { broadBatch: false },
    })
    const detail = await rpcBodyForTool('get_review', { reviewId: 'rev-1' })
    expect(detail.result.isError).not.toBe(true)
    expect(detail.result.structuredContent).toMatchObject({ id: 'rev-1', reviewPath: '/review/rev-1' })
    expect(detail.result.structuredContent).not.toHaveProperty('rows')
    expect(detail.result.structuredContent).not.toHaveProperty('review')
    expect(mocks.mockReviewDetail).toHaveBeenCalledWith(expect.anything(), userId, 'rev-1')
    // `id` alias resolves identically.
    const aliased = await rpcBodyForTool('get_review', { id: 'rev-1' })
    expect(aliased.result.isError).not.toBe(true)

    // get_observed_coverage: explicit scope, C2 tier fields round-trip.
    mocks.mockGetObservedCoverage.mockResolvedValue([{
      accountId: 'acc-1', accountName: 'Checking', currency: 'USD', rowCountInPeriod: 3,
      earliestTxDateInPeriod: '2026-11-01', latestTxDateInPeriod: '2026-11-30', latestTxDateOverall: '2026-11-30',
      lastImportAt: null, hasZeroRowsInPeriod: false, hasTrailingGap: false,
      reconciliationNote: 'Observed from bank records. Statement reconciliation is separate in Tax Close.',
      statementIntervalTier: 'source-declared',
      statementInterval: { tier: 'source-declared', periodStart: '2026-11-01', periodEnd: '2026-11-30', source: 'header' },
      statementIntervalUnknown: false,
    }])
    const coverage = await rpcBodyForTool('get_observed_coverage', { accountIds: ['acc-1'], periodStart: '2026-11-01', periodEnd: '2026-11-30' })
    expect(coverage.result.isError).not.toBe(true)
    expect(coverage.result.structuredContent).toMatchObject({
      periodStart: '2026-11-01', accountIds: ['acc-1'],
      items: [{ statementIntervalTier: 'source-declared', evidence: 'full', statementInterval: { source: 'header' } }],
    })
    expect(coverage.result.structuredContent.coverage).toEqual(coverage.result.structuredContent.items)
    expect(mocks.mockGetObservedCoverage).toHaveBeenCalledWith(expect.anything(), userId, { accountIds: ['acc-1'], periodStart: '2026-11-01', periodEnd: '2026-11-30' })
    expect(mocks.createTransaction).not.toHaveBeenCalled()

    // get_review_receipts: owned review only; foreign id never queries receipts.
    mocks.financialReviewFindFirst.mockResolvedValue({ id: 'rev-1' })
    mocks.reviewReceiptFindMany.mockResolvedValue([{
      id: 'receipt-1', actionType: 'CATEGORY_BATCH_APPLY', summary: 'Applied', targetIds: ['tx-1'],
      beforeState: {}, afterState: {}, reversesReceiptId: null, reversedByReceipt: null,
      idempotencyKey: '12345678-abcd-4333-8444-1234567890ab', createdAt: new Date('2026-11-30T11:00:00.000Z'),
    }])
    const receipts = await rpcBodyForTool('get_review_receipts', { reviewId: 'rev-1' })
    expect(receipts.result.isError).not.toBe(true)
    expect(receipts.result.structuredContent).toMatchObject({
      reviewId: 'rev-1', nextPage: null,
      items: [{ id: 'receipt-1', createdAt: '2026-11-30T11:00:00.000Z' }],
    })
    expect(mocks.financialReviewFindFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'rev-1', userId } }))
    expect(mocks.reviewReceiptFindMany).toHaveBeenCalledWith(expect.objectContaining({ where: { userId, reviewId: 'rev-1' } }))
    expect(receipts.result.structuredContent.receipts).toEqual(receipts.result.structuredContent.items)

    mocks.financialReviewFindFirst.mockResolvedValue(null)
    mocks.reviewReceiptFindMany.mockClear()
    const foreign = await rpcBodyForTool('get_review_receipts', { reviewId: 'rev-foreign' })
    expect(foreign.result).toMatchObject({ isError: true, content: [{ text: 'Record not found.' }] })
    expect(mocks.reviewReceiptFindMany).not.toHaveBeenCalled()
  })

  it('exposes get_escrow_rollforward only with LEDGER_SPLITS_ENABLED + DEBT_ESCROW_ENABLED and rolls entries forward', async () => {
    mocks.listProjects.mockResolvedValue([{ id: 'prop-1' }])
    grant(FINANCE_READ)
    const names = async () => ((await rpcBody(await rpc('tools/list'))).result.tools as { name: string }[]).map(tool => tool.name)
    vi.stubEnv('LEDGER_SPLITS_ENABLED', '1')
    vi.stubEnv('DEBT_ESCROW_ENABLED', undefined)
    expect(await names()).not.toContain('get_escrow_rollforward')

    vi.stubEnv('DEBT_ESCROW_ENABLED', '1')
    const tools = (await rpcBody(await rpc('tools/list'))).result.tools as { name: string; title?: string; outputSchema?: unknown; annotations: object }[]
    expect(tools.find(tool => tool.name === 'get_escrow_rollforward')).toMatchObject({
      title: 'Get escrow rollforward', annotations: { readOnlyHint: true, destructiveHint: false },
    })
    expect(tools.find(tool => tool.name === 'get_escrow_rollforward')?.outputSchema).toBeDefined()

    const { prisma } = await import('@/lib/prisma')
    mocks.readTransaction.mockImplementation(async fn => fn(prisma))
    const day = (value: string) => new Date(`${value}T00:00:00Z`)
    const stamp = new Date('2026-01-01T00:00:00.000Z')
    mocks.findDebt.mockResolvedValue({ id: 'debt-1', creditor: 'Big Bank', projectId: 'prop-1', currency: 'USD' })
    mocks.listEscrowEntries.mockResolvedValue([
      { id: 'e-open', userId, debtId: 'debt-1', projectId: 'prop-1', date: day('2025-06-01'), kind: 'OPENING_BALANCE', amount: money('1000.00'), currency: 'USD', sourceSplitId: null, evidence: null, provenance: 'APP', createdAt: stamp, updatedAt: stamp },
      { id: 'e-tax', userId, debtId: 'debt-1', projectId: 'prop-1', date: day('2026-04-01'), kind: 'TAX_DISBURSEMENT', amount: money('600.00'), currency: 'USD', sourceSplitId: null, evidence: 'Servicer stmt', provenance: 'APP', createdAt: stamp, updatedAt: stamp },
    ])
    const reply = await rpcBodyForTool('get_escrow_rollforward', { debtId: 'debt-1', taxYear: 2026 })
    expect(JSON.parse(reply.result.content[0].text)).toMatchObject({
      debtId: 'debt-1', debtLabel: 'Big Bank', taxYear: 2026, opening: '1000.00',
      disbursements: '600.00', disbursementsByKind: { tax: '600.00' }, closing: '400.00',
      negativeClosing: false, entryCount: 1, anchor: null, anchorComparisons: [],
    })

    mocks.findDebt.mockResolvedValue(null)
    const foreign = await rpcBodyForTool('get_escrow_rollforward', { debtId: 'foreign-debt', taxYear: 2026 })
    expect(foreign.result.isError).toBe(true)
    expect(JSON.stringify(foreign.result.content)).toContain('Record not found.')
  })

  it('shares owned checklist progress over MCP without returning review notes', async () => {
    vi.stubEnv('MCP_TAX_CLOSE_ENABLED', '1')
    grant(FINANCE_READ)
    mocks.taxCloseFindFirst.mockResolvedValue({ reviewProgress: { revision: 1, state: {
      completedStages: ['scope'], items: [{ id: 'b674333f-b8e7-4a6e-a860-d4799ad42844', stage: 'rent',
        property: 'Rental', title: 'Review rent', current: '', proposed: '', note: 'private note', status: 'open' }],
    } } })
    const result = await rpcBodyForTool('get_close_review_progress', { closeId: 'close-1' })
    expect(mocks.taxCloseFindFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'close-1', userId } }))
    expect(JSON.parse(result.result.content[0].text)).toMatchObject({ closeId: 'close-1', nextStage: 'rent' })
    expect(result.result.content[0].text).not.toContain('private note')
  })

  it('marks a clean review stage reviewed and deletes a close without snapshots', async () => {
    vi.stubEnv('MCP_TAX_CLOSE_ENABLED', '1')
    grant(FINANCE_READ, FINANCE_WRITE)
    mocks.taxCloseFindFirst.mockResolvedValue({
      id: 'close-1', userId, taxYear: 2025, projectId: null, filingOwner: 'Sam Owner', status: 'DRAFT',
      accountIds: ['acc'], createdAt: new Date(), updatedAt: new Date(),
      reviewProgress: { revision: 1, state: { items: [], completedStages: [] } },
    })
    mocks.listAccounts.mockResolvedValue([{ id: 'acc', name: 'Checking' }])
    mocks.statementPeriodFindMany.mockResolvedValue([])
    mocks.allocationSetFindMany.mockResolvedValue([])
    mocks.movementMatchFindMany.mockResolvedValue([])
    mocks.listTransactions.mockResolvedValue([])
    mocks.closeSnapshotCount.mockResolvedValue(0)
    mocks.reviewUpdateMany.mockResolvedValue({ count: 1 })
    const staged = await rpcBodyForTool('set_close_review_stage', { closeId: 'close-1', stage: 'scope', reviewed: true, revision: 1 })
    expect(staged.result.isError).not.toBe(true)
    expect(JSON.parse(staged.result.content[0].text)).toMatchObject({ revision: 2, nextStage: 'rent' })
    expect(mocks.reviewUpdateMany).toHaveBeenCalledTimes(1)

    const { prisma } = await import('@/lib/prisma')
    mocks.readTransaction.mockImplementation(async fn => fn(prisma))
    mocks.closeSnapshotFindFirst.mockResolvedValue(null)
    mocks.taxCloseDeleteMany.mockResolvedValue({ count: 1 })
    const deleted = await rpcBodyForTool('delete_tax_close', { closeId: 'close-1' })
    expect(JSON.parse(deleted.result.content[0].text)).toEqual({ id: 'close-1', deleted: true })
    expect(mocks.taxCloseDeleteMany).toHaveBeenCalledWith({ where: { id: 'close-1', userId } })
  })

  it('refuses to mark a stage reviewed while a live blocker still stands', async () => {
    vi.stubEnv('MCP_TAX_CLOSE_ENABLED', '1')
    grant(FINANCE_READ, FINANCE_WRITE)
    mocks.taxCloseFindFirst.mockResolvedValue({
      id: 'close-1', userId, taxYear: 2025, projectId: null, filingOwner: null, status: 'DRAFT',
      accountIds: ['acc'], createdAt: new Date(), updatedAt: new Date(),
      reviewProgress: { revision: 1, state: { items: [], completedStages: [] } },
    })
    mocks.listAccounts.mockResolvedValue([{ id: 'acc', name: 'BOA Business X9114' }])
    mocks.statementPeriodFindMany.mockResolvedValue([])
    mocks.allocationSetFindMany.mockResolvedValue([])
    mocks.movementMatchFindMany.mockResolvedValue([])
    mocks.listTransactions.mockResolvedValue([{
      id: 'tx-1', accountId: 'acc', date: new Date('2025-01-15'), amount: money('1200.00'), category: 'Rents received',
      categoryId: null, categoryRef: null, account: { currency: 'USD', type: 'CHECKING' },
    }])
    mocks.closeSnapshotCount.mockResolvedValue(0)
    mocks.reviewUpdateMany.mockResolvedValue({ count: 1 })

    const blocked = await rpcBodyForTool('set_close_review_stage', { closeId: 'close-1', stage: 'scope', reviewed: true, revision: 1 })
    expect(blocked.result).toMatchObject({
      isError: true,
      content: [{ text: expect.stringContaining('live blocker') }],
    })
    expect(blocked.result.content[0].text).toContain('confirm ownership')
    expect(mocks.reviewUpdateMany).not.toHaveBeenCalled()
  })

  it('prioritizes statement evidence and ownership and surfaces refund-labeled payment proposals in a read-only 2025 assessment', async () => {
    vi.stubEnv('MCP_TAX_CLOSE_ENABLED', '1')
    grant(FINANCE_READ)
    const accounts = [{ id: 'checking', name: 'BOA Business X9114' }, { id: 'card', name: 'Discover X6613' }]
    mocks.taxCloseFindFirst.mockResolvedValue({ id: 'close-1', userId, taxYear: 2025, projectId: null,
      filingOwner: null, status: 'DRAFT', accountIds: accounts.map(row => row.id) })
    mocks.listAccounts.mockResolvedValue(accounts)
    const periods = accounts.flatMap(account => Array.from({ length: 12 }, (_, i) => {
      const period = `2025-${String(i + 1).padStart(2, '0')}`
      return { id: `${account.id}:${period}`, accountId: account.id, period, status: 'UNVERIFIED', currency: 'USD' }
    }))
    mocks.statementPeriodFindMany.mockResolvedValue(periods)
    mocks.allocationSetFindMany.mockResolvedValue([])
    mocks.movementMatchFindMany.mockResolvedValue([])
    const tx = (id: string, accountId: string, date: string, amount: string, category: string | null, categoryId: string | null = null) => ({
      id, accountId, date: new Date(date), amount: money(amount), category, categoryId, categoryRef: null,
      account: { currency: 'USD', type: accountId === 'card' ? 'CREDIT_CARD' : 'CHECKING' },
    })
    mocks.listTransactions.mockResolvedValue([
      tx('debit-a', 'checking', '2025-02-02', '-293.07', 'Credit card payment'),
      tx('credit-a', 'card', '2025-02-01', '293.07', 'Bank credit / refund'),
      tx('debit-b', 'checking', '2025-03-02', '-337.98', 'Credit card payment'),
      tx('credit-b', 'card', '2025-03-01', '337.98', null, 'owned-cat'),
      tx('rent', 'checking', '2025-04-01', '1500.00', 'Rents received'),
    ].map(row => row.id === 'credit-b' ? { ...row, categoryRef: { userId, name: 'Bank credit / refund' } } : row))

    const result = await rpcBodyForTool('preview_tax_close', { closeId: 'close-1' })
    expect(result.result.isError).not.toBe(true)
    const assessment = result.result.structuredContent
    expect(assessment).toMatchObject({
      taxYear: 2025, reconciliation: { status: 'DRAFT', counts: { unverified: 24 } }, unresolvedCount: 5,
      candidateTaxLines: { rentIncomeCents: 0, expenseCents: 0 },
      priorityStatementAccount: { accountName: 'BOA Business X9114', ledgerRowsInThoseMonths: 3 },
      movementReview: { proposedCount: 2, refundLabelConflictCount: 2, refundLabelConflicts: expect.arrayContaining([
        expect.objectContaining({ toTransactionId: 'credit-a', matchedCents: 29307 }),
        expect.objectContaining({ toTransactionId: 'credit-b', matchedCents: 33798 }),
      ]) },
    })
    expect(assessment.priorityStatementAccount.months).toHaveLength(12)
    expect(assessment.nextActions.map((action: { kind: string }) => action.kind)).toEqual([
      'statement_coverage', 'filing_ownership', 'movement_review', 'allocation_review',
    ])
    expect(mocks.listAccounts).toHaveBeenCalledWith(expect.objectContaining({ where: { userId, id: { in: ['checking', 'card'] } } }))
    expect(mocks.createTransaction).not.toHaveBeenCalled()
    expect(mocks.updateTransaction).not.toHaveBeenCalled()

    mocks.statementPeriodFindMany.mockResolvedValue(periods.map(row => row.id === 'checking:2025-02' ? { ...row, status: 'RECONCILED' } : row))
    mocks.movementMatchFindMany.mockResolvedValue([{ fromTransactionId: 'debit-a', toTransactionId: 'credit-a', matchedAmount: money('293.07') }])
    const updated = (await rpcBodyForTool('preview_tax_close', { closeId: 'close-1' })).result.structuredContent
    expect(updated).toMatchObject({ unresolvedCount: 3,
      priorityStatementAccount: { accountName: 'Discover X6613', ledgerRowsInThoseMonths: 2 },
      movementReview: { proposedCount: 1, refundLabelConflictCount: 1, refundLabelConflicts: [{ toTransactionId: 'credit-b' }] } })
  })

  it('returns owner-scoped close transactions, movements, snapshots, and period detail', async () => {
    vi.stubEnv('MCP_TAX_CLOSE_ENABLED', '1')
    grant(FINANCE_READ)
    const close = { id: 'close-1', userId, taxYear: 2025, projectId: null, status: 'DRAFT' as const, accountIds: ['acct-1', 'acct-2'], filingOwner: null, createdAt: new Date(), updatedAt: new Date() }
    mocks.taxCloseFindFirst.mockResolvedValue(close)

    mocks.listTransactions.mockResolvedValue([{
      id: 'tx-1', accountId: 'acct-1', date: new Date(Date.UTC(2025, 0, 15)), amount: money('100.00'), description: 'Rent',
      splitRevision: 0, splits: [], account: { name: 'Checking', currency: 'USD', type: 'CHECKING' },
    }])
    mocks.allocationSetFindMany.mockResolvedValue([])
    mocks.countTransactions.mockResolvedValue(1)
    const txs = await rpcBodyForTool('list_close_transactions', { closeId: 'close-1', limit: 10 })
    expect(JSON.parse(txs.result.content[0].text)).toMatchObject({
      items: [{ id: 'tx-1' }], count: 1, totalCount: 1, limit: 10, offset: 0, nextOffset: null, truncated: false,
    })

    mocks.listTransactions.mockResolvedValue([
      { id: 'tx-out', accountId: 'acct-1', date: new Date(Date.UTC(2025, 0, 10)), amount: money('-500.00'), description: 'Transfer to savings', account: { type: 'CHECKING', currency: 'USD', name: 'Checking', bankAccountHint: '4321' }, _count: { splits: 0 } },
      { id: 'tx-in', accountId: 'acct-2', date: new Date(Date.UTC(2025, 0, 12)), amount: money('500.00'), description: 'Transfer from checking', account: { type: 'CHECKING', currency: 'USD', name: 'Savings', bankAccountHint: null }, _count: { splits: 0 } },
    ])
    mocks.movementMatchFindMany.mockResolvedValue([])
    const moves = await rpcBodyForTool('propose_close_movements', { closeId: 'close-1', windowDays: 5 })
    const movesJson = JSON.parse(moves.result.content[0].text)
    expect(movesJson).toMatchObject({
      matches: [{ kind: 'TRANSFER', matchedCents: 50000 }], alreadyMatchedPairCount: 0,
    })
    expect(movesJson.matches[0]).not.toHaveProperty('fromLeg')
    mocks.movementMatchFindMany.mockResolvedValue([{ fromTransactionId: 'tx-out', toTransactionId: 'tx-in' }])
    const matchedMoves = await rpcBodyForTool('propose_close_movements', { closeId: 'close-1', windowDays: 5 })
    expect(JSON.parse(matchedMoves.result.content[0].text)).toMatchObject({ matches: [], alreadyMatchedPairCount: 1 })
    const includedMoves = await rpcBodyForTool('propose_close_movements', { closeId: 'close-1', windowDays: 5, includeMatched: true })
    expect(JSON.parse(includedMoves.result.content[0].text)).toMatchObject({
      matches: [{ kind: 'TRANSFER', matchedCents: 50000 }], alreadyMatchedPairCount: 1,
    })

    mocks.closeSnapshotFindMany.mockResolvedValue([{
      id: 'snap-1', revision: 1, contentHash: 'hash-1', isDraft: true, taxMapVersion: 'v1',
      createdAt: new Date('2026-11-29T00:00:00.000Z'),
    }])
    const snaps = await rpcBodyForTool('list_close_snapshots', { closeId: 'close-1' })
    expect(JSON.parse(snaps.result.content[0].text)).toMatchObject({ items: [{ id: 'snap-1', revision: 1 }], nextPage: null })

    mocks.statementPeriodFindFirst.mockResolvedValue({
      id: 'period-1', userId, closeId: 'close-1', accountId: 'acct-1', period: '2025-01', currency: 'USD',
      status: 'UNVERIFIED', openingBalance: money('0.00'), closingBalance: money('0.00'), statementActivity: money('0.00'),
      sourceEvidence: null, lines: [], timingItems: [],
    })
    mocks.listTransactions.mockResolvedValue([])
    const detail = await rpcBodyForTool('get_statement_period_detail', { periodId: 'period-1' })
    expect(JSON.parse(detail.result.content[0].text)).toMatchObject({ periodId: 'period-1', status: 'unverified' })
    expect(detail.result.structuredContent).toMatchObject({
      preview: { basis: 'missing_statement', reasons: ['missing_statement'] },
    })
  })

  it('triages close scope by activity and pages every unresolved item', async () => {
    vi.stubEnv('MCP_TAX_CLOSE_ENABLED', '1')
    grant(FINANCE_READ)
    mocks.listAccounts.mockResolvedValue([
      { id: 'main', name: 'BOA Business X9114', type: 'CHECKING', currency: 'USD' },
      { id: 'wf-5074', name: 'WF Credit X5074', type: 'CREDIT_CARD', currency: 'USD' },
      { id: 'wf-5075', name: 'WF Credit X5075', type: 'CREDIT_CARD', currency: 'USD' },
      { id: 'wf-5076', name: 'WF Credit X5076', type: 'CREDIT_CARD', currency: 'USD' },
      { id: 'dormant', name: 'CapOne X2519', type: 'CREDIT_CARD', currency: 'USD' },
    ])
    mocks.listTransactions.mockResolvedValue([
      ...Array.from({ length: 6 }, (_, i) => ({
        accountId: 'main', projectId: null, date: new Date(Date.UTC(2025, i, 15)), amount: money('10.00'),
      })),
      { accountId: 'wf-5074', projectId: null, date: new Date('2025-03-01'), amount: money('1.00') },
      { accountId: 'wf-5075', projectId: null, date: new Date('2025-03-01'), amount: money('1.00') },
      { accountId: 'wf-5076', projectId: null, date: new Date('2025-03-01'), amount: money('1.00') },
    ])
    mocks.listProjects.mockResolvedValue([])
    mocks.taxCloseFindMany.mockResolvedValue([])
    const triage = (await rpcBodyForTool('triage_tax_close_scope', { taxYear: 2025 })).result.structuredContent
    expect(triage.active.map((entry: { accountId: string }) => entry.accountId)).toEqual(['main'])
    expect(triage.zeroActivity.map((entry: { accountId: string }) => entry.accountId)).toEqual(['dormant'])
    expect(triage.lowActivity.map((entry: { accountId: string }) => entry.accountId)).toEqual(['wf-5074', 'wf-5075', 'wf-5076'])
    expect(triage.lowActivity.every((entry: { looksLikeSequentialFixture: boolean }) => entry.looksLikeSequentialFixture)).toBe(true)
    expect(triage.recommendedAccountIds).toEqual(['main'])

    mocks.taxCloseFindFirst.mockResolvedValue({
      id: 'close-1', userId, taxYear: 2025, projectId: null, filingOwner: null, status: 'DRAFT',
      accountIds: ['main'], createdAt: new Date(), updatedAt: new Date(),
    })
    mocks.statementPeriodFindMany.mockResolvedValue([])
    mocks.allocationSetFindMany.mockResolvedValue([])
    mocks.movementMatchFindMany.mockResolvedValue([])
    const txRow = (id: string) => ({
      id, accountId: 'main', date: new Date('2025-01-15'), amount: money('10.00'), category: null, categoryId: null,
      categoryRef: null, projectId: null, splitRevision: 0, splits: [], account: { currency: 'USD', type: 'CHECKING' },
    })
    mocks.listTransactions.mockResolvedValue([txRow('tx-c'), txRow('tx-a'), txRow('tx-b')])
    const firstPage = (await rpcBodyForTool('list_close_unresolved_items', { closeId: 'close-1', limit: 2, offset: 0 })).result.structuredContent
    expect(firstPage).toMatchObject({ count: 2, totalCount: 3, nextOffset: 2, truncated: true })
    expect(firstPage.items.map((item: { transactionId: string }) => item.transactionId)).toEqual(['tx-a', 'tx-b'])
    const secondPage = (await rpcBodyForTool('list_close_unresolved_items', { closeId: 'close-1', limit: 2, offset: 2 })).result.structuredContent
    expect(secondPage).toMatchObject({ count: 1, totalCount: 3, nextOffset: null, truncated: false })
    expect(secondPage.items.map((item: { transactionId: string }) => item.transactionId)).toEqual(['tx-c'])
  })

  it.each(['projectId', 'workspaceId'])('blocks direct transaction assignment via %s even with write access', async key => {
    grant(FINANCE_READ, FINANCE_WRITE)
    const create = await rpcBodyForTool('create_transaction', {
      accountId: 'acc', date: '2026-11-26', amount: '-2.10', description: 'Coffee', [key]: 'owned',
    })
    const update = await rpcBodyForTool('update_transaction', { id: 'tx', changes: { notes: 'edit', [key]: null } })
    for (const reply of [create, update]) expect(reply.result?.isError ?? !!reply.error).toBe(true)
    expect(mocks.createTransaction).not.toHaveBeenCalled()
    expect(mocks.updateTransaction).not.toHaveBeenCalled()
  })

  it('rejects conflicting project filters before querying transactions', async () => {
    const reply = await rpcBodyForTool('list_transactions', { projectId: null, workspaceId: 'owned' })
    expect(JSON.stringify(reply)).toMatch(/Conflicting assignment fields/)
    expect(mocks.listTransactions).not.toHaveBeenCalled()
  })

  it('does not create a transaction with a category outside the owner scope', async () => {
    grant(FINANCE_READ, FINANCE_WRITE)
    mocks.findAccount.mockResolvedValue({ id: 'acc' })
    mocks.findCategory.mockResolvedValue(null)
    const result = await rpcBody(await rpc('tools/call', { name: 'create_transaction', arguments: {
      accountId: 'acc', date: '2026-11-26', amount: '-2.10', description: 'Coffee', categoryId: 'foreign-category',
    } }))
    expect(result.result.isError).toBe(true)
    expect(mocks.findCategory).toHaveBeenCalledWith(expect.objectContaining({ where: { userId, id: 'foreign-category' } }))
    expect(mocks.createTransaction).not.toHaveBeenCalled()
  })

  it('records a signed decimal transaction and returns its amount and currency', async () => {
    const { prisma } = await import('@/lib/prisma')
    mocks.readTransaction.mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) => fn(prisma))
    grant(FINANCE_READ, FINANCE_WRITE)
    mocks.createTransaction.mockResolvedValue(transaction)
    const result = await rpcBody(await rpc('tools/call', { name: 'create_transaction', arguments: {
      accountId: 'acc', date: '2026-11-26', amount: '-2.10', description: 'Coffee',
    } }))
    expect(result.result.isError).not.toBe(true)
    expect(mocks.requireActiveAccount).toHaveBeenCalledWith(prisma, userId, 'acc')
    expect(mocks.createTransaction).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ accountId: 'acc', amount: '-2.10' }) }))
    expect(JSON.parse(result.result.content[0].text)).toEqual({
      id: 'tx', date: '2026-11-26', amount: '-2.10', currency: 'EUR', projectId: null, projectName: null,
    })
  })

  it('returns project metadata after editing an assigned transaction', async () => {
    grant(FINANCE_READ, FINANCE_WRITE)
    mocks.updateTransaction.mockResolvedValue({ ...transaction, project })
    const result = await rpcBody(await rpc('tools/call', { name: 'update_transaction', arguments: {
      id: 'tx', changes: { notes: 'Updated' },
    } }))
    expect(JSON.parse(result.result.content[0].text)).toEqual({
      id: 'tx', date: '2026-11-26', amount: '-2.10', currency: 'EUR', projectId: project.id, projectName: project.name,
    })
  })

  it('scopes transaction edits in the write itself and obscures unavailable IDs', async () => {
    grant(FINANCE_READ, FINANCE_WRITE)
    mocks.updateTransaction.mockRejectedValue({ code: 'P2025' })
    const result = await rpcBody(await rpc('tools/call', { name: 'update_transaction', arguments: {
      id: 'other-tx', changes: { notes: 'Updated' },
    } }))
    expect(result.result).toMatchObject({ isError: true, content: [{ text: 'Record not found.' }] })
    expect(mocks.updateTransaction).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'other-tx', AND: {
        account: { userId }, invoicePayment: null, invoicePaymentSuggestions: { none: {} }, bill: null,
      } },
    }))
  })

  it('keeps the old response shape for normal writes while protecting every linked relation', async () => {
    grant(FINANCE_READ, FINANCE_WRITE)
    mocks.updateTransaction.mockResolvedValue({ ...transaction, project })
    const normal = await rpcBody(await rpc('tools/call', { name: 'update_transaction', arguments: {
      id: 'tx', changes: { notes: 'Updated' },
    } }))
    const normalBody = JSON.parse(normal.result.content[0].text)
    expect(normalBody).toEqual({
      id: 'tx', date: '2026-11-26', amount: '-2.10', currency: 'EUR', projectId: project.id, projectName: project.name,
    })
    expect(normalBody).not.toHaveProperty('linkage')
    expect(mocks.updateTransaction.mock.calls[0][0].where.AND).toEqual({
      account: { userId }, invoicePayment: null, invoicePaymentSuggestions: { none: {} }, bill: null,
    })

    for (const relation of ['invoicePayment', 'invoicePaymentSuggestions', 'bill']) {
      mocks.updateTransaction.mockRejectedValueOnce({ code: 'P2025' })
      const blocked = await rpcBody(await rpc('tools/call', { name: 'update_transaction', arguments: {
        id: `protected-${relation}`, changes: { notes: 'Updated' },
      } }))
      expect(blocked.result).toMatchObject({ isError: true, content: [{ text: 'Record not found.' }] })
    }
    expect(mocks.updateTransaction).toHaveBeenCalledTimes(4)
  })

  it('reads every owned transaction, including invoice- and bill-linked rows, with inclusive UTC dates', () => {
    const filter = transactionFilter(userId, { dateFrom: '2026-11-01', dateTo: '2026-11-30' })
    expect(filter).toMatchObject({
      account: { userId },
      date: { gte: new Date('2026-11-01T00:00:00Z'), lte: new Date('2026-11-30T23:59:59.999Z') },
    })
    expect(filter).not.toHaveProperty('bill')
    expect(filter).not.toHaveProperty('invoicePayment')
    expect(filter).not.toHaveProperty('invoicePaymentSuggestions')
    expect(filter).not.toHaveProperty('projectId')
    expect(() => transactionFilter(userId, { dateFrom: '2026-12-01', dateTo: '2026-11-30' })).toThrow()
  })

  it('treats LIKE metacharacters in search as literal text', () => {
    expect(escapeLike('50%_\\')).toBe('50\\%\\_\\\\')
    expect(transactionFilter(userId, { search: '50%' })).toMatchObject({
      description: { contains: '50\\%', mode: 'insensitive' },
    })
    expect(transactionFilter(userId, { search: 'A_B' })).toMatchObject({
      description: { contains: 'A\\_B', mode: 'insensitive' },
    })
    expect(transactionFilter(userId, { search: 'Z%le' })).toMatchObject({
      description: { contains: 'Z\\%le', mode: 'insensitive' },
    })
  })

  it.each([
    ['account', { accountId: 'foreign' }, () => mocks.findAccount],
    ['payee', { payeeId: 'foreign' }, () => mocks.findPayee],
    ['project', { projectId: 'foreign' }, () => mocks.findProject],
    ['legacy project', { workspaceId: 'foreign' }, () => mocks.findProject],
    ['category', { categoryId: 'foreign' }, () => mocks.findCategory],
  ] as const)('returns Record not found for a foreign transaction %s filter', async (_label, filter, mock) => {
    mock().mockResolvedValue(null)
    const result = await rpcBodyForTool('list_transactions', { dateFrom: '2026-11-01', dateTo: '2026-11-30', ...filter })
    expect(result.result).toMatchObject({ isError: true, content: [{ text: 'Record not found.' }] })
    expect(mocks.listTransactions).not.toHaveBeenCalled()
  })

  it('returns Record not found for a foreign summary account and category list group', async () => {
    mocks.findAccount.mockResolvedValue(null)
    const summary = await rpcBodyForTool('summarize_transactions', {
      dateFrom: '2026-11-01', dateTo: '2026-11-30', accountId: 'foreign',
    })
    expect(summary.result).toMatchObject({ isError: true, content: [{ text: 'Record not found.' }] })
    expect(mocks.groupTransactions).not.toHaveBeenCalled()

    mocks.findAccount.mockResolvedValue({ id: 'acc' })
    mocks.findGroup.mockResolvedValue(null)
    const groups = await rpcBodyForTool('list_categories', { groupId: 'foreign' })
    expect(groups.result).toMatchObject({ isError: true, content: [{ text: 'Record not found.' }] })
    expect(mocks.findCategory).not.toHaveBeenCalled()
  })

  it('allows a virtual default category ID in a transaction filter', async () => {
    mocks.listTransactions.mockResolvedValue([])
    const result = await rpcBodyForTool('list_transactions', {
      categoryId: `default-${userId}-rent`,
    })
    expect(result.result.isError).toBeUndefined()
    expect(mocks.findCategory).not.toHaveBeenCalled()
  })

  it('annotates visible linkage on list items without leaking nested records', async () => {
    mocks.listTransactions.mockResolvedValue([
      listed({ id: 'live', project, invoicePayment: { id: 'payment-1' },
        invoicePaymentSuggestions: [{ id: 'suggestion-1' }], bill: { id: 'bill-1' } }),
      listed({ id: 'voided', invoicePayment: null }),
      listed({ id: 'dismissed' }),
      listed({ id: 'foreign-related', invoicePayment: null, invoicePaymentSuggestions: [], bill: null }),
      listed({ id: 'foreign-project', project: { id: 'other-project', name: 'Private', userId: 'other-user' } }),
    ])
    const response = await rpcBody(await rpc('tools/call', { name: 'list_transactions', arguments: {} }))
    const body = JSON.parse(response.result.content[0].text)
    expect(body.items.map((item: { id: string; linkage: unknown }) => [item.id, item.linkage])).toEqual([
      ['live', { invoicePayment: true, pendingInvoicePaymentSuggestion: true, bill: true }],
      ['voided', noLinkage],
      ['dismissed', noLinkage],
      ['foreign-related', noLinkage],
      ['foreign-project', noLinkage],
    ])
    expect(body.items[4]).toMatchObject({ projectId: null, projectName: null })
    expect(response.result.content[0].text).not.toContain('payment-1')
    expect(response.result.content[0].text).not.toContain('suggestion-1')
    expect(response.result.content[0].text).not.toContain('bill-1')
    expect(response.result.content[0].text).not.toContain('other-project')

    const call = mocks.listTransactions.mock.calls[0][0]
    expect(call.where).not.toHaveProperty('bill')
    expect(call.where).not.toHaveProperty('invoicePayment')
    expect(call.where).not.toHaveProperty('invoicePaymentSuggestions')
    expect(call.select.invoicePayment).toEqual({
      where: { voidedAt: null, invoice: invoiceOwnerWhere(userId) }, select: { id: true },
    })
    expect(call.select.invoicePaymentSuggestions).toEqual({
      where: { status: 'PENDING', userId, invoice: invoiceOwnerWhere(userId) }, select: { id: true }, take: 1,
    })
    expect(call.select.bill).toEqual({
      where: { workOrder: { userId, project: { userId } } }, select: { id: true },
    })
  })

  it('matches all four invoice ownership paths for linkage evidence', () => {
    expect(invoiceOwnerWhere(userId)).toEqual({ OR: [
      { clientProfile: { project: { userId } } },
      { lease: { unit: { propertyProfile: { project: { userId } } } } },
      { tenant: { userId, leases: { some: { unit: { propertyProfile: { project: { userId } } } } } } },
      { applicant: { propertyProfile: { project: { userId } } } },
    ] })
  })

  it('lists project metadata only for projects owned by the signed-in user', async () => {
    mocks.listTransactions.mockResolvedValue([
      listed({ project }),
      listed({ id: 'unassigned', project: null }),
      listed({ id: 'foreign-link', project: { id: 'other-project', name: 'Private', userId: 'other-user' } }),
    ])
    const result = await rpcBody(await rpc('tools/call', { name: 'list_transactions', arguments: {} }))
    expect(JSON.parse(result.result.content[0].text)).toEqual({ nextPage: null, items: [
      { id: 'tx', date: '2026-11-26', amount: '-2.10', description: 'Coffee shop', categoryId: null, category: null, accountId: 'acc', payeeId: null, notes: null, tags: [], splits: [], currency: 'EUR', projectId: project.id, projectName: project.name, linkage: noLinkage },
      { id: 'unassigned', date: '2026-11-26', amount: '-2.10', description: 'Coffee shop', categoryId: null, category: null, accountId: 'acc', payeeId: null, notes: null, tags: [], splits: [], currency: 'EUR', projectId: null, projectName: null, linkage: noLinkage },
      { id: 'foreign-link', date: '2026-11-26', amount: '-2.10', description: 'Coffee shop', categoryId: null, category: null, accountId: 'acc', payeeId: null, notes: null, tags: [], splits: [], currency: 'EUR', projectId: null, projectName: null, linkage: noLinkage },
    ] })
    expect(mocks.listTransactions.mock.calls[0][0].where).not.toHaveProperty('projectId')
  })

  it.each([
    ['omitted', undefined, {}],
    ['owned project', project.id, { projectId: project.id, project: { userId } }],
    ['physically unassigned', null, { projectId: null }],
  ] as const)('applies projectId %s to lists and both summary aggregations', async (_label, projectId, scope) => {
    mocks.findAccount.mockResolvedValue({ id: 'acc' })
    mocks.findProject.mockResolvedValue({ id: project.id })
    mocks.listAccounts.mockResolvedValue([{ id: 'acc', currency: 'EUR' }])
    const lineAware = projectId !== undefined
    if (lineAware) {
      // List → empty; the line-aware summary fetch → one matching line.
      mocks.listTransactions
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([{ accountId: 'acc', amount: money('-2.10'), categoryId: null, projectId: projectId, splits: [] }])
      mocks.groupTransactions.mockResolvedValue([])
    } else {
      mocks.listTransactions.mockResolvedValue([])
      mocks.groupTransactions.mockResolvedValueOnce([]).mockResolvedValueOnce([
        { accountId: 'acc', _sum: { amount: money('-2.10') }, _count: { _all: 1 } },
      ])
    }
    const dates = { dateFrom: '2026-11-01', dateTo: '2026-11-30' }
    const args = { ...dates, accountId: 'acc', ...(projectId === undefined ? {} : { projectId }) }
    const list = await rpcBody(await rpc('tools/call', { name: 'list_transactions', arguments: args }))
    const summary = await rpcBody(await rpc('tools/call', { name: 'summarize_transactions', arguments: args }))
    expect(JSON.parse(list.result.content[0].text)).toEqual({ items: [], nextPage: null })
    expect(JSON.parse(summary.result.content[0].text)).toEqual({ ...dates, currencies: [
      { currency: 'EUR', inflow: '0.00', outflow: '2.10', net: '-2.10', count: 1 },
    ] })
    const baseWhere = {
      account: { userId }, accountId: 'acc',
      date: { gte: new Date('2026-11-01T00:00:00Z'), lte: new Date('2026-11-30T23:59:59.999Z') },
    }
    expect(mocks.listTransactions).toHaveBeenCalledWith(expect.objectContaining({ where: { ...baseWhere, ...scope } }))
    if (lineAware) {
      // category/project filters are line-level (SDD §3.9): split lines match
      // on their own category/project, unsplit rows on the parent's.
      expect(mocks.groupTransactions).not.toHaveBeenCalled()
      expect(mocks.listTransactions.mock.calls[1][0].where).toEqual({ AND: [baseWhere, { OR: [
        { splits: { some: { projectId: projectId } } },
        { splits: { none: {} }, projectId: projectId },
      ] }] })
    } else {
      expect(mocks.groupTransactions).toHaveBeenCalledTimes(2)
      for (const amount of [{ gte: 0 }, { lt: 0 }]) {
        expect(mocks.groupTransactions).toHaveBeenCalledWith(expect.objectContaining({ where: { ...baseWhere, amount } }))
      }
    }
    for (const call of [mocks.listTransactions.mock.calls[0][0], ...mocks.groupTransactions.mock.calls.map(call => call[0])]) {
      expect(call.where).not.toHaveProperty('bill')
      expect(call.where).not.toHaveProperty('invoicePayment')
      expect(call.where).not.toHaveProperty('invoicePaymentSuggestions')
    }
    if (projectId === null) {
      expect(mocks.listTransactions.mock.calls[0][0].where).not.toHaveProperty('project')
    }
  })

  it('reports exact EUR and USD totals including zero and linked rows without FX', async () => {
    mocks.listAccounts.mockResolvedValue([{ id: 'usd', currency: 'USD' }, { id: 'eur', currency: 'EUR' }])
    mocks.groupTransactions
      .mockResolvedValueOnce([
        { accountId: 'usd', _sum: { amount: money('100.00') }, _count: { _all: 2 } },
        { accountId: 'eur', _sum: { amount: money('25.00') }, _count: { _all: 1 } },
      ])
      .mockResolvedValueOnce([
        { accountId: 'usd', _sum: { amount: money('-30.10') }, _count: { _all: 2 } },
        { accountId: 'eur', _sum: { amount: money('-10.00') }, _count: { _all: 1 } },
      ])
    const result = await rpcBody(await rpc('tools/call', { name: 'summarize_transactions', arguments: {
      dateFrom: '2026-01-01', dateTo: '2026-12-31',
    } }))
    expect(JSON.parse(result.result.content[0].text).currencies).toEqual([
      { currency: 'EUR', inflow: '25.00', outflow: '10.00', net: '15.00', count: 2 },
      { currency: 'USD', inflow: '100.00', outflow: '30.10', net: '69.90', count: 4 },
    ])
    for (const call of mocks.groupTransactions.mock.calls.map(call => call[0])) {
      expect(call.where).not.toHaveProperty('bill')
      expect(call.where).not.toHaveProperty('invoicePayment')
      expect(call.where).not.toHaveProperty('invoicePaymentSuggestions')
    }
  })

  it('uses identical currency and signed amount bounds on lists and both summary aggregations', async () => {
    mocks.listTransactions.mockResolvedValueOnce([]).mockResolvedValueOnce([])
    mocks.groupTransactions.mockResolvedValue([])
    const args = { dateFrom: '2026-11-01', dateTo: '2026-11-30', currency: 'EUR', amountMin: '-10.30', amountMax: '0.00', categoryId: null }
    const list = await rpcBody(await rpc('tools/call', { name: 'list_transactions', arguments: args }))
    expect(list.result.isError).not.toBe(true)
    const summary = await rpcBody(await rpc('tools/call', { name: 'summarize_transactions', arguments: args }))
    expect(summary.result.isError).not.toBe(true)
    const where = {
      account: { userId, currency: 'EUR' }, categoryId: null, amount: { gte: '-10.30', lte: '0.00' },
      date: { gte: new Date('2026-11-01T00:00:00Z'), lte: new Date('2026-11-30T23:59:59.999Z') },
    }
    expect(mocks.listTransactions).toHaveBeenCalledWith(expect.objectContaining({ where }))
    // categoryId (null) makes the summary line-aware: the parent filter drops
    // categoryId and the line scope matches split lines and unsplit parents.
    const baseWhere = {
      account: { userId, currency: 'EUR' }, amount: { gte: '-10.30', lte: '0.00' },
      date: { gte: new Date('2026-11-01T00:00:00Z'), lte: new Date('2026-11-30T23:59:59.999Z') },
    }
    expect(mocks.listTransactions).toHaveBeenNthCalledWith(2, expect.objectContaining({ where: { AND: [baseWhere, { OR: [
      { splits: { some: { categoryId: null } } },
      { splits: { none: {} }, categoryId: null },
    ] }] } }))
    expect(mocks.groupTransactions).not.toHaveBeenCalled()
  })

  it.each([
    [{ amountMax: '5' }, 'Specify currency'],
    [{ currency: 'EUR', amountMin: '-2.01', amountMax: '-2.02' }, 'amountMin must be less'],
  ])('rejects ambiguous or reversed amount bounds before reading the ledger', async (args, message) => {
    const result = await rpcBody(await rpc('tools/call', { name: 'list_transactions', arguments: args }))
    expect(result.result).toMatchObject({ isError: true, content: [{ text: expect.stringContaining(message) }] })
    expect(mocks.listTransactions).not.toHaveBeenCalled()
  })

  it('previews a scoped categorization rule using the current, legacy and uncategorized distinctions', async () => {
    mocks.listAccounts.mockResolvedValue([{ id: 'acc' }])
    mocks.findProject.mockResolvedValue({ id: project.id })
    mocks.listTransactions.mockResolvedValue([
      previewRow({ id: 'blank', category: '   ' }),
      previewRow({ id: 'legacy', category: 'Legacy label' }),
      previewRow({ id: 'current', categoryId: 'owned-cat', categoryRef: { userId } }),
      previewRow({ id: 'broken', categoryId: 'foreign-id', category: 'Stale label', categoryRef: { userId: 'foreign-owner' } }),
      previewRow({ id: 'foreign-payee', description: 'Not a match', payee: { name: 'Coffee', userId: 'foreign-owner' } }),
      previewRow({ id: 'owned-payee', description: 'Grocer', payee: { name: 'COFFEE', userId } }),
      previewRow({ id: 'nonmatch', description: 'Grocer' }),
    ])
    const result = await rpcBody(await rpc('tools/call', { name: 'preview_categorization_rule', arguments: {
      ...previewArgs, projectId: project.id, currency: 'EUR', amountMin: '-10.00', categoryState: 'uncategorized',
      conditions: { op: 'or', defs: [...previewArgs.conditions.defs, { field: 'payeeName', operator: 'equals', value: 'coffee' }] },
    } }))
    expect(result.result.isError).not.toBe(true)
    const text = result.result.content[0].text
    const body = JSON.parse(text)
    expect(body).toMatchObject({ evaluatedCount: 5, matchCount: 3, examplesTruncated: false })
    expect(body.examples.map((row: { id: string }) => row.id)).toEqual(['blank', 'broken', 'owned-payee'])
    expect(body.examples[0]).toEqual({
      id: 'blank', accountId: 'acc', date: '2026-11-26', amount: '-2.10', currency: 'EUR',
      description: 'COFFEE SHOP', descriptionTruncated: false, categoryState: 'uncategorized',
    })
    expect(text).not.toMatch(/foreign-id|foreign-owner|Stale label/)
    expect(mocks.listAccounts).toHaveBeenCalledWith({ where: { userId, id: { in: ['acc'] } }, select: { id: true } })
    expect(mocks.findProject).toHaveBeenCalledWith({ where: { userId, id: project.id }, select: { id: true } })
    const call = mocks.listTransactions.mock.calls[0][0]
    expect(call).toMatchObject({
      where: {
        account: { userId, currency: 'EUR' }, accountId: { in: ['acc'] }, projectId: project.id, project: { userId },
        date: { gte: new Date('2026-11-01T00:00:00Z'), lte: new Date('2026-11-30T23:59:59.999Z') }, amount: { gte: '-10.00' },
      },
      select: { payee: { select: { name: true, userId: true } }, categoryRef: { select: { userId: true } } },
      take: RULE_PREVIEW_ROW_LIMIT + 1, orderBy: [{ date: 'desc' }, { id: 'asc' }],
    })
    expect(call.select).not.toHaveProperty('notes')
    expect(call.select).not.toHaveProperty('rawData')
    expect(mocks.updateTransaction).not.toHaveBeenCalled()
  })

  it('counts all bounded candidates rather than the example sample; never returns partial counts at the cap', async () => {
    mocks.listAccounts.mockResolvedValue([{ id: 'acc' }])
    const matches = Array.from({ length: RULE_PREVIEW_ROW_LIMIT }, (_, index) => previewRow({ id: `tx-${index}`, description: 'Coffee '.repeat(50) }))
    mocks.listTransactions.mockResolvedValueOnce(matches).mockResolvedValueOnce([...matches, previewRow()])
    const call = { name: 'preview_categorization_rule', arguments: {
      ...previewArgs, projectId: null, currency: 'EUR', conditions: { op: 'and', defs: [
        { field: 'tag', operator: 'contains', value: 'WORK' }, { field: 'amount', operator: 'equals', value: '-02.1' },
      ] },
    } }
    const accepted = await rpcBody(await rpc('tools/call', call))
    const body = JSON.parse(accepted.result.content[0].text)
    expect(body).toMatchObject({ evaluatedCount: RULE_PREVIEW_ROW_LIMIT, matchCount: RULE_PREVIEW_ROW_LIMIT, examplesTruncated: true })
    expect(body.examples).toHaveLength(20)
    expect(body.examples[0]).toMatchObject({ id: 'tx-0', descriptionTruncated: true })
    expect(body.examples[0].description).toHaveLength(240)
    expect(mocks.listTransactions.mock.calls[0][0].where).toMatchObject({ projectId: null })
    expect(mocks.listTransactions.mock.calls[0][0].where).not.toHaveProperty('project')
    const rejected = await rpcBody(await rpc('tools/call', call))
    expect(rejected.result).toMatchObject({ isError: true, content: [{ text: expect.stringContaining('exceeds 2000 candidate transactions') }] })
  })

  it.each([
    { userId: 'foreign-user' }, { accountIds: ['acc', ' acc '] }, { accountIds: [] },
    { dateFrom: '2027-01-01' }, { dateTo: '2028-01-01' }, { amountMin: 25 },
    { conditions: { op: 'and', defs: [{ field: 'description', operator: 'regex', value: 'x' }] } },
    { conditions: { op: 'and', defs: [{ field: 'amount', operator: 'lt', value: '5' }] } },
  ])('rejects invalid rule preview arguments before querying accounts: %j', async overrides => {
    const result = await rpcBody(await rpc('tools/call', { name: 'preview_categorization_rule', arguments: { ...previewArgs, ...overrides } }))
    expect(result.error || result.result?.isError).toBeTruthy()
    expect(mocks.listAccounts).not.toHaveBeenCalled()
    expect(mocks.listTransactions).not.toHaveBeenCalled()
  })

  it('fails closed for unresolved selected accounts or projects and denies preview to tenants', async () => {
    mocks.listAccounts.mockResolvedValueOnce([{ id: 'acc' }]).mockResolvedValueOnce([{ id: 'acc' }])
    mocks.findProject.mockResolvedValue(null)
    const preview = (args: object) => rpcBodyForTool('preview_categorization_rule', { ...previewArgs, ...args })
    for (const args of [{ accountIds: ['acc', 'unavailable'] }, { projectId: 'unavailable' }]) {
      expect((await preview(args)).result).toMatchObject({ isError: true, content: [{ text: 'Record not found.' }] })
    }
    mocks.getUser.mockResolvedValue({ publicMetadata: { role: 'tenant' } })
    expect((await preview({})).result).toMatchObject({ isError: true, content: [{ text: 'Finance access denied.' }] })
    expect(mocks.listAccounts).toHaveBeenCalledTimes(2)
    expect(mocks.listTransactions).not.toHaveBeenCalled()
  })

  it('returns bounded, owner-scoped import metadata and does not inspect unavailable accounts', async () => {
    const importCall = (accountId: string) => rpcBodyForTool('list_import_batches', { accountId, page: 2, limit: 1 })
    mocks.findAccount.mockResolvedValueOnce({ id: 'acc' }).mockResolvedValueOnce(null)
    const batch = { id: 'batch', accountId: 'acc', createdAt: new Date('2026-11-26T12:00:00Z'), rowCount: 12, skippedCount: 2 }
    mocks.listImportBatches.mockResolvedValue([batch, { ...batch, id: 'next' }])
    const result = await importCall('acc')
    expect(JSON.parse(result.result.content[0].text)).toEqual({ items: [{ ...batch, createdAt: batch.createdAt.toISOString() }], nextPage: 3 })
    expect(mocks.findAccount).toHaveBeenCalledWith({ where: { id: 'acc', userId }, select: { id: true } })
    expect(mocks.listImportBatches).toHaveBeenCalledWith({
      where: { accountId: 'acc', account: { userId } }, skip: 1, take: 2,
      select: { id: true, accountId: true, createdAt: true, rowCount: true, skippedCount: true },
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
    })
    expect((await importCall('foreign-account')).result).toMatchObject({ isError: true, content: [{ text: 'Record not found.' }] })
    expect(mocks.listImportBatches).toHaveBeenCalledTimes(1)
  })

  it('lists owned projects independently of transactions with stable ordering, paging and active filter', async () => {
    const rows = Array.from({ length: 26 }, (_, index) => ({
      id: `project-${index}`, name: `Project ${index}`, slug: `project-${index}`, type: 'PROPERTY', isActive: index % 2 === 0, accountingRole: 'STANDARD',
    }))
    mocks.listProjects.mockResolvedValue(rows)
    const all = await rpcBody(await rpc('tools/call', { name: 'list_projects', arguments: {} }))
    const body = JSON.parse(all.result.content[0].text)
    expect(body.nextPage).toBe(2)
    expect(body.items).toHaveLength(25)
    expect(body.items[0]).toEqual(rows[0])
    expect(mocks.listProjects).toHaveBeenCalledWith({
      where: { userId }, select: { id: true, name: true, slug: true, type: true, isActive: true, accountingRole: true },
      orderBy: [{ name: 'asc' }, { id: 'asc' }], skip: 0, take: 26,
    })
    expect(mocks.listTransactions).not.toHaveBeenCalled()

    mocks.listProjects.mockClear()
    mocks.listProjects.mockResolvedValue([{ ...rows[1], isActive: false }])
    const inactive = await rpcBody(await rpc('tools/call', { name: 'list_projects', arguments: { isActive: false } }))
    expect(JSON.parse(inactive.result.content[0].text)).toEqual({ nextPage: null, items: [rows[1]] })
    expect(mocks.listProjects).toHaveBeenCalledWith(expect.objectContaining({ where: { userId, isActive: false } }))
    expect(mocks.listTransactions).not.toHaveBeenCalled()
  })

  it('gets owned projects and returns the same not-found text for foreign or missing IDs', async () => {
    const row = { id: project.id, name: project.name, slug: 'main-street', type: 'PROPERTY', isActive: true, accountingRole: 'STANDARD' }
    mocks.findProject.mockResolvedValueOnce(row)
    const owned = await rpcBody(await rpc('tools/call', { name: 'get_project', arguments: { id: project.id } }))
    expect(JSON.parse(owned.result.content[0].text)).toEqual(row)
    expect(mocks.findProject).toHaveBeenCalledWith({
      where: { id: project.id, userId }, select: { id: true, name: true, slug: true, type: true, isActive: true, accountingRole: true },
    })

    for (const id of ['missing-project', 'foreign-project']) {
      mocks.findProject.mockResolvedValueOnce(null)
      const result = await rpcBody(await rpc('tools/call', { name: 'get_project', arguments: { id } }))
      expect(result.result).toMatchObject({ isError: true, content: [{ text: 'Record not found.' }] })
    }
  })

  it('derives project ownership from the token and rejects supplied user IDs', async () => {
    await rpcBody(await rpc('tools/call', { name: 'list_projects', arguments: { userId: 'another-user' } }))
    await rpcBody(await rpc('tools/call', { name: 'get_project', arguments: { id: project.id, userId: 'another-user' } }))
    expect(mocks.listProjects).not.toHaveBeenCalled()
    expect(mocks.findProject).not.toHaveBeenCalled()
  })

  it('denies project reads and updates to tenant users', async () => {
    mocks.getUser.mockResolvedValue({ publicMetadata: { role: 'tenant' } })
    for (const call of [
      { name: 'list_projects', arguments: {} },
      { name: 'get_project', arguments: { id: project.id } },
      { name: 'update_project', arguments: { id: project.id, changes: { accountingRole: 'UNATTRIBUTED' } } },
    ]) {
      const result = await rpcBody(await rpc('tools/call', call))
      expect(result.result).toMatchObject({ isError: true, content: [{ text: 'Finance access denied.' }] })
    }
    expect(mocks.listProjects).not.toHaveBeenCalled()
    expect(mocks.findProject).not.toHaveBeenCalled()
    expect(mocks.updateProject).not.toHaveBeenCalled()
  })

  it('updates owned project name, active status and accounting role with write scope', async () => {
    const updated = { id: project.id, name: 'Business', slug: 'business', type: 'PROPERTY', isActive: true, accountingRole: 'UNATTRIBUTED' }
    grant(FINANCE_READ)
    const denied = await rpc('tools/call', { name: 'update_project', arguments: { id: project.id, changes: { accountingRole: 'UNATTRIBUTED' } } })
    expect(denied.status).toBe(403)
    expect(denied.headers.get('www-authenticate')).toContain(FINANCE_WRITE)
    expect(mocks.updateProject).not.toHaveBeenCalled()

    grant(FINANCE_READ, FINANCE_WRITE)
    const empty = await rpcBodyForTool('update_project', { id: project.id, changes: {} })
    expect(empty.result).toMatchObject({ isError: true, content: [{ text: 'Provide at least one change.' }] })

    // CLOSE_VELOCITY_ENABLED is unset by default (stubbed in beforeEach), so accountingRole changes are gated off.
    const gated = await rpcBodyForTool('update_project', { id: project.id, changes: { accountingRole: 'UNATTRIBUTED' } })
    expect(gated.result).toMatchObject({ isError: true, content: [{ text: 'Changing accountingRole is not enabled.' }] })
    expect(mocks.updateProject).not.toHaveBeenCalled()

    // name / isActive updates still succeed with CLOSE_VELOCITY_ENABLED unset.
    mocks.updateProject.mockResolvedValueOnce(updated)
    const renamed = await rpcBodyForTool('update_project', { id: project.id, changes: { name: 'Business', isActive: true } })
    expect(JSON.parse(renamed.result.content[0].text)).toEqual(updated)
    expect(mocks.updateProject).toHaveBeenCalledWith({
      where: { id: project.id, userId },
      data: { name: 'Business', isActive: true },
      select: { id: true, name: true, slug: true, type: true, isActive: true, accountingRole: true },
    })

    vi.stubEnv('CLOSE_VELOCITY_ENABLED', '1')
    mocks.updateProject.mockResolvedValueOnce(updated)
    const ok = await rpcBodyForTool('update_project', { id: project.id, changes: { name: 'Business', isActive: true, accountingRole: 'UNATTRIBUTED' } })
    expect(JSON.parse(ok.result.content[0].text)).toEqual(updated)
    expect(mocks.updateProject).toHaveBeenCalledWith({
      where: { id: project.id, userId },
      data: { name: 'Business', isActive: true, accountingRole: 'UNATTRIBUTED' },
      select: { id: true, name: true, slug: true, type: true, isActive: true, accountingRole: true },
    })

    mocks.updateProject.mockRejectedValueOnce({ code: 'P2025' })
    const missing = await rpcBodyForTool('update_project', { id: 'foreign-project', changes: { accountingRole: 'PERSONAL' } })
    expect(missing.result).toMatchObject({ isError: true, content: [{ text: 'Record not found.' }] })
  })

  it('exposes optional MCP resolution for all prepare-and-approve workflows behind MCP_DIRECT_APPROVAL_ENABLED', async () => {
    vi.stubEnv('CLOSE_VELOCITY_ENABLED', '1')
    vi.stubEnv('MCP_TAX_CLOSE_ENABLED', '1')
    vi.stubEnv('MCP_FINANCE_CHANGE_SETS_ENABLED', '1')
    vi.stubEnv('MCP_FINANCE_PROPERTY_CHANGE_ENABLED', '1')
    vi.stubEnv('FINANCIAL_STATEMENTS_ENABLED', '1')

    const names = async () => (await rpcBody(await rpc('tools/list'))).result.tools.map((tool: { name: string }) => tool.name)
    const optInTools = [
      'get_bulk_allocation_batch', 'resolve_bulk_allocation_batch',
      'get_transaction_change_set_review', 'resolve_transaction_change_set',
      'apply_statement_roles', 'discard_transaction_property_change',
    ]
    const before = await names()
    for (const toolName of optInTools) expect(before).not.toContain(toolName)

    vi.stubEnv('MCP_DIRECT_APPROVAL_ENABLED', '1')
    const after = await names()
    for (const toolName of optInTools) expect(after).toContain(toolName)

    const batchId = '12345678-abcd-4333-8444-1234567890ab'
    const digest = 'a'.repeat(64)
    const batchSummary = {
      id: batchId, closeId: 'close-1', status: 'pending', selectedCount: 1, exceptionCount: 1,
      reviewPath: `/tax-close/close-1/batches/${batchId}`, expiresAt: '2026-12-06T12:30:00.000Z',
      resolvedAt: null, revertedAt: null, groups: [],
    }
    mocks.reviewAllocationBatch.mockResolvedValue({
      summary: batchSummary, reviewVersion: digest, isStale: false, rows: [],
      groups: [{ treatment: 'expense', workspaceId: 'p1', categoryId: 'c1', currency: 'USD', offset: false, count: 1, signedCents: -10000, exampleIds: ['tx-1'] }],
      exceptions: [{ transactionId: 'tx-2', reason: 'ACTIVE_ALLOCATION', currency: 'USD', amountCents: -5000 }],
    })
    grant(FINANCE_READ)
    const batchReview = await rpcBodyForTool('get_bulk_allocation_batch', { closeId: 'close-1', batchId })
    expect(batchReview.result.structuredContent).toEqual({
      summary: batchSummary, reviewVersion: digest, isStale: false,
      groups: [{ treatment: 'expense', projectId: 'p1', workspaceId: 'p1', categoryId: 'c1', currency: 'USD', offset: false, count: 1, signedAmount: '-100.00', exampleIds: ['tx-1'] }],
      exceptions: [{ transactionId: 'tx-2', reason: 'ACTIVE_ALLOCATION', currency: 'USD', amount: '-50.00' }],
    })
    expect((await rpc('tools/call', { name: 'resolve_bulk_allocation_batch', arguments: { closeId: 'close-1', batchId, reviewVersion: digest, action: 'apply' } })).status).toBe(403)
    expect((await rpc('tools/call', { name: 'resolve_transaction_change_set', arguments: { id: batchId, reviewVersion: digest, action: 'apply' } })).status).toBe(403)
    expect((await rpc('tools/call', { name: 'apply_statement_roles', arguments: { changes: [{ categoryId: 'c1', statementRole: 'TRANSFER', expectedUpdatedAt: '2026-12-06T00:00:00.000Z' }] } })).status).toBe(403)
    expect((await rpc('tools/call', { name: 'discard_transaction_property_change', arguments: { intentId: batchId } })).status).toBe(403)

    grant(FINANCE_READ, FINANCE_WRITE)
    const appliedBatch = { ...batchSummary, status: 'applied', resolvedAt: '2026-12-06T12:05:00.000Z' }
    mocks.resolveAllocationBatch.mockResolvedValue(appliedBatch)
    const resolvedBatch = await rpcBodyForTool('resolve_bulk_allocation_batch', { closeId: 'close-1', batchId, reviewVersion: digest, action: 'apply' })
    expect(resolvedBatch.result.structuredContent).toEqual(appliedBatch)
    expect(mocks.resolveAllocationBatch).toHaveBeenCalledWith(userId, 'close-1', batchId, digest, 'apply')

    const csSummary = {
      id: batchId, status: 'pending', selectedCount: 1, changedCount: 1,
      createdAt: '2026-12-06T12:00:00.000Z', expiresAt: '2026-12-06T12:30:00.000Z',
      resolvedAt: null, reviewPath: `/transactions/change-sets/${batchId}`,
    }
    mocks.reviewChangeSet.mockResolvedValue({ summary: csSummary, reviewVersion: digest, isStale: false, rows: [] })
    const csReview = await rpcBodyForTool('get_transaction_change_set_review', { id: batchId })
    expect(csReview.result.structuredContent).toEqual({ summary: csSummary, reviewVersion: digest, isStale: false, rows: [] })

    const appliedCs = { ...csSummary, status: 'applied', resolvedAt: '2026-12-06T12:05:00.000Z' }
    mocks.resolveChangeSet.mockResolvedValue(appliedCs)
    const resolvedCs = await rpcBodyForTool('resolve_transaction_change_set', { id: batchId, reviewVersion: digest, action: 'apply' })
    expect(resolvedCs.result.structuredContent).toEqual(appliedCs)
    expect(mocks.resolveChangeSet).toHaveBeenCalledWith(userId, batchId, digest, 'apply')

    const roleChanges = [{ categoryId: 'c1', statementRole: 'TRANSFER', expectedUpdatedAt: '2026-12-06T00:00:00.000Z', expectedLockedRowCount: 0 }]
    mocks.applyRoleBatch.mockResolvedValue({ appliedCount: 1 })
    const appliedRoles = await rpcBodyForTool('apply_statement_roles', { changes: roleChanges })
    expect(appliedRoles.result.structuredContent).toEqual({ appliedCount: 1 })
    expect(mocks.applyRoleBatch).toHaveBeenCalledWith(userId, roleChanges)

    const propPayload = {
      version: 1, transactionId: 'tx-1', accountId: 'acc', accountName: 'Checking', currency: 'USD',
      date: '2026-11-02T00:00:00.000Z', amount: '-20.00',
      before: { projectId: 'business', projectName: 'Business' },
      after: { projectId: 'rockbluff', projectName: 'Rockbluff' },
      sideEffects: 'none: invoice matching is not run', closeImpact: [],
    }
    mocks.reviewPropertyChange.mockResolvedValue({
      summary: { id: batchId, status: 'pending', createdAt: '2026-12-06T12:00:00.000Z', expiresAt: '2026-12-06T12:10:00.000Z',
        resolvedAt: null, approvalChannel: null, reviewPath: `/transactions/property-changes/${batchId}` },
      reviewVersion: digest, payload: propPayload, isStale: false,
    })
    const directReceipt = {
      status: 'applied', intentId: batchId, receiptId: batchId, before: propPayload.before, after: propPayload.after,
      transactionId: 'tx-1', accountLabel: 'Checking', date: '2026-11-02', amount: '-20.00', currency: 'USD',
      approvalChannel: 'mcp_direct', resolvedAt: '2026-12-06T12:01:00.000Z', reviewPath: `/transactions/property-changes/${batchId}`,
    }
    mocks.applyPropertyChange.mockResolvedValue(directReceipt)
    const directApply = await rpcBodyForTool('apply_transaction_property_change', { intentId: batchId })
    expect(JSON.parse(directApply.result.content[0].text)).toEqual(directReceipt)
    expect(mocks.applyPropertyChange).toHaveBeenCalledWith(userId, batchId, { channel: 'mcp_direct', clientName: null, clientVersion: null })

    const discardedProp = {
      id: batchId, status: 'discarded', createdAt: '2026-12-06T12:00:00.000Z', expiresAt: '2026-12-06T12:10:00.000Z',
      resolvedAt: '2026-12-06T12:02:00.000Z', approvalChannel: null, reviewPath: `/transactions/property-changes/${batchId}`,
    }
    mocks.resolvePropertyChange.mockResolvedValue(discardedProp)
    const discarded = await rpcBodyForTool('discard_transaction_property_change', { intentId: batchId })
    expect(discarded.result.structuredContent).toEqual(discardedProp)
    expect(mocks.resolvePropertyChange).toHaveBeenCalledWith(userId, batchId, digest, 'discard')
  })

  it('previews an export without returning ledger rows or descriptions', async () => {
    const { prisma } = await import('@/lib/prisma')
    mocks.readTransaction.mockImplementation(async fn => fn(prisma))
    mocks.listAccounts.mockResolvedValue([{ id: 'usd', name: 'USD Main', currency: 'USD', lastImportAt: null }])
    mocks.listTransactions.mockResolvedValue([{
      ...listed({ id: 'deposit', description: 'Private description', date: new Date('2025-01-02T00:00:00Z') }),
      accountId: 'usd', account: { id: 'usd', name: 'USD Main', currency: 'USD', userId },
      categoryId: null, category: null, categoryRef: null, _count: { receipts: 0 },
    }])
    const result = await rpcBody(await rpc('tools/call', { name: 'preview_finance_export', arguments: {
      dateFrom: '2025-01-01', dateTo: '2025-01-31', accountIds: ['usd'],
    } }))
    const body = JSON.parse(result.result.content[0].text)
    expect(result.result.isError).not.toBe(true)
    expect(body).toMatchObject({
      scope: { dateFrom: '2025-01-01', dateTo: '2025-01-31', accountIds: ['usd'] },
      rowCount: 1,
      coverage: [{ accountId: 'usd', rowCount: 1, reconciliationStatus: 'not_verified' }],
    })
    expect(body.downloadPath).toBe(
      '/api/finance/accountant-export?dateFrom=2025-01-01&dateTo=2025-01-31&accountId=usd',
    )
    expect(body).not.toHaveProperty('rows')
    expect(result.result.content[0].text).not.toContain('Private description')
  })

  it('reads the accountant workbook tables when the export read tool is enabled', async () => {
    vi.stubEnv('MCP_FINANCE_EXPORT_READS_ENABLED', '1')
    const { prisma } = await import('@/lib/prisma')
    mocks.readTransaction.mockImplementation(async fn => fn(prisma))
    mocks.listAccounts.mockResolvedValue([{ id: 'usd', name: 'USD Main', currency: 'USD', lastImportAt: null }])
    mocks.listTransactions.mockResolvedValue([{
      ...listed({ id: 'deposit', description: 'Private description', date: new Date('2025-01-02T00:00:00Z') }),
      accountId: 'usd', account: { id: 'usd', name: 'USD Main', currency: 'USD', userId },
      categoryId: null, category: null, categoryRef: null, _count: { receipts: 0 },
    }])
    const tools = (await rpcBody(await rpc('tools/list'))).result.tools as { name: string; title?: string; outputSchema?: unknown }[]
    const listedTool = tools.find(candidate => candidate.name === 'get_finance_export')
    expect(listedTool?.title).toBe('Get accountant export')
    expect(listedTool?.outputSchema).toBeDefined()

    const result = await rpcBody(await rpc('tools/call', { name: 'get_finance_export', arguments: {
      dateFrom: '2025-01-01', dateTo: '2025-01-31', accountIds: ['usd'],
    } }))
    expect(result.result.isError).not.toBe(true)
    const body = JSON.parse(result.result.content[0].text)
    expect(body).toMatchObject({
      scope: { dateFrom: '2025-01-01', dateTo: '2025-01-31', accountIds: ['usd'] },
      rowCount: 1,
    })
    expect(body.pivots).toContainEqual(expect.objectContaining({
      sheetName: 'Category by Month', currency: 'USD', rowKeys: ['Uncategorized'], total: '-2.10',
    }))
    expect(body).not.toHaveProperty('rows')
    expect(result.result.content[0].text).not.toContain('Private description')
  })

  it('suppresses account completeness and pending matches for a partial split parent under a project filter', async () => {
    const { prisma } = await import('@/lib/prisma')
    mocks.readTransaction.mockImplementation(async fn => fn(prisma))
    mocks.listAccounts.mockResolvedValue([{
      id: 'usd', name: 'USD Main', currency: 'USD', lastImportAt: new Date('2025-02-01T12:00:00Z'),
    }])
    mocks.findProject.mockResolvedValue({ id: 'project-1' })
    const splitCategory = {
      id: 'cat-sales', name: 'Sales', groupId: 'grp-income', userId,
      group: { name: 'Income', taxType: 'income', scheduleRef: 'C', userId },
    }
    mocks.listTransactions.mockResolvedValue([{
      ...listed({ id: 'split-tx', description: 'Shared split description', date: new Date('2025-01-02T00:00:00Z') }),
      accountId: 'usd', account: { id: 'usd', name: 'USD Main', currency: 'USD', userId },
      categoryId: null, category: null, categoryRef: null,
      invoicePayment: { id: 'payment-1' }, invoicePaymentSuggestions: [{ id: 'suggestion-1' }], bill: { id: 'bill-1' },
      _count: { receipts: 3 },
      splits: [
        {
          id: 'split-1', userId, amount: money('-1.00'), categoryId: 'cat-sales', projectId: 'project-1', sortOrder: 0,
          category: splitCategory, project: { id: 'project-1', name: 'Main Street', userId },
        },
        {
          id: 'split-2', userId, amount: money('-1.10'), categoryId: 'cat-sales', projectId: 'project-2', sortOrder: 1,
          category: splitCategory, project: { id: 'project-2', name: 'Other Project', userId },
        },
      ],
    }])
    const args = { dateFrom: '2025-01-01', dateTo: '2025-01-31', accountIds: ['usd'], projectId: 'project-1' }

    const preview = await rpcBody(await rpc('tools/call', { name: 'preview_finance_export', arguments: args }))
    expect(preview.result.isError).not.toBe(true)
    const previewBody = JSON.parse(preview.result.content[0].text)
    expect(previewBody.rowCount).toBe(1)
    expect(previewBody.coverage).toContainEqual(expect.objectContaining({ accountId: 'usd', lastImportAt: null }))
    expect(previewBody.coverage[0].lastImportAt).toBeNull()
    expect(previewBody.warnings).toContain('Selected lines only; account completeness not assessed.')
    expect(preview.result.content[0].text).not.toContain('Shared split description')

    vi.stubEnv('MCP_FINANCE_EXPORT_READS_ENABLED', '1')
    const result = await rpcBody(await rpc('tools/call', { name: 'get_finance_export', arguments: args }))
    expect(result.result.isError).not.toBe(true)
    const body = JSON.parse(result.result.content[0].text)
    expect(body.rowCount).toBe(1)
    expect(body.coverage).toContainEqual(expect.objectContaining({ accountId: 'usd', lastImportAt: null }))
    expect(body.coverage[0].lastImportAt).toBeNull()
    expect(body.warnings).toContain('Selected lines only; account completeness not assessed.')
    expect(body.exceptions).not.toContainEqual(
      expect.objectContaining({ transactionId: 'split-tx', code: 'PENDING_INVOICE_MATCH' }),
    )
    expect(result.result.content[0].text).not.toContain('Shared split description')
  })

  it('previews a business-only export with the owner-only unresolved summary by currency', async () => {
    const { prisma } = await import('@/lib/prisma')
    mocks.readTransaction.mockImplementation(async fn => fn(prisma))
    mocks.listAccounts.mockResolvedValue([{ id: 'usd', name: 'USD Main', currency: 'USD', lastImportAt: null }])
    const businessRow = (
      id: string, amount: string,
      project: { id: string; name: string; userId: string; accountingRole: string } | null,
    ) => ({
      ...listed({ id, description: `Entry ${id}`, date: new Date('2025-01-02T00:00:00Z'), amount: money(amount) }),
      accountId: 'usd', account: { id: 'usd', name: 'USD Main', currency: 'USD', userId },
      categoryId: null, category: null, categoryRef: null, _count: { receipts: 0 },
      project, projectId: project?.id ?? null,
    })
    mocks.listTransactions.mockResolvedValue([
      businessRow('biz-standard', '-20.00', { id: 'biz-1', name: 'Business Standard', userId, accountingRole: 'STANDARD' }),
      businessRow('biz-overhead', '100.00', { id: 'biz-2', name: 'Shared Overhead', userId, accountingRole: 'SHARED_OVERHEAD' }),
      businessRow('personal-line', '-33.33', { id: 'personal-1', name: 'Personal Project', userId, accountingRole: 'PERSONAL' }),
      businessRow('null-line', '-5.55', null),
      businessRow('unattributed-line', '7.77', { id: 'unattributed-1', name: 'Unattributed Project', userId, accountingRole: 'UNATTRIBUTED' }),
    ])

    const result = await rpcBodyForTool('preview_finance_export', {
      dateFrom: '2025-01-01', dateTo: '2025-01-31', accountIds: ['usd'], businessOnly: true,
    })
    expect(result.result.isError).not.toBe(true)
    const body = result.result.structuredContent
    expect(body.scope).toMatchObject({
      dateFrom: '2025-01-01', dateTo: '2025-01-31', accountIds: ['usd'], businessOnly: true,
    })
    expect(body.scope).not.toHaveProperty('projectId')
    expect(body.downloadPath).toContain('businessOnly=true')
    expect(body.rowCount).toBe(2)
    expect(body.unresolvedByCurrency).toEqual([
      { currency: 'USD', lineCount: 2, inflow: '7.77', outflow: '5.55' },
    ])
    expect(JSON.parse(result.result.content[0].text).unresolvedByCurrency).toEqual(body.unresolvedByCurrency)
    expect(JSON.stringify({ ...body, generatedAt: '' })).not.toContain('33.33')
    expect(result.result.content[0].text).not.toContain('Personal Project')
    expect(result.result.content[0].text).not.toContain('Private description')
  })

  it('reads a business-only export without the owner-only unresolved summary', async () => {
    vi.stubEnv('MCP_FINANCE_EXPORT_READS_ENABLED', '1')
    const { prisma } = await import('@/lib/prisma')
    mocks.readTransaction.mockImplementation(async fn => fn(prisma))
    mocks.listAccounts.mockResolvedValue([{ id: 'usd', name: 'USD Main', currency: 'USD', lastImportAt: null }])
    const businessRow = (
      id: string, amount: string,
      project: { id: string; name: string; userId: string; accountingRole: string } | null,
    ) => ({
      ...listed({ id, description: `Entry ${id}`, date: new Date('2025-01-02T00:00:00Z'), amount: money(amount) }),
      accountId: 'usd', account: { id: 'usd', name: 'USD Main', currency: 'USD', userId },
      categoryId: null, category: null, categoryRef: null, _count: { receipts: 0 },
      project, projectId: project?.id ?? null,
    })
    mocks.listTransactions.mockResolvedValue([
      businessRow('biz-standard', '-20.00', { id: 'biz-1', name: 'Business Standard', userId, accountingRole: 'STANDARD' }),
      businessRow('biz-overhead', '100.00', { id: 'biz-2', name: 'Shared Overhead', userId, accountingRole: 'SHARED_OVERHEAD' }),
      businessRow('personal-line', '-33.33', { id: 'personal-1', name: 'Personal Project', userId, accountingRole: 'PERSONAL' }),
      businessRow('null-line', '-5.55', null),
      businessRow('unattributed-line', '7.77', { id: 'unattributed-1', name: 'Unattributed Project', userId, accountingRole: 'UNATTRIBUTED' }),
    ])

    const result = await rpcBodyForTool('get_finance_export', {
      dateFrom: '2025-01-01', dateTo: '2025-01-31', accountIds: ['usd'], businessOnly: true,
    })
    expect(result.result.isError).not.toBe(true)
    const body = result.result.structuredContent
    expect(body.scope).toMatchObject({
      dateFrom: '2025-01-01', dateTo: '2025-01-31', accountIds: ['usd'], businessOnly: true,
    })
    expect(body.scope).not.toHaveProperty('projectId')
    expect(body.downloadPath).toContain('businessOnly=true')
    expect(body.rowCount).toBe(2)
    expect(body).not.toHaveProperty('unresolvedByCurrency')
    expect(JSON.parse(result.result.content[0].text)).not.toHaveProperty('unresolvedByCurrency')
    expect(result.result.content[0].text).not.toContain('unresolvedByCurrency')
    const bodyJson = JSON.stringify({ ...body, generatedAt: '' })
    for (const leaked of ['33.33', '5.55', '7.77', 'Personal Project', 'Unattributed Project']) {
      expect(bodyJson).not.toContain(leaked)
    }
    expect(body.pivots).toContainEqual(expect.objectContaining({
      sheetName: 'Category by Month', currency: 'USD', total: '80.00',
    }))
  })

  describe('1099 readiness', () => {
    it('is absent unless the flag is exactly 1 and then adds exactly the six tools', async () => {
      type Listed = { name: string; title?: string; inputSchema?: unknown; outputSchema?: unknown; annotations: { readOnlyHint: boolean; destructiveHint: boolean } }
      const tools = async () => (await rpcBody(await rpc('tools/list'))).result.tools as Listed[]
      vi.stubEnv('TAX_1099_ENABLED', undefined)
      const off = await tools()
      expect(off).toHaveLength(24)
      expect(off.map(tool => tool.name)).not.toContain('preview_1099_readiness')

      vi.stubEnv('TAX_1099_ENABLED', '1')
      const on = await tools()
      expect(on).toHaveLength(30)
      expect(on.map(tool => tool.name).filter(name => name.includes('1099') || name.includes('payee_to_vendor') || name.includes('tax_profile') || name === 'list_vendors' || name === 'get_vendor' || name === 'create_vendor').sort())
        .toEqual(['create_vendor', 'get_vendor', 'link_payee_to_vendor', 'list_vendors', 'preview_1099_readiness', 'update_vendor_tax_profile'])
      expect(on.find(tool => tool.name === 'create_vendor')).toMatchObject({
        title: 'Create vendor', annotations: { readOnlyHint: false, destructiveHint: true },
      })
      expect(on.find(tool => tool.name === 'create_vendor')?.outputSchema).toBeDefined()
      expect(on.find(tool => tool.name === 'create_vendor')?.inputSchema).not.toHaveProperty('taxId')
      expect(on.find(tool => tool.name === 'preview_1099_readiness')).toMatchObject({
        title: 'Preview 1099 readiness', annotations: { readOnlyHint: true, destructiveHint: false },
      })
      expect(on.find(tool => tool.name === 'link_payee_to_vendor')).toMatchObject({
        title: 'Link payee to vendor', annotations: { readOnlyHint: false, destructiveHint: true },
      })
      expect(on.find(tool => tool.name === 'preview_1099_readiness')?.outputSchema).toBeDefined()
      expect(on.find(tool => tool.name === 'list_vendors')).toMatchObject({
        title: 'List vendors', annotations: { readOnlyHint: true, destructiveHint: false },
      })
      expect(on.find(tool => tool.name === 'get_vendor')).toMatchObject({
        title: 'Get vendor', annotations: { readOnlyHint: true, destructiveHint: false },
      })
      expect(on.find(tool => tool.name === 'list_vendors')?.outputSchema).toBeDefined()
      expect(on.find(tool => tool.name === 'get_vendor')?.outputSchema).toBeDefined()

      vi.stubEnv('TAX_1099_ENABLED', 'true')
      expect((await tools()).map(tool => tool.name)).toHaveLength(24)
    })

    it('toggles a category 1099 tag through update_category and returns it in list_categories', async () => {
      const { prisma } = await import('@/lib/prisma')
      mocks.readTransaction.mockImplementation(async fn => fn(prisma))
      grant(FINANCE_READ, FINANCE_WRITE)
      mocks.updateCategory.mockResolvedValue({
        id: 'cat-1', name: 'Repairs', groupId: 'group-1', sortOrder: 0, statementRole: null, is1099Trackable: true,
      })
      const reply = await rpcBodyForTool('update_category', { id: 'cat-1', changes: { is1099Trackable: true } })
      expect(reply.result.isError).not.toBe(true)
      expect(mocks.updateCategory).toHaveBeenCalledWith({
        where: { id: 'cat-1', userId },
        data: { is1099Trackable: true },
        select: expect.objectContaining({ is1099Trackable: true }),
      })
      expect(JSON.parse(reply.result.content[0].text)).toMatchObject({ is1099Trackable: true })

      mocks.updateCategory.mockClear()
      const invalid = await rpcBodyForTool('update_category', { id: 'cat-1', changes: { is1099Trackable: 'yes' } })
      expect(invalid.result.isError).toBe(true)
      expect(mocks.updateCategory).not.toHaveBeenCalled()

      mocks.findCategories.mockResolvedValue([{
        id: 'cat-1', name: 'Repairs', groupId: 'group-1', sortOrder: 0, statementRole: null, is1099Trackable: true,
      }])
      const listedReply = await rpcBodyForTool('list_categories', {})
      expect(listedReply.result.structuredContent.items).toEqual([
        expect.objectContaining({ is1099Trackable: true }),
      ])
    })

    it('sets and clears a payee network disposition and returns vendor link fields', async () => {
      grant(FINANCE_READ, FINANCE_WRITE)
      mocks.updatePayee.mockResolvedValue({
        id: 'payee-1', name: 'Acme', defaultCategoryId: null, vendorId: 'ven-1', networkDisposition: 'NETWORK',
      })
      const reply = await rpcBodyForTool('update_payee', { id: 'payee-1', changes: { networkDisposition: 'NETWORK' } })
      expect(reply.result.isError).not.toBe(true)
      expect(mocks.updatePayee).toHaveBeenCalledWith({
        where: { id: 'payee-1', userId },
        data: { networkDisposition: 'NETWORK' },
        select: expect.objectContaining({ vendorId: true, networkDisposition: true }),
      })
      expect(JSON.parse(reply.result.content[0].text)).toMatchObject({ networkDisposition: 'NETWORK', vendorId: 'ven-1' })

      mocks.updatePayee.mockResolvedValue({
        id: 'payee-1', name: 'Acme', defaultCategoryId: null, vendorId: 'ven-1', networkDisposition: null,
      })
      const cleared = await rpcBodyForTool('update_payee', { id: 'payee-1', changes: { networkDisposition: null } })
      expect(JSON.parse(cleared.result.content[0].text)).toMatchObject({ networkDisposition: null })

      mocks.updatePayee.mockClear()
      const invalid = await rpcBodyForTool('update_payee', { id: 'payee-1', changes: { networkDisposition: 'CARD' } })
      expect(invalid.result.isError).toBe(true)
      expect(mocks.updatePayee).not.toHaveBeenCalled()

      mocks.listPayees.mockResolvedValue([{
        id: 'payee-1', name: 'Acme', defaultCategoryId: null, vendorId: 'ven-1', networkDisposition: 'NETWORK',
      }])
      const listedReply = await rpcBodyForTool('list_payees', {})
      expect(listedReply.result.structuredContent.items).toEqual([
        expect.objectContaining({ vendorId: 'ven-1', networkDisposition: 'NETWORK' }),
      ])
    })

    it('lists vendors with TIN presence only and reads one vendor tax profile', async () => {
      vi.stubEnv('TAX_1099_ENABLED', '1')
      grant(FINANCE_READ)
      const row = {
        id: 'ven-1', name: 'Acme LLC', taxClassification: 'LLC_SINGLE_MEMBER', isAttorney: false,
        is1099Trackable: true, mailingAddress: '1 Main St', taxIdCipher: 'sealed-value', taxId: null,
      }
      mocks.listVendors.mockResolvedValue([row])
      const listedReply = await rpcBodyForTool('list_vendors', {})
      expect(listedReply.result.isError).not.toBe(true)
      expect(mocks.listVendors).toHaveBeenCalledWith(expect.objectContaining({
        where: { userId }, orderBy: [{ name: 'asc' }, { id: 'asc' }],
      }))
      expect(listedReply.result.structuredContent.items).toEqual([{
        id: 'ven-1', name: 'Acme LLC', taxClassification: 'LLC_SINGLE_MEMBER',
        isAttorney: false, is1099Trackable: true, tinStatus: 'PRESENT',
      }])
      expect(listedReply.result.content[0].text).not.toContain('sealed-value')
      expect(listedReply.result.content[0].text).not.toContain('1 Main St')

      mocks.findVendor.mockResolvedValue(row)
      const got = await rpcBodyForTool('get_vendor', { vendorId: 'ven-1' })
      expect(got.result.isError).not.toBe(true)
      expect(JSON.parse(got.result.content[0].text)).toMatchObject({
        id: 'ven-1', mailingAddress: '1 Main St', tinStatus: 'PRESENT',
      })
      expect(got.result.content[0].text).not.toContain('sealed-value')
      expect(got.result.structuredContent).toMatchObject({ mailingAddress: '1 Main St', tinStatus: 'PRESENT' })

      mocks.findVendor.mockResolvedValue(null)
      const missing = await rpcBodyForTool('get_vendor', { vendorId: 'ven-foreign' })
      expect(missing.result).toMatchObject({ isError: true, content: [{ text: 'Record not found.' }] })

      // Missing/foreign payee or vendor on the write path masks to the same text (CAP1).
      grant(FINANCE_READ, FINANCE_WRITE)
      mocks.findPayee.mockResolvedValue(null)
      const missingPayee = await rpcBodyForTool('link_payee_to_vendor', { payeeId: 'payee-foreign', vendorId: 'ven-1' })
      expect(missingPayee.result).toMatchObject({ isError: true, content: [{ text: 'Record not found.' }] })
      mocks.findPayee.mockResolvedValue({ id: 'payee-1' })
      const missingVendor = await rpcBodyForTool('link_payee_to_vendor', { payeeId: 'payee-1', vendorId: 'ven-foreign' })
      expect(missingVendor.result).toMatchObject({ isError: true, content: [{ text: 'Record not found.' }] })
    })
  })

  describe('obligations and evidence reads', () => {
    beforeEach(() => vi.stubEnv('MCP_OBLIGATIONS_READS_ENABLED', '1'))

    const invoiceRow = (overrides: Record<string, unknown> = {}) => ({
      id: 'inv-1', invoiceNumber: 'INV-0001', status: 'PARTIAL',
      issueDate: new Date('2026-10-01T00:00:00Z'), dueDate: new Date('2026-10-31T00:00:00Z'), currency: 'EUR',
      clientProfile: { id: 'cp-1', company: 'Acme Ltd', contactName: 'Jane Doe', projectId: 'project-1' },
      lease: null, tenant: null, applicant: null,
      lineItems: [
        { quantity: money('10'), unitPrice: money('100'), forgivenAt: null },
        { quantity: money('5'), unitPrice: money('30'), forgivenAt: new Date('2026-10-02T00:00:00Z') },
      ],
      payments: [
        { amount: money('200'), voidedAt: null },
        { amount: money('50'), voidedAt: new Date('2026-10-03T00:00:00Z') },
      ],
      ...overrides,
    })

    const billRow = (overrides: Record<string, unknown> = {}) => ({
      id: 'bill-1', billNumber: 'B-19', status: 'RECEIVED', source: 'WORK_ORDER', amount: money('480.00'),
      issueDate: new Date('2026-11-02T00:00:00Z'), dueDate: new Date('2026-11-10T00:00:00Z'), paidDate: null,
      workOrderId: 'wo-1', workOrder: { id: 'wo-1', projectId: 'project-1' },
      project: { id: 'project-1', userId },
      vendor: { id: 'ven-1', name: 'Northwind' },
      transaction: { id: 'tx-1', account: { userId } },
      ...overrides,
    })

    async function toolNames() {
      const body = await rpcBody(await rpc('tools/list'))
      return body.result.tools as { name: string; annotations: { readOnlyHint: boolean } }[]
    }

    it('is absent unless the flag is exactly 1', async () => {
      expect((await toolNames()).map(tool => tool.name)).toEqual(expect.arrayContaining([
        'list_invoices', 'list_bills', 'list_work_orders', 'list_receipts',
      ]))
      expect((await toolNames()).find(tool => tool.name === 'list_invoices')!.annotations.readOnlyHint).toBe(true)

      vi.stubEnv('MCP_OBLIGATIONS_READS_ENABLED', undefined)
      const off = (await toolNames()).map(tool => tool.name)
      expect(off).toHaveLength(24)
      for (const name of ['list_invoices', 'list_bills', 'list_work_orders', 'list_receipts']) expect(off).not.toContain(name)

      vi.stubEnv('MCP_OBLIGATIONS_READS_ENABLED', 'true')
      expect((await toolNames()).map(tool => tool.name)).not.toContain('list_invoices')
    })

    it('lists owned invoices with app-consistent balances and derived overdue state', async () => {
      mocks.listInvoices.mockResolvedValue([
        invoiceRow(),
        invoiceRow({ id: 'inv-2', invoiceNumber: 'INV-0002', status: 'VOID' }),
        invoiceRow({
          id: 'inv-3', invoiceNumber: 'INV-0003', status: 'SENT', clientProfile: null, tenant: null,
          lease: { tenant: { id: 'tenant-foreign', name: 'Foreign Tenant', userId: 'other' },
            unit: { propertyProfile: { projectId: 'project-1' } } },
        }),
      ])
      const result = await rpcBodyForTool('list_invoices', { asOf: '2026-11-27' })
      const body = JSON.parse(result.result.content[0].text)
      expect(body.warnings).toEqual([])
      expect(body.items[0]).toEqual({
        id: 'inv-1', invoiceNumber: 'INV-0001', status: 'PARTIAL',
        issueDate: '2026-10-01', dueDate: '2026-10-31', currency: 'EUR',
        total: '1000.00', paid: '200.00', outstanding: '800.00', overdue: true,
        party: { type: 'client', id: 'cp-1', name: 'Acme Ltd' }, projectId: 'project-1',
      })
      expect(body.items[1]).toMatchObject({ status: 'VOID', outstanding: '0.00', overdue: false, total: '1000.00', paid: '200.00' })
      expect(body.items[2]).toMatchObject({ projectId: 'project-1', party: { type: null, id: null, name: null } })
      expect(typeof body.items[0].outstanding).toBe('string')
      expect(mocks.listInvoices).toHaveBeenCalledWith(expect.objectContaining({
        where: { AND: expect.arrayContaining([invoiceStrictOwnerWhere(userId)]) },
        orderBy: [{ dueDate: 'asc' }, { id: 'asc' }],
      }))
      const json = result.result.content[0].text
      for (const forbidden of ['lineItems', 'payments', 'notes', 'sentTo', 'contactName', 'Jane Doe', 'Foreign Tenant']) expect(json).not.toContain(forbidden)
    })

    it('rejects bad invoice ranges and foreign filter targets before reading', async () => {
      const call = (args: object) => rpcBodyForTool('list_invoices', args)
      expect((await call({ dueFrom: '2026-11-30', dueTo: '2026-11-01' })).result).toMatchObject({
        isError: true, content: [{ text: 'dueFrom must be on or before dueTo.' }],
      })
      expect((await call({ dueFrom: '2025-01-01', dueTo: '2026-01-02' })).result).toMatchObject({
        isError: true, content: [{ text: 'The date range must be at most 366 days.' }],
      })
      mocks.findProject.mockResolvedValue(null)
      expect((await call({ projectId: 'foreign-project' })).result).toMatchObject({
        isError: true, content: [{ text: 'Record not found.' }],
      })
      expect(mocks.listInvoices).not.toHaveBeenCalled()
    })

    it('deduplicates status filters and keeps exact-money strings', async () => {
      mocks.listInvoices.mockResolvedValue([])
      await rpcBodyForTool('list_invoices', { status: ['PAID', 'PAID'] })
      expect(mocks.listInvoices.mock.calls[0][0].where.AND).toContainEqual({ status: { in: ['PAID'] } })
    })

    it('lists bills with unrecorded currency, redacted foreign links and an overdue filter', async () => {
      mocks.listBills.mockResolvedValue([
        billRow(),
        billRow({ id: 'bill-2', status: 'PAID', transaction: { id: 'foreign-tx', account: { userId: 'other' } } }),
      ])
      const result = await rpcBodyForTool('list_bills', { asOf: '2026-11-27', overdueOnly: true })
      const body = JSON.parse(result.result.content[0].text)
      expect(body.items[0]).toEqual({
        id: 'bill-1', billNumber: 'B-19', status: 'RECEIVED', source: 'WORK_ORDER', workOrderId: 'wo-1', projectId: 'project-1',
        vendorId: 'ven-1', vendorName: 'Northwind', amount: '480.00', currency: null, currencyKnown: false,
        issueDate: '2026-11-02', dueDate: '2026-11-10', paidDate: null, overdue: true,
        transaction: { state: 'owned', id: 'tx-1' },
      })
      expect(body.items[1]).toMatchObject({ overdue: false, transaction: { state: 'unavailable', id: null } })
      expect(body.warnings).toEqual(['Bill currency is not recorded; amounts are unaggregated.'])
      const call = mocks.listBills.mock.calls[0][0]
      expect(call.where.AND).toContainEqual(billOwnerWhere(userId))
      expect(call.where.AND).toContainEqual({ status: { in: ['RECEIVED', 'APPROVED'] } })
      expect(call.where.AND).toContainEqual({ dueDate: { not: null, lt: new Date('2026-11-27T00:00:00Z') } })
      expect(result.result.content[0].text).not.toContain('fileUrl')
    })

    it('lists work orders without free text or document links', async () => {
      mocks.listWorkOrders.mockResolvedValue([{
        id: 'wo-1', status: 'ASSIGNED', agreedCost: null,
        scheduledDate: new Date('2026-12-01T00:00:00Z'), completedDate: null,
        createdAt: new Date('2026-11-02T09:00:00Z'), projectId: 'project-1', vendorId: 'ven-1',
        vendor: { id: 'ven-1', name: 'Northwind' }, title: 'Fix', description: 'Unit 4 tenant Jane',
      }])
      const result = await rpcBodyForTool('list_work_orders', {})
      const body = JSON.parse(result.result.content[0].text)
      expect(body.items[0]).toEqual({
        id: 'wo-1', projectId: 'project-1', vendorId: 'ven-1', vendorName: 'Northwind', status: 'ASSIGNED',
        agreedCost: null, currency: null, currencyKnown: false,
        scheduledDate: '2026-12-01', completedDate: null, createdAt: '2026-11-02T09:00:00.000Z',
      })
      expect(mocks.listWorkOrders.mock.calls[0][0].where.AND).toContainEqual(workOrderOwnerWhere(userId))
      expect(result.result.content[0].text).not.toContain('tenant Jane')
      expect(result.result.content[0].text).not.toContain('title')
    })

    it('lists receipt metadata without loading OCR text and redacts foreign links', async () => {
      mocks.listReceipts
        .mockResolvedValueOnce([
          { id: 'rcpt-1', status: 'READY', source: 'UPLOAD', createdAt: new Date('2026-11-20T14:05:00Z'), originalSizeKb: 812,
            mimeType: 'image/jpeg', transaction: { id: 'tx-1', account: { userId } },
            project: { id: 'project-1', userId }, invoiceLineItem: { invoiceId: 'inv-1' } },
          { id: 'rcpt-2', status: 'PROCESSING', source: 'EMAIL', createdAt: new Date('2026-11-21T14:05:00Z'), originalSizeKb: 100,
            mimeType: 'application/pdf', transaction: { id: 'foreign-tx', account: { userId: 'other' } },
            project: { id: 'foreign-project', userId: 'other' }, invoiceLineItem: { invoiceId: 'foreign-inv' } },
        ])
        .mockResolvedValueOnce([{ id: 'rcpt-1' }])
      mocks.listInvoiceLineItems.mockResolvedValue([{ receiptId: 'rcpt-1', invoiceId: 'inv-1' }])

      const result = await rpcBodyForTool('list_receipts', {})
      const body = JSON.parse(result.result.content[0].text)
      expect(body.items[0]).toEqual({
        id: 'rcpt-1', status: 'READY', source: 'UPLOAD', createdAt: '2026-11-20T14:05:00.000Z', sizeKb: 812,
        mimeType: 'image/jpeg', ocrPresent: true,
        transaction: { state: 'owned', id: 'tx-1' }, invoice: { state: 'owned', id: 'inv-1' }, projectId: 'project-1',
      })
      expect(body.items[1]).toMatchObject({
        ocrPresent: false, transaction: { state: 'unavailable', id: null },
        invoice: { state: 'unavailable', id: null }, projectId: null,
      })
      const [main, ocr] = mocks.listReceipts.mock.calls
      expect(main[0].select).not.toHaveProperty('ocrMarkdown')
      expect(main[0].select).not.toHaveProperty('extractedData')
      expect(ocr[0]).toMatchObject({ select: { id: true }, where: { ocrMarkdown: { not: null } } })
      expect(mocks.listInvoiceLineItems).toHaveBeenCalledWith({
        where: { receiptId: { in: ['rcpt-1', 'rcpt-2'] }, invoice: invoiceStrictOwnerWhere(userId) },
        select: { receiptId: true, invoiceId: true },
      })
      expect(result.result.content[0].text).not.toContain('ocrMarkdown')
    })

    it('denies tenants and caller-supplied user IDs across obligations tools', async () => {
      mocks.getUser.mockResolvedValue({ publicMetadata: { role: 'tenant' } })
      for (const name of ['list_invoices', 'list_bills', 'list_work_orders', 'list_receipts']) {
        expect((await rpcBodyForTool(name, {})).result).toMatchObject({
          isError: true, content: [{ text: 'Finance access denied.' }],
        })
      }
      for (const mock of [mocks.listInvoices, mocks.listBills, mocks.listWorkOrders, mocks.listReceipts]) expect(mock).not.toHaveBeenCalled()

      mocks.getUser.mockResolvedValue({ publicMetadata: {} })
      await rpcBodyForTool('list_invoices', { userId: 'another-user' })
      expect(mocks.listInvoices).not.toHaveBeenCalled()
    })
  })

  describe('studio reads', () => {
    beforeEach(() => vi.stubEnv('MCP_STUDIO_READS_ENABLED', '1'))

    const jobRow = (overrides: Record<string, unknown> = {}) => ({
      id: 'job-1', name: 'Website build', description: 'Full redesign for Acme',
      status: 'ACTIVE', budgetAmount: money('12000.00'),
      startDate: new Date('2026-01-05T00:00:00Z'), endDate: null,
      billingType: null, defaultRate: money('95.00'),
      createdAt: new Date('2026-01-01T10:00:00Z'), updatedAt: new Date('2026-02-01T10:00:00Z'),
      clientProfileId: 'cp-1',
      clientProfile: { projectId: 'project-1', company: 'Acme Ltd', project: { name: 'Acme retainer' } },
      ...overrides,
    })

    const timeRow = (overrides: Record<string, unknown> = {}) => ({
      id: 'te-1', date: new Date('2026-11-20T00:00:00Z'), minutes: 90, description: 'Design review',
      billable: true, rate: money('95.00'), projectId: 'project-1', jobId: 'job-1',
      createdAt: new Date('2026-11-20T17:00:00Z'), updatedAt: new Date('2026-11-20T17:00:00Z'),
      job: { id: 'job-1', name: 'Website build', clientProfile: { project: { userId } } },
      ...overrides,
    })

    const quoteRow = (overrides: Record<string, unknown> = {}) => ({
      id: 'quote-1', quoteNumber: 'Q-001', title: 'Phase 1', status: 'SENT', version: 2, currency: 'EUR',
      validUntil: new Date('2026-12-15T00:00:00Z'), totalQuoted: money('5000.00'),
      sentAt: new Date('2026-11-01T09:00:00Z'), signedAt: null, isAmendment: false,
      createdAt: new Date('2026-10-28T09:00:00Z'), updatedAt: new Date('2026-11-01T09:00:00Z'),
      jobId: 'job-1', clientProfileId: 'cp-1',
      job: { id: 'job-1', name: 'Website build' },
      clientProfile: { projectId: 'project-1', project: { name: 'Acme retainer' } },
      ...overrides,
    })

    async function toolNames() {
      const body = await rpcBody(await rpc('tools/list'))
      return body.result.tools as { name: string; annotations: { readOnlyHint: boolean } }[]
    }

    it('is absent unless the flag is exactly 1 and is always read-only', async () => {
      const on = await toolNames()
      for (const name of ['list_jobs', 'get_job', 'list_time_entries', 'list_quotes', 'get_quote']) {
        expect(on.map(tool => tool.name)).toContain(name)
        expect(on.find(tool => tool.name === name)!.annotations.readOnlyHint).toBe(true)
      }

      vi.stubEnv('MCP_STUDIO_READS_ENABLED', undefined)
      const off = (await toolNames()).map(tool => tool.name)
      expect(off).toHaveLength(24)
      expect(off).not.toContain('list_jobs')

      vi.stubEnv('MCP_STUDIO_READS_ENABLED', 'true')
      expect((await toolNames()).map(tool => tool.name)).not.toContain('list_jobs')
    })

    it('lists owned jobs without contact details or description', async () => {
      mocks.listJobs.mockResolvedValue([jobRow()])
      mocks.findProject.mockResolvedValue({ id: 'project-1' })
      const result = await rpcBodyForTool('list_jobs', { status: ['ACTIVE', 'ACTIVE'], projectId: 'project-1' })
      const body = JSON.parse(result.result.content[0].text)
      expect(body.items[0]).toEqual({
        id: 'job-1', name: 'Website build', status: 'ACTIVE',
        projectId: 'project-1', projectName: 'Acme retainer', clientProfileId: 'cp-1', clientName: 'Acme Ltd',
        budgetAmount: '12000.00', startDate: '2026-01-05', endDate: null,
        billingType: null, defaultRate: '95.00',
        createdAt: '2026-01-01T10:00:00.000Z', updatedAt: '2026-02-01T10:00:00.000Z',
      })
      const call = mocks.listJobs.mock.calls[0][0]
      expect(call.where.AND).toContainEqual(jobOwnerWhere(userId))
      expect(call.where.AND).toContainEqual({ status: { in: ['ACTIVE'] } })
      expect(call.orderBy).toEqual([{ createdAt: 'desc' }, { id: 'asc' }])
      expect(mocks.findProject).toHaveBeenCalledWith({ where: { id: 'project-1', userId }, select: { id: true } })
      for (const forbidden of ['contactName', 'email', 'phone', 'address', 'Full redesign']) {
        expect(result.result.content[0].text).not.toContain(forbidden)
      }
    })

    it('gets one job with its description and hides missing or foreign IDs', async () => {
      mocks.findJob.mockResolvedValueOnce(jobRow())
      const owned = await rpcBodyForTool('get_job', { id: 'job-1' })
      expect(JSON.parse(owned.result.content[0].text)).toMatchObject({ id: 'job-1', description: 'Full redesign for Acme' })
      expect(mocks.findJob).toHaveBeenCalledWith({ where: { id: 'job-1', ...jobOwnerWhere(userId) }, select: expect.any(Object) })

      for (const id of ['missing-job', 'foreign-job']) {
        mocks.findJob.mockResolvedValueOnce(null)
        expect((await rpcBodyForTool('get_job', { id })).result).toMatchObject({
          isError: true, content: [{ text: 'Record not found.' }],
        })
      }
    })

    it('lists owned time entries, redacting a foreign job link and keeping exact money', async () => {
      mocks.listTimeEntries.mockResolvedValue([
        timeRow(),
        timeRow({
          id: 'te-2', jobId: 'foreign-job', rate: null,
          job: { id: 'foreign-job', name: 'Secret job', clientProfile: { project: { userId: 'other' } } },
        }),
      ])
      mocks.findProject.mockResolvedValue({ id: 'project-1' })
      mocks.findJob.mockResolvedValue({ id: 'job-1' })
      const result = await rpcBodyForTool('list_time_entries', {
        dateFrom: '2026-11-01', dateTo: '2026-11-30', jobId: 'job-1', projectId: 'project-1', billable: true,
      })
      const body = JSON.parse(result.result.content[0].text)
      expect(body.items[0]).toEqual({
        id: 'te-1', date: '2026-11-20', minutes: 90, description: 'Design review', billable: true,
        rate: '95.00', projectId: 'project-1', jobId: 'job-1', jobName: 'Website build',
        createdAt: '2026-11-20T17:00:00.000Z', updatedAt: '2026-11-20T17:00:00.000Z',
      })
      expect(body.items[1]).toMatchObject({ rate: null, jobId: null, jobName: null, projectId: 'project-1' })
      const call = mocks.listTimeEntries.mock.calls[0][0]
      expect(call.where.AND).toContainEqual({ userId, project: { userId } })
      expect(call.where.AND).toContainEqual({ date: { gte: new Date('2026-11-01T00:00:00Z'), lte: new Date('2026-11-30T23:59:59.999Z') } })
      expect(call.orderBy).toEqual([{ date: 'desc' }, { id: 'asc' }])
      expect(result.result.content[0].text).not.toContain('Secret job')
    })

    it('rejects bad time ranges and foreign filters before querying', async () => {
      expect((await rpcBodyForTool('list_time_entries', { dateFrom: '2026-11-30', dateTo: '2026-11-01' })).result)
        .toMatchObject({ isError: true, content: [{ text: 'dateFrom must be on or before dateTo.' }] })
      expect((await rpcBodyForTool('list_time_entries', { dateFrom: '2025-01-01', dateTo: '2026-01-02' })).result)
        .toMatchObject({ isError: true, content: [{ text: 'The date range must be at most 366 days.' }] })

      mocks.findProject.mockResolvedValue(null)
      mocks.findJob.mockResolvedValue(null)
      expect((await rpcBodyForTool('list_time_entries', { projectId: 'foreign-project' })).result)
        .toMatchObject({ isError: true, content: [{ text: 'Record not found.' }] })
      expect((await rpcBodyForTool('list_time_entries', { jobId: 'foreign-job' })).result)
        .toMatchObject({ isError: true, content: [{ text: 'Record not found.' }] })
      expect(mocks.listTimeEntries).not.toHaveBeenCalled()
    })

    it('lists quotes with client-facing totals only and both ownership paths', async () => {
      mocks.listQuotes.mockResolvedValue([quoteRow({
        totalCost: money('2500.00'), overrides: { secret: true },
      })])
      mocks.findProject.mockResolvedValue({ id: 'project-1' })
      mocks.findJob.mockResolvedValue({ id: 'job-1' })
      const result = await rpcBodyForTool('list_quotes', { status: ['SENT'], projectId: 'project-1', currency: 'EUR' })
      const body = JSON.parse(result.result.content[0].text)
      expect(body.items[0]).toEqual({
        id: 'quote-1', quoteNumber: 'Q-001', title: 'Phase 1', status: 'SENT', version: 2, currency: 'EUR',
        validUntil: '2026-12-15', totalQuoted: '5000.00',
        sentAt: '2026-11-01T09:00:00.000Z', signedAt: null, isAmendment: false,
        jobId: 'job-1', jobName: 'Website build', clientProfileId: 'cp-1',
        projectId: 'project-1', projectName: 'Acme retainer',
        createdAt: '2026-10-28T09:00:00.000Z', updatedAt: '2026-11-01T09:00:00.000Z',
      })
      const call = mocks.listQuotes.mock.calls[0][0]
      expect(call.where.AND).toContainEqual(quoteOwnerWhere(userId))
      expect(call.where.AND).toContainEqual({ status: { in: ['SENT'] } })
      expect(call.orderBy).toEqual([{ createdAt: 'desc' }, { id: 'asc' }])
      for (const forbidden of ['totalCost', 'costRate', 'internalNotes', 'riskLevel', 'marginPercent', 'priceManual', 'overrides']) {
        expect(result.result.content[0].text).not.toContain(forbidden)
      }
    })

    it('returns quote sections and client-facing line items without internal costing', async () => {
      mocks.findQuote.mockResolvedValueOnce({
        ...quoteRow(),
        sections: [{
          id: 'sec-1', name: 'Discovery', sortOrder: 0,
          items: [
            { id: 'item-1', description: 'Workshop', quantity: money('2'), unit: 'day', unitPrice: money('1000.00'),
              isOptional: false, sortOrder: 0, costRate: money('400.00'), internalNotes: 'partner rate',
              riskLevel: 'low', marginPercent: money('60'), priceManual: true, tags: ['design'] },
          ],
        }],
      })
      const result = await rpcBodyForTool('get_quote', { id: 'quote-1' })
      const body = JSON.parse(result.result.content[0].text)
      expect(body.sections).toEqual([{
        id: 'sec-1', name: 'Discovery', sortOrder: 0,
        items: [{ id: 'item-1', description: 'Workshop', quantity: '2', unit: 'day', unitPrice: '1000.00',
          isOptional: false, sortOrder: 0 }],
      }])
      for (const forbidden of ['costRate', 'internalNotes', 'riskLevel', 'marginPercent', 'priceManual', 'partner rate']) {
        expect(result.result.content[0].text).not.toContain(forbidden)
      }

      mocks.findQuote.mockResolvedValueOnce(null)
      expect((await rpcBodyForTool('get_quote', { id: 'foreign-quote' })).result).toMatchObject({
        isError: true, content: [{ text: 'Record not found.' }],
      })
    })

    it('denies tenants and never accepts a caller-supplied user ID', async () => {
      mocks.getUser.mockResolvedValue({ publicMetadata: { role: 'tenant' } })
      for (const [name, args] of [
        ['list_jobs', {}], ['get_job', { id: 'job-1' }], ['list_time_entries', {}],
        ['list_quotes', {}], ['get_quote', { id: 'quote-1' }],
      ] as const) {
        expect((await rpcBodyForTool(name, args)).result).toMatchObject({
          isError: true, content: [{ text: 'Finance access denied.' }],
        })
      }
      for (const mock of [mocks.listJobs, mocks.findJob, mocks.listTimeEntries, mocks.listQuotes, mocks.findQuote]) {
        expect(mock).not.toHaveBeenCalled()
      }

      mocks.getUser.mockResolvedValue({ publicMetadata: {} })
      await rpcBodyForTool('list_jobs', { userId: 'another-user' })
      expect(mocks.listJobs).not.toHaveBeenCalled()
    })
  })
})
