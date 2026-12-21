import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  findFirst: vi.fn(),
  update: vi.fn(),
  extractReceiptData: vi.fn(),
  extractReceiptDataFromImage: vi.fn(),
}))

vi.mock('@clerk/nextjs/server', () => ({ auth: mocks.auth }))
vi.mock('@/lib/prisma', () => ({
  prisma: {
    receipt: { findFirst: mocks.findFirst, update: mocks.update },
  },
}))
vi.mock('@/lib/ocr/extract-receipt', () => ({
  extractReceiptData: mocks.extractReceiptData,
  extractReceiptDataFromImage: mocks.extractReceiptDataFromImage,
}))
vi.mock('@/lib/log', () => ({ logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() } }))

import { POST } from './route'

function setupRetry(projectId: string | null, projectUserId: string | null = 'u1') {
  mocks.auth.mockResolvedValue({ userId: 'u1' })
  mocks.findFirst.mockResolvedValue({
    id: 'receipt-1',
    userId: 'u1',
    status: 'FAILED',
    thumbnailUrl: 'https://example.com/receipt.jpg',
    ocrMarkdown: null,
    extractedData: { failure: { stage: 'extract' } },
    projectId,
  })
  mocks.extractReceiptDataFromImage.mockResolvedValue({
    vendor: 'Coffee Shop',
    total: 12.5,
    items: [],
  })
  mocks.update
    .mockResolvedValueOnce({ id: 'receipt-1', status: 'PROCESSING', projectId })
    .mockResolvedValueOnce({
      id: 'receipt-1',
      status: 'NEEDS_REVIEW',
      projectId,
      project: projectId
        ? { id: projectId, name: 'Acme', userId: projectUserId }
        : null,
      extractedData: { vendor: 'Coffee Shop', total: 12.5, items: [] },
    })
}

async function retry() {
  return POST(new Request('http://localhost/api/receipts/receipt-1/retry', { method: 'POST' }), {
    params: Promise.resolve({ id: 'receipt-1' }),
  })
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('POST /api/receipts/[id]/retry', () => {
  it('emits legacy workspaceId alongside projectId in the retry response', async () => {
    setupRetry('proj-123')

    const res = await retry()

    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.data).toMatchObject({
      id: 'receipt-1',
      status: 'NEEDS_REVIEW',
      projectId: 'proj-123',
      workspaceId: 'proj-123',
    })
  })

  it('preserves an owned project without leaking the owner id', async () => {
    setupRetry('proj-123')

    const res = await retry()

    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.data.project).toEqual({ id: 'proj-123', name: 'Acme' })
    expect(json.data.workspace).toEqual({ id: 'proj-123', name: 'Acme' })
  })

  it('masks a foreign project link in the retry response', async () => {
    setupRetry('proj-foreign', 'other-user')

    const res = await retry()

    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.data).toMatchObject({
      projectId: null, workspaceId: null, project: null, workspace: null,
    })
    expect(JSON.stringify(json)).not.toContain('proj-foreign')
    expect(JSON.stringify(json)).not.toContain('other-user')
  })

  it('emits workspaceId as null when the retry response has no projectId', async () => {
    setupRetry(null)

    const res = await retry()

    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.data).toMatchObject({ projectId: null, workspaceId: null })
    expect(json.data).toHaveProperty('workspaceId')
  })
})
