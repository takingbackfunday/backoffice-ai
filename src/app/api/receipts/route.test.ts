import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  findMany: vi.fn(),
  receiptFindFirst: vi.fn(),
  transactionFindFirst: vi.fn(),
}))

vi.mock('@clerk/nextjs/server', () => ({ auth: mocks.auth }))
vi.mock('@/lib/prisma', () => ({
  prisma: {
    receipt: { findMany: mocks.findMany, findFirst: mocks.receiptFindFirst },
    transaction: { findFirst: mocks.transactionFindFirst },
  },
}))
vi.mock('@/lib/log', () => ({ logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() } }))

import { GET } from './route'

function sampleReceipt() {
  return {
    id: 'receipt-1',
    userId: 'u1',
    projectId: 'proj-123',
    project: { id: 'proj-123', name: 'Acme', userId: 'u1' },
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
  mocks.transactionFindFirst.mockResolvedValue({ id: 'tx-1' })
  mocks.receiptFindFirst.mockResolvedValue({ id: 'receipt-1', transactionId: 'tx-1' })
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
    expect(mocks.findMany.mock.calls[0][0].where).toMatchObject({
      userId: 'u1',
      projectId: 'proj-123',
      project: { is: { id: 'proj-123', userId: 'u1' } },
    })
    expect(mocks.findMany.mock.calls[0][0].include.project.select).toMatchObject({ userId: true })
  })

  it('still filters by legacy workspaceId (bookmarked links)', async () => {
    const res = await get('http://localhost/api/receipts?workspaceId=proj-123')
    expect(res.status).toBe(200)
    expect(mocks.findMany.mock.calls[0][0].where).toMatchObject({
      userId: 'u1',
      projectId: 'proj-123',
      project: { is: { id: 'proj-123', userId: 'u1' } },
    })
  })

  it('owner-scopes a foreign project-id filter so it can match nothing', async () => {
    const res = await get('http://localhost/api/receipts?projectId=proj-foreign')
    expect(res.status).toBe(200)
    expect(mocks.findMany.mock.calls[0][0].where).toMatchObject({
      userId: 'u1',
      projectId: 'proj-foreign',
      project: { is: { id: 'proj-foreign', userId: 'u1' } },
    })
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

  it('never leaks the project owner id in the nested project shape', async () => {
    const res = await get('http://localhost/api/receipts')
    const json = await res.json()
    expect(json.data[0].project).toEqual({ id: 'proj-123', name: 'Acme' })
    expect(json.data[0].workspace).toEqual({ id: 'proj-123', name: 'Acme' })
  })

  it('masks a foreign project link in canonical and legacy fields while keeping the receipt listed', async () => {
    mocks.findMany.mockResolvedValue([{
      ...sampleReceipt(),
      projectId: 'proj-foreign',
      project: { id: 'proj-foreign', name: 'Victim Secret', userId: 'other-user' },
    }])
    const res = await get('http://localhost/api/receipts')
    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.data).toHaveLength(1)
    expect(json.data[0]).toMatchObject({
      id: 'receipt-1',
      projectId: null, workspaceId: null, project: null, workspace: null,
    })
    expect(JSON.stringify(json)).not.toContain('Victim Secret')
    expect(JSON.stringify(json)).not.toContain('proj-foreign')
    expect(JSON.stringify(json)).not.toContain('other-user')
  })

  it('masks a project link whose relation id disagrees with the scalar id', async () => {
    mocks.findMany.mockResolvedValue([{
      ...sampleReceipt(),
      project: { id: 'proj-other', name: 'Mismatch Secret', userId: 'u1' },
    }])
    const res = await get('http://localhost/api/receipts')
    const json = await res.json()
    expect(json.data[0]).toMatchObject({
      projectId: null, workspaceId: null, project: null, workspace: null,
    })
    expect(JSON.stringify(json)).not.toContain('Mismatch Secret')
    expect(JSON.stringify(json)).not.toContain('proj-123')
    expect(JSON.stringify(json)).not.toContain('proj-other')
  })

  it('masks a dangling scalar project id with no relation', async () => {
    mocks.findMany.mockResolvedValue([{ ...sampleReceipt(), project: null }])
    const res = await get('http://localhost/api/receipts')
    const json = await res.json()
    expect(json.data[0]).toMatchObject({
      projectId: null, workspaceId: null, project: null, workspace: null,
    })
    expect(JSON.stringify(json)).not.toContain('proj-123')
  })

  it('emits null legacy fields when the receipt has no project', async () => {
    mocks.findMany.mockResolvedValue([{ ...sampleReceipt(), projectId: null, project: null }])
    const res = await get('http://localhost/api/receipts')
    const json = await res.json()
    expect(json.data[0]).toMatchObject({ projectId: null, workspaceId: null, project: null, workspace: null })
  })

  // ── Exact receipt navigation (D4) ──────────────────────────────────

  it('scopes strictly to an owned transactionId after owner validation', async () => {
    const res = await get('http://localhost/api/receipts?transactionId=tx-1')
    expect(res.status).toBe(200)
    expect(mocks.transactionFindFirst).toHaveBeenCalledWith({
      where: { id: 'tx-1', account: { userId: 'u1' } },
      select: { id: true },
    })
    expect(mocks.findMany.mock.calls[0][0].where).toMatchObject({ userId: 'u1', transactionId: 'tx-1' })
  })

  it('returns 404 for a foreign or missing transactionId and never falls back to unfiltered receipts', async () => {
    mocks.transactionFindFirst.mockResolvedValue(null)
    const res = await get('http://localhost/api/receipts?transactionId=tx-foreign')
    expect(res.status).toBe(404)
    expect(mocks.findMany).not.toHaveBeenCalled()
  })

  it('scopes strictly to an owned receiptId even without a transactionId', async () => {
    mocks.receiptFindFirst.mockResolvedValue({ id: 'receipt-1', transactionId: null })
    const res = await get('http://localhost/api/receipts?receiptId=receipt-1')
    expect(res.status).toBe(200)
    expect(mocks.receiptFindFirst).toHaveBeenCalledWith({
      where: { id: 'receipt-1', userId: 'u1' },
      select: { id: true, transactionId: true },
    })
    expect(mocks.findMany.mock.calls[0][0].where).toMatchObject({ userId: 'u1', id: 'receipt-1' })
    expect(mocks.findMany.mock.calls[0][0].where).not.toHaveProperty('transactionId')
  })

  it('returns 404 for a foreign or missing receiptId and never falls back to unfiltered receipts', async () => {
    mocks.receiptFindFirst.mockResolvedValue(null)
    const res = await get('http://localhost/api/receipts?receiptId=receipt-foreign')
    expect(res.status).toBe(404)
    expect(mocks.findMany).not.toHaveBeenCalled()
  })

  it('requires receiptId and transactionId to describe the same link when both are supplied', async () => {
    const res = await get('http://localhost/api/receipts?transactionId=tx-1&receiptId=receipt-1')
    expect(res.status).toBe(200)
    expect(mocks.findMany.mock.calls[0][0].where).toMatchObject({
      userId: 'u1', transactionId: 'tx-1', id: 'receipt-1',
    })
  })

  it('returns 404 when a both-supplied receipt is attached to a different transaction', async () => {
    mocks.receiptFindFirst.mockResolvedValue({ id: 'receipt-1', transactionId: 'tx-other' })
    const res = await get('http://localhost/api/receipts?transactionId=tx-1&receiptId=receipt-1')
    expect(res.status).toBe(404)
    expect(mocks.findMany).not.toHaveBeenCalled()
  })

  it('returns 404 when a both-supplied receipt is attached to no transaction', async () => {
    mocks.receiptFindFirst.mockResolvedValue({ id: 'receipt-1', transactionId: null })
    const res = await get('http://localhost/api/receipts?transactionId=tx-1&receiptId=receipt-1')
    expect(res.status).toBe(404)
    expect(mocks.findMany).not.toHaveBeenCalled()
  })

  it('intersects a project filter with the exact transaction scope instead of widening it', async () => {
    const res = await get('http://localhost/api/receipts?projectId=proj-123&transactionId=tx-1')
    expect(res.status).toBe(200)
    expect(mocks.findMany.mock.calls[0][0].where).toMatchObject({
      userId: 'u1',
      projectId: 'proj-123',
      project: { is: { id: 'proj-123', userId: 'u1' } },
      transactionId: 'tx-1',
    })
  })

  it('rejects repeated transactionId keys with 400 before any lookup', async () => {
    const res = await get('http://localhost/api/receipts?transactionId=tx-1&transactionId=tx-2')
    expect(res.status).toBe(400)
    expect(mocks.transactionFindFirst).not.toHaveBeenCalled()
    expect(mocks.findMany).not.toHaveBeenCalled()
  })

  it('rejects an empty receiptId with 400 before any lookup', async () => {
    const res = await get('http://localhost/api/receipts?receiptId=')
    expect(res.status).toBe(400)
    expect(mocks.receiptFindFirst).not.toHaveBeenCalled()
    expect(mocks.findMany).not.toHaveBeenCalled()
  })
})
