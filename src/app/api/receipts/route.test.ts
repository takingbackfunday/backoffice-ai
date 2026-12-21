import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  findMany: vi.fn(),
}))

vi.mock('@clerk/nextjs/server', () => ({ auth: mocks.auth }))
vi.mock('@/lib/prisma', () => ({
  prisma: {
    receipt: { findMany: mocks.findMany },
  },
}))
vi.mock('@/lib/log', () => ({ logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() } }))

import { GET } from './route'

function sampleReceipt() {
  return {
    id: 'receipt-1',
    userId: 'u1',
    projectId: 'proj-123',
    project: { id: 'proj-123', name: 'Acme' },
    transaction: null,
    status: 'READY',
  }
}

async function get(url: string) {
  return GET(new Request(url))
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.auth.mockResolvedValue({ userId: 'u1' })
  mocks.findMany.mockResolvedValue([sampleReceipt()])
})

describe('GET /api/receipts', () => {
  it('returns 401 when unauthenticated', async () => {
    mocks.auth.mockResolvedValue({ userId: null })
    const res = await get('http://localhost/api/receipts?projectId=proj-123')
    expect(res.status).toBe(401)
    expect(mocks.findMany).not.toHaveBeenCalled()
  })

  it('filters by canonical projectId', async () => {
    const res = await get('http://localhost/api/receipts?projectId=proj-123')
    expect(res.status).toBe(200)
    expect(mocks.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { userId: 'u1', projectId: 'proj-123' },
      }),
    )
  })

  it('still filters by legacy workspaceId (bookmarked links)', async () => {
    const res = await get('http://localhost/api/receipts?workspaceId=proj-123')
    expect(res.status).toBe(200)
    expect(mocks.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { userId: 'u1', projectId: 'proj-123' },
      }),
    )
  })

  it('accepts identical projectId and workspaceId together', async () => {
    const res = await get('http://localhost/api/receipts?projectId=proj-123&workspaceId=proj-123')
    expect(res.status).toBe(200)
  })

  it('rejects conflicting projectId/workspaceId with 400', async () => {
    const res = await get('http://localhost/api/receipts?projectId=proj-1&workspaceId=proj-2')
    expect(res.status).toBe(400)
    const json = await res.json()
    expect(json.error).toBe('Conflicting assignment fields.')
    expect(mocks.findMany).not.toHaveBeenCalled()
  })

  it('rejects repeated projectId keys with 400 instead of dropping the filter', async () => {
    const res = await get('http://localhost/api/receipts?projectId=proj-1&projectId=proj-2')
    expect(res.status).toBe(400)
    expect(mocks.findMany).not.toHaveBeenCalled()
  })

  it('rejects an empty project filter with 400', async () => {
    const res = await get('http://localhost/api/receipts?projectId=')
    expect(res.status).toBe(400)
    expect(mocks.findMany).not.toHaveBeenCalled()
  })

  it('is unfiltered when no project param is present', async () => {
    const res = await get('http://localhost/api/receipts')
    expect(res.status).toBe(200)
    expect(mocks.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: 'u1' } }),
    )
  })

  it('emits canonical and legacy scalar + nested project fields in the response', async () => {
    const res = await get('http://localhost/api/receipts?projectId=proj-123')
    const json = await res.json()
    expect(json.data).toHaveLength(1)
    expect(json.data[0]).toMatchObject({
      projectId: 'proj-123',
      workspaceId: 'proj-123',
      project: { id: 'proj-123', name: 'Acme' },
      workspace: { id: 'proj-123', name: 'Acme' },
    })
  })

  it('emits null legacy fields when the receipt has no project', async () => {
    mocks.findMany.mockResolvedValue([{ ...sampleReceipt(), projectId: null, project: null }])
    const res = await get('http://localhost/api/receipts')
    const json = await res.json()
    expect(json.data[0]).toMatchObject({ projectId: null, workspaceId: null, project: null, workspace: null })
  })
})
