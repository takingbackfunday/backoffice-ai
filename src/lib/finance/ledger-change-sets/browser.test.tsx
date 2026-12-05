import { renderToStaticMarkup } from 'react-dom/server'
import { NextRequest, type NextFetchEvent } from 'next/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { POST as apply } from '@/app/api/finance/change-sets/[id]/apply/route'
import { POST as discard } from '@/app/api/finance/change-sets/[id]/discard/route'
import { POST as proposeAttribution } from '@/app/api/finance/attribution/proposals/route'
import Page from '@/app/transactions/change-sets/[id]/page'
import middleware from '@/middleware'
import { LedgerChangeSetError, type SnapshotRow } from './policy'

const mocks = vi.hoisted(() => ({
  auth: vi.fn(), getUser: vi.fn(), review: vi.fn(), resolve: vi.fn(), propose: vi.fn(), protect: vi.fn(), middlewareAuth: vi.fn(),
}))
vi.mock('@clerk/nextjs/server', () => ({
  auth: mocks.auth,
  clerkClient: async () => ({ users: { getUser: mocks.getUser } }),
  createRouteMatcher: () => () => false,
  clerkMiddleware: (handler: (auth: typeof mocks.middlewareAuth, request: NextRequest) => unknown) => (
    (request: NextRequest) => handler(Object.assign(mocks.middlewareAuth, { protect: mocks.protect }), request)
  ),
}))
vi.mock('@/lib/finance/ledger-change-sets/server', () => ({ changeSets: { review: mocks.review, resolve: mocks.resolve, proposeAttribution: mocks.propose } }))

const id = '12345678-abcd-4333-8444-1234567890ab'
const origin = 'https://review.example'
const reviewVersion = 'a'.repeat(64)
const userId = 'user_owner'
const params = Promise.resolve({ id })
const summary = { id, status: 'pending', selectedCount: 3, changedCount: 2, createdAt: '2026-11-28T10:00:00.000Z',
  expiresAt: '2026-11-28T10:30:00.000Z', resolvedAt: null, reviewPath: `/transactions/change-sets/${id}` }
const row: SnapshotRow = {
  id: 'txn-a', accountId: 'test-acct', accountName: '<img src=x>', currency: 'EUR', date: '2026-08-01T10:00:00.000Z', amount: '-10.15',
  before: { categoryId: null, legacyCategory: '  ', workspaceId: null, categoryName: null, projectName: null },
  after: { categoryId: 'current-category', legacyCategory: null, workspaceId: 'other-project', categoryName: 'Travel', projectName: '<b>Project</b>' },
  fingerprint: 'f'.repeat(64),
}
const rows = [row, { ...row, id: 'txn-b', amount: '45.00', currency: 'USD' }]

function post(action: 'apply' | 'discard' = 'apply', { headers, body, targetId = id }: {
  headers?: Record<string, string | null>; body?: string; targetId?: string
} = {}) {
  const all = new Headers({ cookie: '__session=browser-fixture', origin, 'content-type': 'application/json; charset=utf-8' })
  for (const [key, value] of Object.entries(headers ?? {})) {
    if (value === null) all.delete(key)
    else all.set(key, value)
  }
  return (action === 'apply' ? apply : discard)(new Request(`${origin}/api/finance/change-sets/${targetId}/${action}`, {
    method: 'POST', headers: all, body: body ?? JSON.stringify({ reviewVersion }),
  }), { params: Promise.resolve({ id: targetId }) })
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.stubEnv('MCP_RESOURCE_URL', `${origin}/mcp`)
  vi.stubEnv('MCP_FINANCE_CHANGE_SETS_ENABLED', '1')
  mocks.auth.mockResolvedValue({ userId, sessionId: 'sess_owner' })
  mocks.middlewareAuth.mockResolvedValue({ userId, sessionClaims: {} })
  mocks.getUser.mockResolvedValue({ publicMetadata: {} })
  mocks.review.mockResolvedValue({ summary, reviewVersion, rows, isStale: false })
})
afterEach(() => vi.unstubAllEnvs())

