import { beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { authedRoute } from '@/lib/api-handler'

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
}))

vi.mock('@clerk/nextjs/server', () => ({
  auth: mocks.auth,
}))

const ownerClaims = { metadata: { role: 'owner' } }
const tenantClaims = { metadata: { role: 'tenant' } }

beforeEach(() => {
  vi.resetAllMocks()
  mocks.auth.mockResolvedValue({ userId: 'user_owner', sessionClaims: ownerClaims })
})

describe('authedRoute security boundaries', () => {
  it('returns 401 when unauthenticated', async () => {
    mocks.auth.mockResolvedValue({ userId: null, sessionClaims: null })
    const handler = vi.fn()
    const route = authedRoute({ handler })
    const res = await route(new Request('http://x/api/test', { method: 'GET' }))
    expect(res.status).toBe(401)
    expect(handler).not.toHaveBeenCalled()
  })

  it('returns 403 for tenant sessions by default', async () => {
    mocks.auth.mockResolvedValue({ userId: 'user_tenant', sessionClaims: tenantClaims })
    const handler = vi.fn()
    const route = authedRoute({ handler })
    const res = await route(new Request('http://x/api/test', { method: 'GET' }))
    expect(res.status).toBe(403)
    expect(await res.json()).toMatchObject({ error: 'Forbidden' })
    expect(handler).not.toHaveBeenCalled()
  })

  it('allows tenants only when allowTenant is true', async () => {
    mocks.auth.mockResolvedValue({ userId: 'user_tenant', sessionClaims: tenantClaims })
    const route = authedRoute({
      allowTenant: true,
      handler: async ({ userId }) => Response.json({ userId }) as never,
    })
    const res = await route(new Request('http://x/api/test', { method: 'GET' }))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ userId: 'user_tenant' })
  })

  it('returns 400 for invalid params instead of 500', async () => {
    const route = authedRoute<{ id: string }>({
      paramsSchema: z.object({ id: z.string().uuid() }),
      handler: async () => Response.json({ ok: true }) as never,
    })
    const res = await route(new Request('http://x/api/test'), { params: Promise.resolve({ id: 'not-a-uuid' }) })
    expect(res.status).toBe(400)
  })

  it('returns 400 for malformed JSON bodies', async () => {
    const route = authedRoute<void, { name: string }>({
      bodySchema: z.object({ name: z.string() }),
      handler: async () => Response.json({ ok: true }) as never,
    })
    const res = await route(
      new Request('http://x/api/test', { method: 'POST', body: '{bad json', headers: { 'content-type': 'application/json' } }),
    )
    expect(res.status).toBe(400)
    expect(await res.json()).toMatchObject({ error: 'Invalid JSON body' })
  })

  it('accepts valid params and JSON bodies for owners', async () => {
    const id = '12345678-abcd-4333-8444-1234567890ab'
    const route = authedRoute<{ id: string }, { name: string }>({
      paramsSchema: z.object({ id: z.string().uuid() }),
      bodySchema: z.object({ name: z.string() }),
      handler: async ({ userId, params, body }) => Response.json({ userId, params, body }) as never,
    })
    const res = await route(
      new Request('http://x/api/test', { method: 'POST', body: JSON.stringify({ name: 'Acme' }) }),
      { params: Promise.resolve({ id }) },
    )
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ userId: 'user_owner', params: { id }, body: { name: 'Acme' } })
  })
})
