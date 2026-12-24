import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  const findFirst = vi.fn()
  const getUser = vi.fn(async () => ({ publicMetadata: {} }))
  return {
    auth: vi.fn(),
    clerkClient: vi.fn(async () => ({ users: { getUser } })),
    findFirst,
    prisma: { reviewConfirmation: { findFirst } },
  }
})

vi.mock('@clerk/nextjs/server', () => ({ auth: mocks.auth, clerkClient: mocks.clerkClient }))
vi.mock('@/lib/prisma', () => ({ prisma: mocks.prisma }))

import { GET } from './route'

const boundState = {
  action: { kind: 'SET_DISPOSITION', disposition: 'DEFERRED' },
  entryCount: 2,
  currency: 'USD',
  totalAmount: '-50.00',
  countsBefore: { open: 2, deferred: 0, dismissed: 0, unresolved: 2 },
  countsAfter: { open: 1, deferred: 1, dismissed: 0, unresolved: 1 },
  warnings: [],
  ruleCheck: null,
}

function confirmationRow(over: Record<string, unknown> = {}) {
  return {
    id: 'conf-1',
    userId: 'owner-1',
    reviewId: 'rev-1',
    clientId: 'client-1',
    clientName: 'Test client',
    status: 'PENDING',
    itemType: 'CATEGORY_GROUP',
    itemKey: 'group:USD:abc',
    itemVersion: 'v-1',
    actionKind: 'SET_DISPOSITION',
    disposition: 'DEFERRED',
    targetCategoryId: null,
    projectId: null,
    bindingHash: 'b'.repeat(64),
    previewHash: 'p'.repeat(64),
    boundState,
    receiptId: null,
    expiresAt: new Date('2026-12-24T12:10:00.000Z'),
    approvedAt: null,
    consumedAt: null,
    createdAt: new Date('2026-12-24T12:00:00.000Z'),
    updatedAt: new Date('2026-12-24T12:00:00.000Z'),
    ...over,
  }
}

const get = (params: { id: string; confirmationId: string } = { id: 'rev-1', confirmationId: 'conf-1' }) =>
  GET(new Request('http://localhost/api/reviews/rev-1/confirmations/conf-1'), {
    params: Promise.resolve(params),
  })

beforeEach(() => {
  vi.clearAllMocks()
  mocks.auth.mockResolvedValue({ userId: 'owner-1', sessionClaims: { metadata: { role: 'owner' } } })
  mocks.findFirst.mockResolvedValue(confirmationRow())
})

describe('GET /api/reviews/[id]/confirmations/[confirmationId]', () => {
  it('returns the owner-scoped confirmation with boundState and without hashes', async () => {
    const res = await get()
    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.error).toBeNull()
    expect(json.data).toMatchObject({
      id: 'conf-1',
      reviewId: 'rev-1',
      status: 'PENDING',
      clientName: 'Test client',
      boundState,
      expiresAt: '2026-12-24T12:10:00.000Z',
      approvedAt: null,
    })
    expect(json.data).not.toHaveProperty('bindingHash')
    expect(json.data).not.toHaveProperty('previewHash')
    expect(mocks.findFirst).toHaveBeenCalledWith({
      where: { id: 'conf-1', userId: 'owner-1', reviewId: 'rev-1' },
    })
  })

  it('masks a missing, foreign, or other-review confirmation as 404', async () => {
    mocks.findFirst.mockResolvedValue(null)
    const res = await get()
    expect(res.status).toBe(404)
    expect((await res.json()).error).toBe('Record not found.')
  })

  it('rejects unauthenticated callers and tenant sessions without querying', async () => {
    mocks.auth.mockResolvedValue({ userId: null, sessionClaims: null })
    expect((await get()).status).toBe(401)

    mocks.auth.mockResolvedValue({ userId: 'owner-1', sessionClaims: { metadata: { role: 'tenant' } } })
    expect((await get()).status).toBe(403)

    expect(mocks.findFirst).not.toHaveBeenCalled()
  })
})
