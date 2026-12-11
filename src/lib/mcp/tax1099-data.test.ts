import { describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/prisma', () => ({ prisma: {} }))

import { createVendorSchema, updateVendorTaxProfileSchema } from './tax1099-data'

describe('createVendorSchema', () => {
  it('applies SDD-exact defaults and trims the name', () => {
    const parsed = createVendorSchema.parse({ name: '  Juan Garcia  ' })
    expect(parsed).toMatchObject({
      name: 'Juan Garcia', taxClassification: 'UNKNOWN', isAttorney: false,
      is1099Trackable: true, allowDuplicateName: false,
    })
  })

  it('rejects TIN input by construction (strictObject, no tax fields)', () => {
    expect(createVendorSchema.safeParse({ name: 'Juan Garcia', taxId: '123-45-6789' }).success).toBe(false)
    expect(createVendorSchema.safeParse({ name: 'Juan Garcia', taxIdCipher: 'sealed' }).success).toBe(false)
    expect(createVendorSchema.safeParse({ userId: 'other' }).success).toBe(false)
  })

  it('bounds name and accepts an atomic payee link', () => {
    expect(createVendorSchema.safeParse({ name: '' }).success).toBe(false)
    expect(createVendorSchema.safeParse({ name: 'x'.repeat(201) }).success).toBe(false)
    expect(createVendorSchema.safeParse({ name: 'Juan Garcia', linkPayeeId: 'payee-1' }).success).toBe(true)
  })

  it('keeps update_vendor_tax_profile TIN-free too', () => {
    expect(updateVendorTaxProfileSchema.safeParse({ vendorId: 'v1', taxId: '123' }).success).toBe(false)
  })
})
