import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  receiptFindFirst: vi.fn(),
  receiptCreate: vi.fn(),
  receiptUpdate: vi.fn(),
  receiptDelete: vi.fn(),
  transactionFindFirst: vi.fn(),
  projectFindFirst: vi.fn(),
  queryRaw: vi.fn(),
  uploadFiles: vi.fn(),
  compressReceiptImage: vi.fn(),
  extractReceiptDataFromImage: vi.fn(),
}))

vi.mock('@clerk/nextjs/server', () => ({ auth: mocks.auth }))
vi.mock('@/lib/prisma', () => ({
  prisma: {
    receipt: {
      findFirst: mocks.receiptFindFirst,
      create: mocks.receiptCreate,
      update: mocks.receiptUpdate,
      delete: mocks.receiptDelete,
    },
    transaction: { findFirst: mocks.transactionFindFirst },
    project: { findFirst: mocks.projectFindFirst },
    $queryRaw: mocks.queryRaw,
  },
}))
vi.mock('uploadthing/server', () => ({
  UTApi: class {
    uploadFiles = mocks.uploadFiles
  },
}))
vi.mock('@/lib/ocr/compress-image', () => ({
  compressReceiptImage: mocks.compressReceiptImage,
}))
vi.mock('@/lib/ocr/extract-receipt', () => ({
  extractReceiptDataFromImage: mocks.extractReceiptDataFromImage,
  extractReceiptData: vi.fn(),
}))
vi.mock('@/lib/log', () => ({ logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() } }))

import { POST } from './route'

const IMAGE = `data:image/jpeg;base64,${Buffer.from('fake-image-bytes-for-receipt-upload-test-padding-padding-padding').toString('base64')}`

async function post(body: Record<string, unknown>) {
  return POST(
    new Request('http://localhost/api/receipts/upload', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ image: IMAGE, ...body }),
    }),
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.auth.mockResolvedValue({ userId: 'u1' })
  mocks.projectFindFirst.mockResolvedValue({ id: 'proj-123' })
  mocks.receiptFindFirst.mockResolvedValue(null)
  mocks.queryRaw.mockResolvedValue([])
  mocks.compressReceiptImage.mockResolvedValue({
    buffer: Buffer.from('compressed'),
    mimeType: 'image/webp',
  })
  mocks.uploadFiles.mockResolvedValue({ data: { ufsUrl: 'https://example.com/thumb.webp' }, error: null })
  mocks.extractReceiptDataFromImage.mockResolvedValue({ vendor: 'Coffee Shop', date: '2026-01-01', total: 12.5 })
  mocks.receiptCreate.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
    id: 'receipt-1',
    ...data,
  }))
  mocks.receiptUpdate.mockImplementation(async () => ({
    id: 'receipt-1',
    status: 'NEEDS_REVIEW',
    projectId: 'proj-123',
    project: { id: 'proj-123', name: 'Acme', userId: 'u1' },
    extractedData: { vendor: 'Coffee Shop', date: '2026-01-01', total: 12.5 },
    thumbnailUrl: 'https://example.com/thumb.webp',
  }))
})

describe('POST /api/receipts/upload project assignment', () => {
  it('returns 401 when unauthenticated', async () => {
    mocks.auth.mockResolvedValue({ userId: null })
    const res = await post({ projectId: 'proj-123' })
    expect(res.status).toBe(401)
    expect(mocks.receiptCreate).not.toHaveBeenCalled()
  })

  it('accepts canonical projectId and preserves the ownership check', async () => {
    const res = await post({ projectId: 'proj-123' })
    expect(res.status).toBe(200)
    expect(mocks.projectFindFirst).toHaveBeenCalledWith({
      where: { id: 'proj-123', userId: 'u1' },
      select: { id: true },
    })
    expect(mocks.receiptCreate).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ projectId: 'proj-123' }) }),
    )
    const json = await res.json()
    expect(json.data).toMatchObject({
      projectId: 'proj-123',
      workspaceId: 'proj-123',
      project: { id: 'proj-123', name: 'Acme' },
      workspace: { id: 'proj-123', name: 'Acme' },
    })
    expect(json.data.project).not.toHaveProperty('userId')
  })

  it('creates an explicitly unassigned receipt without looking up a project', async () => {
    expect((await post({ projectId: null })).status).toBe(200)
    expect(mocks.projectFindFirst).not.toHaveBeenCalled()
    expect(mocks.receiptCreate.mock.calls[0][0].data.projectId).toBeNull()
  })

  it('still accepts legacy workspaceId', async () => {
    const res = await post({ workspaceId: 'proj-123' })
    expect(res.status).toBe(200)
    expect(mocks.receiptCreate).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ projectId: 'proj-123' }) }),
    )
  })

  it('rejects conflicting projectId/workspaceId with 400 and creates nothing', async () => {
    const res = await post({ projectId: 'proj-1', workspaceId: 'proj-2' })
    expect(res.status).toBe(400)
    expect(mocks.receiptCreate).not.toHaveBeenCalled()
  })

  it('masks a project link that does not verify as owned in the upload response', async () => {
    // Defense in depth: even if the persisted row somehow carries a foreign
    // link, the response must not disclose its id, name, or owner.
    mocks.receiptUpdate.mockResolvedValueOnce({
      id: 'receipt-1',
      status: 'NEEDS_REVIEW',
      projectId: 'proj-foreign',
      project: { id: 'proj-foreign', name: 'Victim Secret', userId: 'other-user' },
      extractedData: { vendor: 'Coffee Shop', date: '2026-01-01', total: 12.5 },
      thumbnailUrl: 'https://example.com/thumb.webp',
    })
    const res = await post({ projectId: 'proj-123' })
    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.data).toMatchObject({
      projectId: null, workspaceId: null, project: null, workspace: null,
    })
    expect(JSON.stringify(json)).not.toContain('Victim Secret')
    expect(JSON.stringify(json)).not.toContain('proj-foreign')
    expect(JSON.stringify(json)).not.toContain('other-user')
  })

  it('rejects assignment to a project that does not belong to the user', async () => {
    mocks.projectFindFirst.mockResolvedValue(null)
    const res = await post({ projectId: 'proj-123' })
    expect(res.status).toBe(400)
    expect(mocks.receiptCreate).not.toHaveBeenCalled()
  })
})
