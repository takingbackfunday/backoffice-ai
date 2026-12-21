import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as XLSX from 'xlsx'
import { money } from '@/lib/money'
import { ledgerLineScopeWhere } from '@/lib/mcp/finance-data'
import { GET } from './route'

const mocks = vi.hoisted(() => ({
  auth: vi.fn(), getUser: vi.fn(), listAccounts: vi.fn(), listTransactions: vi.fn(),
  findProject: vi.fn(), createTransaction: vi.fn(), updateTransaction: vi.fn(),
}))
vi.mock('@clerk/nextjs/server', () => ({
  auth: mocks.auth,
  clerkClient: async () => ({ users: { getUser: mocks.getUser } }),
}))
vi.mock('@/lib/prisma', () => ({ prisma: {
  account: { findMany: mocks.listAccounts },
  transaction: {
    findMany: mocks.listTransactions, create: mocks.createTransaction, update: mocks.updateTransaction,
  },
  project: { findFirst: mocks.findProject },
} }))

const userId = 'user_finance_owner'
const account = { id: 'usd', name: 'USD Main', currency: 'USD', lastImportAt: new Date('2025-02-01T12:00:00Z'), userId }
const category = {
  id: 'cat-sales', name: 'Sales', groupId: 'grp-income', userId,
  group: { name: 'Income', taxType: 'income', scheduleRef: 'C', userId },
}
const row = {
  id: 'tx-1', date: new Date('2025-01-02T00:00:00Z'), amount: money('125.25'), description: 'Deposit',
  categoryId: category.id, category: null, account, workspace: null, workspaceId: null, categoryRef: category,
  invoicePayment: { id: 'payment-1' }, invoicePaymentSuggestions: [], bill: null, _count: { receipts: 1 },
  splits: [],
}

function request(query: string) {
  return GET(new Request(`https://backoffice.cv/api/finance/accountant-export?${query}`))
}

const base = 'dateFrom=2025-01-01&dateTo=2025-01-31&accountId=usd'

