import { beforeEach, describe, expect, it, vi } from 'vitest'
import { GET } from './route'

const mocks = vi.hoisted(() => {
  class FinanceExportSnapshotError extends Error {
    constructor(message: string, readonly status: number) {
      super(message)
      this.name = 'FinanceExportSnapshotError'
    }
  }
  return {
    auth: vi.fn(), getUser: vi.fn(), getAccountantHandoffDownload: vi.fn(),
    FinanceExportSnapshotError,
  }
})
vi.mock('@clerk/nextjs/server', () => ({
  auth: mocks.auth,
  clerkClient: async () => ({ users: { getUser: mocks.getUser } }),
}))
vi.mock('@/lib/prisma', () => ({ prisma: {} }))
vi.mock('@/lib/finance-export-snapshots/service', () => ({
  FinanceExportSnapshotError: mocks.FinanceExportSnapshotError,
  getAccountantHandoffDownload: mocks.getAccountantHandoffDownload,
  XLSX_CONTENT_TYPE: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
}))

const userId = 'user_finance_owner'
const bytes = Buffer.from('stored-workbook-bytes')
const download = {
  bytes,
  filename: 'backoffice-accountant-2025-01-01-to-2025-01-31-v2.xlsx',
  workbookHash: 'c'.repeat(64),
  revision: 2,
  contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' as const,
}

function get(id = 'snap-2') {
  return GET(
    new Request(`https://backoffice.cv/api/finance/accountant-export/saved/${id}`),
    { params: Promise.resolve({ id }) },
  )
}

describe('saved accountant handoff download route', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    mocks.auth.mockResolvedValue({ userId })
    mocks.getUser.mockResolvedValue({ publicMetadata: {} })
    mocks.getAccountantHandoffDownload.mockResolvedValue(download)
  })

  it('returns the exact stored bytes with the download headers', async () => {
    const response = await get()
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe(
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    )
    expect(response.headers.get('content-disposition')).toBe(
      'attachment; filename="backoffice-accountant-2025-01-01-to-2025-01-31-v2.xlsx"',
    )
    expect(response.headers.get('content-length')).toBe(String(bytes.byteLength))
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    expect(response.headers.get('x-content-type-options')).toBe('nosniff')
    expect(Buffer.from(await response.arrayBuffer())).toEqual(bytes)
    expect(mocks.getAccountantHandoffDownload).toHaveBeenCalledWith(userId, 'snap-2')
  })

  it('requires a Clerk session and rejects tenant users without calling the service', async () => {
    mocks.auth.mockResolvedValueOnce({ userId: null })
    const anonymous = await get()
    expect(anonymous.status).toBe(401)
    expect(await anonymous.json()).toEqual({ data: null, error: 'Unauthorized' })

    mocks.getUser.mockResolvedValueOnce({ publicMetadata: { role: 'tenant' } })
    const tenant = await get()
    expect(tenant.status).toBe(403)
    expect(await tenant.json()).toEqual({ data: null, error: 'Forbidden' })
    expect(mocks.getAccountantHandoffDownload).not.toHaveBeenCalled()
  })

  it('maps a foreign or missing id to 404 without leaking bytes', async () => {
    mocks.getAccountantHandoffDownload.mockRejectedValueOnce(
      new mocks.FinanceExportSnapshotError('Record not found.', 404),
    )
    const response = await get('foreign-id')
    expect(response.status).toBe(404)
    expect(response.headers.get('cache-control')).toBe('no-store')
    const body = await response.text()
    expect(body).not.toContain('stored-workbook-bytes')
    expect(JSON.parse(body)).toEqual({ data: null, error: 'Record not found.' })
  })

  it('maps an integrity failure to 500 without returning or rebuilding bytes', async () => {
    mocks.getAccountantHandoffDownload.mockRejectedValueOnce(
      new mocks.FinanceExportSnapshotError('Stored workbook failed its integrity check.', 500),
    )
    const response = await get()
    expect(response.status).toBe(500)
    const body = await response.text()
    expect(body).not.toContain('stored-workbook-bytes')
    expect(JSON.parse(body)).toEqual({ data: null, error: 'Stored workbook failed its integrity check.' })
  })
})
