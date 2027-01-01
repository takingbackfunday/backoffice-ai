import { beforeEach, describe, expect, it, vi } from 'vitest'
import Decimal from 'decimal.js'
import type { CategorizationRule } from '@/generated/prisma/client'

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  clerkClient: vi.fn(),
  accountFindMany: vi.fn(),
  ruleFindMany: vi.fn(),
  transactionFindMany: vi.fn(),
  payeeFindMany: vi.fn(),
  categoryFindMany: vi.fn(),
  projectFindMany: vi.fn(),
  assertEvaluable: vi.fn(),
  write: vi.fn(),
}))

vi.mock('@clerk/nextjs/server', () => ({
  auth: mocks.auth,
  clerkClient: mocks.clerkClient,
}))
vi.mock('@/lib/prisma', () => ({
  prisma: {
    account: { findMany: mocks.accountFindMany, create: mocks.write, update: mocks.write, delete: mocks.write, upsert: mocks.write },
    categorizationRule: { findMany: mocks.ruleFindMany, create: mocks.write, update: mocks.write, delete: mocks.write, upsert: mocks.write },
    transaction: { findMany: mocks.transactionFindMany, create: mocks.write, update: mocks.write, delete: mocks.write, upsert: mocks.write, createMany: mocks.write, updateMany: mocks.write, deleteMany: mocks.write },
    payee: { findMany: mocks.payeeFindMany, create: mocks.write, update: mocks.write, delete: mocks.write, upsert: mocks.write },
    category: { findMany: mocks.categoryFindMany, create: mocks.write, update: mocks.write, delete: mocks.write, upsert: mocks.write },
    project: { findMany: mocks.projectFindMany, create: mocks.write, update: mocks.write, delete: mocks.write, upsert: mocks.write },
  },
}))
vi.mock('@/lib/mcp/saved-rule-domain', () => ({ assertEvaluable: mocks.assertEvaluable }))

import { GET } from './route'

const DAY = '2026-12-01T00:00:00.000Z'
const DEFAULT_QS = '?accountIds=acct-1&accountIds=acct-2&dateFrom=2026-12-01&dateTo=2026-12-31'
const TOO_MANY_ACCOUNTS = Array.from({ length: 51 }, (_, i) => `acct-${i + 1}`).join(',')

const makeRuleRow = (over: Partial<CategorizationRule> = {}): CategorizationRule => ({
  id: 'rule-1',
  userId: 'owner-1',
  name: 'Star rule',
  priority: 10,
  conditions: { all: [{ field: 'description', operator: 'contains', value: 'star' }] },
  categoryName: 'Dining',
  categoryId: 'cat-dining',
  payeeId: null,
  projectId: null,
  setNotes: null,
  addTags: [],
  isActive: true,
  createdAt: new Date('2026-01-01T00:00:00.000Z'),
  updatedAt: new Date('2026-01-01T00:00:00.000Z'),
  ...over,
})

interface TxRow {
  id: string
  date: Date
  description: string
  notes: string | null
  amount: Decimal
  account: { id: string; name: string; currency: string }
  payee: { id: string; name: string; userId: string } | null
}

const makeTxRow = (over: Partial<TxRow> = {}): TxRow => ({
  id: 'tx-1',
  date: new Date(DAY),
  description: 'Star coffee',
  notes: null,
  amount: new Decimal('-12.50'),
  account: { id: 'acct-1', name: 'Checking', currency: 'EUR' },
  payee: { id: 'payee-1', name: 'Star Coffee', userId: 'owner-1' },
  ...over,
})

const get = (qs = DEFAULT_QS) => GET(new Request(`http://localhost/api/rules/health${qs}`))

const expectNoWrites = () => {
  expect(mocks.write).not.toHaveBeenCalled()
}

const expectNoDbReads = () => {
  expect(mocks.accountFindMany).not.toHaveBeenCalled()
  expect(mocks.ruleFindMany).not.toHaveBeenCalled()
  expect(mocks.transactionFindMany).not.toHaveBeenCalled()
  expect(mocks.payeeFindMany).not.toHaveBeenCalled()
  expect(mocks.categoryFindMany).not.toHaveBeenCalled()
  expect(mocks.projectFindMany).not.toHaveBeenCalled()
  expectNoWrites()
}

