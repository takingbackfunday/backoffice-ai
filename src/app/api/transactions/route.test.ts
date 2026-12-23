import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  txCount: vi.fn(),
  txFindMany: vi.fn(),
  txCreate: vi.fn(),
  accountFindUnique: vi.fn(),
  categoryFindFirst: vi.fn(),
  payeeFindFirst: vi.fn(),
  projectFindFirst: vi.fn(),
  prefFindUnique: vi.fn(),
  matchInvoices: vi.fn(),
  matchReceipts: vi.fn(),
  acquireGate: vi.fn(),
  requireActiveAccount: vi.fn(),
  runTransaction: vi.fn(),
}))
vi.mock('@clerk/nextjs/server', () => ({ auth: mocks.auth }))
vi.mock('@/lib/prisma', () => ({ prisma: {
  transaction: { count: mocks.txCount, findMany: mocks.txFindMany, create: mocks.txCreate },
  account: { findUnique: mocks.accountFindUnique },
  category: { findFirst: mocks.categoryFindFirst },
  payee: { findFirst: mocks.payeeFindFirst },
  project: { findFirst: mocks.projectFindFirst },
  userPreference: { findUnique: mocks.prefFindUnique },
  $transaction: mocks.runTransaction,
} }))
vi.mock('@/lib/invoice-matching', () => ({ matchInvoicePayments: mocks.matchInvoices }))
vi.mock('@/lib/receipt-matching', () => ({ matchReceiptTransactions: mocks.matchReceipts }))
vi.mock('@/lib/period-locks/guard', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/period-locks/guard')>()),
  acquirePeriodLockGate: mocks.acquireGate,
}))
vi.mock('@/lib/accounts', () => ({ requireActiveAccount: mocks.requireActiveAccount }))

import { DomainError, missing } from '@/lib/domain/errors'

import { GET, POST } from './route'

const get = (qs = '') => GET(new Request(`http://localhost/api/transactions${qs}`))
const post = (body: Record<string, unknown>) => POST(new Request('http://localhost/api/transactions', {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
}))
const manualBody = (extra: Record<string, unknown> = {}) => ({
  accountId: 'acct-1', date: '2026-01-15', amount: -12.5, description: 'Coffee', ...extra,
})

let txClient: Record<string, unknown>

beforeEach(() => {
  vi.resetAllMocks()
  mocks.auth.mockResolvedValue({ userId: 'user-1' })
  mocks.txCount.mockResolvedValue(1)
  mocks.txFindMany.mockResolvedValue([{
    id: 'tx-1', projectId: 'proj-1', project: { id: 'proj-1', name: 'Client A', userId: 'user-1' },
    splits: [{ id: 'split-1', projectId: 'proj-2', project: { id: 'proj-2', name: 'Client B', userId: 'user-1' } }],
  }])
  mocks.accountFindUnique.mockResolvedValue({ id: 'acct-1', userId: 'user-1' })
  mocks.categoryFindFirst.mockResolvedValue({ id: 'cat-1' })
  mocks.payeeFindFirst.mockResolvedValue({ id: 'payee-1' })
  mocks.projectFindFirst.mockResolvedValue({
    id: 'proj-1', name: 'Client A', type: 'CLIENT', accountingRole: 'STANDARD', isActive: true,
  })
  mocks.prefFindUnique.mockResolvedValue({ businessType: 'freelance' })
  mocks.matchInvoices.mockResolvedValue(undefined)
  mocks.matchReceipts.mockResolvedValue(undefined)
  mocks.txCreate.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
    id: 'tx-new',
    projectId: (data.projectId as string | undefined) ?? null,
    project: data.projectId ? { id: data.projectId as string, userId: 'user-1' } : null,
  }))
  mocks.acquireGate.mockResolvedValue(undefined)
  mocks.requireActiveAccount.mockResolvedValue({
    id: 'acct-1', name: 'Checking', currency: 'USD', archivedAt: null,
  })
  txClient = {
    category: { findFirst: mocks.categoryFindFirst },
    payee: { findFirst: mocks.payeeFindFirst },
    project: { findFirst: mocks.projectFindFirst },
    userPreference: { findUnique: mocks.prefFindUnique },
    transaction: { create: mocks.txCreate },
  }
  mocks.runTransaction.mockImplementation(async (cb: (tx: unknown) => unknown) => cb(txClient))
})

