import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DomainError, missing } from '@/lib/domain/errors'

const mocks = vi.hoisted(() => {
  class FinanceInputError extends Error {}
  const findFirst = vi.fn()
  const getUser = vi.fn(async () => ({ publicMetadata: {} }))
  return {
    auth: vi.fn(),
    clerkClient: vi.fn(async () => ({ users: { getUser } })),
    findFirst,
    approve: vi.fn(),
    buildSnapshot: vi.fn(),
    FinanceInputError,
    prisma: { reviewConfirmation: { findFirst } },
  }
})

vi.mock('@clerk/nextjs/server', () => ({ auth: mocks.auth, clerkClient: mocks.clerkClient }))
vi.mock('@/lib/prisma', () => ({ prisma: mocks.prisma }))
vi.mock('@/lib/domain/review-apply', () => ({ approveReviewConfirmation: mocks.approve }))
vi.mock('@/lib/mcp/review-apply', () => ({ buildReviewApplySnapshot: mocks.buildSnapshot }))
vi.mock('@/lib/mcp/finance-data', () => ({ FinanceInputError: mocks.FinanceInputError }))

import { POST } from './route'

function confirmationRow(over: Record<string, unknown> = {}) {
  return {
    id: 'conf-1',
    userId: 'owner-1',
    reviewId: 'rev-1',
    clientId: 'client-1',
    clientName: 'Test client',
    status: 'APPROVED',
    itemType: 'CATEGORY_GROUP',
    itemKey: 'group:USD:abc',
    itemVersion: 'v-1',
    actionKind: 'SET_DISPOSITION',
    disposition: 'DEFERRED',
    targetCategoryId: null,
    projectId: null,
    bindingHash: 'b'.repeat(64),
    previewHash: 'p'.repeat(64),
    boundState: { entryCount: 2 },
    receiptId: null,
    expiresAt: new Date('2026-12-24T12:10:00.000Z'),
    approvedAt: new Date('2026-12-24T12:05:00.000Z'),
    consumedAt: null,
    createdAt: new Date('2026-12-24T12:00:00.000Z'),
    updatedAt: new Date('2026-12-24T12:05:00.000Z'),
    ...over,
  }
}

const post = (params: { id: string; confirmationId: string } = { id: 'rev-1', confirmationId: 'conf-1' }) =>
  POST(new Request('http://localhost/api/reviews/rev-1/confirmations/conf-1/approve', { method: 'POST' }), {
    params: Promise.resolve(params),
  })

beforeEach(() => {
  vi.clearAllMocks()
  mocks.auth.mockResolvedValue({ userId: 'owner-1', sessionClaims: { metadata: { role: 'owner' } } })
  mocks.findFirst.mockResolvedValue({ id: 'conf-1' })
  mocks.approve.mockResolvedValue(confirmationRow())
})

describe('POST /api/reviews/[id]/confirmations/[confirmationId]/approve', () => {
  it('approves as the session owner and returns the confirmation DTO without hashes', async () => {
    const res = await post()
    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.error).toBeNull()
    expect(json.data).toMatchObject({
      id: 'conf-1',
      reviewId: 'rev-1',
      status: 'APPROVED',
      actionKind: 'SET_DISPOSITION',
      disposition: 'DEFERRED',
      clientName: 'Test client',
      expiresAt: '2026-12-24T12:10:00.000Z',
      approvedAt: '2026-12-24T12:05:00.000Z',
      consumedAt: null,
      receiptId: null,
    })
    expect(json.data).not.toHaveProperty('bindingHash')
    expect(json.data).not.toHaveProperty('previewHash')
    expect(json.data).not.toHaveProperty('boundState')
    expect(mocks.findFirst).toHaveBeenCalledWith({
      where: { id: 'conf-1', userId: 'owner-1', reviewId: 'rev-1' },
      select: { id: true },
    })
    expect(mocks.approve).toHaveBeenCalledWith(mocks.prisma, 'owner-1', 'conf-1', {
      buildSnapshot: expect.any(Function),
    })
  })

  it('passes the caller transaction through the snapshot builder adapter unchanged', async () => {
    await post()
    const opts = mocks.approve.mock.calls[0][3] as { buildSnapshot: (...args: unknown[]) => Promise<unknown> }
    const tx = { sentinel: 'tx' }
    const input = { reviewId: 'rev-1', itemType: 'CATEGORY_GROUP', itemKey: 'group:USD:abc', itemVersion: 'v-1', action: { kind: 'SET_DISPOSITION', disposition: 'DEFERRED' } }
    const build = { sentinel: 'build' }
    mocks.buildSnapshot.mockResolvedValue(build)
    await expect(opts.buildSnapshot(tx, 'owner-1', input)).resolves.toBe(build)
    expect(mocks.buildSnapshot).toHaveBeenCalledWith(tx, 'owner-1', input)
  })

  it('maps a builder FinanceInputError("Record not found.") to a masked 404 DomainError', async () => {
    await post()
    const opts = mocks.approve.mock.calls[0][3] as { buildSnapshot: (...args: unknown[]) => Promise<unknown> }
    mocks.buildSnapshot.mockRejectedValue(new mocks.FinanceInputError('Record not found.'))
    await expect(opts.buildSnapshot({}, 'owner-1', {})).rejects.toMatchObject({
      message: 'Record not found.', status: 404, code: 'NOT_FOUND',
    })
  })

  it('maps other builder FinanceInputErrors to a 409 DomainError with the same message', async () => {
    await post()
    const opts = mocks.approve.mock.calls[0][3] as { buildSnapshot: (...args: unknown[]) => Promise<unknown> }
    mocks.buildSnapshot.mockRejectedValue(new mocks.FinanceInputError('This decision changed. Call list_review_items again.'))
    await expect(opts.buildSnapshot({}, 'owner-1', {})).rejects.toMatchObject({
      message: 'This decision changed. Call list_review_items again.', status: 409,
    })
  })

  it('masks a confirmation from another review (or owner) before calling the domain', async () => {
    mocks.findFirst.mockResolvedValue(null)
    const res = await post()
    expect(res.status).toBe(404)
    expect((await res.json()).error).toBe('Record not found.')
    expect(mocks.approve).not.toHaveBeenCalled()
  })

  it('surfaces domain refusals verbatim (expired, then disabled apply)', async () => {
    mocks.approve.mockRejectedValueOnce(new DomainError('This confirmation expired. Preview and request it again.'))
    const expired = await post()
    expect(expired.status).toBe(409)
    expect((await expired.json()).error).toBe('This confirmation expired. Preview and request it again.')

    mocks.approve.mockRejectedValueOnce(new DomainError('Monthly Review apply is disabled.'))
    const disabled = await post()
    expect(disabled.status).toBe(409)
    expect((await disabled.json()).error).toBe('Monthly Review apply is disabled.')
  })

  it('surfaces a domain not-found for a foreign confirmation id as 404', async () => {
    mocks.approve.mockRejectedValueOnce(missing())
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
    expect(mocks.approve).not.toHaveBeenCalled()
  })
})
