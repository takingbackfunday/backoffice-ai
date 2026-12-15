import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  findMany: vi.fn(),
  fxFindUnique: vi.fn(),
  fxFindFirst: vi.fn(),
}))

vi.mock('@clerk/nextjs/server', () => ({ auth: mocks.auth }))
vi.mock('@/lib/prisma', () => ({
  prisma: {
    userPreference: { findUnique: async () => ({ businessType: 'property' }) },
    transaction: { findMany: mocks.findMany, findFirst: async () => null },
    fxRate: { findUnique: mocks.fxFindUnique, findFirst: mocks.fxFindFirst },
  },
}))
vi.mock('@/lib/log', () => ({ logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() } }))

import { GET } from './route'
import { clearFxRateCache } from '@/lib/fx'

const row = (amount: number, currency: string) => ({
  amount,
  date: new Date('2025-01-15T00:00:00.000Z'),
  account: { currency },
  workspace: { accountingRole: 'STANDARD' },
  categoryRef: { group: { taxType: null } },
  splits: [],
})

beforeEach(() => {
  vi.clearAllMocks()
  clearFxRateCache()
  mocks.auth.mockResolvedValue({ userId: 'owner-1', sessionClaims: { metadata: { role: 'owner' } } })
  mocks.fxFindUnique.mockResolvedValue(null)
  mocks.fxFindFirst.mockResolvedValue(null)
})

describe('GET /api/widgets/kpi missing FX rate handling (T16)', () => {
  it('excludes an unseeded currency from converted totals and labels it instead of 1:1', async () => {
    const personal = { accountingRole: 'PERSONAL' }
    const currentRows = [row(200, 'USD'), row(-50, 'CAD'),
      { ...row(45, 'USD'), workspace: personal },
      { ...row(-145, 'USD'), splits: [
        { amount: -100, workspace: { accountingRole: 'SHARED_OVERHEAD' } },
        { amount: -45, workspace: personal },
      ] }]
    mocks.findMany
      .mockResolvedValueOnce(currentRows) // this month
      .mockResolvedValueOnce([])          // previous month
      .mockResolvedValueOnce(currentRows) // net worth

    const res = await GET(new Request('http://localhost/api/widgets/kpi?currency=USD'))
    expect(res.status).toBe(200)
    const { data } = await res.json()

    expect(data.revenue).toBe(200)
    expect(data.expenses).toBe(100)
    expect(data.netWorth).toBe(100) // USD only; CAD line excluded
    expect(data.missingCurrencies).toEqual(['CAD'])
  })
})
