import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  txCount: vi.fn(),
  txFindMany: vi.fn(),
  txGroupBy: vi.fn(),
  txSplitAggregate: vi.fn(),
  txCreate: vi.fn(),
  accountFindUnique: vi.fn(),
  accountFindMany: vi.fn(),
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
  transaction: { count: mocks.txCount, findMany: mocks.txFindMany, groupBy: mocks.txGroupBy, create: mocks.txCreate },
  transactionSplit: { aggregate: mocks.txSplitAggregate },
  account: { findUnique: mocks.accountFindUnique, findMany: mocks.accountFindMany },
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
  mocks.txGroupBy.mockResolvedValue([
    { accountId: 'acct-1', _sum: { amount: '100.00' }, _count: { _all: 2 } },
  ])
  mocks.accountFindMany.mockResolvedValue([{ id: 'acct-1', currency: 'EUR' }])
  mocks.txSplitAggregate.mockResolvedValue({ _sum: { amount: '-30.00' }, _count: { _all: 1 } })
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
    transaction: {
      count: mocks.txCount,
      findMany: mocks.txFindMany,
      groupBy: mocks.txGroupBy,
      create: mocks.txCreate,
    },
    transactionSplit: { aggregate: mocks.txSplitAggregate },
    account: { findUnique: mocks.accountFindUnique, findMany: mocks.accountFindMany },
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
            userId: 'user-1',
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
        { splits: { some: { userId: 'user-1', OR: [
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
          userId: 'user-1',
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

describe('GET /api/transactions date range', () => {
  it('applies UTC half-open bounds covering the whole dateTo day', async () => {
    const response = await get('?dateFrom=2026-01-01&dateTo=2026-01-31')
    expect(response.status).toBe(200)
    const where = mocks.txFindMany.mock.calls[0][0].where
    expect(where.date).toEqual({
      gte: new Date('2026-01-01T00:00:00.000Z'),
      lt: new Date('2026-02-01T00:00:00.000Z'),
    })
    expect(mocks.txCount.mock.calls[0][0].where).toEqual(where)
    expect(mocks.txGroupBy.mock.calls[0][0].where).toEqual(where)
  })

  it.each([
    '?dateFrom=garbage',
    '?dateTo=2026-02-30',
    '?dateFrom=2026-02-01&dateTo=2026-01-31',
    '?dateFrom=2026-01-01&dateFrom=2026-01-02',
    '?dateFrom=',
    '?dateTo=',
  ])('rejects %s with 400 before querying', async (qs) => {
    const response = await get(qs)
    expect(response.status).toBe(400)
    expect(mocks.txCount).not.toHaveBeenCalled()
    expect(mocks.txFindMany).not.toHaveBeenCalled()
    expect(mocks.txGroupBy).not.toHaveBeenCalled()
  })
})

describe('GET /api/transactions totalsByCurrency', () => {
  it('returns full-set parent-basis totals under the account currencies', async () => {
    const response = await get()
    expect(response.status).toBe(200)
    const json = await response.json()
    expect(json.meta.totalsByCurrency).toEqual([
      { currency: 'EUR', netActivity: '100.00', entryCount: 2 },
    ])
    // The group-by spans the whole filtered set: same where, no pagination.
    const groupArgs = mocks.txGroupBy.mock.calls[0][0]
    expect(groupArgs.by).toEqual(['accountId'])
    expect(groupArgs._sum).toEqual({ amount: true })
    expect(groupArgs._count).toEqual({ _all: true })
    expect(groupArgs).not.toHaveProperty('skip')
    expect(groupArgs).not.toHaveProperty('take')
    expect(mocks.accountFindMany).toHaveBeenCalledWith({
      where: { userId: 'user-1', id: { in: ['acct-1'] } },
      select: { id: true, currency: true },
    })
    // Count, page and totals share one RepeatableRead snapshot.
    expect(mocks.runTransaction).toHaveBeenCalledWith(
      expect.any(Function),
      { isolationLevel: 'RepeatableRead', timeout: 15_000 },
    )
  })

  it('keeps totals identical across pages', async () => {
    const first = await (await get('?page=1')).json()
    const second = await (await get('?page=2')).json()
    expect(first.meta.totalsByCurrency).toEqual(second.meta.totalsByCurrency)
  })

  it.each([
    '?projectId=proj-1',
    '?projectId=unassigned',
    '?categoryId=cat-1',
    '?categoryGroupId=grp-1',
  ])('returns matching-line totals under line-level filter %s', async (qs) => {
    // Entry grouping (distinct parents), then the unsplit branch; the split
    // branch is the aggregate (-30 over 1 line from the default mock).
    mocks.txGroupBy
      .mockResolvedValueOnce([{ accountId: 'acct-1', _count: { _all: 2 } }])
      .mockResolvedValueOnce([{ accountId: 'acct-1', _sum: { amount: '-100.00' }, _count: { _all: 1 } }])
    const response = await get(qs)
    expect(response.status).toBe(200)
    const json = await response.json()
    expect(json.meta.totalsByCurrency).toEqual([
      { currency: 'EUR', netActivity: '-130.00', entryCount: 2, lineCount: 2 },
    ])
    expect(mocks.txGroupBy).toHaveBeenCalledTimes(2)
    expect(mocks.txSplitAggregate).toHaveBeenCalledTimes(1)
    expect(mocks.txSplitAggregate.mock.calls[0][0]).toMatchObject({
      where: {
        userId: 'user-1',
        transaction: { AND: [expect.anything(), { accountId: { in: ['acct-1'] } }] },
      },
      _sum: { amount: true },
      _count: { _all: true },
    })
    expect(mocks.runTransaction).toHaveBeenCalledWith(
      expect.any(Function),
      { isolationLevel: 'RepeatableRead', timeout: 15_000 },
    )
  })

  it('returns an empty (present) totals list when a line filter matches nothing', async () => {
    mocks.txGroupBy.mockResolvedValue([])
    const response = await get('?categoryId=cat-1')
    expect(response.status).toBe(200)
    const json = await response.json()
    expect(json.meta.totalsByCurrency).toEqual([])
  })

  it('omits totals only when line totals are unavailable (unowned account)', async () => {
    mocks.txGroupBy.mockResolvedValue([{ accountId: 'acct-foreign', _count: { _all: 1 } }])
    mocks.accountFindMany.mockResolvedValue([])
    const response = await get('?categoryId=cat-1')
    expect(response.status).toBe(200)
    const json = await response.json()
    expect(json.meta).not.toHaveProperty('totalsByCurrency')
  })

  it('still returns totals under transaction-level filters', async () => {
    for (const qs of ['?search=Coffee', '?description=Coffee', '?amountMin=-5', '?dateFrom=2026-01-01']) {
      vi.clearAllMocks()
      mocks.txCount.mockResolvedValue(1)
      mocks.txFindMany.mockResolvedValue([{ id: 'tx-1', projectId: null, project: null, splits: [] }])
      mocks.txGroupBy.mockResolvedValue([{ accountId: 'acct-1', _sum: { amount: '100.00' }, _count: { _all: 2 } }])
      mocks.accountFindMany.mockResolvedValue([{ id: 'acct-1', currency: 'EUR' }])
      const json = await (await get(qs)).json()
      expect(json.meta.totalsByCurrency).toEqual([
        { currency: 'EUR', netActivity: '100.00', entryCount: 2 },
      ])
    }
  })
})

describe('GET /api/transactions matchedAmount', () => {
  const splitTx = () => ({
    id: 'tx-1', projectId: null, project: null,
    splits: [
      {
        id: 'split-1', amount: '-30.00', userId: 'user-1', categoryId: 'cat-1', projectId: 'proj-1',
        project: { id: 'proj-1', userId: 'user-1', accountingRole: 'STANDARD' },
        category: { id: 'cat-1', userId: 'user-1', groupId: 'grp-1' },
      },
      {
        id: 'split-2', amount: '-70.00', userId: 'user-1', categoryId: 'cat-2', projectId: 'proj-2',
        project: { id: 'proj-2', userId: 'user-1', accountingRole: 'STANDARD' },
        category: { id: 'cat-2', userId: 'other-user', groupId: 'grp-secret-foreign' },
      },
    ],
  })

  it('attaches the matching split portion to the transaction row under a line filter', async () => {
    mocks.txFindMany.mockResolvedValue([splitTx()])
    const response = await get('?categoryId=cat-1&projectId=proj-1')
    expect(response.status).toBe(200)
    const json = await response.json()
    expect(json.data[0].matchedAmount).toBe('-30.00')
    expect(json.data[0].splits[0]).not.toHaveProperty('matchedAmount')
    // The split category relation is loaded for the predicate, then stripped
    // from the payload — foreign category details never leak.
    expect(mocks.txFindMany.mock.calls[0][0].include.splits.include.category).toEqual({
      select: { id: true, userId: true, groupId: true },
    })
    expect(json.data[0].splits[0]).not.toHaveProperty('category')
    expect(JSON.stringify(json)).not.toContain('grp-secret-foreign')
  })

  it('does not attach matchedAmount without a line filter or for unsplit rows', async () => {
    mocks.txFindMany.mockResolvedValue([splitTx()])
    let json = await (await get()).json()
    expect(json.data[0]).not.toHaveProperty('matchedAmount')

    vi.clearAllMocks()
    mocks.txCount.mockResolvedValue(1)
    mocks.txFindMany.mockResolvedValue([{ id: 'tx-1', projectId: null, project: null, splits: [] }])
    mocks.txGroupBy.mockResolvedValue([])
    json = await (await get('?categoryId=cat-1')).json()
    expect(json.data[0]).not.toHaveProperty('matchedAmount')
  })
})

describe('GET /api/transactions fail-closed filters', () => {
  it('owner-scopes category and group filters so foreign ids match nothing', async () => {
    let response = await get('?categoryId=cat-foreign')
    expect(response.status).toBe(200)
    expect(mocks.txFindMany.mock.calls[0][0].where).toMatchObject({
      AND: [{ OR: [
        { splits: { none: {} }, categoryId: 'cat-foreign', categoryRef: { is: { id: 'cat-foreign', userId: 'user-1' } } },
        { splits: { some: { userId: 'user-1', categoryId: 'cat-foreign', category: { is: { id: 'cat-foreign', userId: 'user-1' } } } } },
      ] }],
    })

    vi.clearAllMocks()
    mocks.txCount.mockResolvedValue(1)
    mocks.txFindMany.mockResolvedValue([{ id: 'tx-1', projectId: null, project: null, splits: [] }])
    mocks.txGroupBy.mockResolvedValue([])
    response = await get('?categoryGroupId=grp-foreign')
    expect(response.status).toBe(200)
    expect(mocks.txFindMany.mock.calls[0][0].where).toMatchObject({
      AND: [{ OR: [
        { splits: { none: {} }, categoryRef: { is: { groupId: 'grp-foreign', userId: 'user-1' } } },
        { splits: { some: { userId: 'user-1', category: { is: { groupId: 'grp-foreign', userId: 'user-1' } } } } },
      ] }],
    })
  })

  it('owner-scopes the payeeName filter', async () => {
    const response = await get('?payeeName=Coffee')
    expect(response.status).toBe(200)
    expect(mocks.txFindMany.mock.calls[0][0].where).toMatchObject({
      payee: { is: { userId: 'user-1', name: { contains: 'Coffee', mode: 'insensitive' } } },
    })
  })

  it.each([
    '?search=',
    '?description=a&description=b',
    '?categoryId=',
    '?amountMin=abc',
    '?amountMax=12x',
    '?amountMin=10&amountMax=5',
    '?amountMax=',
  ])('rejects %s with 400 before querying', async (qs) => {
    const response = await get(qs)
    expect(response.status).toBe(400)
    expect(mocks.txCount).not.toHaveBeenCalled()
    expect(mocks.txFindMany).not.toHaveBeenCalled()
    expect(mocks.txGroupBy).not.toHaveBeenCalled()
  })

  it('parses European amount bounds via the shared parser', async () => {
    const response = await get('?amountMin=12%2C50&amountMax=100')
    expect(response.status).toBe(200)
    expect(mocks.txFindMany.mock.calls[0][0].where).toMatchObject({
      amount: { gte: 12.5, lte: 100 },
    })
  })
})

describe('GET /api/transactions pagination and ordering', () => {
  it.each([
    '?page=abc',
    '?page=',
    '?page=0',
    '?page=-1',
    '?page=1.5',
    '?page=1&page=2',
    '?page=1000001',
    '?page=99999999999999999999',
    '?pageSize=abc',
    '?pageSize=',
    '?pageSize=0',
    '?pageSize=-5',
    '?pageSize=2.5',
    '?pageSize=5&pageSize=6',
    '?pageSize=99999999999999999999',
  ])('rejects malformed pagination %s with 400 before querying', async (qs) => {
    const response = await get(qs)
    expect(response.status).toBe(400)
    expect(mocks.txCount).not.toHaveBeenCalled()
    expect(mocks.txFindMany).not.toHaveBeenCalled()
    expect(mocks.txGroupBy).not.toHaveBeenCalled()
  })

  it('applies valid page/pageSize to skip/take and meta', async () => {
    const response = await get('?page=3&pageSize=25')
    expect(response.status).toBe(200)
    const args = mocks.txFindMany.mock.calls[0][0]
    expect(args.skip).toBe(50)
    expect(args.take).toBe(25)
    const json = await response.json()
    expect(json.meta).toMatchObject({ page: 3, pageSize: 25 })
  })

  it('keeps the existing pageSize cap for large valid values', async () => {
    const response = await get('?page=2&pageSize=999')
    expect(response.status).toBe(200)
    const args = mocks.txFindMany.mock.calls[0][0]
    expect(args.take).toBe(200)
    expect(args.skip).toBe(200)
    const json = await response.json()
    expect(json.meta.pageSize).toBe(200)
  })

  it('orders by the requested field with a stable secondary id ordering', async () => {
    await get()
    expect(mocks.txFindMany.mock.calls[0][0].orderBy).toEqual([{ date: 'desc' }, { id: 'desc' }])
  })

  it.each([
    ['?sortBy=date&sortDir=asc', [{ date: 'asc' }, { id: 'asc' }]],
    ['?sortBy=amount&sortDir=desc', [{ amount: 'desc' }, { id: 'desc' }]],
    ['?sortBy=description&sortDir=asc', [{ description: 'asc' }, { id: 'asc' }]],
    ['?sortBy=nonsense&sortDir=nonsense', [{ date: 'desc' }, { id: 'desc' }]],
  ])('orders %s with secondary id in the same direction', async (qs, orderBy) => {
    const response = await get(qs)
    expect(response.status).toBe(200)
    expect(mocks.txFindMany.mock.calls[0][0].orderBy).toEqual(orderBy)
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
