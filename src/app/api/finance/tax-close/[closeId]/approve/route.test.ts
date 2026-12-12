import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { POST } from './route'

const mocks = vi.hoisted(() => ({ auth: vi.fn(), approve: vi.fn() }))
vi.mock('@clerk/nextjs/server', () => ({ auth: mocks.auth }))
vi.mock('@/lib/prisma', () => ({ prisma: {} }))
vi.mock('@/lib/tax-close/report', () => ({ approveFinalTaxClose: mocks.approve, taxCloseExportPath: () => '/snapshot' }))

const previewHash = 'a'.repeat(64)
const origin = 'https://backoffice.example'

function send(body: unknown, headers: Record<string, string> = {}) {
  return POST(new Request(`${origin}/api/finance/tax-close/close-1/approve`, {
    method: 'POST', headers: { origin, cookie: '__session=present', 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  }), { params: Promise.resolve({ closeId: 'close-1' }) })
}

describe('final approval route', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubEnv('NEXT_PUBLIC_APP_URL', origin)
    vi.stubEnv('TAX_CLOSE_FINAL_APPROVAL_ENABLED', '1')
    mocks.auth.mockResolvedValue({ userId: 'owner', sessionId: 'session' })
    mocks.approve.mockResolvedValue({ id: 'snapshot', revision: 1, contentHash: previewHash, isDraft: false })
  })
  afterEach(() => vi.unstubAllEnvs())

  it('passes the authenticated actor and confirmed preview hash to the service', async () => {
    const res = await send({ previewHash, confirmed: true })
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('private, no-store')
    expect(mocks.approve).toHaveBeenCalledWith('owner', 'close-1', previewHash)
  })

  it('passes the owner-attested acknowledgement (and lock-through) through to the service', async () => {
    const res = await send({ previewHash, confirmed: true, acknowledgeOwnerAttestedPeriods: true, lockThrough: true })
    expect(res.status).toBe(200)
    expect(mocks.approve).toHaveBeenCalledWith('owner', 'close-1', previewHash, { lockThrough: true, acknowledgeOwnerAttestedPeriods: true })
    // A non-boolean acknowledgement is rejected before the service is called.
    vi.clearAllMocks()
    mocks.approve.mockResolvedValue({ id: 'snapshot', revision: 1, contentHash: previewHash, isDraft: false })
    expect((await send({ previewHash, confirmed: true, acknowledgeOwnerAttestedPeriods: 'yes' })).status).toBe(400)
    expect(mocks.approve).not.toHaveBeenCalled()
  })

  it('rejects bearer credentials, missing sessions and cross-origin requests', async () => {
    expect((await send({ previewHash, confirmed: true }, { authorization: 'Bearer token' })).status).toBe(401)
    expect((await send({ previewHash, confirmed: true }, { origin: 'https://other.example' })).status).toBe(403)
    mocks.auth.mockResolvedValue({ userId: 'owner', sessionId: null })
    expect((await send({ previewHash, confirmed: true })).status).toBe(401)
    expect(mocks.approve).not.toHaveBeenCalled()
  })

  it('requires an explicit confirmation and rejects caller-supplied actor IDs', async () => {
    expect((await send({ previewHash })).status).toBe(400)
    expect((await send({ previewHash, confirmed: true, userId: 'someone-else' })).status).toBe(400)
    expect(mocks.approve).not.toHaveBeenCalled()
  })

  it('keeps final approval unavailable unless the deployment opts in', async () => {
    vi.stubEnv('TAX_CLOSE_FINAL_APPROVAL_ENABLED', '0')
    expect((await send({ previewHash, confirmed: true })).status).toBe(404)
    expect(mocks.approve).not.toHaveBeenCalled()
  })
})
