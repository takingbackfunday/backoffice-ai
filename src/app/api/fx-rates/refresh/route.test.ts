import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  findMany: vi.fn(),
  upsert: vi.fn(),
  runTransaction: vi.fn(),
  clearFxRateCache: vi.fn(),
}))

vi.mock('@clerk/nextjs/server', () => ({ auth: mocks.auth }))
vi.mock('@/lib/prisma', () => ({
  prisma: {
    fxRate: { findMany: mocks.findMany, upsert: mocks.upsert },
    $transaction: mocks.runTransaction,
  },
}))
vi.mock('@/lib/fx', () => ({ clearFxRateCache: mocks.clearFxRateCache }))
vi.mock('@/lib/log', () => ({ logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() } }))

import { POST } from './route'
import { POST as scheduled } from '../../internal/refresh-fx/route'

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-01-03T12:00Z'))
  mocks.auth.mockResolvedValue({ userId: 'owner-1' })
  mocks.findMany.mockResolvedValue([])
  mocks.upsert.mockReturnValue({})
  mocks.runTransaction.mockResolvedValue([])
  vi.stubGlobal('fetch', vi.fn(async () => ({
    ok: true,
    json: async () => ({ base: 'EUR', rates: {
      ...Object.fromEntries(Array.from({ length: 12 }, (_, i) => [
        `2025-${String(i + 1).padStart(2, '0')}-28`, { USD: 1.1, GBP: 0.86 },
      ])),
      '2026-01-02': { USD: 1.2, GBP: 0.88 },
    } }),
  })))
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe('POST /api/fx-rates/refresh cache invalidation', () => {
  it('clears the in-process FX rate cache after upserting rates', async () => {
    const res = await POST()
    expect(res.status).toBe(200)
    expect(mocks.upsert).toHaveBeenCalledTimes(26)
    expect(mocks.upsert.mock.calls[22][0].create).toMatchObject({ month: '2025-12', isOfficial: true })
    expect(mocks.upsert.mock.calls[24][0].create).toMatchObject({ month: '2026-01', isOfficial: false, rate: 1.2 })
    expect(mocks.runTransaction).toHaveBeenCalledTimes(1)
    expect(mocks.clearFxRateCache).toHaveBeenCalledTimes(1)
    expect(mocks.clearFxRateCache.mock.invocationCallOrder[0])
      .toBeGreaterThan(mocks.runTransaction.mock.invocationCallOrder[0])
  })

  it('rejects stale data without overwriting stored rates', async () => {
    vi.setSystemTime(new Date('2026-02-01T12:00Z'))
    expect((await POST()).status).toBe(500)
    expect(mocks.runTransaction).not.toHaveBeenCalled()
    expect(mocks.clearFxRateCache).not.toHaveBeenCalled()
  })

  it('requires cron authorization and preserves finalized rates', async () => {
    vi.stubEnv('INTERNAL_CRON_SECRET', 'test-only')
    const url = 'https://example.test/api/internal/refresh-fx'
    expect((await scheduled(new Request(url))).status).toBe(401)
    expect(fetch).not.toHaveBeenCalled()
    mocks.findMany.mockResolvedValue([{ month: '2025-12', quote: 'GBP' }])
    const response = await scheduled(new Request(url, { headers: { 'x-cron-secret': 'test-only' } }))
    expect(response.status).toBe(200)
    expect(mocks.upsert).toHaveBeenCalledTimes(25)
    expect(mocks.upsert.mock.calls.some(([args]) =>
      args.create.month === '2025-12' && args.create.quote === 'GBP')).toBe(false)
  })
})