beforeEach(() => {
  vi.resetAllMocks()
  mocks.auth.mockResolvedValue({ userId: 'owner-1', sessionClaims: { metadata: { role: 'owner' } } })
  mocks.clerkClient.mockResolvedValue({
    users: { getUser: async () => ({ publicMetadata: { role: 'owner' } }) },
  })
  mocks.accountFindMany.mockImplementation(async (args: { where: { id: { in: string[] } } }) =>
    args.where.id.in.map(id => ({ id })))
  mocks.ruleFindMany.mockResolvedValue([makeRuleRow()])
  mocks.transactionFindMany.mockResolvedValue([
    makeTxRow(),
    makeTxRow({
      id: 'tx-2',
      description: 'Star hardware',
      amount: new Decimal('-20.00'),
      account: { id: 'acct-2', name: 'Savings', currency: 'EUR' },
      payee: { id: 'payee-foreign', name: 'Foreign Shop', userId: 'other-owner' },
    }),
  ])
  mocks.payeeFindMany.mockResolvedValue([{ id: 'payee-1' }])
  mocks.categoryFindMany.mockResolvedValue([{ id: 'cat-dining' }])
  mocks.projectFindMany.mockResolvedValue([{ id: 'proj-1' }])
  mocks.assertEvaluable.mockImplementation(() => undefined)
})

describe('GET /api/rules/health auth (via authedRoute)', () => {
  it('returns 401 when unauthenticated and reads no DB rows', async () => {
    mocks.auth.mockResolvedValueOnce({ userId: null, sessionClaims: null })
    const res = await get()
    expect(res.status).toBe(401)
    expectNoDbReads()
  })

  it('returns 403 for a tenant session and reads no DB rows', async () => {
    mocks.auth.mockResolvedValueOnce({
      userId: 'tenant-1',
      sessionClaims: { metadata: { role: 'tenant' } },
    })
    const res = await get()
    expect(res.status).toBe(403)
    expectNoDbReads()
  })
})

describe('GET /api/rules/health validation', () => {
  const dates = 'dateFrom=2026-12-01&dateTo=2026-12-31'
  it.each([
    ['', 'missing accountIds and dates'],
    [`?${dates}`, 'missing accountIds'],
    [`?accountIds=&${dates}`, 'empty accountIds'],
    [`?accountIds=%20%20&${dates}`, 'blank accountIds'],
    [`?accountIds=,,&${dates}`, 'only empty account tokens'],
    [`?accountIds=${TOO_MANY_ACCOUNTS}&${dates}`, 'more than 50 accounts'],
    [`?accountIds=acct-1&accountIds=acct-1&${dates}`, 'duplicate accountIds (repeated)'],
    [`?accountIds=acct-1,acct-1&${dates}`, 'duplicate accountIds (comma-separated)'],
    [`?accountIds=acct-1,acct-2&accountIds=acct-2&${dates}`, 'duplicate accountIds across forms'],
    ['?accountIds=acct-1&dateFrom=2026-1-01&dateTo=2026-12-31', 'malformed dateFrom'],
    ['?accountIds=acct-1&dateFrom=garbage&dateTo=2026-12-31', 'garbage dateFrom'],
    ['?accountIds=acct-1&dateFrom=2026/12/01&dateTo=2026-12-31', 'slash dateFrom'],
    ['?accountIds=acct-1&dateFrom=&dateTo=2026-12-31', 'empty dateFrom'],
    ['?accountIds=acct-1&dateTo=2026-12-31', 'missing dateFrom'],
    ['?accountIds=acct-1&dateFrom=2026-12-01', 'missing dateTo'],
    ['?accountIds=acct-1&dateFrom=2026-02-30&dateTo=2026-12-31', 'impossible dateFrom 2026-02-30'],
    ['?accountIds=acct-1&dateFrom=2026-02-29&dateTo=2026-12-31', 'non-leap-year Feb 29 dateFrom'],
    ['?accountIds=acct-1&dateFrom=2026-12-01&dateTo=2026-13-01', 'impossible dateTo month'],
    ['?accountIds=acct-1&dateFrom=2026-12-31&dateTo=2026-12-01', 'dateFrom after dateTo'],
    ['?accountIds=acct-1&dateFrom=2025-01-01&dateTo=2026-01-02', 'more than 366 inclusive days'],
    ['?accountIds=acct-1&dateFrom=2026-12-01&dateFrom=2026-12-01&dateTo=2026-12-31', 'duplicate dateFrom'],
    ['?accountIds=acct-1&dateFrom=2026-12-01&dateTo=2026-12-31&dateTo=2026-12-31', 'duplicate dateTo'],
  ])('rejects %s (%s) with 400 before any DB read', async (qs) => {
    const res = await get(qs)
    expect(res.status).toBe(400)
    const json = await res.json()
    expect(typeof json.error).toBe('string')
    expect(json.error.length).toBeGreaterThan(0)
    expectNoDbReads()
  })
})

