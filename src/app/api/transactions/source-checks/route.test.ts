import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  readScoped: vi.fn(),
}))

vi.mock('@clerk/nextjs/server', () => ({ auth: mocks.auth }))
vi.mock('@/lib/prisma', () => ({ prisma: { marker: 'source-checks-prisma' } }))
vi.mock('@/lib/source-statements/read-checks', () => ({
  readScopedStatementChecks: mocks.readScoped,
}))

import { prisma } from '@/lib/prisma'
import { GET } from './route'

const AS_OF = '2026-12-28T10:15:00.000Z'

const get = (qs = '') => GET(new Request(`http://localhost/api/transactions/source-checks${qs}`))

beforeEach(() => {
  vi.resetAllMocks()
  vi.stubEnv('SOURCE_STATEMENT_CHECK_ENABLED', '1')
  mocks.auth.mockResolvedValue({ userId: 'user-1' })
  mocks.readScoped.mockResolvedValue({ asOf: AS_OF, checks: [] })
})

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('GET /api/transactions/source-checks', () => {
  it('404s while the flag is off, before any param handling or loader call', async () => {
    vi.stubEnv('SOURCE_STATEMENT_CHECK_ENABLED', undefined)
    const response = await get('?accountId=acc-1')
    expect(response.status).toBe(404)
    expect(mocks.readScoped).not.toHaveBeenCalled()

    // Even a malformed request stays a flag-off 404, never a 400 leak.
    const malformed = await get('')
    expect(malformed.status).toBe(404)
    expect(mocks.readScoped).not.toHaveBeenCalled()
  })

  it('returns { asOf, checks } and calls the loader with the owned scope', async () => {
    mocks.readScoped.mockResolvedValue({
      asOf: AS_OF,
      checks: [{ status: 'failed', batchId: 'batch-1', asOf: AS_OF, deliveryCount: 1 }],
    })
    const response = await get('?accountId=acc-1&dateFrom=2026-01-01&dateTo=2026-01-31')
    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual({
      asOf: AS_OF,
      checks: [{ status: 'failed', batchId: 'batch-1', asOf: AS_OF, deliveryCount: 1 }],
    })
    expect(mocks.readScoped).toHaveBeenCalledWith(prisma, 'user-1', 'acc-1', {
      dateFrom: '2026-01-01',
      dateTo: '2026-01-31',
    })
  })

  it('omits absent date bounds from the loader scope', async () => {
    const response = await get('?accountId=acc-1')
    expect(response.status).toBe(200)
    expect(mocks.readScoped).toHaveBeenCalledWith(prisma, 'user-1', 'acc-1', {})
  })

  it('404s when the loader finds no owned account (undefined scope)', async () => {
    mocks.readScoped.mockResolvedValue(undefined)
    const response = await get('?accountId=foreign-acc')
    expect(response.status).toBe(404)
    expect(mocks.readScoped).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['', 'missing accountId'],
    ['?dateFrom=2026-01-01', 'missing accountId with dates'],
    ['?accountId=', 'empty accountId'],
    ['?accountId=%20%20', 'blank accountId'],
    ['?accountId=acc-1&accountId=acc-1', 'duplicate accountId (same value)'],
    ['?accountId=acc-1&accountId=acc-2', 'duplicate accountId (different values)'],
  ])('rejects %s (%s) with 400 and never calls the loader', async (qs) => {
    const response = await get(qs)
    expect(response.status).toBe(400)
    expect(mocks.readScoped).not.toHaveBeenCalled()
  })

  it.each([
    ['?accountId=acc-1&dateFrom=2026-01-01&dateFrom=2026-01-01', 'duplicate dateFrom'],
    ['?accountId=acc-1&dateTo=2026-01-31&dateTo=2026-01-31', 'duplicate dateTo'],
    ['?accountId=acc-1&dateFrom=', 'empty dateFrom'],
    ['?accountId=acc-1&dateTo=', 'empty dateTo'],
    ['?accountId=acc-1&dateFrom=2026-02-30', 'non-calendar dateFrom'],
    ['?accountId=acc-1&dateTo=2026-13-01', 'non-calendar dateTo'],
    ['?accountId=acc-1&dateFrom=2026-1-1', 'malformed dateFrom'],
    ['?accountId=acc-1&dateFrom=garbage', 'garbage dateFrom'],
    ['?accountId=acc-1&dateFrom=2026-02-01&dateTo=2026-01-31', 'inverted range'],
  ])('rejects %s (%s) with 400 and never calls the loader', async (qs) => {
    const response = await get(qs)
    expect(response.status).toBe(400)
    expect(mocks.readScoped).not.toHaveBeenCalled()
  })

  it('accepts a single-day range and a leap day', async () => {
    const response = await get('?accountId=acc-1&dateFrom=2028-02-29&dateTo=2028-02-29')
    expect(response.status).toBe(200)
    expect(mocks.readScoped).toHaveBeenCalledWith(prisma, 'user-1', 'acc-1', {
      dateFrom: '2028-02-29',
      dateTo: '2028-02-29',
    })
  })
})