describe('GET /api/transactions project filter', () => {
  it.each(['?projectId=proj-1', '?workspaceId=proj-1', '?projectId=proj-1&workspaceId=proj-1'])(
    'accepts %s and emits dual project fields incl. splits',
    async (qs) => {
      const response = await get(qs)
      expect(response.status).toBe(200)
      const json = await response.json()
      expect(json.data[0]).toMatchObject({ projectId: 'proj-1', workspaceId: 'proj-1' })
      expect(mocks.txFindMany.mock.calls[0][0].where).toMatchObject({
        account: { userId: 'user-1' },
        AND: [{ OR: [
          {
            projectId: 'proj-1',
            project: { is: { id: 'proj-1', userId: 'user-1' } },
            splits: { none: {} },
          },
          { splits: { some: {
            projectId: 'proj-1',
            project: { is: { id: 'proj-1', userId: 'user-1' } },
          } } },
        ] }],
      })
      expect(json.data[0].splits[0]).toMatchObject({ projectId: 'proj-2', workspaceId: 'proj-2' })
    },
  )

  it.each(['?projectId=proj-1&workspaceId=other', '?projectId=a&projectId=b', '?workspaceId='])(
    'rejects %s before querying',
    async (qs) => {
      const response = await get(qs)
      expect(response.status).toBe(400)
      expect(mocks.txCount).not.toHaveBeenCalled()
      expect(mocks.txFindMany).not.toHaveBeenCalled()
    },
  )

  it('retains the unassigned filter', async () => {
    const response = await get('?workspaceId=unassigned')
    expect(response.status).toBe(200)
    const where = mocks.txFindMany.mock.calls[0][0].where
    expect(JSON.stringify(where)).toContain('"projectId":null')
    expect(JSON.stringify(where)).toContain('UNATTRIBUTED')
    // The UNATTRIBUTED role branch is owner-scoped: a foreign user's
    // UNATTRIBUTED project must not count as this user's unassigned rows.
    expect(where).toMatchObject({
      AND: [{ OR: [
        { OR: [
          { projectId: null },
          { project: { is: { userId: 'user-1', accountingRole: 'UNATTRIBUTED' } } },
        ], splits: { none: {} } },
        { splits: { some: { OR: [
          { projectId: null },
          { project: { is: { userId: 'user-1', accountingRole: 'UNATTRIBUTED' } } },
        ] } } },
      ] }],
    })
  })

  it('scopes a foreign project-id filter to the caller so it can match nothing', async () => {
    const response = await get('?projectId=proj-foreign')
    expect(response.status).toBe(200)
    expect(mocks.txFindMany.mock.calls[0][0].where).toMatchObject({
      AND: [{ OR: [
        {
          projectId: 'proj-foreign',
          project: { is: { id: 'proj-foreign', userId: 'user-1' } },
          splits: { none: {} },
        },
        { splits: { some: {
          projectId: 'proj-foreign',
          project: { is: { id: 'proj-foreign', userId: 'user-1' } },
        } } },
      ] }],
    })
    expect(mocks.txCount.mock.calls[0][0].where).toEqual(mocks.txFindMany.mock.calls[0][0].where)
  })

  it.each(['Victim Secret', 'Client A'])(
    'owner-scopes the global search project-name clause (%s)',
    async (term) => {
      const response = await get(`?search=${encodeURIComponent(term)}`)
      expect(response.status).toBe(200)
      const where = mocks.txFindMany.mock.calls[0][0].where
      const searchClause = where.AND.find((clause: { OR?: unknown[] }) =>
        clause.OR?.some((branch) => branch && typeof branch === 'object' && 'project' in branch))
      expect(searchClause).toBeDefined()
      expect(searchClause.OR).toContainEqual(
        { project: { is: { userId: 'user-1', name: { contains: term, mode: 'insensitive' } } } },
      )
      // No unscoped project-name branch may remain anywhere in the where.
      expect(JSON.stringify(where)).not.toContain(
        `"project":{"is":{"name":{"contains":"${term}"`,
      )
    },
  )

  it('nulls foreign parent and split relations in canonical and legacy outputs', async () => {
    mocks.txFindMany.mockResolvedValue([{
      id: 'tx-foreign', projectId: 'proj-foreign',
      project: { id: 'proj-foreign', name: 'Victim Secret', userId: 'other-user' },
      splits: [{ id: 'split-foreign', projectId: 'proj-split-foreign', project: { id: 'proj-split-foreign', name: 'Split Secret', userId: 'other-user' } }],
    }])
    const response = await get()
    const json = await response.json()
    expect(response.status).toBe(200)
    expect(json.data[0]).toMatchObject({
      projectId: null, workspaceId: null, project: null, workspace: null,
      splits: [{ projectId: null, workspaceId: null, project: null, workspace: null }],
    })
    expect(JSON.stringify(json)).not.toContain('Victim Secret')
    expect(JSON.stringify(json)).not.toContain('Split Secret')
    expect(JSON.stringify(json)).not.toContain('proj-foreign')
    expect(JSON.stringify(json)).not.toContain('proj-split-foreign')
  })
})

