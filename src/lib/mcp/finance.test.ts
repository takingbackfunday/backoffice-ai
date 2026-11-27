import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { generateKeyPairSync, sign } from 'node:crypto'
import { createRequire } from 'node:module'
import { POST } from '@/app/mcp/route'
import { GET as getResourceMetadata } from '@/app/.well-known/oauth-protected-resource/mcp/route'
import { GET as getAuthorizationMetadata } from '@/app/.well-known/oauth-authorization-server/route'
import { money } from '@/lib/money'
import { FINANCE_READ, FINANCE_WRITE } from './finance-access'
import { transactionFilter } from './finance-data'

const mocks = vi.hoisted(() => ({
  authenticateRequest: vi.fn(), verifyOpaque: vi.fn(), getUser: vi.fn(), listAccounts: vi.fn(),
  findAccount: vi.fn(), findCategory: vi.fn(), createTransaction: vi.fn(), updateTransaction: vi.fn(),
  listTransactions: vi.fn(), groupTransactions: vi.fn(),
}))
vi.mock('@clerk/nextjs/server', () => ({ clerkClient: async () => ({
  authenticateRequest: mocks.authenticateRequest, users: { getUser: mocks.getUser },
  idPOAuthAccessToken: { verify: mocks.verifyOpaque },
}) }))
vi.mock('@/lib/prisma', () => ({ prisma: {
  account: { findMany: mocks.listAccounts, findFirst: mocks.findAccount },
  category: { findFirst: mocks.findCategory }, transaction: {
    create: mocks.createTransaction, update: mocks.updateTransaction,
    findMany: mocks.listTransactions, groupBy: mocks.groupTransactions,
  },
} }))

const endpoint = 'https://backoffice.cv/mcp'
const issuer = 'https://clerk.backoffice.cv'
const resourceMetadataUrl = 'https://backoffice.cv/.well-known/oauth-protected-resource/mcp'
const userId = 'user_finance_owner'
const project = { id: 'project-1', name: 'Main Street', userId }
const transaction = { id: 'tx', date: new Date('2026-11-26'), amount: money('-2.10'), account: { currency: 'EUR' } }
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

