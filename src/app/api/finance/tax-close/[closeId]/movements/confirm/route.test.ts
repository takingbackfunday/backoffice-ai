import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TaxCloseServiceError } from '@/lib/tax-close/service'
import { POST } from './route'

const mocks = vi.hoisted(() => ({ auth: vi.fn(), confirm: vi.fn(), tenant: vi.fn() }))
vi.mock('@clerk/nextjs/server', () => ({ auth: mocks.auth }))
vi.mock('@/lib/role-guard', () => ({ resolveIsTenantRole: mocks.tenant }))
vi.mock('@/lib/prisma', () => ({ prisma: {} }))
vi.mock('@/lib/tax-close/service', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/tax-close/service')>()),
  confirmMovementMatch: mocks.confirm,
}))

const origin = 'https://backoffice.example'
const pair = {
  confirmed: true, expectedUpdatedAt: '2026-01-02T03:04:05.006Z', reviewHash: '1'.repeat(64),
  kind: 'TRANSFER', fromTransactionId: 'out', toTransactionId: 'in', matchedCents: 500,
}
function send(body: unknown, headers: Record<string, string> = {}) {
  return POST(new Request(`${origin}/api/finance/tax-close/close-1/movements/confirm`, {
    method: 'POST', headers: { origin, cookie: '__session=present', 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  }), { params: Promise.resolve({ closeId: 'close-1' }) })
}

describe('attended movement confirmation', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubEnv('NEXT_PUBLIC_APP_URL', origin)
    mocks.auth.mockResolvedValue({ userId: 'owner', sessionId: 'session' })
    mocks.tenant.mockResolvedValue(false)
    mocks.confirm.mockResolvedValue({ matchId: 'saved', closeId: 'close-1' })
  })
  afterEach(() => vi.unstubAllEnvs())

  it('uses the session owner and URL close, not actor fields from the request', async () => {
    const response = await send(pair)
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ data: { matchId: 'saved' } })
    expect(mocks.confirm).toHaveBeenCalledWith('owner', { ...pair, closeId: 'close-1' })
  })

  it('rejects incomplete, unconfirmed, partial, or over-specified writes', async () => {
    for (const change of [
      { confirmed: false }, { confirmed: undefined }, { expectedUpdatedAt: undefined }, { reviewHash: '' },
      { matchedCents: 1.1 }, { matchedCents: 0 }, { remainderCents: 1 }, { reviewerUserId: 'other' },
      { closeId: 'other' }, { windowDays: 1 }, { kind: 'OTHER' },
    ]) expect((await send({ ...pair, ...change })).status).toBe(400)
    expect(mocks.confirm).not.toHaveBeenCalled()
  })

  it('requires a same-origin owner browser session', async () => {
    expect((await send(pair, { authorization: 'Bearer test' })).status).toBe(401)
    expect((await send(pair, { origin: 'https://other.example' })).status).toBe(403)
    mocks.auth.mockResolvedValueOnce({ userId: 'owner', sessionId: null })
    expect((await send(pair)).status).toBe(401)
    mocks.tenant.mockResolvedValue(true)
    expect((await send(pair)).status).toBe(403)
    expect(mocks.confirm).not.toHaveBeenCalled()
  })

  it('preserves the conflict status and rescan guidance', async () => {
    mocks.confirm.mockRejectedValueOnce(new TaxCloseServiceError('Scan again.', 409, 'STALE_MOVEMENT'))
    const result = await send(pair)
    expect(result.status).toBe(409)
    expect(await result.json()).toEqual({ data: null, error: 'Scan again.', meta: { code: 'STALE_MOVEMENT' } })
  })
})
