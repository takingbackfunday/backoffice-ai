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
    auth: vi.fn(), getUser: vi.fn(), listAccountantHandoffs: vi.fn(),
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
  listAccountantHandoffs: mocks.listAccountantHandoffs,
  XLSX_CONTENT_TYPE: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
}))

const userId = 'user_finance_owner'
const items = [
  {
    id: 'snap-2', revision: 2, versionLabel: 'v2', autoLabel: '2025-01-01 → 2025-01-31 · v2', label: null,
    scope: { dateFrom: '2025-01-01', dateTo: '2025-01-31', accountIds: ['usd'] }, rowCount: 3,
  },
  {
    id: 'snap-1', revision: 1, versionLabel: 'v1', autoLabel: '2025-01-01 → 2025-01-31 · v1', label: 'January pack',
    scope: { dateFrom: '2025-01-01', dateTo: '2025-01-31', accountIds: ['usd'] }, rowCount: 3,
  },
]

describe('saved accountant handoffs list route', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    mocks.auth.mockResolvedValue({ userId })
    mocks.getUser.mockResolvedValue({ publicMetadata: {} })
    mocks.listAccountantHandoffs.mockResolvedValue(items)
  })

  it('returns 200 { data: items } metadata only, newest first, with no-store', async () => {
    const response = await GET()
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    const body = await response.json()
    expect(body).toEqual({ data: items })
    expect(body.data[0]).not.toHaveProperty('payload')
    expect(body.data[0]).not.toHaveProperty('workbook')
    expect(mocks.listAccountantHandoffs).toHaveBeenCalledWith(userId)
  })

  it('returns an empty list for an owner with no saved versions', async () => {
    mocks.listAccountantHandoffs.mockResolvedValueOnce([])
    const response = await GET()
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ data: [] })
  })

  it('requires a Clerk session and rejects tenant users without calling the service', async () => {
    mocks.auth.mockResolvedValueOnce({ userId: null })
    const anonymous = await GET()
    expect(anonymous.status).toBe(401)
    expect(await anonymous.json()).toEqual({ data: null, error: 'Unauthorized' })

    mocks.getUser.mockResolvedValueOnce({ publicMetadata: { role: 'tenant' } })
    const tenant = await GET()
    expect(tenant.status).toBe(403)
    expect(await tenant.json()).toEqual({ data: null, error: 'Forbidden' })
    expect(mocks.listAccountantHandoffs).not.toHaveBeenCalled()
  })

  it('maps unexpected failures to a generic 500 without leaking the cause', async () => {
    mocks.listAccountantHandoffs.mockRejectedValueOnce(new Error('column workbook exploded'))
    const response = await GET()
    expect(response.status).toBe(500)
    const body = await response.text()
    expect(body).not.toContain('workbook exploded')
    expect(JSON.parse(body)).toEqual({
      data: null, error: 'Backoffice could not load saved accountant exports.',
    })
  })
})