describe('finance MCP', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    vi.stubEnv('MCP_RESOURCE_URL', endpoint)
    vi.stubEnv('NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY', publishableKey)
    mocks.authenticateRequest.mockImplementation(clerk.authenticateRequest)
    grant(FINANCE_READ)
    mocks.getUser.mockResolvedValue({ publicMetadata: {} })
    mocks.listAccounts.mockResolvedValue([])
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
      return [{ id: `account_${where.userId}` }]
    })
    const tokens = users.map(sub => signedToken({ sub }))
    const checkCall = async (index: number, id: number) => {
      const response = await rpc('tools/call', call, { id, token: tokens[index] })
      expect(response.status).toBe(200)
      expect(response.headers.get('mcp-session-id')).toBeNull()
      const reply = await rpcBody(response)
      expect(reply.id).toBe(id)
      expect(JSON.parse(reply.result.content[0].text).items).toEqual([{ id: `account_${users[index]}` }])
    }
    await checkCall(0, 11)
    await Promise.all([checkCall(0, 12), checkCall(1, 13), checkCall(0, 14)])
    await checkCall(1, 15)
  })

  it('negotiates legacy MCP and advertises strict finance-only tools', async () => {
    const init = await rpcBody(await rpc('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test', version: '1' } }))
    expect(init.result.serverInfo.name).toBe('backoffice-finance')
    const listed = await rpcBody(await rpc('tools/list'))
    const tools = listed.result.tools as { name: string; inputSchema: Record<string, unknown> }[]
    expect(tools.some(x => /workspace|project|invoice|property|freelance/.test(x.name))).toBe(false)
    expect(tools.find(x => x.name === 'create_transaction')?.inputSchema).toMatchObject({ required: expect.arrayContaining(['amount', 'accountId']) })
    expect(mocks.authenticateRequest).toHaveBeenCalledWith(expect.any(Request), { acceptsToken: 'oauth_token', audience: endpoint })
  })

  it('gets the owner from the token, and rejects a supplied user ID', async () => {
    const ok = await rpcBody(await rpc('tools/call', { name: 'list_accounts', arguments: {} }))
    expect(ok.result.isError).not.toBe(true)
    expect(mocks.listAccounts).toHaveBeenCalledWith(expect.objectContaining({ where: { userId }, take: 26 }))
    mocks.listAccounts.mockClear()
    await rpcBody(await rpc('tools/call', { name: 'list_accounts', arguments: { userId: 'another-user' } }))
    expect(mocks.listAccounts).not.toHaveBeenCalled()
  })

  it('requires additional consent for writes and denies tenant users', async () => {
    const call = { name: 'create_transaction', arguments: { accountId: 'acc', date: '2026-11-26', amount: '-2.10', description: 'Coffee' } }
    const denied = await rpc('tools/call', call)
    expect(denied.status).toBe(403)
    expect(denied.headers.get('www-authenticate')).toContain(FINANCE_WRITE)
    grant(FINANCE_READ, FINANCE_WRITE)
    mocks.getUser.mockResolvedValue({ publicMetadata: { role: 'tenant' } })
    const tenant = await rpcBody(await rpc('tools/call', call))
    expect(tenant.result.isError).toBe(true)
    expect(mocks.findAccount).not.toHaveBeenCalled()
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
    grant(FINANCE_READ, FINANCE_WRITE)
    mocks.findAccount.mockResolvedValue({ id: 'acc' })
    mocks.createTransaction.mockResolvedValue(transaction)
    const result = await rpcBody(await rpc('tools/call', { name: 'create_transaction', arguments: {
      accountId: 'acc', date: '2026-11-26', amount: '-2.10', description: 'Coffee',
    } }))
    expect(mocks.findAccount).toHaveBeenCalledWith(expect.objectContaining({ where: { userId, id: 'acc' } }))
    expect(mocks.createTransaction).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ accountId: 'acc', amount: '-2.10' }) }))
    expect(JSON.parse(result.result.content[0].text)).toEqual({
      id: 'tx', date: '2026-11-26', amount: '-2.10', currency: 'EUR', projectId: null, projectName: null,
    })
  })

  it('returns project metadata after editing an assigned transaction', async () => {
    grant(FINANCE_READ, FINANCE_WRITE)
    mocks.updateTransaction.mockResolvedValue({ ...transaction, workspace: project })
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
      where: { id: 'other-tx', AND: expect.objectContaining({ account: { userId } }) },
    }))
  })

  it('includes workspace transactions while excluding invoice and bill data, with inclusive UTC dates', () => {
    const filter = transactionFilter(userId, { dateFrom: '2026-11-01', dateTo: '2026-11-30' })
    expect(filter).toMatchObject({
      account: { userId }, bill: null, invoicePayment: null, invoicePaymentSuggestions: { none: {} },
      date: { gte: new Date('2026-11-01T00:00:00Z'), lte: new Date('2026-11-30T23:59:59.999Z') },
    })
    expect(filter).not.toHaveProperty('workspaceId')
    expect(() => transactionFilter(userId, { dateFrom: '2026-12-01', dateTo: '2026-11-30' })).toThrow()
  })

  it('lists project metadata only for projects owned by the signed-in user', async () => {
    mocks.listTransactions.mockResolvedValue([
      { ...transaction, workspace: project },
      { ...transaction, id: 'unassigned', workspace: null },
      { ...transaction, id: 'foreign-link', workspace: { id: 'other-project', name: 'Private', userId: 'other-user' } },
    ])
    const result = await rpcBody(await rpc('tools/call', { name: 'list_transactions', arguments: {} }))
    expect(JSON.parse(result.result.content[0].text)).toEqual({ nextPage: null, items: [
      { id: 'tx', date: '2026-11-26', amount: '-2.10', currency: 'EUR', projectId: project.id, projectName: project.name },
      { id: 'unassigned', date: '2026-11-26', amount: '-2.10', currency: 'EUR', projectId: null, projectName: null },
      { id: 'foreign-link', date: '2026-11-26', amount: '-2.10', currency: 'EUR', projectId: null, projectName: null },
    ] })
    expect(mocks.listTransactions.mock.calls[0][0].where).not.toHaveProperty('workspaceId')
  })

  it.each([project.id, null])('applies projectId %s to lists and both summary aggregations', async projectId => {
    mocks.listTransactions.mockResolvedValue([])
    mocks.listAccounts.mockResolvedValue([{ id: 'acc', currency: 'EUR' }])
    mocks.groupTransactions.mockResolvedValueOnce([]).mockResolvedValueOnce([
      { accountId: 'acc', _sum: { amount: money('-2.10') }, _count: { _all: 1 } },
    ])
    const dates = { dateFrom: '2026-11-01', dateTo: '2026-11-30' }
    const args = { ...dates, projectId, accountId: 'acc' }
    const list = await rpcBody(await rpc('tools/call', { name: 'list_transactions', arguments: args }))
    const summary = await rpcBody(await rpc('tools/call', { name: 'summarize_transactions', arguments: args }))
    expect(JSON.parse(list.result.content[0].text)).toEqual({ items: [], nextPage: null })
    expect(JSON.parse(summary.result.content[0].text)).toEqual({ ...dates, currencies: [
      { currency: 'EUR', inflow: '0.00', outflow: '2.10', net: '-2.10', count: 1 },
    ] })
    const where = {
      account: { userId }, accountId: 'acc', workspaceId: projectId,
      ...(projectId ? { workspace: { userId } } : {}),
      bill: null, invoicePayment: null, invoicePaymentSuggestions: { none: {} },
    }
    expect(mocks.listTransactions).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining(where) }))
    expect(mocks.groupTransactions).toHaveBeenCalledTimes(2)
    for (const amount of [{ gte: 0 }, { lt: 0 }]) {
      expect(mocks.groupTransactions).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ ...where, amount }) }))
    }
  })
})
