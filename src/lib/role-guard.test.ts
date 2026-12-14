import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ getUser: vi.fn() }))

vi.mock('@clerk/nextjs/server', () => ({
  clerkClient: async () => ({ users: { getUser: mocks.getUser } }),
}))

import { isTenantRole, resolveIsTenantRole } from '@/lib/role-guard'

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

describe('resolveIsTenantRole', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('uses explicit session claims without calling Clerk', async () => {
    expect(await resolveIsTenantRole('user_1', { metadata: { role: 'tenant' } })).toBe(true)
    expect(await resolveIsTenantRole('user_1', { metadata: { role: 'owner' } })).toBe(false)
    expect(mocks.getUser).not.toHaveBeenCalled()
  })

  it('falls back to Clerk publicMetadata when the session token omits metadata', async () => {
    mocks.getUser.mockResolvedValue({ publicMetadata: { role: 'tenant' } })
    expect(await resolveIsTenantRole('user_tenant', {})).toBe(true)
    expect(mocks.getUser).toHaveBeenCalledWith('user_tenant')

    mocks.getUser.mockResolvedValue({ publicMetadata: {} })
    expect(await resolveIsTenantRole('user_owner', {})).toBe(false)
  })

  it('fails closed (non-tenant) when Clerk lookup errors and for unauthenticated calls', async () => {
    mocks.getUser.mockRejectedValue(new Error('clerk unavailable'))
    expect(await resolveIsTenantRole('user_1', {})).toBe(false)
    mocks.getUser.mockClear()
    expect(await resolveIsTenantRole(null, {})).toBe(false)
    expect(mocks.getUser).not.toHaveBeenCalled()
  })
})
