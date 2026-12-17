import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  findUnique: vi.fn(),
  findFirst: vi.fn(),
}))

vi.mock('@/lib/prisma', () => ({
  prisma: {
    fxRate: {
      findUnique: mocks.findUnique,
      findFirst: mocks.findFirst,
    },
  },
}))

import { clearFxRateCache, convertAmounts, getRate } from '@/lib/fx'

beforeEach(() => {
  vi.clearAllMocks()
  clearFxRateCache()
  mocks.findUnique.mockResolvedValue(null)
  mocks.findFirst.mockResolvedValue(null)
})

describe('fx.ts missing-rate behavior (T16)', () => {
  it('returns null for an unseeded currency instead of a silent 1:1 or hardcoded rate', async () => {
    expect(await getRate('CAD', 'USD', '2025-01')).toBeNull()
    expect(await getRate('USD', 'EUR', '2025-01')).toBeNull()
  })

  it('convertAmounts marks unseeded currencies as null and keeps same-currency amounts', async () => {
    mocks.findUnique.mockImplementation(async ({ where }: { where: { month_base_quote: { quote: string } } }) => {
      if (where.month_base_quote.quote === 'USD') return { rate: 1.1 }
      return null
    })
    const converted = await convertAmounts([
      { amount: 100, currency: 'USD', month: '2025-01' },
      { amount: 10, currency: 'EUR', month: '2025-01' },
      { amount: 50, currency: 'CAD', month: '2025-01' },
    ], 'USD')
    expect(converted).toEqual([100, 11, null])
  })

  it('carries forward the latest stored rate for seeded months', async () => {
    mocks.findUnique.mockResolvedValue(null)
    mocks.findFirst.mockImplementation(async ({ where }: { where: { quote: string } }) => (
      where.quote === 'USD' ? { rate: 1.1 } : null
    ))
    const rate = await getRate('USD', 'EUR', '2025-01')
    expect(rate).toBeCloseTo(1 / 1.1, 6)
  })

  it('clearFxRateCache invalidates cached rates', async () => {
    mocks.findUnique.mockResolvedValueOnce({ rate: 1.1 })
    const first = await getRate('USD', 'EUR', '2025-01')
    expect(first).toBeCloseTo(1 / 1.1, 6)

    // Cached: changing the DB result does not affect the rate until cleared.
    mocks.findUnique.mockResolvedValueOnce({ rate: 2.2 })
    expect(await getRate('USD', 'EUR', '2025-01')).toBeCloseTo(1 / 1.1, 6)

    clearFxRateCache()
    expect(await getRate('USD', 'EUR', '2025-01')).toBeCloseTo(1 / 2.2, 6)
  })

  it('reads from an injected reader when provided (domain db threading)', async () => {
    const reader = {
      fxRate: {
        findUnique: vi.fn(async () => ({ rate: 1.5 })),
        findFirst: vi.fn(async () => null),
      },
    } as unknown as NonNullable<Parameters<typeof getRate>[3]>
    expect(await getRate('EUR', 'USD', '2025-02', reader)).toBeCloseTo(1.5, 6)
    expect(reader.fxRate.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ month_base_quote: expect.objectContaining({ quote: 'USD' }) }) }),
    )
  })
})
