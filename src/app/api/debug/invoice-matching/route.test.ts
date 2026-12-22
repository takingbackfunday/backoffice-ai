import { expect, it, vi } from 'vitest'
import { GET } from './route'

const mocks = vi.hoisted(() => ({ tenant: vi.fn(), find: vi.fn() }))
vi.mock('@clerk/nextjs/server', () => ({ auth: async () => ({ userId: 'owner' }) }))
vi.mock('@/lib/role-guard', () => ({ resolveIsTenantRole: mocks.tenant }))
vi.mock('@/lib/prisma', () => ({ prisma: { transaction: { findUnique: mocks.find } } }))

it('checks role and scopes diagnostics before loading transaction details', async () => {
  const request = new Request('http://localhost/api/debug/invoice-matching?txId=foreign')
  mocks.tenant.mockResolvedValueOnce(true).mockResolvedValueOnce(false)
  expect((await GET(request)).status).toBe(403)
  expect(mocks.find).not.toHaveBeenCalled()
  mocks.find.mockResolvedValue(null)
  expect(await (await GET(request)).json()).toEqual({ tx: null, logs: ['transaction not found'] })
  expect(mocks.find.mock.calls[0][0].where).toEqual({
    id: 'foreign', account: { userId: 'owner' }, OR: [{ projectId: null }, { project: { userId: 'owner' } }],
  })
})
