import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  vendorFindFirst: vi.fn(),
  vendorCreate: vi.fn(),
  payeeFindFirst: vi.fn(),
  payeeUpdate: vi.fn(),
  runTransaction: vi.fn(),
}))

vi.mock('@/lib/prisma', () => ({ prisma: {
  vendor: { findFirst: mocks.vendorFindFirst, create: mocks.vendorCreate },
  payee: { findFirst: mocks.payeeFindFirst, update: mocks.payeeUpdate },
  $transaction: mocks.runTransaction,
} }))

import { createVendorTaxProfile } from './service'

const createdRow = (overrides: Record<string, unknown> = {}) => ({
  id: 'vendor-1', name: 'Juan Garcia', taxClassification: 'UNKNOWN', isAttorney: false,
  is1099Trackable: true, mailingAddress: null, taxId: null, taxIdCipher: null, ...overrides,
})

beforeEach(() => {
  vi.clearAllMocks()
  mocks.vendorFindFirst.mockResolvedValue(null)
  mocks.vendorCreate.mockResolvedValue(createdRow())
  mocks.payeeFindFirst.mockResolvedValue({ id: 'payee-1', vendorId: null })
  mocks.payeeUpdate.mockResolvedValue({})
  mocks.runTransaction.mockImplementation(async (cb: (tx: unknown) => unknown) => cb({
    vendor: { create: mocks.vendorCreate },
    payee: { findFirst: mocks.payeeFindFirst, update: mocks.payeeUpdate },
  }))
})

describe('createVendorTaxProfile', () => {
  it('creates a vendor with no TIN fields and tinStatus MISSING', async () => {
    const result = await createVendorTaxProfile('user-1', { name: ' Juan Garcia ' })
    expect(result).toEqual({
      id: 'vendor-1', name: 'Juan Garcia', taxClassification: 'UNKNOWN', isAttorney: false,
      is1099Trackable: true, mailingAddress: null, tinStatus: 'MISSING', linkedPayeeId: null,
    })
    const data = mocks.vendorCreate.mock.calls[0][0].data
    expect(data).toMatchObject({ userId: 'user-1', name: 'Juan Garcia' })
    expect(data).not.toHaveProperty('taxId')
    expect(data).not.toHaveProperty('taxIdCipher')
  })

  it('rejects a case-insensitive duplicate name unless allowDuplicateName passes', async () => {
    mocks.vendorFindFirst.mockResolvedValue({ id: 'existing-1' })
    await expect(createVendorTaxProfile('user-1', { name: 'juan garcia' })).rejects.toMatchObject({
      status: 409, code: 'DUPLICATE_VENDOR_NAME', existingVendorId: 'existing-1',
    })
    expect(mocks.vendorCreate).not.toHaveBeenCalled()

    mocks.vendorFindFirst.mockClear()
    await expect(createVendorTaxProfile('user-1', { name: 'juan garcia', allowDuplicateName: true }))
      .resolves.toMatchObject({ id: 'vendor-1' })
    expect(mocks.vendorFindFirst).not.toHaveBeenCalled()
  })

  it('links the payee atomically in the same transaction', async () => {
    const result = await createVendorTaxProfile('user-1', { name: 'Juan Garcia', linkPayeeId: 'payee-1' })
    expect(result.linkedPayeeId).toBe('payee-1')
    expect(mocks.payeeUpdate).toHaveBeenCalledWith({ where: { id: 'payee-1' }, data: { vendorId: 'vendor-1' } })
  })

  it('refuses an already-linked payee before creating anything', async () => {
    mocks.payeeFindFirst.mockResolvedValue({ id: 'payee-1', vendorId: 'other-vendor' })
    await expect(createVendorTaxProfile('user-1', { name: 'Juan Garcia', linkPayeeId: 'payee-1' }))
      .rejects.toMatchObject({ status: 409, code: 'PAYEE_ALREADY_LINKED' })
    expect(mocks.vendorCreate).not.toHaveBeenCalled()
    expect(mocks.payeeUpdate).not.toHaveBeenCalled()
  })

  it('rejects a foreign or missing payee', async () => {
    mocks.payeeFindFirst.mockResolvedValue(null)
    await expect(createVendorTaxProfile('user-1', { name: 'Juan Garcia', linkPayeeId: 'payee-x' }))
      .rejects.toThrow('Payee not found')
    expect(mocks.vendorCreate).not.toHaveBeenCalled()
  })
})
