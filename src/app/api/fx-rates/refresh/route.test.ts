import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  findUnique: vi.fn(),
  upsert: vi.fn(),
  runTransaction: vi.fn(),
  clearFxRateCache: vi.fn(),
}))

vi.mock('@clerk/nextjs/server', () => ({ auth: mocks.auth }))
vi.mock('@/lib/prisma', () => ({
  prisma: {
    fxRate: { findUnique: mocks.findUnique, upsert: mocks.upsert },
    $transaction: mocks.runTransaction,
  },
}))
vi.mock('@/lib/fx', () => ({ clearFxRateCache: mocks.clearFxRateCache }))
vi.mock('@/lib/log', () => ({ logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() } }))

import { POST } from './route'

beforeEach(() => {
  vi.clearAllMocks()
  mocks.auth.mockResolvedValue({ userId: 'owner-1' })
  mocks.findUnique.mockResolvedValue({ isOfficial: true })
  mocks.upsert.mockReturnValue({})
  mocks.runTransaction.mockResolvedValue([])
  vi.stubGlobal('fetch', vi.fn(async () => ({
    ok: true,
    json: async () => ({ base: 'EUR', date: '2025-01-01', rates: { USD: 1.1, GBP: 0.86 } }),
  })))
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('POST /api/fx-rates/refresh cache invalidation', () => {
  it('clears the in-process FX rate cache after upserting rates', async () => {
    const res = await POST()
    expect(res.status).toBe(200)
    expect(mocks.runTransaction).toHaveBeenCalledTimes(1)
    expect(mocks.clearFxRateCache).toHaveBeenCalledTimes(1)
    expect(mocks.clearFxRateCache.mock.invocationCallOrder[0])
      .toBeGreaterThan(mocks.runTransaction.mock.invocationCallOrder[0])
  })
})
