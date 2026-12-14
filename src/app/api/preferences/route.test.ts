import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  findUnique: vi.fn(),
  upsert: vi.fn(),
}))

vi.mock('@clerk/nextjs/server', () => ({ auth: mocks.auth }))
vi.mock('@/lib/prisma', () => ({
  prisma: {
    userPreference: { findUnique: mocks.findUnique, upsert: mocks.upsert },
  },
}))
vi.mock('@/lib/log', () => ({ logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() } }))

import { POST } from './route'

function request(body: unknown) {
  return new Request('http://localhost/api/preferences', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.auth.mockResolvedValue({ userId: 'u1', sessionClaims: { metadata: { role: 'owner' } } })
  mocks.findUnique.mockResolvedValue({ data: {} })
  mocks.upsert.mockResolvedValue({})
})

describe('POST /api/preferences aiSettings (T14)', () => {
  it('stores boolean aiSettings with csvMappingValidation', async () => {
    const res = await POST(request({ aiSettings: { enabled: true, csvMappingValidation: true } }))
    expect(res.status).toBe(200)
    expect(mocks.upsert.mock.calls[0][0].update.data).toEqual({
      aiSettings: { enabled: true, csvMappingValidation: true },
    })
  })

  it('rejects malformed aiSettings payloads', async () => {
    const res = await POST(request({ aiSettings: { enabled: 'yes', csvMappingValidation: true } }))
    expect(res.status).toBe(400)
    expect(mocks.upsert).not.toHaveBeenCalled()
  })
})
