import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  receiptFindFirst: vi.fn(),
  receiptUpdate: vi.fn(),
  receiptDelete: vi.fn(),
  transactionFindFirst: vi.fn(),
  projectFindFirst: vi.fn(),
}))

vi.mock('@clerk/nextjs/server', () => ({ auth: mocks.auth }))
vi.mock('@/lib/prisma', () => ({
  prisma: {
    receipt: {
      findFirst: mocks.receiptFindFirst,
      update: mocks.receiptUpdate,
      delete: mocks.receiptDelete,
    },
    transaction: { findFirst: mocks.transactionFindFirst },
    project: { findFirst: mocks.projectFindFirst },
  },
}))
vi.mock('@/lib/log', () => ({ logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() } }))

import { PATCH } from './route'

function updatedReceipt(projectId: string | null) {
  return {
    id: 'receipt-1',
    status: 'READY',
    projectId,
    project: projectId ? { id: projectId, name: 'Acme', userId: 'u1' } : null,
    transaction: null,
    extractedData: {},
  }
}

async function patch(body: unknown) {
  return PATCH(
    new Request('http://localhost/api/receipts/receipt-1', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ id: 'receipt-1' }) },
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.auth.mockResolvedValue({ userId: 'u1' })
  mocks.receiptFindFirst.mockResolvedValue({ id: 'receipt-1', userId: 'u1' })
  mocks.projectFindFirst.mockResolvedValue({ id: 'proj-123' })
  mocks.transactionFindFirst.mockResolvedValue({ id: 'tx-1' })
  mocks.receiptUpdate.mockImplementation(async ({ data }: { data: Record<string, unknown> }) =>
    updatedReceipt((data.projectId as string | null | undefined) ?? 'proj-123'),
  )
})

describe('PATCH /api/receipts/[id]', () => {
  it('returns 401 when unauthenticated', async () => {
    mocks.auth.mockResolvedValue({ userId: null })
    const res = await patch({ projectId: 'proj-123' })
    expect(res.status).toBe(401)
    expect(mocks.receiptUpdate).not.toHaveBeenCalled()
  })

  it('returns 404 when the receipt does not belong to the user', async () => {
    mocks.receiptFindFirst.mockResolvedValue(null)
    const res = await patch({ projectId: 'proj-123' })
    expect(res.status).toBe(404)
    expect(mocks.receiptUpdate).not.toHaveBeenCalled()
  })

  it('assigns via canonical projectId, preserving the ownership check', async () => {
    const res = await patch({ projectId: 'proj-123' })
    expect(res.status).toBe(200)
    expect(mocks.projectFindFirst).toHaveBeenCalledWith({
      where: { id: 'proj-123', userId: 'u1' },
      select: { id: true },
    })
    expect(mocks.receiptUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ data: { projectId: 'proj-123' } }),
    )
  })

  it('still assigns via legacy workspaceId', async () => {
    const res = await patch({ workspaceId: 'proj-123' })
    expect(res.status).toBe(200)
    expect(mocks.receiptUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ data: { projectId: 'proj-123' } }),
    )
  })

  it('accepts identical projectId and workspaceId together', async () => {
    const res = await patch({ projectId: 'proj-123', workspaceId: 'proj-123' })
    expect(res.status).toBe(200)
  })

  it('rejects conflicting projectId/workspaceId with 400 and does not update', async () => {
    const res = await patch({ projectId: 'proj-1', workspaceId: 'proj-2' })
    expect(res.status).toBe(400)
    const json = await res.json()
    expect(json.error).toContain('Conflicting assignment fields.')
    expect(mocks.receiptUpdate).not.toHaveBeenCalled()
    expect(mocks.projectFindFirst).not.toHaveBeenCalled()
  })

  it('rejects a null/string conflict between projectId and workspaceId', async () => {
    const res = await patch({ projectId: null, workspaceId: 'proj-123' })
    expect(res.status).toBe(400)
    expect(mocks.receiptUpdate).not.toHaveBeenCalled()
  })

  it('clears the assignment on explicit canonical null without an ownership lookup', async () => {
    mocks.receiptUpdate.mockResolvedValueOnce(updatedReceipt(null))
    const res = await patch({ projectId: null })
    expect(res.status).toBe(200)
    expect(mocks.projectFindFirst).not.toHaveBeenCalled()
    expect(mocks.receiptUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ data: { projectId: null } }),
    )
  })

  it('clears the assignment on explicit legacy workspaceId null', async () => {
    mocks.receiptUpdate.mockResolvedValueOnce(updatedReceipt(null))
    const res = await patch({ workspaceId: null })
    expect(res.status).toBe(200)
    expect(mocks.receiptUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ data: { projectId: null } }),
    )
  })

  it('leaves the assignment untouched when neither field is sent', async () => {
    const res = await patch({ confirmed: true })
    expect(res.status).toBe(200)
    const call = mocks.receiptUpdate.mock.calls[0][0]
    expect(call.data).not.toHaveProperty('projectId')
    expect(mocks.projectFindFirst).not.toHaveBeenCalled()
  })

  it('rejects assignment to a project that does not belong to the user', async () => {
    mocks.projectFindFirst.mockResolvedValue(null)
    const res = await patch({ projectId: 'proj-123' })
    expect(res.status).toBe(400)
    expect(mocks.receiptUpdate).not.toHaveBeenCalled()
  })

  it('preserves the transaction ownership check', async () => {
    mocks.transactionFindFirst.mockResolvedValue(null)
    const res = await patch({ transactionId: 'tx-1' })
    expect(res.status).toBe(400)
    expect(mocks.transactionFindFirst).toHaveBeenCalledWith({
      where: { id: 'tx-1', account: { userId: 'u1' } },
      select: { id: true },
    })
    expect(mocks.receiptUpdate).not.toHaveBeenCalled()
  })

  it('masks a pre-existing foreign project link when the patch does not touch the assignment', async () => {
    mocks.receiptUpdate.mockResolvedValueOnce({
      id: 'receipt-1',
      status: 'READY',
      projectId: 'proj-foreign',
      project: { id: 'proj-foreign', name: 'Victim Secret', userId: 'other-user' },
      transaction: null,
      extractedData: {},
    })
    const res = await patch({ confirmed: true })
    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.data).toMatchObject({
      projectId: null, workspaceId: null, project: null, workspace: null,
    })
    expect(JSON.stringify(json)).not.toContain('Victim Secret')
    expect(JSON.stringify(json)).not.toContain('proj-foreign')
    expect(JSON.stringify(json)).not.toContain('other-user')
    expect(mocks.projectFindFirst).not.toHaveBeenCalled()
  })

  it('masks a scalar project id whose relation does not verify as owned', async () => {
    mocks.receiptUpdate.mockResolvedValueOnce({
      id: 'receipt-1',
      status: 'READY',
      projectId: 'proj-123',
      project: null,
      transaction: null,
      extractedData: {},
    })
    const res = await patch({ confirmed: true })
    const json = await res.json()
    expect(json.data).toMatchObject({
      projectId: null, workspaceId: null, project: null, workspace: null,
    })
    expect(JSON.stringify(json)).not.toContain('proj-123')
  })

  it('emits canonical and legacy scalar + nested project fields in the response', async () => {
    const res = await patch({ projectId: 'proj-123' })
    const json = await res.json()
    expect(json.data).toMatchObject({
      projectId: 'proj-123',
      workspaceId: 'proj-123',
      project: { id: 'proj-123', name: 'Acme' },
      workspace: { id: 'proj-123', name: 'Acme' },
    })
  })
})
