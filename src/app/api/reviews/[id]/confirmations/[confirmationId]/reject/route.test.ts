import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DomainError, missing } from '@/lib/domain/errors'

const mocks = vi.hoisted(() => {
  const findFirst = vi.fn()
  const getUser = vi.fn(async () => ({ publicMetadata: {} }))
  return {
    auth: vi.fn(),
    clerkClient: vi.fn(async () => ({ users: { getUser } })),
    findFirst,
    reject: vi.fn(),
    prisma: { reviewConfirmation: { findFirst } },
  }
})

vi.mock('@clerk/nextjs/server', () => ({ auth: mocks.auth, clerkClient: mocks.clerkClient }))
vi.mock('@/lib/prisma', () => ({ prisma: mocks.prisma }))
vi.mock('@/lib/domain/review-apply', () => ({ rejectReviewConfirmation: mocks.reject }))

import { POST } from './route'

function confirmationRow(over: Record<string, unknown> = {}) {
  return {
    id: 'conf-1',
    userId: 'owner-1',
    reviewId: 'rev-1',
    clientId: 'client-1',
    clientName: 'Test client',
    status: 'REJECTED',
    itemType: 'CATEGORY_GROUP',
    itemKey: 'group:USD:abc',
    itemVersion: 'v-1',
    actionKind: 'CATEGORIZE',
    disposition: null,
    targetCategoryId: 'cat-1',
    projectId: null,
    bindingHash: 'b'.repeat(64),
    previewHash: 'p'.repeat(64),
    boundState: { entryCount: 2 },
    receiptId: null,
    expiresAt: new Date('2026-12-24T12:10:00.000Z'),
    approvedAt: null,
    consumedAt: null,
    createdAt: new Date('2026-12-24T12:00:00.000Z'),
    updatedAt: new Date('2026-12-24T12:05:00.000Z'),
    ...over,
  }
}

const post = (params: { id: string; confirmationId: string } = { id: 'rev-1', confirmationId: 'conf-1' }) =>
  POST(new Request('http://localhost/api/reviews/rev-1/confirmations/conf-1/reject', { method: 'POST' }), {
    params: Promise.resolve(params),
  })

beforeEach(() => {
  vi.clearAllMocks()
  mocks.auth.mockResolvedValue({ userId: 'owner-1', sessionClaims: { metadata: { role: 'owner' } } })
  mocks.findFirst.mockResolvedValue({ id: 'conf-1' })
  mocks.reject.mockResolvedValue(confirmationRow())
})

describe('POST /api/reviews/[id]/confirmations/[confirmationId]/reject', () => {
  it('rejects as the session owner and returns the confirmation DTO without hashes', async () => {
    const res = await post()
    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.error).toBeNull()
    expect(json.data).toMatchObject({
      id: 'conf-1',
      reviewId: 'rev-1',
      status: 'REJECTED',
      actionKind: 'CATEGORIZE',
      targetCategoryId: 'cat-1',
      expiresAt: '2026-12-24T12:10:00.000Z',
      approvedAt: null,
    })
    expect(json.data).not.toHaveProperty('bindingHash')
    expect(json.data).not.toHaveProperty('previewHash')
    expect(json.data).not.toHaveProperty('boundState')
    expect(mocks.reject).toHaveBeenCalledWith(mocks.prisma, 'owner-1', 'conf-1')
  })

  it('is idempotent for an already-REJECTED confirmation', async () => {
    mocks.reject.mockResolvedValue(confirmationRow({ status: 'REJECTED' }))
    const res = await post()
    expect(res.status).toBe(200)
    expect((await res.json()).data.status).toBe('REJECTED')
  })

  it('refuses to reject a CONSUMED confirmation with the domain message', async () => {
    mocks.reject.mockRejectedValueOnce(new DomainError('This confirmation has already been used.'))
    const res = await post()
    expect(res.status).toBe(409)
    expect((await res.json()).error).toBe('This confirmation has already been used.')
  })

  it('masks a confirmation from another review (or owner) before calling the domain', async () => {
    mocks.findFirst.mockResolvedValue(null)
    const res = await post()
    expect(res.status).toBe(404)
    expect((await res.json()).error).toBe('Record not found.')
    expect(mocks.reject).not.toHaveBeenCalled()
  })

  it('surfaces a domain not-found for a foreign confirmation id as 404', async () => {
    mocks.reject.mockRejectedValueOnce(missing())
    const res = await post()
    expect(res.status).toBe(404)
    expect((await res.json()).error).toBe('Record not found.')
  })

  it('rejects unauthenticated callers and tenant sessions without calling the domain', async () => {
    mocks.auth.mockResolvedValue({ userId: null, sessionClaims: null })
    expect((await post()).status).toBe(401)

    mocks.auth.mockResolvedValue({ userId: 'owner-1', sessionClaims: { metadata: { role: 'tenant' } } })
    expect((await post()).status).toBe(403)

    expect(mocks.findFirst).not.toHaveBeenCalled()
    expect(mocks.reject).not.toHaveBeenCalled()
  })
})
