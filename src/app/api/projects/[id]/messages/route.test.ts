import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  workspaceFindFirst: vi.fn(),
  tenantFindFirst: vi.fn(),
  messageFindMany: vi.fn(),
  messageCreate: vi.fn(),
  sendNotification: vi.fn(),
}))

vi.mock('@clerk/nextjs/server', () => ({ auth: mocks.auth }))
vi.mock('@/lib/prisma', () => ({
  prisma: {
    workspace: { findFirst: mocks.workspaceFindFirst },
    tenant: { findFirst: mocks.tenantFindFirst },
    message: { findMany: mocks.messageFindMany, create: mocks.messageCreate },
  },
}))
vi.mock('@/lib/email', () => ({ sendTenantMessageNotification: mocks.sendNotification }))

import { GET, POST } from './route'

const project = {
  id: 'proj-owned',
  userId: 'owner-1',
  type: 'PROPERTY',
  propertyProfile: { units: [{ id: 'unit-1' }] },
}

function post(body: unknown) {
  return POST(
    new Request('http://localhost/api/projects/proj-owned/messages', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ id: 'proj-owned' }) },
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.auth.mockResolvedValue({ userId: 'owner-1', sessionClaims: { metadata: { role: 'owner' } } })
  mocks.workspaceFindFirst.mockResolvedValue(project)
  mocks.tenantFindFirst.mockResolvedValue(null)
  mocks.messageFindMany.mockResolvedValue([])
  mocks.messageCreate.mockResolvedValue({ id: 'msg-1' })
  mocks.sendNotification.mockResolvedValue(undefined)
})

describe('messages route ownership scoping (T29)', () => {
  it('returns 404 for a unitId outside the owned property on GET', async () => {
    const res = await GET(
      new Request('http://localhost/api/projects/proj-owned/messages?unitId=foreign-unit'),
      { params: Promise.resolve({ id: 'proj-owned' }) },
    )
    expect(res.status).toBe(404)
    expect(mocks.messageFindMany).not.toHaveBeenCalled()
  })

  it('scopes GET queries to owned property units', async () => {
    const res = await GET(new Request('http://localhost/api/projects/proj-owned/messages?unitId=unit-1'), {
      params: Promise.resolve({ id: 'proj-owned' }),
    })
    expect(res.status).toBe(200)
    expect(mocks.messageFindMany.mock.calls[0][0].where).toEqual({ unitId: 'unit-1' })
  })

  it('returns 404 when POST targets another owner’s tenantId and creates no message', async () => {
    const res = await post({
      tenantId: 'foreign-tenant',
      unitId: 'unit-1',
      subject: 'Hello',
      body: 'Message body',
    })
    expect(res.status).toBe(404)
    expect(mocks.tenantFindFirst.mock.calls[0][0].where).toMatchObject({
      id: 'foreign-tenant',
      leases: { some: { unit: { propertyProfile: { workspaceId: 'proj-owned' } } } },
    })
    expect(mocks.messageCreate).not.toHaveBeenCalled()
    expect(mocks.sendNotification).not.toHaveBeenCalled()
  })

  it('creates a message when the tenant belongs to a lease in the owned property', async () => {
    mocks.tenantFindFirst.mockResolvedValue({ id: 'tenant-1', email: 't@example.com', name: 'Tenant' })
    const res = await post({
      tenantId: 'tenant-1',
      unitId: 'unit-1',
      subject: 'Hello',
      body: 'Message body',
    })
    expect(res.status).toBe(201)
    expect(mocks.messageCreate).toHaveBeenCalledTimes(1)
  })
})