describe('owner action routes', () => {
  it('only stages a strict attribution request, from the configured same-origin cookie session', async () => {
    const args = { requestId: id, year: 2026, assignments: [{ transactionId: row.id, targetWorkspaceId: 'property' }] }
    const stage = (headers: Record<string, string> = {}, input: unknown = args) => proposeAttribution(new Request(`${origin}/api/finance/attribution/proposals`, {
      method: 'POST', headers: { origin, cookie: '__session=fixture', 'content-type': 'application/json', ...headers }, body: JSON.stringify(input),
    }), undefined)
    vi.stubEnv('CLOSE_VELOCITY_ENABLED', undefined)
    expect((await stage()).status).toBe(404)
    vi.stubEnv('CLOSE_VELOCITY_ENABLED', '1')
    expect((await stage({ authorization: 'Bearer fixture' })).status).toBe(401)
    expect((await stage({ origin: 'https://elsewhere.example' })).status).toBe(403)
    expect((await stage({}, { ...args, confirmed: true })).status).toBe(400)
    expect(mocks.propose).not.toHaveBeenCalled()
    mocks.propose.mockResolvedValue(summary)
    expect((await stage()).status).toBe(200)
    expect(mocks.propose).toHaveBeenCalledWith(userId, args)
    expect(mocks.resolve).not.toHaveBeenCalled()
  })
  it.each(['apply', 'discard'] as const)('accepts only the reviewed digest and server-derived actor for %s', async action => {
    const data = { ...summary, status: action === 'apply' ? 'applied' : 'discarded', resolvedAt: summary.createdAt }
    mocks.resolve.mockResolvedValue(data)
    const response = await post(action)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ data, error: null })
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    expect(mocks.auth).toHaveBeenCalledWith({ acceptsToken: 'session_token' })
    expect(mocks.getUser).toHaveBeenCalledWith(userId)
    expect(mocks.resolve).toHaveBeenCalledWith(userId, id, reviewVersion, action)
  })

  it('rejects missing session or cookies and rejects any Authorization header, even with a session', async () => {
    mocks.auth.mockResolvedValueOnce({ userId: null, sessionId: null })
    expect((await post()).status).toBe(401)
    expect((await post('discard', { headers: { cookie: null } })).status).toBe(401)
    for (const authorization of ['', 'Bearer clerk-oauth-fixture', 'Bearer clerk-session-fixture']) {
      const response = await post('apply', { headers: { authorization } })
      expect(response.status).toBe(401)
      expect(response.headers.get('cache-control')).toBe('no-store')
    }
    expect(mocks.auth).toHaveBeenCalledTimes(1)
    expect(mocks.resolve).not.toHaveBeenCalled()
  })

  it('checks exact configured Origin, not reflected host headers, and denies the current tenant role', async () => {
    for (const bad of [null, 'null', 'http://review.example', 'https://evil.example', `${origin}/`]) {
      const response = await post('apply', { headers: { origin: bad, host: 'evil.example', 'x-forwarded-host': 'evil.example' } })
      expect(response.status).toBe(403)
    }
    expect(mocks.getUser).not.toHaveBeenCalled()
    mocks.getUser.mockResolvedValue({ publicMetadata: { role: 'tenant' } })
    expect((await post('discard')).status).toBe(403)
    expect(mocks.resolve).not.toHaveBeenCalled()
  })

  it('requires JSON and a strict body, and rejects invalid proposal IDs', async () => {
    for (const contentType of [null, 'text/plain', 'application/jsonx']) {
      expect((await post('apply', { headers: { 'content-type': contentType } })).status).toBe(400)
    }
    for (const body of ['{', 'null', '{}', '[]', '{"reviewVersion":"bad"}', JSON.stringify({ reviewVersion, userId }),
      JSON.stringify({ reviewVersion, confirmed: true }), JSON.stringify({ reviewVersion, changes: { categoryId: 'another' } })]) {
      expect((await post('apply', { body })).status).toBe(400)
    }
    expect((await post('apply', { targetId: 'not-a-valid-id' })).status).toBe(404)
    expect(mocks.resolve).not.toHaveBeenCalled()
  })

  it.each([404, 409, 410, 503] as const)('exposes only the sanitized service error and no-store for %s', async status => {
    mocks.resolve.mockRejectedValue(new LedgerChangeSetError(status, 'Generic service error.'))
    const response = await post()
    expect(response.status).toBe(status)
    expect(await response.json()).toEqual({ data: null, error: 'Generic service error.' })
    expect(response.headers.get('cache-control')).toBe('no-store')
  })

  it('does not read the new table when disabled or missing a valid resource URL', async () => {
    vi.stubEnv('MCP_FINANCE_CHANGE_SETS_ENABLED', 'true')
    expect((await post()).status).toBe(404)
    vi.stubEnv('MCP_FINANCE_CHANGE_SETS_ENABLED', '1')
    for (const value of [undefined, 'http://review.example/mcp', `${origin}/not-mcp`]) {
      vi.stubEnv('MCP_RESOURCE_URL', value)
      expect((await post()).status).toBe(404)
    }
    expect(mocks.resolve).not.toHaveBeenCalled()
  })

  it('allows an explicitly configured loopback HTTP origin but rejects Clerk backend failure safely', async () => {
    vi.stubEnv('MCP_RESOURCE_URL', 'http://127.0.0.1:3000/mcp')
    mocks.resolve.mockResolvedValue(summary)
    const loopback = { headers: { origin: 'http://127.0.0.1:3000' } }
    expect((await post('apply', loopback)).status).toBe(200)
    mocks.getUser.mockRejectedValue(Error('private Clerk detail'))
    const failed = await post('apply', loopback)
    expect(failed.status).toBe(503)
    expect(await failed.text()).not.toContain('private Clerk detail')
    expect(mocks.resolve).toHaveBeenCalledTimes(1)
  })
})

