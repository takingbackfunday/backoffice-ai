import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { POST } from '@/app/mcp/route'
import { money } from '@/lib/money'
import { FINANCE_READ, FINANCE_WRITE } from './finance-access'
import { transactionFilter } from './finance-data'

const mocks = vi.hoisted(() => ({
  authenticateRequest: vi.fn(), getUser: vi.fn(), listAccounts: vi.fn(),
  findAccount: vi.fn(), findCategory: vi.fn(), createTransaction: vi.fn(), updateTransaction: vi.fn(),
}))
vi.mock('@clerk/nextjs/server', () => ({ clerkClient: async () => ({
  authenticateRequest: mocks.authenticateRequest, users: { getUser: mocks.getUser },
}) }))
vi.mock('@/lib/prisma', () => ({ prisma: {
  account: { findMany: mocks.listAccounts, findFirst: mocks.findAccount },
  category: { findFirst: mocks.findCategory }, transaction: { create: mocks.createTransaction, update: mocks.updateTransaction },
} }))

const endpoint = 'https://backoffice.example/mcp'
const userId = 'user_finance_owner'

function rpc(method: string, params?: object, { token = true, origin }: { token?: boolean; origin?: string } = {}) {
  return POST(new Request(endpoint, {
    method: 'POST',
    headers: {
      'content-type': 'application/json', accept: 'application/json, text/event-stream',
      'mcp-protocol-version': '2025-11-25',
      ...(token ? { authorization: 'Bearer test-token' } : {}), ...(origin ? { origin } : {}),
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  }))
}

function grant(...scopes: string[]) {
  mocks.authenticateRequest.mockResolvedValue({
    isAuthenticated: true, token: 'test-token', toAuth: () => ({
      isAuthenticated: true, tokenType: 'oauth_token', id: 'token-id', subject: userId, userId,
      clientId: 'test-client', scopes, getToken: async () => 'test-token',
    }),
  })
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
    grant(FINANCE_READ)
    mocks.getUser.mockResolvedValue({ publicMetadata: {} })
    mocks.listAccounts.mockResolvedValue([])
  })
  afterEach(() => vi.unstubAllEnvs())

  it('is disabled by default', async () => {
    vi.stubEnv('MCP_RESOURCE_URL', undefined)
    expect((await rpc('tools/list')).status).toBe(404)
  })

  it('challenges anonymous clients and rejects foreign origins', async () => {
    const response = await rpc('tools/list', undefined, { token: false })
    expect(response.status).toBe(401)
    expect(response.headers.get('www-authenticate')).toContain(`${endpoint.replace('/mcp', '')}/.well-known/oauth-protected-resource/mcp`)
    expect((await rpc('tools/list', undefined, { origin: 'https://other.example' })).status).toBe(403)
    expect(mocks.authenticateRequest).not.toHaveBeenCalled()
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
    mocks.createTransaction.mockResolvedValue({ id: 'tx', date: new Date('2026-11-26'), amount: money('-2.10'), account: { currency: 'EUR' } })
    const result = await rpcBody(await rpc('tools/call', { name: 'create_transaction', arguments: {
      accountId: 'acc', date: '2026-11-26', amount: '-2.10', description: 'Coffee',
    } }))
    expect(mocks.findAccount).toHaveBeenCalledWith(expect.objectContaining({ where: { userId, id: 'acc' } }))
    expect(mocks.createTransaction).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ accountId: 'acc', amount: '-2.10' }) }))
    expect(JSON.parse(result.result.content[0].text)).toEqual({ id: 'tx', date: '2026-11-26', amount: '-2.10', currency: 'EUR' })
  })

  it('scopes transaction edits in the write itself and obscures unavailable IDs', async () => {
    grant(FINANCE_READ, FINANCE_WRITE)
    mocks.updateTransaction.mockRejectedValue({ code: 'P2025' })
    const result = await rpcBody(await rpc('tools/call', { name: 'update_transaction', arguments: {
      id: 'other-tx', changes: { notes: 'Updated' },
    } }))
    expect(result.result).toMatchObject({ isError: true, content: [{ text: 'Record not found.' }] })
    expect(mocks.updateTransaction).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'other-tx', AND: expect.objectContaining({ account: { userId }, workspaceId: null }) },
    }))
  })

  it('excludes workspace, invoice and bill data, with inclusive UTC dates', () => {
    expect(transactionFilter(userId, { dateFrom: '2026-11-01', dateTo: '2026-11-30' })).toMatchObject({
      account: { userId }, workspaceId: null, bill: null, invoicePayment: null, invoicePaymentSuggestions: { none: {} },
      date: { gte: new Date('2026-11-01T00:00:00Z'), lte: new Date('2026-11-30T23:59:59.999Z') },
    })
    expect(() => transactionFilter(userId, { dateFrom: '2026-12-01', dateTo: '2026-11-30' })).toThrow()
  })
})
