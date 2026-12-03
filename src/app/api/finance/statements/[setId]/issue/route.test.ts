import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  class FinancialStatementsError extends Error {
    status: number
    code?: string
    constructor(message: string, status = 400, code?: string) {
      super(message)
      this.status = status
      this.code = code
    }
  }
  return { auth: vi.fn(), issue: vi.fn(), FinancialStatementsError }
})

vi.mock('@clerk/nextjs/server', () => ({ auth: mocks.auth }))
vi.mock('@/lib/prisma', () => ({ prisma: {} }))
vi.mock('@/lib/financial-statements/service', () => ({
  FinancialStatementsError: mocks.FinancialStatementsError,
  financialStatements: { issueStatements: mocks.issue },
}))

import { POST } from './route'

const previewHash = 'a'.repeat(64)
const origin = 'https://backoffice.example'
const attestation = { name: 'Samuel', title: 'Owner' }

function send(body: unknown, headers: Record<string, string> = {}) {
  return POST(new Request(`${origin}/api/finance/statements/set-1/issue`, {
    method: 'POST',
    headers: { origin, cookie: '__session=present', 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  }), { params: Promise.resolve({ setId: 'set-1' }) })
}

describe('statement issue route', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubEnv('NEXT_PUBLIC_APP_URL', origin)
    vi.stubEnv('FINANCIAL_STATEMENTS_ENABLED', '1')
    mocks.auth.mockResolvedValue({ userId: 'owner', sessionId: 'session' })
    mocks.issue.mockResolvedValue({ id: 'snapshot', revision: 1, contentHash: previewHash, isDraft: false })
  })
  afterEach(() => vi.unstubAllEnvs())

  it('passes the authenticated actor, preview hash and attestation to the service', async () => {
    const response = await send({ previewHash, attestation })
    expect(response.status).toBe(201)
    expect(mocks.issue).toHaveBeenCalledWith('owner', 'set-1', previewHash, attestation)
  })

  it('refuses bearer credentials, missing sessions and cross-origin requests', async () => {
    expect((await send({ previewHash, attestation }, { authorization: 'Bearer token' })).status).toBe(401)
    expect((await send({ previewHash, attestation }, { origin: 'https://other.example' })).status).toBe(403)
    mocks.auth.mockResolvedValue({ userId: 'owner', sessionId: null })
    expect((await send({ previewHash, attestation })).status).toBe(401)
    expect(mocks.issue).not.toHaveBeenCalled()
  })

  it('requires a well-formed preview hash and attestation, and rejects extra fields', async () => {
    expect((await send({ previewHash: 'short', attestation })).status).toBe(400)
    expect((await send({ previewHash, attestation: { name: 'Samuel' } })).status).toBe(400)
    expect((await send({ previewHash, attestation, userId: 'someone-else' })).status).toBe(400)
    expect(mocks.issue).not.toHaveBeenCalled()
  })

  it('maps service conflicts to their status', async () => {
    mocks.issue.mockRejectedValueOnce(new mocks.FinancialStatementsError('The statements changed after preview.', 409))
    const response = await send({ previewHash, attestation })
    expect(response.status).toBe(409)
    expect((await response.json()).error).toContain('changed after preview')
  })

  it('is hidden when the feature flag is off', async () => {
    vi.stubEnv('FINANCIAL_STATEMENTS_ENABLED', '0')
    expect((await send({ previewHash, attestation })).status).toBe(404)
    expect(mocks.issue).not.toHaveBeenCalled()
  })
})
