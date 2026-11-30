import { renderToStaticMarkup } from 'react-dom/server'
import { NextRequest, type NextFetchEvent } from 'next/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { POST as apply } from '@/app/api/finance/property-changes/[id]/apply/route'
import { POST as discard } from '@/app/api/finance/property-changes/[id]/discard/route'
import Page from '@/app/transactions/property-changes/[id]/page'
import middleware from '@/middleware'
import { PropertyChangeError, type Payload } from './policy'

const mocks = vi.hoisted(() => ({
  auth: vi.fn(), getUser: vi.fn(), review: vi.fn(), resolve: vi.fn(), protect: vi.fn(), middlewareAuth: vi.fn(),
}))
vi.mock('@clerk/nextjs/server', () => ({
  auth: mocks.auth,
  clerkClient: async () => ({ users: { getUser: mocks.getUser } }),
  createRouteMatcher: () => () => false,
  clerkMiddleware: (handler: (auth: typeof mocks.middlewareAuth, request: NextRequest) => unknown) => (
    (request: NextRequest) => handler(Object.assign(mocks.middlewareAuth, { protect: mocks.protect }), request)
  ),
}))
vi.mock('@/lib/finance/property-changes/server', () => ({ propertyChanges: { review: mocks.review, resolveBrowser: mocks.resolve } }))

const id = '12345678-abcd-4333-8444-1234567890ab'
const origin = 'https://review.example'
const reviewVersion = 'a'.repeat(64)
const userId = 'user_owner'
const summary = { id, status: 'pending', createdAt: '2026-11-28T10:00:00.000Z',
  expiresAt: '2026-11-28T10:10:00.000Z', resolvedAt: null, approvalChannel: null,
  reviewPath: `/transactions/property-changes/${id}` }
const payload: Payload = {
  version: 1, transactionId: 'txn-a', accountId: 'acct', accountName: '<img src=x>', currency: 'EUR',
  date: '2026-11-02T00:00:00.000Z', amount: '-20.00',
  before: { projectId: null, projectName: null }, after: { projectId: 'rockbluff', projectName: '<b>Rockbluff</b>' },
  sideEffects: 'none: invoice matching is not run',
  closeImpact: [{ closeId: 'close-1', taxYear: 2026, allocationProjects: [{ projectId: 'business', projectName: 'Business' }] }],
}

function post(action: 'apply' | 'discard' = 'apply', { headers, body, targetId = id }: {
  headers?: Record<string, string | null>; body?: string; targetId?: string
} = {}) {
  const all = new Headers({ cookie: '__session=browser-fixture', origin, 'content-type': 'application/json; charset=utf-8' })
  for (const [key, value] of Object.entries(headers ?? {})) {
    if (value === null) all.delete(key)
    else all.set(key, value)
  }
  return (action === 'apply' ? apply : discard)(new Request(`${origin}/api/finance/property-changes/${targetId}/${action}`, {
    method: 'POST', headers: all, body: body ?? JSON.stringify({ reviewVersion }),
  }), { params: Promise.resolve({ id: targetId }) })
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.stubEnv('MCP_RESOURCE_URL', `${origin}/mcp`)
  vi.stubEnv('MCP_FINANCE_PROPERTY_CHANGE_ENABLED', '1')
  mocks.auth.mockResolvedValue({ userId, sessionId: 'sess_owner' })
  mocks.middlewareAuth.mockResolvedValue({ userId, sessionClaims: {} })
  mocks.getUser.mockResolvedValue({ publicMetadata: {} })
  mocks.review.mockResolvedValue({ summary, reviewVersion, payload, isStale: false })
})
afterEach(() => vi.unstubAllEnvs())

describe('owner action routes', () => {
  it.each(['apply', 'discard'] as const)('accepts only the reviewed digest and server-derived actor for %s', async action => {
    const data = { ...summary, status: 'applied', resolvedAt: summary.createdAt }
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
    expect(mocks.resolve).not.toHaveBeenCalled()
  })

  it('checks exact configured Origin, not reflected host headers, and denies the current tenant role', async () => {
    for (const bad of ['null', 'http://review.example', 'https://evil.example', `${origin}/`]) {
      const response = await post('apply', { headers: { origin: bad, host: 'evil.example' } })
      expect(response.status).toBe(403)
    }
    mocks.getUser.mockResolvedValue({ publicMetadata: { role: 'tenant' } })
    expect((await post('discard')).status).toBe(403)
    expect(mocks.resolve).not.toHaveBeenCalled()
  })

  it('requires JSON and a strict body, and rejects invalid intent IDs', async () => {
    for (const contentType of ['text/plain', 'application/jsonx']) {
      expect((await post('apply', { headers: { 'content-type': contentType } })).status).toBe(400)
    }
    for (const body of ['{', 'null', '{}', '[]', '{"reviewVersion":"bad"}', JSON.stringify({ reviewVersion, userId }), JSON.stringify({ reviewVersion, confirmed: true })]) {
      expect((await post('apply', { body })).status).toBe(400)
    }
    expect((await post('apply', { targetId: 'not-a-valid-id' })).status).toBe(404)
    expect(mocks.resolve).not.toHaveBeenCalled()
  })

  it.each([404, 409, 410, 503] as const)('exposes only the sanitized service error and no-store for %s', async status => {
    mocks.resolve.mockRejectedValue(new PropertyChangeError(status, 'Generic service error.'))
    const response = await post()
    expect(response.status).toBe(status)
    expect(await response.json()).toEqual({ data: null, error: 'Generic service error.' })
    expect(response.headers.get('cache-control')).toBe('no-store')
  })

  it('does not read the intent table when disabled or missing a valid resource URL', async () => {
    vi.stubEnv('MCP_FINANCE_PROPERTY_CHANGE_ENABLED', 'true')
    expect((await post()).status).toBe(404)
    vi.stubEnv('MCP_FINANCE_PROPERTY_CHANGE_ENABLED', '1')
    vi.stubEnv('MCP_RESOURCE_URL', undefined)
    expect((await post()).status).toBe(404)
    expect(mocks.review).not.toHaveBeenCalled()
    expect(mocks.resolve).not.toHaveBeenCalled()
  })
})