describe('POST /api/transactions assignment alias', () => {
  it.each([
    { projectId: 'proj-1' },
    { workspaceId: 'proj-1' },
    { projectId: 'proj-1', workspaceId: 'proj-1' },
  ])('persists %j via the canonical projectId and emits dual fields', async (extra) => {
    const response = await post(manualBody(extra))
    expect(response.status).toBe(201)
    expect(mocks.projectFindFirst).toHaveBeenCalledWith({
      where: { id: 'proj-1', userId: 'user-1' },
      select: expect.objectContaining({ id: true }),
    })
    expect(mocks.txCreate.mock.calls[0][0].data.projectId).toBe('proj-1')
    const json = await response.json()
    expect(json.data).toMatchObject({ projectId: 'proj-1', workspaceId: 'proj-1' })
  })

  it.each([{ projectId: null }, { workspaceId: null }, { projectId: null, workspaceId: null }])(
    'treats %j as an explicit clear, not a lookup',
    async (extra) => {
      const response = await post(manualBody(extra))
      expect(response.status).toBe(201)
      expect(mocks.projectFindFirst).not.toHaveBeenCalled()
      expect(mocks.txCreate.mock.calls[0][0].data).not.toHaveProperty('projectId')
    },
  )

  it.each([
    { projectId: 'proj-1', workspaceId: 'other' },
    { projectId: null, workspaceId: 'proj-1' },
    { projectId: 'proj-1', workspaceId: null },
  ])('rejects conflicting aliases %j before any lookup', async (extra) => {
    const response = await post(manualBody(extra))
    expect(response.status).toBe(400)
    expect(mocks.projectFindFirst).not.toHaveBeenCalled()
    expect(mocks.txCreate).not.toHaveBeenCalled()
  })

  it('rejects a foreign project before creating', async () => {
    mocks.projectFindFirst.mockResolvedValue(null)
    const response = await post(manualBody({ workspaceId: 'foreign' }))
    expect(response.status).toBe(400)
    expect(mocks.txCreate).not.toHaveBeenCalled()
  })

  it('rejects a project the business type cannot use', async () => {
    mocks.projectFindFirst.mockResolvedValue({
      id: 'proj-1', name: 'Property', type: 'PROPERTY', accountingRole: 'STANDARD', isActive: true,
    })
    const response = await post(manualBody({ workspaceId: 'proj-1' }))
    expect(response.status).toBe(409)
    expect(mocks.txCreate).not.toHaveBeenCalled()
  })
})

