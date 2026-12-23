import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  accountFindMany: vi.fn(),
}))

vi.mock('@clerk/nextjs/server', () => ({ auth: mocks.auth }))
vi.mock('@/lib/prisma', () => ({ prisma: {
  account: { findMany: mocks.accountFindMany },
} }))
vi.mock('@/lib/bank-import/sessions', () => ({
  getLastTxnDatesForUser: vi.fn(async () => new Map()),
}))

import { GET } from './route'

const account = (id: string, institutionName: string, archivedAt: Date | null) => ({
  id, name: 'Checking', type: 'CHECKING', currency: 'USD',
  institution: { name: institutionName }, bankAccountHint: null, archivedAt,
})

beforeEach(() => {
  vi.resetAllMocks()
  vi.stubEnv('BANK_IMPORT_ENABLED', '1')
  vi.stubEnv('BANK_IMPORT_ENABLED_USER_IDS', 'user_owner')
  mocks.auth.mockResolvedValue({ userId: 'user_owner' })
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

describe('GET /api/bank-import/accounts picker', () => {
  it('excludes archived accounts while keeping active supported accounts', async () => {
    mocks.accountFindMany.mockResolvedValue([
      account('active-n26', 'N26', null),
      account('archived-n26', 'N26', new Date()),
      account('archived-chase', 'Chase', new Date()),
      account('unsupported', 'Regional Bank', null),
      account('active-chase', 'Chase', null),
    ])

    const response = await GET(new Request('http://localhost/api/bank-import/accounts'))
    expect(response.status).toBe(200)
    const json = await response.json()
    expect(json.data.map((item: { id: string }) => item.id)).toEqual(['active-n26', 'active-chase'])
  })
})
