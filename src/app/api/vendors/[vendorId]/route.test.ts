import { expect, it, vi } from 'vitest'
import { GET } from './route'

const mocks = vi.hoisted(() => ({ vendor: vi.fn(), requireVendor: vi.fn() }))
vi.mock('@clerk/nextjs/server', () => ({ auth: async () => ({ userId: 'owner' }) }))
vi.mock('@/lib/role-guard', () => ({ resolveIsTenantRole: async () => false }))
vi.mock('@/lib/authz', () => ({ requireVendor: mocks.requireVendor }))
vi.mock('@/lib/prisma', () => ({ prisma: { vendor: { findUnique: mocks.vendor } } }))

it('scopes vendor projects to the caller and keeps both bill assignment keys at each depth', async () => {
  const project = { id: 'p', name: 'Client', slug: 'client' }
  mocks.vendor.mockResolvedValue({
    id: 'v', taxId: null, taxIdCipher: null, bills: [{ projectId: null }],
    workOrders: [{ projectId: 'p', project, bills: [{ projectId: 'p' }] }],
  })
  const res = await GET(new Request('http://localhost/api/vendors/v'), { params: Promise.resolve({ vendorId: 'v' }) })
  expect(mocks.requireVendor).toHaveBeenCalledWith('owner', 'v')
  expect(mocks.vendor.mock.calls[0][0]).toMatchObject({
    where: { id: 'v', userId: 'owner' },
    include: { workOrders: { where: { userId: 'owner', project: { userId: 'owner' } } }, bills: { where: { userId: 'owner' } } },
  })
  expect((await res.json()).data).toMatchObject({
    bills: [{ projectId: null, workspaceId: null }],
    workOrders: [{ project, workspace: project, projectId: 'p', workspaceId: 'p', bills: [{ projectId: 'p', workspaceId: 'p' }] }],
  })
})
