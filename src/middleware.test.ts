import { NextRequest, type NextFetchEvent } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import middleware from '@/middleware'

const mocks = vi.hoisted(() => ({
  protect: vi.fn(),
  middlewareAuth: vi.fn(),
}))

vi.mock('@clerk/nextjs/server', () => ({
  createRouteMatcher: (patterns: string[]) => (req: NextRequest) => {
    const path = req.nextUrl.pathname
    return patterns.some(pattern => {
      if (pattern.endsWith('(.*)')) return path.startsWith(pattern.slice(0, -4))
      return path === pattern || path.startsWith(`${pattern}/`)
    })
  },
  clerkMiddleware: (
    handler: (
      auth: typeof mocks.middlewareAuth & { protect: typeof mocks.protect },
      request: NextRequest,
    ) => unknown,
  ) => (request: NextRequest) =>
      handler(Object.assign(mocks.middlewareAuth, { protect: mocks.protect }), request),
}))

const origin = 'https://auth.example'
const userId = 'user_owner'
const event = {} as NextFetchEvent
const tenantClaims = { metadata: { role: 'tenant' } }

const page = (path: string, method = 'GET') => new NextRequest(`${origin}${path}`, { method })

async function run(path: string, method = 'GET') {
  return middleware(page(path, method), event) as Promise<Response | undefined>
}

beforeEach(() => {
  vi.resetAllMocks()
  mocks.middlewareAuth.mockResolvedValue({ userId, sessionClaims: {} })
  mocks.protect.mockResolvedValue({ userId })
})

describe('middleware edge auth', () => {
  it.each(['/tax-close', '/transactions', '/dashboard', '/projects/abc'])(
    'awaits protect and propagates its rejection for page %s',
    async path => {
      mocks.protect.mockRejectedValueOnce(new Error('CLERK_SIGN_IN_REDIRECT'))
      await expect(run(path)).rejects.toThrow('CLERK_SIGN_IN_REDIRECT')
      expect(mocks.protect).toHaveBeenCalledTimes(1)
    },
  )

  it('does not protect public pages or allowlisted public/token API paths', async () => {
    mocks.protect.mockRejectedValue(new Error('should not be called'))
    for (const path of [
      '/sign-in',
      '/sign-up',
      '/apply/tok123',
      '/sign/doc123',
      '/api/health',
      '/api/webhooks/clerk',
      '/api/auth/callback',
      '/api/public/doc-token',
      '/api/portal/messages',
      '/api/internal/sweep-overdue',
      '/api/rent/generate',
      '/api/uploadthing',
    ]) {
      mocks.protect.mockClear()
      // Public/allowlisted paths must resolve without calling protect.
      await run(path)
      expect(mocks.protect).not.toHaveBeenCalled()
    }
  })

  it.each([
    '/api/transactions',
    '/api/finance/tax-close',
    '/api/agent/omni',
    '/api/llm/validate-mapping',
  ])('lets owner API route %s through for an authenticated owner without protect', async path => {
    const response = await run(path)
    expect(response?.headers.get('x-middleware-rewrite')).toBeNull()
    expect(mocks.protect).not.toHaveBeenCalled()
  })

  it.each([
    '/api/transactions',
    '/api/finance/tax-close',
    '/api/agent/omni',
    '/api/projects/abc/messages',
    '/api/finance/change-sets/123/apply',
  ])('rejects a tenant session on owner API %s with JSON 403', async path => {
    mocks.middlewareAuth.mockResolvedValue({ userId, sessionClaims: tenantClaims })
    mocks.protect.mockRejectedValue(new Error('should not be called'))
    const response = await run(path, 'POST')
    expect(response?.status).toBe(403)
    expect(await response?.json()).toEqual({ error: 'Forbidden' })
    expect(mocks.protect).not.toHaveBeenCalled()
  })

  it.each(['/api/transactions', '/api/agent/omni', '/api/finance/tax-close'])(
    'does not redirect unauthenticated API %s (route owns its JSON 401)',
    async path => {
      mocks.middlewareAuth.mockResolvedValue({ userId: null, sessionClaims: null })
      const response = await run(path, 'POST')
      expect(response?.headers.get('location')).toBeNull()
      expect(mocks.protect).not.toHaveBeenCalled()
    },
  )

  it('delegates change-set actions to the handler without middleware protect', async () => {
    const id = '12345678-abcd-4333-8444-1234567890ab'
    for (const action of ['apply', 'discard']) {
      mocks.protect.mockClear()
      await run(`/api/finance/change-sets/${id}/${action}`, 'POST')
      expect(mocks.protect).not.toHaveBeenCalled()
    }
    // Non-POST or extra segment on the action path is also an API passthrough,
    // not a page redirect.
    for (const [path, method] of [
      [`/api/finance/change-sets/${id}/apply`, 'GET'],
      [`/api/finance/change-sets/${id}/apply/extra`, 'POST'],
    ] as const) {
      mocks.protect.mockClear()
      await run(path, method)
      expect(mocks.protect).not.toHaveBeenCalled()
    }
  })

  it('protects the change-set review page and marks it no-store', async () => {
    const id = '12345678-abcd-4333-8444-1234567890ab'
    const response = await run(`/transactions/change-sets/${id}`)
    expect(mocks.protect).toHaveBeenCalledTimes(1)
    expect(response?.headers.get('cache-control')).toBe('private, no-store')
  })

  it('lets an authenticated page request proceed', async () => {
    const response = await run('/tax-close')
    expect(mocks.protect).toHaveBeenCalledTimes(1)
    // No redirect response: handler returns undefined for the happy path.
    expect(response).toBeUndefined()
  })

  it('redirects signed-in users away from sign-in', async () => {
    mocks.middlewareAuth.mockResolvedValue({ userId, sessionClaims: { metadata: {} } })
    const response = await run('/sign-in')
    expect(response?.status).toBe(307)
    expect(response?.headers.get('location')).toBe(`${origin}/dashboard`)
  })

  it.each(['/dashboard', '/transactions', '/tax', '/tax-close', '/projects/abc', '/settings'])(
    'redirects tenants away from owner page %s to /portal',
    async path => {
      mocks.middlewareAuth.mockResolvedValue({ userId, sessionClaims: tenantClaims })
      const response = await run(path)
      expect(mocks.protect).toHaveBeenCalledTimes(1)
      expect(response?.status).toBe(307)
      expect(response?.headers.get('location')).toBe(`${origin}/portal`)
    },
  )

  it('allows a tenant to load /portal', async () => {
    mocks.middlewareAuth.mockResolvedValue({ userId, sessionClaims: tenantClaims })
    const response = await run('/portal')
    expect(mocks.protect).toHaveBeenCalledTimes(1)
    expect(response).toBeUndefined()
  })

  it('redirects tenants away from sign-in to /portal', async () => {
    mocks.middlewareAuth.mockResolvedValue({ userId, sessionClaims: tenantClaims })
    const response = await run('/sign-in')
    expect(response?.status).toBe(307)
    expect(response?.headers.get('location')).toBe(`${origin}/portal`)
  })
})
