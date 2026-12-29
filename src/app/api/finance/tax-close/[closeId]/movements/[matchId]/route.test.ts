import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DELETE } from './route'

const mocks = vi.hoisted(() => ({ auth: vi.fn(), unmatch: vi.fn() }))
vi.mock('@clerk/nextjs/server', () => ({ auth: mocks.auth }))
vi.mock('@/lib/prisma', () => ({ prisma: {} }))
vi.mock('@/lib/tax-close/service', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/tax-close/service')>()),
  unmatchMovementMatch: mocks.unmatch,
}))

const origin = 'https://backoffice.example'
const revision = '2025-01-10T00:00:00.000Z'
function send(body: unknown, headers: Record<string, string> = {}) {
  return DELETE(new Request(`${origin}/api/finance/tax-close/close-1/movements/match-1`, {
    method: 'DELETE',
    headers: { origin, cookie: '__session=present', 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  }), { params: Promise.resolve({ closeId: 'close-1', matchId: 'match-1' }) })
}

describe('movement unmatch route', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubEnv('NEXT_PUBLIC_APP_URL', origin)
    mocks.auth.mockResolvedValue({ userId: 'owner', sessionId: 'session' })
    mocks.unmatch.mockResolvedValue({
      matchId: 'match-1', closeId: 'close-1', deleted: true, closeUpdatedAt: '2025-01-10T00:00:00.001Z',
    })
  })
  afterEach(() => vi.unstubAllEnvs())

  it('removes one match with the reviewed close revision', async () => {
    const response = await send({ expectedUpdatedAt: revision })
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      data: { matchId: 'match-1', closeId: 'close-1', deleted: true }, error: null,
    })
    expect(mocks.unmatch).toHaveBeenCalledWith('owner', {
      closeId: 'close-1', matchId: 'match-1', expectedUpdatedAt: revision,
    })
  })

  it('rejects a missing revision or extra actor fields before calling the service', async () => {
    expect((await send({})).status).toBe(400)
    expect((await send({ expectedUpdatedAt: revision, userId: 'other' })).status).toBe(400)
    expect(mocks.unmatch).not.toHaveBeenCalled()
  })

  it('rejects bearer or cross-origin requests', async () => {
    expect((await send({ expectedUpdatedAt: revision }, { authorization: 'Bearer token' })).status).toBe(401)
    expect((await send({ expectedUpdatedAt: revision }, { origin: 'https://other.example' })).status).toBe(403)
    expect(mocks.unmatch).not.toHaveBeenCalled()
  })
})
