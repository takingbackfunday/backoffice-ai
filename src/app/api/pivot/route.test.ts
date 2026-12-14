import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  queryRaw: vi.fn(),
  fxFindUnique: vi.fn(),
  fxFindFirst: vi.fn(),
}))

vi.mock('@clerk/nextjs/server', () => ({ auth: mocks.auth }))
vi.mock('@/lib/prisma', () => ({
  prisma: {
    $queryRaw: mocks.queryRaw,
    fxRate: { findUnique: mocks.fxFindUnique, findFirst: mocks.fxFindFirst },
  },
}))
vi.mock('@/lib/log', () => ({ logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() } }))

import { GET } from './route'
import { clearFxRateCache } from '@/lib/fx'

function rawRow(overrides: Record<string, unknown>) {
  return {
    id: 'line-1',
    split_id: null,
    date_iso: '2025-01-15',
    amount: '10.00',
    description: 'Test',
    tags: [],
    category_name: 'Income',
    category_group: 'Income',
    tax_type: 'unclassified',
    payee_name: null,
    account_name: 'Checking',
    account_type: 'CHECKING',
    account_currency: 'USD',
    workspace_name: null,
    workspace_type: null,
    ...overrides,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  clearFxRateCache()
  mocks.auth.mockResolvedValue({ userId: 'owner-1', sessionClaims: { metadata: { role: 'owner' } } })
  mocks.fxFindUnique.mockImplementation(async ({ where }: { where: { month_base_quote: { quote: string } } }) => (
    where.month_base_quote.quote === 'USD' ? { rate: 1.1 } : null
  ))
  mocks.fxFindFirst.mockResolvedValue(null)
})

describe('GET /api/pivot missing FX rate handling (T16)', () => {
  it('converts seeded currencies and leaves unseeded rows in their original currency with a label', async () => {
    mocks.queryRaw.mockResolvedValue([
      rawRow({ id: 'usd', amount: '100.00', account_currency: 'USD' }),
      rawRow({ id: 'eur', amount: '10.00', account_currency: 'EUR' }),
      rawRow({ id: 'cad', amount: '50.00', account_currency: 'CAD' }),
    ])

    const res = await GET(new Request('http://localhost/api/pivot?currency=USD'))
    expect(res.status).toBe(200)
    const json = await res.json()

    expect(json.error).toBeNull()
    expect(json.meta).toEqual({ currency: 'USD', unconvertedCurrencies: ['CAD'] })
    const byId = Object.fromEntries((json.data as Array<{ id: string; amount: number; currency?: string }>).map(r => [r.id, r]))
    expect(byId.usd).toMatchObject({ amount: 100, currency: 'USD' })
    expect(byId.eur).toMatchObject({ amount: 11, currency: 'USD' })
    // CAD has no FX rate: original amount and currency preserved, never a 1:1 conversion.
    expect(byId.cad).toMatchObject({ amount: 50, currency: 'CAD' })
  })
})