describe('review page', () => {
  it('renders before/after, side effects, impact and expiry without markup injection', async () => {
    const markup = renderToStaticMarkup(await Page({ params: Promise.resolve({ id }) }))
    expect(markup).toContain('Property change')
    expect(markup).toContain('Rockbluff')
    expect(markup).toContain('none: invoice matching is not run')
    expect(markup).toContain('Business')
    expect(markup).toContain('Approve and apply')
    expect(markup).toContain('Discard')
    expect(markup).toContain('no automatic undo')
    expect(markup).not.toContain('<img')
    expect(markup).not.toContain('<b>')
    expect(mocks.review).toHaveBeenCalledWith(userId, id)
    expect(mocks.resolve).not.toHaveBeenCalled()
  })

  it('removes approval for a stale review and both actions for the terminal receipt', async () => {
    mocks.review.mockResolvedValueOnce({ summary, reviewVersion, payload, isStale: true })
    const stale = renderToStaticMarkup(await Page({ params: Promise.resolve({ id }) }))
    expect(stale).toContain('review is stale')
    expect(stale).not.toContain('Approve and apply')
    expect(stale).toContain('Discard')
    mocks.review.mockResolvedValue({ summary: { ...summary, status: 'applied', resolvedAt: summary.createdAt }, reviewVersion, payload, isStale: false })
    const applied = renderToStaticMarkup(await Page({ params: Promise.resolve({ id }) }))
    expect(applied).toContain('page is the receipt')
    expect(applied).not.toContain('Approve and apply')
    expect(applied).not.toContain('Discard')
    expect(mocks.resolve).not.toHaveBeenCalled()
  })

  it('requires session and current role, returns not-found for disabled, invalid and foreign access', async () => {
    mocks.auth.mockResolvedValueOnce({ userId: null, sessionId: null })
    await expect(Page({ params: Promise.resolve({ id }) })).rejects.toThrow('NEXT_REDIRECT')
    await expect(Page({ params: Promise.resolve({ id: 'invalid.id' }) })).rejects.toThrow('NEXT_HTTP_ERROR_FALLBACK;404')
    mocks.getUser.mockResolvedValueOnce({ publicMetadata: { role: 'tenant' } })
    await expect(Page({ params: Promise.resolve({ id }) })).rejects.toThrow('NEXT_HTTP_ERROR_FALLBACK;404')
    vi.stubEnv('MCP_FINANCE_PROPERTY_CHANGE_ENABLED', undefined)
    await expect(Page({ params: Promise.resolve({ id }) })).rejects.toThrow('NEXT_HTTP_ERROR_FALLBACK;404')
    expect(mocks.review).not.toHaveBeenCalled()
    vi.stubEnv('MCP_FINANCE_PROPERTY_CHANGE_ENABLED', '1')
    mocks.review.mockRejectedValue(new PropertyChangeError(404, 'Record not found.'))
    await expect(Page({ params: Promise.resolve({ id }) })).rejects.toThrow('NEXT_HTTP_ERROR_FALLBACK;404')
    expect(mocks.resolve).not.toHaveBeenCalled()
  })
})

it('keeps middleware protection/no-store for the review and delegates all API paths to route auth', async () => {
  const event = {} as NextFetchEvent
  const browser = (path: string, method: string) => middleware(new NextRequest(`${origin}${path}`, { method }), event)
  await browser(`/api/finance/property-changes/${id}/apply`, 'POST')
  await browser(`/api/finance/property-changes/${id}/discard`, 'POST')
  expect(mocks.protect).not.toHaveBeenCalled()
  const review = await browser(summary.reviewPath, 'GET')
  expect(review?.headers.get('cache-control')).toBe('private, no-store')
  expect(mocks.protect).toHaveBeenCalledTimes(1)
})
