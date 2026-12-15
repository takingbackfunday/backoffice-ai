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
    userPreference: { findUnique: async () => ({ businessType: 'personal' }) },
    transaction: { findMany: mocks.findMany },
    fxRate: { findUnique: mocks.fxFindUnique, findFirst: mocks.fxFindFirst },
  },
}))
vi.mock('@/lib/log', () => ({ logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() } }))

import { GET } from './route'
import { clearFxRateCache } from '@/lib/fx'

beforeEach(() => {
  vi.clearAllMocks()
  clearFxRateCache()
  mocks.auth.mockResolvedValue({ userId: 'owner-1', sessionClaims: { metadata: { role: 'owner' } } })
  mocks.fxFindUnique.mockResolvedValue(null)
  mocks.fxFindFirst.mockResolvedValue(null)
})

describe('GET /api/widgets/cashflow missing FX rate handling (T16)', () => {
  it('omits unseeded-currency lines from converted totals and reports them in meta', async () => {
    const now = new Date()
    mocks.findMany.mockResolvedValue([
      {
        date: now, amount: -50, account: { currency: 'USD' },
        categoryRef: { name: 'Food', group: { taxType: null } }, splits: [],
      },
      {
        date: now, amount: -30, account: { currency: 'CAD' },
        categoryRef: { name: 'Food', group: { taxType: null } }, splits: [],
      },
    ])

    const res = await GET(new Request('http://localhost/api/widgets/cashflow?period=last-6-months&currency=USD'))
    expect(res.status).toBe(200)
    const json = await res.json()

    expect(json.meta).toEqual({ missingCurrencies: ['CAD'] })
    const totalExpenses = (json.data as Array<{ expenses: number }>).reduce((s, p) => s + p.expenses, 0)
    expect(totalExpenses).toBe(50) // CAD 30 excluded, never treated as 1:1
  })
})