describe('GET /api/transactions account filter', () => {
  it.each(['?accountId=', '?accountId=a&accountId=b', '?accountName=', '?accountName=a&accountName=b'])(
    'rejects malformed %s instead of broadening to all transactions',
    async (qs) => {
      const response = await get(qs)
      expect(response.status).toBe(400)
      expect(mocks.txCount).not.toHaveBeenCalled()
      expect(mocks.txFindMany).not.toHaveBeenCalled()
    },
  )

  it('filters by account ID only, owner-scoped, with no archive condition', async () => {
    const response = await get('?accountId=acct-1')
    expect(response.status).toBe(200)
    const where = mocks.txFindMany.mock.calls[0][0].where
    expect(where).toMatchObject({ account: { userId: 'user-1' }, accountId: 'acct-1' })
    expect(JSON.stringify(where)).not.toContain('archivedAt')
    expect(mocks.txCount.mock.calls[0][0].where).toEqual(where)
  })

  it('scopes a foreign account ID so it can match nothing', async () => {
    const response = await get('?accountId=acct-foreign')
    expect(response.status).toBe(200)
    expect(mocks.txFindMany.mock.calls[0][0].where).toMatchObject({
      account: { userId: 'user-1' }, accountId: 'acct-foreign',
    })
  })

  it('keeps the legacy accountName filter working without an accountId', async () => {
    const response = await get('?accountName=Checking')
    expect(response.status).toBe(200)
    expect(mocks.txFindMany.mock.calls[0][0].where).toMatchObject({
      account: { userId: 'user-1', name: 'Checking' },
    })
  })
})

describe('POST /api/transactions active-account guard', () => {
  it('acquires the period gate before locking the account, then creates inside the transaction', async () => {
    const response = await post(manualBody())
    expect(response.status).toBe(201)
    expect(mocks.acquireGate).toHaveBeenCalledWith(txClient, 'user-1', false)
    expect(mocks.requireActiveAccount).toHaveBeenCalledWith(txClient, 'user-1', 'acct-1')
    expect(mocks.acquireGate.mock.invocationCallOrder[0])
      .toBeLessThan(mocks.requireActiveAccount.mock.invocationCallOrder[0])
    expect(mocks.requireActiveAccount.mock.invocationCallOrder[0])
      .toBeLessThan(mocks.txCreate.mock.invocationCallOrder[0])
    await expect(response.json()).resolves.toMatchObject({ data: { id: 'tx-new' } })
    expect(mocks.matchInvoices).toHaveBeenCalledWith('user-1', ['tx-new'])
  })

  it('rejects an archived account with 409 ACCOUNT_ARCHIVED and creates nothing', async () => {
    mocks.requireActiveAccount.mockRejectedValue(
      new DomainError('Restore this account in Bank Accounts first.', 409, 'ACCOUNT_ARCHIVED'))
    const response = await post(manualBody())
    expect(response.status).toBe(409)
    await expect(response.json()).resolves.toMatchObject({
      data: null, error: 'Restore this account in Bank Accounts first.', code: 'ACCOUNT_ARCHIVED',
    })
    expect(mocks.txCreate).not.toHaveBeenCalled()
    expect(mocks.matchInvoices).not.toHaveBeenCalled()
  })

  it('rejects a missing or foreign account with the shared 404 and creates nothing', async () => {
    mocks.requireActiveAccount.mockRejectedValue(missing())
    const response = await post(manualBody())
    expect(response.status).toBe(404)
    await expect(response.json()).resolves.toMatchObject({
      data: null, error: 'Record not found.', code: 'NOT_FOUND',
    })
    expect(mocks.txCreate).not.toHaveBeenCalled()
  })
})
