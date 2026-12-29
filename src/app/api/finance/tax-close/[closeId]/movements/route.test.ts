import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GET } from './route'

const mocks = vi.hoisted(() => ({ auth: vi.fn(), list: vi.fn() }))
vi.mock('@clerk/nextjs/server', () => ({ auth: mocks.auth }))
vi.mock('@/lib/prisma', () => ({ prisma: {} }))
vi.mock('@/lib/tax-close/service', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/tax-close/service')>()),
  listCloseMovementMatches: mocks.list,
}))

const origin = 'https://backoffice.example'
const request = () => GET(new Request(`${origin}/api/finance/tax-close/close-1/movements`, {
  headers: { cookie: '__session=present' },
}), { params: Promise.resolve({ closeId: 'close-1' }) })

describe('saved movement matches read route', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.auth.mockResolvedValue({ userId: 'owner', sessionId: 'session' })
    mocks.list.mockResolvedValue({
      closeId: 'close-1', closeUpdatedAt: '2025-01-10T00:00:00.000Z', editable: true,
      lockedThroughDate: null, matches: [],
    })
  })
  afterEach(() => vi.unstubAllEnvs())

  it('returns the owner-scoped close recovery view without caching', async () => {
    const response = await request()
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    expect(await response.json()).toMatchObject({ data: { closeId: 'close-1', editable: true, matches: [] }, error: null })
    expect(mocks.list).toHaveBeenCalledWith('owner', 'close-1')
  })

  it('requires authentication', async () => {
    mocks.auth.mockResolvedValue({ userId: null, sessionId: null })
    expect((await request()).status).toBe(401)
    expect(mocks.list).not.toHaveBeenCalled()
  })
})
