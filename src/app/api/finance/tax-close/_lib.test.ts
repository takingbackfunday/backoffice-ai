import { beforeEach, describe, expect, it, vi } from 'vitest'
import { taxCloseRoute } from '@/app/api/finance/tax-close/_lib'

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
}))

vi.mock('@clerk/nextjs/server', () => ({ auth: mocks.auth }))

beforeEach(() => {
  vi.resetAllMocks()
  mocks.auth.mockResolvedValue({ userId: 'user_owner', sessionId: 'sess_1', sessionClaims: { metadata: { role: 'owner' } } })
})

describe('taxCloseRoute role boundary', () => {
  it('rejects tenant sessions with 403 before handling', async () => {
    mocks.auth.mockResolvedValue({
      userId: 'user_tenant',
      sessionId: 'sess_2',
      sessionClaims: { metadata: { role: 'tenant' } },
    })
    const handler = vi.fn()
    const route = taxCloseRoute(handler)
    const res = await route(new Request('http://x/api/finance/tax-close'))
    expect(res.status).toBe(403)
    expect(await res.json()).toMatchObject({ error: 'Forbidden' })
    expect(handler).not.toHaveBeenCalled()
  })

  it('returns 401 when unauthenticated', async () => {
    mocks.auth.mockResolvedValue({ userId: null, sessionId: null, sessionClaims: null })
    const res = await taxCloseRoute(vi.fn())(new Request('http://x/api/finance/tax-close'))
    expect(res.status).toBe(401)
  })

  it('runs the handler for an owner', async () => {
    const route = taxCloseRoute(async ({ userId }) => Response.json({ userId }))
    const res = await route(new Request('http://x/api/finance/tax-close'))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ userId: 'user_owner' })
  })
})
