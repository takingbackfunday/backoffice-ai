import { describe, expect, it } from 'vitest'
import { isTenantRole } from '@/lib/role-guard'

describe('isTenantRole', () => {
  it('is true only when metadata.role is tenant', () => {
    expect(isTenantRole({ metadata: { role: 'tenant' } })).toBe(true)
  })

  it('is false for owner roles, missing metadata, and malformed claims', () => {
    expect(isTenantRole({ metadata: { role: 'owner' } })).toBe(false)
    expect(isTenantRole({ metadata: {} })).toBe(false)
    expect(isTenantRole({})).toBe(false)
    expect(isTenantRole(null)).toBe(false)
    expect(isTenantRole(undefined)).toBe(false)
    expect(isTenantRole('tenant')).toBe(false)
    expect(isTenantRole({ metadata: { role: 'TENANT' } })).toBe(false)
  })
})
