import { beforeEach, describe, expect, it, vi } from 'vitest'
import { assertCashRowUnlinked, CashRowConflictError, CASH_ROW_ALREADY_LINKED } from '@/lib/cash-row-exclusivity'
import { cashRowConflictResponse } from '@/lib/api-response'

const mocks = vi.hoisted(() => ({
  paymentFindFirst: vi.fn(),
  depositFindFirst: vi.fn(),
  billFindFirst: vi.fn(),
}))

const tx = {
  invoicePayment: { findFirst: mocks.paymentFindFirst },
  securityDepositEvent: { findFirst: mocks.depositFindFirst },
  bill: { findFirst: mocks.billFindFirst },
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.paymentFindFirst.mockResolvedValue(null)
  mocks.depositFindFirst.mockResolvedValue(null)
  mocks.billFindFirst.mockResolvedValue(null)
})

describe('assertCashRowUnlinked (T06)', () => {
  it('passes when no obligation row links the transaction', async () => {
    await expect(assertCashRowUnlinked(tx as never, 'tx-1')).resolves.toBeUndefined()
    expect(mocks.paymentFindFirst).toHaveBeenCalledWith({
      where: { transactionId: 'tx-1', voidedAt: null },
      select: { id: true },
    })
    expect(mocks.depositFindFirst).toHaveBeenCalledWith({
      where: { transactionId: 'tx-1' },
      select: { id: true },
    })
    expect(mocks.billFindFirst).toHaveBeenCalledWith({
      where: { transactionId: 'tx-1' },
      select: { id: true },
    })
  })

  it.each([
    ['invoicePayment', mocks.paymentFindFirst],
    ['securityDepositEvent', mocks.depositFindFirst],
    ['bill', mocks.billFindFirst],
  ] as const)('throws 409 CASH_ROW_ALREADY_LINKED when linked to %s', async (_label, spy) => {
    spy.mockResolvedValue({ id: 'linked-1' })
    await expect(assertCashRowUnlinked(tx as never, 'tx-1')).rejects.toMatchObject({
      name: 'CashRowConflictError',
      status: 409,
      code: CASH_ROW_ALREADY_LINKED,
    })
  })

  it('maps conflict errors to a 409 API response with meta code', async () => {
    const res = cashRowConflictResponse(new CashRowConflictError())
    expect(res).not.toBeNull()
    expect(res!.status).toBe(409)
    expect(await res!.json()).toMatchObject({
      error: expect.any(String),
      meta: { code: CASH_ROW_ALREADY_LINKED },
    })
  })
})
