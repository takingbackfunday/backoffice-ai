import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ auth: vi.fn(), findSession: vi.fn(), open: vi.fn() }))
vi.mock('@clerk/nextjs/server', () => ({ auth: mocks.auth }))
vi.mock('@/lib/prisma', () => ({ prisma: { bankImportSession: { findFirst: mocks.findSession } } }))
vi.mock('@/lib/bank-import/secret-box', () => ({ open: mocks.open }))

import { GET } from './route'

const session = { status: 'AWAITING_LOGIN', liveUrlEnc: 'sealed-test-value' }

async function getViewer() {
  const response = await GET(new Request('http://localhost/api/bank-import/sessions/test/live-view'), {
    params: Promise.resolve({ id: 'test' }),
  })
  expect(response.headers.get('Cache-Control')).toBe('private, no-store')
  return response
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.stubEnv('BANK_IMPORT_ENABLED', '1')
  vi.stubEnv('BANK_IMPORT_ENABLED_USER_IDS', 'owner')
  mocks.auth.mockResolvedValue({ userId: 'owner', sessionClaims: { metadata: { role: 'owner' } } })
  mocks.findSession.mockResolvedValue(session)
})

afterEach(() => { vi.unstubAllEnvs() })

describe('bank import live viewer', () => {
  it('returns the normalized viewer only for the authenticated owner', async () => {
    mocks.open.mockReturnValue('https://cloud.eu.browser-use.com/live?wss=wss%3A%2F%2Fexample.test')
    const response = await getViewer()
    expect(mocks.findSession).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'test', userId: 'owner' } }))
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      data: { url: 'https://live.browser-use.com/?wss=wss%3A%2F%2Fexample.test' }, error: null,
    })
  })

  it('does not open a link for an unowned or finished session', async () => {
    mocks.findSession.mockResolvedValueOnce(null).mockResolvedValueOnce({ ...session, status: 'CANCELLED' })
    expect((await getViewer()).status).toBe(404)
    expect((await getViewer()).status).toBe(409)
    expect(mocks.open).not.toHaveBeenCalled()
  })

  it('keeps the EU viewer credential in the fragment and rejects a conflicting query', async () => {
    const fragment = '#wss=https%3A%2F%2Fexample.test%2F%3Ftoken%3Dprivate-marker'
    mocks.open.mockReturnValueOnce(`https://cloud.eu.browser-use.com/live${fragment}`)
      .mockReturnValueOnce(`https://cloud.eu.browser-use.com/live?wss=wss://other.test/${fragment}`)
    const response = await getViewer()
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ data: { url: `https://live.browser-use.com/${fragment}` }, error: null })
    const conflict = await getViewer()
    expect(conflict.status).toBe(409)
    const body = await conflict.json()
    expect(body.meta.code).toBe('VIEWER_UNSUPPORTED')
    expect(JSON.stringify(body)).not.toContain('private-marker')
  })

  it.each(['VIEWER_UNREADABLE', 'VIEWER_UNSUPPORTED'])('reports %s without revealing link or error details', async code => {
    mocks.open.mockImplementation(() => {
      if (code === 'VIEWER_UNREADABLE') throw new Error('private-marker')
      return 'https://example.test/private-marker'
    })
    const response = await getViewer()
    expect(response.status).toBe(409)
    const body = await response.json()
    expect(body).toMatchObject({ data: null, meta: { code } })
    expect(JSON.stringify(body)).not.toMatch(/private-marker|sealed-test-value/)
  })
})
