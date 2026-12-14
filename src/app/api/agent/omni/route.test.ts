import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  runOmniAgent: vi.fn(),
}))

vi.mock('@clerk/nextjs/server', () => ({ auth: mocks.auth }))
vi.mock('@/lib/agent/omni-agent', () => ({ runOmniAgent: mocks.runOmniAgent }))
vi.mock('@/lib/log', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))

import { POST } from './route'

function request(body: unknown) {
  return new Request('http://localhost/api/agent/omni', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.auth.mockResolvedValue({ userId: 'owner-1', sessionClaims: { metadata: { role: 'owner' } } })
  mocks.runOmniAgent.mockResolvedValue({ answer: 'ok', toolsUsed: [] })
})

describe('POST /api/agent/omni defense-in-depth role guard (T29)', () => {
  it('rejects tenant sessions with 403 before calling the agent', async () => {
    mocks.auth.mockResolvedValue({ userId: 'tenant-1', sessionClaims: { metadata: { role: 'tenant' } } })
    const res = await POST(request({ question: 'Show my spending' }))
    expect(res.status).toBe(403)
    expect(await res.json()).toMatchObject({ error: 'Forbidden' })
    expect(mocks.runOmniAgent).not.toHaveBeenCalled()
  })

  it('returns 401 for unauthenticated callers', async () => {
    mocks.auth.mockResolvedValue({ userId: null, sessionClaims: null })
    const res = await POST(request({ question: 'Show my spending' }))
    expect(res.status).toBe(401)
    expect(mocks.runOmniAgent).not.toHaveBeenCalled()
  })

  it('allows an authenticated owner', async () => {
    const res = await POST(request({ question: 'Hello' }))
    expect(res.status).toBe(200)
    expect(mocks.runOmniAgent).toHaveBeenCalledTimes(1)
  })
})
