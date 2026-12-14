import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  workspaceFindFirst: vi.fn(),
  tenantFindUnique: vi.fn(),
  tenantCreate: vi.fn(),
  payeeUpsert: vi.fn(),
  ruleFindFirst: vi.fn(),
  ruleCreate: vi.fn(),
}))

vi.mock('@clerk/nextjs/server', () => ({ auth: mocks.auth }))
vi.mock('@/lib/prisma', () => ({
  prisma: {
    workspace: { findFirst: mocks.workspaceFindFirst },
    tenant: { findUnique: mocks.tenantFindUnique, create: mocks.tenantCreate },
    payee: { upsert: mocks.payeeUpsert },
    categorizationRule: { findFirst: mocks.ruleFindFirst, create: mocks.ruleCreate },
  },
}))

import { POST } from './route'

beforeEach(() => {
  vi.clearAllMocks()
  mocks.auth.mockResolvedValue({ userId: 'owner-1', sessionClaims: { metadata: { role: 'owner' } } })
  mocks.workspaceFindFirst.mockResolvedValue({ id: 'proj-1', userId: 'owner-1', type: 'PROPERTY' })
  mocks.tenantFindUnique.mockResolvedValue(null)
  mocks.tenantCreate.mockResolvedValue({ id: 'tenant-1', userId: 'owner-1', name: 'Jane Doe', email: 'jane@example.com' })
})

describe('POST /api/projects/[id]/tenants (T29/T01)', () => {
  it('creates the tenant without silently creating payees or categorization rules (T01)', async () => {
    const res = await POST(
      new Request('http://localhost/api/projects/proj-1/tenants', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'Jane Doe', email: 'jane@example.com' }),
      }),
      { params: Promise.resolve({ id: 'proj-1' }) },
    )
    expect(res.status).toBe(201)
    expect(mocks.tenantCreate).toHaveBeenCalledTimes(1)
    expect(mocks.payeeUpsert).not.toHaveBeenCalled()
    expect(mocks.ruleFindFirst).not.toHaveBeenCalled()
    expect(mocks.ruleCreate).not.toHaveBeenCalled()
  })
})