describe('GET /api/rules/health tenant denial', () => {
  it('returns 404 Record not found. when owned account count mismatches', async () => {
    mocks.accountFindMany.mockResolvedValue([{ id: 'acct-1' }])
    const res = await get()
    expect(res.status).toBe(404)
    expect(await res.json()).toMatchObject({ data: null, error: 'Record not found.' })
    expect(mocks.ruleFindMany).not.toHaveBeenCalled()
    expect(mocks.transactionFindMany).not.toHaveBeenCalled()
    expectNoWrites()
  })
})

describe('GET /api/rules/health unevaluable rules', () => {
  it('returns 400 when assertEvaluable throws, before loading transactions', async () => {
    mocks.ruleFindMany.mockResolvedValue([makeRuleRow({
      conditions: { all: [{ field: 'description', operator: 'regex', value: '.+' }] },
    })])
    mocks.assertEvaluable.mockImplementation(() => {
      throw new Error('Rule rule-1 cannot be safely evaluated: it uses a regex condition.')
    })
    const res = await get()
    expect(res.status).toBe(400)
    const json = await res.json()
    expect(json.error).toContain('cannot be safely evaluated')
    expect(mocks.transactionFindMany).not.toHaveBeenCalled()
    expect(mocks.payeeFindMany).not.toHaveBeenCalled()
    expect(mocks.categoryFindMany).not.toHaveBeenCalled()
    expect(mocks.projectFindMany).not.toHaveBeenCalled()
    expectNoWrites()
  })

  it('distinguishes that 400 from a completed evaluation with zero findings (200)', async () => {
    mocks.ruleFindMany.mockResolvedValue([])
    mocks.transactionFindMany.mockResolvedValue([])
    const res = await get()
    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.evaluatedAtLabel).toBe('if imported today')
    expect(json.checkedCount).toBe(0)
    expect(json.ineffective).toEqual({ zeroMatches: [], zeroWins: [] })
    expect(json.missingAutomation).toEqual([])
    expect(json.broadMatches).toEqual([])
    expectNoWrites()
  })
})

describe('GET /api/rules/health candidate bound', () => {
  it('returns 400 asking for a narrower scope when 2,001 rows are returned', async () => {
    mocks.transactionFindMany.mockResolvedValue(
      Array.from({ length: 2001 }, (_, i) => ({ id: `tx-${i}` })),
    )
    const res = await get()
    expect(res.status).toBe(400)
    const json = await res.json()
    expect(json.error).toMatch(/2000/)
    expect(json.error).toMatch(/narrower/)
    expect(mocks.payeeFindMany).not.toHaveBeenCalled()
    expectNoWrites()
  })

  it('accepts exactly 2,000 candidate transactions', async () => {
    mocks.transactionFindMany.mockResolvedValue(
      Array.from({ length: 2000 }, (_, i) => makeTxRow({ id: `tx-${i}`, payee: null })),
    )
    const res = await get()
    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.checkedCount).toBe(2000)
    expectNoWrites()
  })
})

