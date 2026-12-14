import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  leaseFindMany: vi.fn(),
  invoiceFindMany: vi.fn(),
  recalc: vi.fn(),
  runTransaction: vi.fn(),
}))

vi.mock('@/lib/prisma', () => ({
  prisma: {
    lease: { findMany: mocks.leaseFindMany },
    invoice: { create: vi.fn(), findMany: mocks.invoiceFindMany },
    invoiceLineItem: { create: vi.fn() },
    $transaction: mocks.runTransaction,
  },
}))
vi.mock('@/lib/invoice-status', () => ({ recalcInvoiceStatus: mocks.recalc }))
vi.mock('@/lib/log', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))

import { POST } from './route'

const originalSecret = process.env.INTERNAL_CRON_SECRET

function request(secret?: string) {
  return new Request('http://localhost/api/rent/generate', {
    method: 'POST',
    headers: secret === undefined ? {} : { 'x-cron-secret': secret },
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.leaseFindMany.mockResolvedValue([])
  mocks.invoiceFindMany.mockResolvedValue([])
  mocks.runTransaction.mockImplementation(async (cb: (tx: unknown) => unknown) => cb({}))
})

afterEach(() => {
  if (originalSecret === undefined) delete process.env.INTERNAL_CRON_SECRET
  else process.env.INTERNAL_CRON_SECRET = originalSecret
})

describe('POST /api/rent/generate cron secret (T29)', () => {
  it('fails closed with 500 when INTERNAL_CRON_SECRET is unset', async () => {
    delete process.env.INTERNAL_CRON_SECRET
    const res = await POST(request())
    expect(res.status).toBe(500)
    expect(await res.json()).toEqual({ error: 'Cron secret not configured' })
    expect(mocks.leaseFindMany).not.toHaveBeenCalled()
  })

  it('returns 401 when the header is missing', async () => {
    process.env.INTERNAL_CRON_SECRET = 'test-secret'
    const res = await POST(request())
    expect(res.status).toBe(401)
    expect(mocks.leaseFindMany).not.toHaveBeenCalled()
  })

  it('returns 401 when the secret does not match', async () => {
    process.env.INTERNAL_CRON_SECRET = 'test-secret'
    const res = await POST(request('wrong-secret'))
    expect(res.status).toBe(401)
    expect(mocks.leaseFindMany).not.toHaveBeenCalled()
  })

  it('returns 401 when the secret has a different byte length', async () => {
    process.env.INTERNAL_CRON_SECRET = 'test-secret'
    const res = await POST(request('short'))
    expect(res.status).toBe(401)
    expect(mocks.leaseFindMany).not.toHaveBeenCalled()
  })

  it('runs when the x-cron-secret header matches', async () => {
    process.env.INTERNAL_CRON_SECRET = 'test-secret'
    const res = await POST(request('test-secret'))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ generated: 0, skipped: 0, failed: 0 })
    expect(mocks.leaseFindMany).toHaveBeenCalledTimes(1)
  })
})