describe('accountant export route', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    mocks.auth.mockResolvedValue({ userId })
    mocks.getUser.mockResolvedValue({ publicMetadata: {} })
    mocks.listAccounts.mockResolvedValue([account])
    mocks.listTransactions.mockResolvedValue([row])
    mocks.findProject.mockResolvedValue({ id: 'project-1' })
  })

  it('requires a Clerk session and rejects tenant users without querying finance data', async () => {
    mocks.auth.mockResolvedValueOnce({ userId: null })
    const anonymous = await request(base)
    expect(anonymous.status).toBe(401)
    expect(anonymous.headers.get('cache-control')).toBe('no-store')
    expect(await anonymous.json()).toEqual({ data: null, error: 'Unauthorized' })

    mocks.getUser.mockResolvedValueOnce({ publicMetadata: { role: 'tenant' } })
    const tenant = await request(base)
    expect(tenant.status).toBe(403)
    expect(tenant.headers.get('cache-control')).toBe('no-store')
    expect(await tenant.json()).toEqual({ data: null, error: 'Forbidden' })
    expect(mocks.listAccounts).not.toHaveBeenCalled()
    expect(mocks.listTransactions).not.toHaveBeenCalled()
  })

  it('returns a private, no-store XLSX attachment with the fixed filename', async () => {
    const response = await request(base)
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    expect(response.headers.get('content-disposition')).toBe(
      'attachment; filename="backoffice-accountant-2025-01-01-to-2025-01-31.xlsx"',
    )
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    expect(response.headers.get('x-content-type-options')).toBe('nosniff')

    const workbook = XLSX.read(new Uint8Array(await response.arrayBuffer()), { type: 'array' })
    expect(workbook.SheetNames).toEqual([
      'Transactions', 'Summary', 'Category by Month', 'Project by Category', 'Project by Month', 'Coverage', 'Exceptions',
    ])
    const summary = XLSX.utils.sheet_to_json<Record<string, unknown>>(workbook.Sheets.Summary, { defval: '' })
    expect(summary).toContainEqual(expect.objectContaining({
      'Rollup type': 'all', Currency: 'USD', Inflow: '125.25', Outflow: '0.00', Net: '125.25', Count: 1,
    }))
    const categoryByMonth = XLSX.utils.sheet_to_json<unknown[]>(workbook.Sheets['Category by Month'], { header: 1 })
    expect(categoryByMonth).toContainEqual(['Sales', 125.25, 125.25])

    const call = mocks.listTransactions.mock.calls[0][0]
    expect(call.take).toBe(10_001)
    expect(call.where).toEqual({
      account: { userId }, accountId: { in: ['usd'] },
      date: { gte: new Date('2025-01-01T00:00:00Z'), lte: new Date('2025-01-31T23:59:59.999Z') },
    })
    expect(mocks.createTransaction).not.toHaveBeenCalled()
    expect(mocks.updateTransaction).not.toHaveBeenCalled()
  })

  it.each([
    ['unknown parameter', `${base}&token=secret`],
    ['duplicate scalar parameter', `dateFrom=2025-01-01&${base}`],
    ['missing account', 'dateFrom=2025-01-01&dateTo=2025-01-31'],
    ['project and unassigned', `${base}&projectId=project-1&unassigned=true`],
    ['legacy and unassigned', `${base}&workspaceId=p&unassigned=true`],
    ['conflicting projects', `${base}&workspaceId=p&projectId=q`],
    ['empty legacy project', `${base}&workspaceId=`],
    ['duplicate legacy project', `${base}&workspaceId=p&workspaceId=q`],
    ['invalid unassigned value', `${base}&unassigned=false`],
    ['reversed dates', 'dateFrom=2025-02-01&dateTo=2025-01-31&accountId=usd'],
    ['duplicate account IDs', `${base}&accountId=usd`],
    ['range over 366 days', 'dateFrom=2025-01-01&dateTo=2026-01-02&accountId=usd'],
  ])('rejects malformed query: %s', async (_label, query) => {
    const response = await request(query)
    expect(response.status).toBe(400)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect((await response.json()).data).toBeNull()
    expect(mocks.listTransactions).not.toHaveBeenCalled()
  })

  it('uses the same not-found response for foreign or missing accounts and projects', async () => {
    mocks.listAccounts.mockResolvedValueOnce([])
    const missingAccount = await request(base)
    expect(missingAccount.status).toBe(404)
    expect(missingAccount.headers.get('cache-control')).toBe('no-store')
    expect(await missingAccount.json()).toEqual({ data: null, error: 'Record not found.' })
    expect(mocks.listTransactions).not.toHaveBeenCalled()

    mocks.findProject.mockResolvedValueOnce(null)
    const missingProject = await request(`${base}&projectId=foreign-project`)
    expect(missingProject.status).toBe(404)
    expect(missingProject.headers.get('cache-control')).toBe('no-store')
    expect(await missingProject.json()).toEqual({ data: null, error: 'Record not found.' })
    expect(mocks.listTransactions).not.toHaveBeenCalled()
  })

  it.each(['workspaceId=project-1', 'projectId=project-1&workspaceId=project-1'])('scopes workbook lines by %s', async query => {
    expect((await request(`${base}&${query}`)).status).toBe(200)
    expect(mocks.findProject).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'project-1', userId } }))
    expect(mocks.listTransactions.mock.calls[0][0].where.AND).toEqual(ledgerLineScopeWhere({ projectId: 'project-1' }))
  })

  it('accepts the unassigned project filter and preserves it in the scope', async () => {
    const response = await request(`${base}&unassigned=true`)
    expect(response.status).toBe(200)
    const where = mocks.listTransactions.mock.calls[0][0].where
    expect(where.AND).toEqual(ledgerLineScopeWhere({ projectId: null }))
    expect(where.workspaceId).toBeUndefined()
    expect(mocks.findProject).not.toHaveBeenCalled()
  })
})