describe('GET /api/rules/health happy path', () => {
  it('repeated accountIds: scopes, UTC bounds, masking, owned sets, zero writes', async () => {
    const res = await get()
    expect(res.status).toBe(200)
    const json = await res.json()

    expect(json.evaluatedAtLabel).toBe('if imported today')
    expect(json.scope).toEqual({
      accountIds: ['acct-1', 'acct-2'],
      dateFrom: '2026-12-01',
      dateTo: '2026-12-31',
    })
    expect(json.checkedCount).toBe(2)
    expect(json.activeRuleCount).toBe(1)
    expect(json.overlap.ruleStats).toMatchObject([
      { ruleId: 'rule-1', matches: 2, wins: 2, losses: 0 },
    ])

    // storedPayee masking: only the owned stored Payee is reported as missing
    // automation. The unowned stored Payee is ignored there and in broad
    // matches, even though the two rows carry distinct stored Payees.
    expect(json.missingAutomation).toEqual([
      expect.objectContaining({ payeeId: 'payee-1', payeeName: 'Star Coffee', kind: 'absent', count: 1 }),
    ])
    expect(json.broadMatches).toEqual([])
    expect(JSON.stringify(json)).not.toContain('Foreign Shop')
    expect(JSON.stringify(json)).not.toContain('payee-foreign')
    // Amounts cross the money boundary via toDisplay.
    expect(json.missingAutomation[0].examples.items[0]).toMatchObject({
      transactionId: 'tx-1',
      amount: -12.5,
      currency: 'EUR',
      accountName: 'Checking',
    })

    expect(mocks.accountFindMany).toHaveBeenCalledWith({
      where: { userId: 'owner-1', id: { in: ['acct-1', 'acct-2'] } },
      select: { id: true },
    })
    expect(mocks.ruleFindMany).toHaveBeenCalledWith({
      where: { userId: 'owner-1', isActive: true },
      orderBy: [{ priority: 'asc' }, { id: 'asc' }],
    })
    expect(mocks.assertEvaluable).toHaveBeenCalledTimes(1)
    expect(mocks.assertEvaluable.mock.calls[0][0]).toHaveLength(1)
    expect(mocks.assertEvaluable.mock.calls[0][0][0].id).toBe('rule-1')

    // Parent Transaction rows are scoped through their owned account
    // (Transaction has no direct userId column) with a half-open UTC range:
    // gte midnight of dateFrom, lt midnight of the day after dateTo.
    expect(mocks.transactionFindMany).toHaveBeenCalledWith({
      where: {
        account: { userId: 'owner-1' },
        accountId: { in: ['acct-1', 'acct-2'] },
        date: {
          gte: new Date('2026-12-01T00:00:00.000Z'),
          lt: new Date('2027-01-01T00:00:00.000Z'),
        },
      },
      orderBy: { id: 'asc' },
      take: 2001,
      select: {
        id: true,
        date: true,
        description: true,
        notes: true,
        amount: true,
        account: { select: { id: true, name: true, currency: true } },
        payee: { select: { id: true, name: true, userId: true } },
      },
    })
    expect(mocks.payeeFindMany).toHaveBeenCalledWith({ where: { userId: 'owner-1' }, select: { id: true } })
    expect(mocks.categoryFindMany).toHaveBeenCalledWith({ where: { userId: 'owner-1' }, select: { id: true } })
    expect(mocks.projectFindMany).toHaveBeenCalledWith({ where: { userId: 'owner-1' }, select: { id: true } })
    expectNoWrites()
  })

  it('comma-separated accountIds are trimmed, empty tokens dropped, leap-day bounds are UTC', async () => {
    const res = await get('?accountIds=%20acct-1%20,%20acct-2,,&dateFrom=2028-02-29&dateTo=2028-02-29')
    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.scope).toEqual({
      accountIds: ['acct-1', 'acct-2'],
      dateFrom: '2028-02-29',
      dateTo: '2028-02-29',
    })
    const where = mocks.transactionFindMany.mock.calls[0][0].where
    expect(where.date).toEqual({
      gte: new Date('2028-02-29T00:00:00.000Z'),
      lt: new Date('2028-03-01T00:00:00.000Z'),
    })
    expectNoWrites()
  })

  it('accepts mixed repeated and comma-separated accountIds', async () => {
    const res = await get('?accountIds=acct-1,acct-2&accountIds=acct-3&dateFrom=2026-12-01&dateTo=2026-12-31')
    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.scope.accountIds).toEqual(['acct-1', 'acct-2', 'acct-3'])
    expect(mocks.accountFindMany).toHaveBeenCalledWith({
      where: { userId: 'owner-1', id: { in: ['acct-1', 'acct-2', 'acct-3'] } },
      select: { id: true },
    })
    expectNoWrites()
  })

  it('accepts an inclusive range of exactly 366 days', async () => {
    const res = await get('?accountIds=acct-1&dateFrom=2025-01-01&dateTo=2026-01-01')
    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.scope).toEqual({
      accountIds: ['acct-1'],
      dateFrom: '2025-01-01',
      dateTo: '2026-01-01',
    })
    expectNoWrites()
  })

  it('passes owned target sets so an owned vs unowned category still differs', async () => {
    mocks.ruleFindMany.mockResolvedValue([
      makeRuleRow({ id: 'rule-1', priority: 10, categoryId: 'cat-dining' }),
      makeRuleRow({ id: 'rule-2', priority: 20, categoryId: 'cat-foreign' }),
    ])
    mocks.transactionFindMany.mockResolvedValue([makeTxRow({ payee: null })])

    const res = await get('?accountIds=acct-1&dateFrom=2026-12-01&dateTo=2026-12-31')
    expect(res.status).toBe(200)
    const json = await res.json()

    // cat-dining is owned and kept; cat-foreign masks to null, so the actions
    // differ on category and are not redundant. Without the owned sets both
    // would mask to null and the pair would wrongly look redundant.
    expect(json.redundancy).toEqual([])
    expect(json.overlap.ruleStats[1].lostTo[0].differingFields).toContain('category')
    expect(JSON.stringify(json)).not.toContain('cat-foreign')
    expectNoWrites()
  })
})
