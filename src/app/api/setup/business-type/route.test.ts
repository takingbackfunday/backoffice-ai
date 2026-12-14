import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  setup: vi.fn(),
  Conflict: class BusinessTypeConflictError extends Error {
    readonly code = 'BUSINESS_TYPE_CONFLICT'
    constructor(readonly current: string) { super('conflict') }
  },
}))

vi.mock('@clerk/nextjs/server', () => ({ auth: mocks.auth }))
vi.mock('@/lib/prisma', () => ({ prisma: {} }))
vi.mock('@/lib/setup/business-type', () => ({
  setupBusinessType: mocks.setup,
  BusinessTypeConflictError: mocks.Conflict,
}))
vi.mock('@/lib/log', () => ({ logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() } }))

import { POST } from './route'

function request(body: unknown) {
  return new Request('http://localhost/api/setup/business-type', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.auth.mockResolvedValue({ userId: 'u1', sessionClaims: { metadata: { role: 'owner' } } })
  mocks.setup.mockResolvedValue({
    businessType: 'property',
    overheadWorkspace: { id: 'w1', name: 'Business Overhead', slug: 'business-overhead' },
    redirectTo: '/portfolio?onboarding=1',
    resolvedWithoutSeeding: false,
  })
})

describe('POST /api/setup/business-type (T30)', () => {
  it.each(['both', '', 'unknown', null, 123])('rejects invalid business type %s with the three valid values only', async (value) => {
    const res = await POST(request({ businessType: value }))
    expect(res.status).toBe(400)
    const json = await res.json()
    expect(json.error).toBe('businessType must be "freelance", "property", or "personal"')
    expect(json.error).not.toContain('both')
    expect(mocks.setup).not.toHaveBeenCalled()
  })

  it('returns 409 on a competing different choice', async () => {
    mocks.setup.mockRejectedValue(new mocks.Conflict('property'))
    const res = await POST(request({ businessType: 'freelance' }))
    expect(res.status).toBe(409)
    expect(await res.json()).toMatchObject({ meta: { code: 'BUSINESS_TYPE_CONFLICT', current: 'property' } })
  })

  it('returns 403 for tenant sessions', async () => {
    mocks.auth.mockResolvedValue({ userId: 'tenant-1', sessionClaims: { metadata: { role: 'tenant' } } })
    const res = await POST(request({ businessType: 'personal' }))
    expect(res.status).toBe(403)
    expect(mocks.setup).not.toHaveBeenCalled()
  })

  it('delegates a valid choice and returns redirect info', async () => {
    const res = await POST(request({ businessType: 'property' }))
    expect(res.status).toBe(200)
    expect(mocks.setup).toHaveBeenCalledWith(expect.anything(), 'u1', 'property')
    expect((await res.json()).data).toMatchObject({ businessType: 'property', redirectTo: '/portfolio?onboarding=1' })
  })
})