describe('review page', () => {
  it('groups v2 review rows by target and makes the project-only scope explicit', async () => {
    vi.stubEnv('CLOSE_VELOCITY_ENABLED', '1')
    mocks.review.mockResolvedValue({ summary, reviewVersion, rows, isStale: false,
      groups: [{ project: { id: 'p1', name: 'Maple' }, rows: [{ ...rows[0], confidence: 'HIGH', evidence: ['Memo match.'] }] },
        { project: { id: 'p2', name: 'Oakview' }, rows: [{ ...rows[1], confidence: 'MEDIUM', evidence: ['Payee history.'] }] }],
    })
    const markup = renderToStaticMarkup(await Page({ params }))
    for (const text of ['To Maple', 'To Oakview', 'Memo match.', 'Payee history.', 'invoice matching does not run']) expect(markup).toContain(text)
    expect(markup).not.toContain('Category after')
    expect(mocks.resolve).not.toHaveBeenCalled()
  })
  it('renders every changed row as text, discloses the whole decision and does not apply on GET', async () => {
    const markup = renderToStaticMarkup(await Page({ params }))
    for (const part of ['txn-a', 'txn-b', '-10.15 EUR', '45.00 USD', '3 selected', '2 changed', '1 unchanged', 'Legacy:',
      '&lt;img src=x&gt;', '&lt;b&gt;Project&lt;/b&gt;', '2026-11-28T10:30:00.000Z', 'no automatic undo', 'Approve and apply', 'Discard']) {
      expect(markup).toContain(part)
    }
    expect(markup).not.toContain('<img src=x>')
    expect(mocks.review).toHaveBeenCalledWith(userId, id)
    expect(mocks.resolve).not.toHaveBeenCalled()
  })

  it('removes approval for a stale review and removes both actions for the terminal receipt', async () => {
    mocks.review.mockResolvedValueOnce({ summary, reviewVersion, rows, isStale: true })
    const stale = renderToStaticMarkup(await Page({ params }))
    expect(stale).toContain('review is stale')
    expect(stale).not.toContain('Approve and apply')
    expect(stale).toContain('Discard')
    mocks.review.mockResolvedValue({ summary: { ...summary, status: 'applied', resolvedAt: summary.createdAt }, reviewVersion, rows, isStale: false })
    const applied = renderToStaticMarkup(await Page({ params }))
    expect(applied).toContain('page is the receipt')
    expect(applied).not.toContain('Approve and apply')
    expect(applied).not.toContain('Discard')
    expect(mocks.resolve).not.toHaveBeenCalled()
  })

  it('requires session and current role, returns not-found for disabled, invalid and foreign access', async () => {
    mocks.auth.mockResolvedValueOnce({ userId: null, sessionId: null })
    await expect(Page({ params })).rejects.toThrow('NEXT_REDIRECT')
    await expect(Page({ params: Promise.resolve({ id: 'invalid.id' }) })).rejects.toThrow('NEXT_HTTP_ERROR_FALLBACK;404')
    mocks.getUser.mockResolvedValueOnce({ publicMetadata: { role: 'tenant' } })
    await expect(Page({ params })).rejects.toThrow('NEXT_HTTP_ERROR_FALLBACK;404')
    vi.stubEnv('MCP_FINANCE_CHANGE_SETS_ENABLED', undefined)
    await expect(Page({ params })).rejects.toThrow('NEXT_HTTP_ERROR_FALLBACK;404')
    expect(mocks.review).not.toHaveBeenCalled()
    vi.stubEnv('MCP_FINANCE_CHANGE_SETS_ENABLED', '1')
    mocks.review.mockRejectedValue(new LedgerChangeSetError(404, 'Record not found.'))
    await expect(Page({ params })).rejects.toThrow('NEXT_HTTP_ERROR_FALLBACK;404')
    expect(mocks.resolve).not.toHaveBeenCalled()
  })
})

it('keeps middleware protection/no-store for the review and delegates all API paths to route auth', async () => {
  const event = {} as NextFetchEvent
  const browser = (path: string, method: string) => middleware(new NextRequest(`${origin}${path}`, { method }), event)
  await browser(`/api/finance/change-sets/${id}/apply`, 'POST')
  await browser(`/api/finance/change-sets/${id}/discard`, 'POST')
  expect(mocks.protect).not.toHaveBeenCalled()
  const review = await browser(summary.reviewPath, 'GET')
  expect(review?.headers.get('cache-control')).toBe('private, no-store')
  expect(mocks.protect).toHaveBeenCalledTimes(1)
  await browser(`/api/finance/change-sets/${id}/apply`, 'GET')
  await browser(`/api/finance/change-sets/${id}/apply/extra`, 'POST')
  await browser(`/api/transactions`, 'GET')
  expect(mocks.protect).toHaveBeenCalledTimes(1)
})
