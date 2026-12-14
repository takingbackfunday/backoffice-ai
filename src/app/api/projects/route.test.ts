import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  prefFindUnique: vi.fn(),
  workspaceCreate: vi.fn(),
  generateSlug: vi.fn(),
}))

vi.mock('@clerk/nextjs/server', () => ({ auth: mocks.auth }))
vi.mock('@/lib/prisma', () => ({
  prisma: {
    userPreference: { findUnique: mocks.prefFindUnique },
    workspace: { create: mocks.workspaceCreate },
  },
}))
vi.mock('@/lib/slug', () => ({ generateSlug: mocks.generateSlug }))
vi.mock('@/lib/log', () => ({ logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() } }))

import { POST } from './route'

function request(type: string) {
  const body: Record<string, unknown> = { name: 'Test project', type, isActive: true }
  if (type === 'PROPERTY') body.property = { address: '1 Main St' }
  return new Request('http://localhost/api/projects', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.auth.mockResolvedValue({ userId: 'u1', sessionClaims: { metadata: { role: 'owner' } } })
  mocks.generateSlug.mockResolvedValue('test-project')
  mocks.workspaceCreate.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({ id: 'w1', ...data }))
})

describe('POST /api/projects business type enforcement (T30)', () => {
  it.each([
    ['freelance', 'CLIENT', true],
    ['freelance', 'PROPERTY', false],
    ['freelance', 'OTHER', false],
    ['property', 'PROPERTY', true],
    ['property', 'CLIENT', false],
    ['personal', 'OTHER', true],
    ['personal', 'CLIENT', false],
    ['personal', 'PROPERTY', false],
  ] as const)('businessType %s → %s allowed=%s', async (businessType, type, allowed) => {
    mocks.prefFindUnique.mockResolvedValue({ businessType })
    const res = await POST(request(type))
    if (allowed) {
      expect(res.status).toBe(201)
      expect(mocks.workspaceCreate).toHaveBeenCalledTimes(1)
    } else {
      expect(res.status).toBe(409)
      expect(await res.json()).toMatchObject({ meta: { code: 'PROJECT_TYPE_NOT_ALLOWED' } })
      expect(mocks.workspaceCreate).not.toHaveBeenCalled()
    }
  })

  it('blocks all project creation for an unresolved legacy owner', async () => {
    mocks.prefFindUnique.mockResolvedValue({ businessType: null })
    for (const type of ['CLIENT', 'PROPERTY', 'OTHER']) {
      const res = await POST(request(type))
      expect(res.status).toBe(409)
      expect(await res.json()).toMatchObject({ meta: { code: 'BUSINESS_TYPE_REQUIRED' } })
    }
    expect(mocks.workspaceCreate).not.toHaveBeenCalled()
  })
})
