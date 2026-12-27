import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  deleteOwnedTransactions: vi.fn(),
}))
vi.mock('@clerk/nextjs/server', () => ({ auth: mocks.auth }))
vi.mock('@/lib/prisma', () => ({ prisma: { $transaction: vi.fn() } }))
vi.mock('@/lib/transactions/delete-transactions', async importOriginal => {
  const actual = await importOriginal<typeof import('@/lib/transactions/delete-transactions')>()
  return { ...actual, deleteOwnedTransactions: mocks.deleteOwnedTransactions }
})

import { POST } from './route'

const post = (body: unknown) => POST(new Request('http://localhost/api/transactions/bulk-delete', {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
}))

const BLOCKER = { id: 'b', code: 'LINKED_BILL', message: 'Linked to a bill. Unlink or correct the bill first.' }

beforeEach(() => {
  vi.resetAllMocks()
  mocks.auth.mockResolvedValue({ userId: 'owner-1', sessionClaims: undefined })
  mocks.deleteOwnedTransactions.mockResolvedValue({
    ok: true, deletedIds: ['a'], deletedCount: 1, unlinkedReceiptCount: 0,
  })
})

describe('POST /api/transactions/bulk-delete', () => {
  it('returns the exact 200 envelope on a clean delete', async () => {
    mocks.deleteOwnedTransactions.mockResolvedValue({
      ok: true, deletedIds: ['a', 'b'], deletedCount: 2, unlinkedReceiptCount: 1,
    })

    const response = await post({ ids: ['a', 'b'], confirmCascade: { splitCount: 0, receiptCount: 1 } })

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      data: { deletedCount: 2, deletedIds: ['a', 'b'], unlinkedReceiptCount: 1 },
      error: null,
    })
    expect(mocks.deleteOwnedTransactions).toHaveBeenCalledWith(
      expect.anything(), 'owner-1', ['a', 'b'], { splitCount: 0, receiptCount: 1 },
    )
  })

  it('passes a missing confirmCascade as null so the service requires fresh confirmation', async () => {
    const response = await post({ ids: ['a'] })

    expect(response.status).toBe(200)
    expect(mocks.deleteOwnedTransactions.mock.calls[0][3]).toBeNull()
  })

  it.each([
    { body: {}, label: 'missing ids' },
    { body: { ids: [] }, label: 'empty ids' },
    { body: { ids: Array.from({ length: 201 }, (_, i) => `id-${i}`) }, label: 'more than 200 ids' },
    { body: { ids: [''] }, label: 'blank id' },
    { body: { ids: [42] }, label: 'non-string id' },
    { body: { ids: ['a'], confirmCascade: { splitCount: -1, receiptCount: 0 } }, label: 'negative splitCount' },
    { body: { ids: ['a'], confirmCascade: { splitCount: 0.5, receiptCount: 0 } }, label: 'fractional splitCount' },
    { body: { ids: ['a'], confirmCascade: { splitCount: 0 } }, label: 'missing receiptCount' },
    { body: { ids: ['a'], extra: true }, label: 'unknown top-level field' },
    { body: { ids: ['a'], confirmCascade: { splitCount: 0, receiptCount: 0, extra: 1 } }, label: 'unknown confirmCascade field' },
  ])('rejects $label with 400 before calling the service', async ({ body }) => {
    const response = await post(body)

    expect(response.status).toBe(400)
    expect(mocks.deleteOwnedTransactions).not.toHaveBeenCalled()
  })

  it('returns 409 BULK_DELETE_BLOCKED with named blockers and deletes nothing', async () => {
    mocks.deleteOwnedTransactions.mockResolvedValue({
      ok: false, code: 'BULK_DELETE_BLOCKED', blockers: [BLOCKER],
    })

    const response = await post({ ids: ['a', 'b'], confirmCascade: { splitCount: 0, receiptCount: 0 } })
    const json = await response.json()

    expect(response.status).toBe(409)
    expect(json.data).toEqual({ deletedCount: 0, blockers: [BLOCKER] })
    expect(json.meta).toEqual({ code: 'BULK_DELETE_BLOCKED' })
    expect(json.error).toBeTruthy()
  })

  it('surfaces missing/foreign ids as NOT_FOUND blockers in 409, never 404', async () => {
    mocks.deleteOwnedTransactions.mockResolvedValue({
      ok: false,
      code: 'BULK_DELETE_BLOCKED',
      blockers: [{ id: 'foreign', code: 'NOT_FOUND', message: 'Transaction not found or no longer exists.' }],
    })

    const response = await post({ ids: ['foreign'] })

    expect(response.status).toBe(409)
    const json = await response.json()
    expect(json.data.blockers[0].code).toBe('NOT_FOUND')
    expect(json.meta.code).toBe('BULK_DELETE_BLOCKED')
  })

  it('returns 409 CONFIRMATION_STALE with the fresh cascade counts', async () => {
    mocks.deleteOwnedTransactions.mockResolvedValue({
      ok: false,
      code: 'CONFIRMATION_STALE',
      blockers: [],
      cascadeCounts: { splitCount: 3, receiptCount: 2 },
    })

    const response = await post({ ids: ['a'] })
    const json = await response.json()

    expect(response.status).toBe(409)
    expect(json.data).toEqual({
      deletedCount: 0,
      blockers: [],
      cascadeCounts: { splitCount: 3, receiptCount: 2 },
    })
    expect(json.meta).toEqual({ code: 'CONFIRMATION_STALE' })
  })

  it('maps a DB period-lock trigger error into the 409 blocked envelope', async () => {
    mocks.deleteOwnedTransactions.mockRejectedValue(new Error('PERIOD_LOCKED:2026-01-31'))

    const response = await post({ ids: ['a', 'b'] })
    const json = await response.json()

    expect(response.status).toBe(409)
    expect(json.data.deletedCount).toBe(0)
    expect(json.data.blockers).toEqual([
      {
        id: 'a',
        code: 'PERIOD_LOCKED',
        date: '2026-01-31',
        message: 'The bookkeeping period for 2026-01-31 is locked. Review the lock in the Tax Hub (/tax#period-lock) before changing this row.',
      },
      {
        id: 'b',
        code: 'PERIOD_LOCKED',
        date: '2026-01-31',
        message: 'The bookkeeping period for 2026-01-31 is locked. Review the lock in the Tax Hub (/tax#period-lock) before changing this row.',
      },
    ])
    expect(json.meta).toEqual({ code: 'BULK_DELETE_BLOCKED' })
  })

  it('maps an exhausted P2034 into the 409 blocked envelope with no blockers', async () => {
    mocks.deleteOwnedTransactions.mockRejectedValue(
      Object.assign(new Error('serialization failure'), { code: 'P2034' }),
    )

    const response = await post({ ids: ['a'] })
    const json = await response.json()

    expect(response.status).toBe(409)
    expect(json.data).toEqual({ deletedCount: 0, blockers: [] })
    expect(json.meta).toEqual({ code: 'BULK_DELETE_BLOCKED' })
  })

  it('rejects unauthenticated calls without calling the service', async () => {
    mocks.auth.mockResolvedValue({ userId: null, sessionClaims: undefined })

    const response = await post({ ids: ['a'] })

    expect(response.status).toBe(401)
    expect(mocks.deleteOwnedTransactions).not.toHaveBeenCalled()
  })
})
