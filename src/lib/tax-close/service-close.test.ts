import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Prisma } from '@/generated/prisma/client'
import { money } from '@/lib/money'
import {
  applyMovementMatch, createTaxClose, deleteTaxClose, listCloseMovementMatches, listCloseTransactions, listTaxCloses,
  proposeCloseMovements, unmatchMovementMatch, updateTaxClose, upsertStatementPeriod,
} from './service'

const mocks = vi.hoisted(() => ({
  taxCloseFindFirst: vi.fn(),
  taxCloseFindMany: vi.fn(),
  taxCloseCreate: vi.fn(),
  taxCloseDeleteMany: vi.fn(),
  accountFindMany: vi.fn(),
  accountFindFirst: vi.fn(),
  workspaceFindFirst: vi.fn(),
  periodFindFirst: vi.fn(),
  periodFindMany: vi.fn(),
  periodCount: vi.fn(),
  periodDeleteMany: vi.fn(),
  setCount: vi.fn(),
  movementCount: vi.fn(),
  snapshotFindFirst: vi.fn(),
  taxCloseUpdateMany: vi.fn(),
  periodLockFindUnique: vi.fn(),
  periodUpdate: vi.fn(),
  periodCreate: vi.fn(),
  periodCreateMany: vi.fn(),
  lineDeleteMany: vi.fn(),
  lineCreateMany: vi.fn(),
  timingDeleteMany: vi.fn(),
  timingCreateMany: vi.fn(),
  txFindMany: vi.fn(),
  txFindFirst: vi.fn(),
  txCount: vi.fn(),
  splitFindMany: vi.fn(),
  setFindMany: vi.fn(),
  snapshotFindMany: vi.fn(),
  movementFindMany: vi.fn(),
  movementFindFirst: vi.fn(),
  movementCreate: vi.fn(),
  movementDeleteMany: vi.fn(),
  queryRaw: vi.fn(),
  runTransaction: vi.fn(),
  txn: {} as Record<string, unknown>,
}))

vi.mock('@/lib/prisma', () => ({
  prisma: {
    taxClose: { findFirst: mocks.taxCloseFindFirst, findMany: mocks.taxCloseFindMany, deleteMany: mocks.taxCloseDeleteMany, updateMany: mocks.taxCloseUpdateMany },
    account: { findMany: mocks.accountFindMany, findFirst: mocks.accountFindFirst },
    project: { findFirst: mocks.workspaceFindFirst },
    statementPeriod: { findFirst: mocks.periodFindFirst, findMany: mocks.periodFindMany, count: mocks.periodCount, deleteMany: mocks.periodDeleteMany },
    transaction: { findMany: mocks.txFindMany, findFirst: mocks.txFindFirst, count: mocks.txCount },
    transactionSplit: { findMany: mocks.splitFindMany },
    allocationSet: { findMany: mocks.setFindMany, count: mocks.setCount },
    closeSnapshot: { findMany: mocks.snapshotFindMany, findFirst: mocks.snapshotFindFirst },
    movementMatch: { findMany: mocks.movementFindMany, findFirst: mocks.movementFindFirst, create: mocks.movementCreate, deleteMany: mocks.movementDeleteMany, count: mocks.movementCount },
    periodLock: { findUnique: mocks.periodLockFindUnique },
    $transaction: mocks.runTransaction,
  },
}))

const CLOSE = { id: 'close-1', userId: 'user-1', taxYear: 2025, projectId: null, status: 'DRAFT' as const, accountIds: ['acct-1'], filingOwner: null, createdAt: new Date(), updatedAt: new Date() }

beforeEach(() => {
  vi.clearAllMocks()
  mocks.taxCloseFindFirst.mockResolvedValue(CLOSE)
  mocks.accountFindMany.mockResolvedValue([{ id: 'acct-1', currency: 'USD' }])
  mocks.accountFindFirst.mockResolvedValue({ currency: 'USD' })
  mocks.periodFindFirst.mockResolvedValue(null)
  mocks.taxCloseCreate.mockResolvedValue(CLOSE)
  mocks.periodCreateMany.mockResolvedValue({})
  mocks.periodCreate.mockResolvedValue({ id: 'period-1' })
  mocks.periodUpdate.mockResolvedValue({ id: 'period-1' })
  mocks.lineDeleteMany.mockResolvedValue({})
  mocks.lineCreateMany.mockResolvedValue({})
  mocks.timingDeleteMany.mockResolvedValue({})
  mocks.timingCreateMany.mockResolvedValue({})
  mocks.txFindFirst.mockImplementation(async ({ where }: { where: { id: string } }) => ({
    id: where.id, accountId: where.id === 'tx-in' ? 'acct-2' : 'acct-1', account: { type: 'CHECKING', currency: 'USD' },
    amount: money(where.id === 'tx-in' ? '500.00' : '-500.00'), date: new Date(Date.UTC(2025, 0, 10)),
  }))
  mocks.txCount.mockResolvedValue(1)
  mocks.periodFindMany.mockResolvedValue([])
  mocks.periodCount.mockResolvedValue(0)
  mocks.periodDeleteMany.mockResolvedValue({ count: 12 })
  mocks.setCount.mockResolvedValue(0)
  mocks.movementCount.mockResolvedValue(0)
  mocks.snapshotFindFirst.mockResolvedValue(null)
  mocks.taxCloseUpdateMany.mockResolvedValue({ count: 1 })
  mocks.periodLockFindUnique.mockResolvedValue(null)
  mocks.workspaceFindFirst.mockResolvedValue(null)
  mocks.movementFindMany.mockResolvedValue([])
  mocks.splitFindMany.mockResolvedValue([])
  mocks.movementCreate.mockResolvedValue({
    id: 'match-1', closeId: 'close-1', kind: 'TRANSFER', fromTransactionId: 'tx-out', toTransactionId: 'tx-in',
    matchedAmount: money('500.00'), remainderAmount: money('0.00'),
  })
  mocks.movementDeleteMany.mockResolvedValue({ count: 1 })
  // Resolve the scoped close lock and the account/leg array locks.
  mocks.queryRaw.mockImplementation(async (...args: unknown[]) => {
    const ids = args.at(-1)
    if (String(args[0]).includes('FROM "TaxClose"')) return [{ id: args[1] }]
    if (!Array.isArray(ids)) return []
    return ids.map(id => ({ id }))
  })
  mocks.runTransaction.mockImplementation(async (cb: (txn: unknown) => unknown) => cb({
    $queryRaw: mocks.queryRaw,
    $executeRaw: vi.fn().mockResolvedValue(1),
    taxClose: { create: mocks.taxCloseCreate, findFirst: mocks.taxCloseFindFirst, updateMany: mocks.taxCloseUpdateMany, deleteMany: mocks.taxCloseDeleteMany },
    account: { findMany: mocks.accountFindMany, findFirst: mocks.accountFindFirst },
    project: { findFirst: mocks.workspaceFindFirst },
    statementPeriod: {
      create: mocks.periodCreate, update: mocks.periodUpdate, createMany: mocks.periodCreateMany,
      findFirst: mocks.periodFindFirst, findMany: mocks.periodFindMany,
      count: mocks.periodCount, deleteMany: mocks.periodDeleteMany,
    },
    transaction: { findMany: mocks.txFindMany, findFirst: mocks.txFindFirst },
    transactionSplit: { findMany: mocks.splitFindMany },
    allocationSet: { findMany: mocks.setFindMany, count: mocks.setCount },
    movementMatch: { findMany: mocks.movementFindMany, findFirst: mocks.movementFindFirst, create: mocks.movementCreate, deleteMany: mocks.movementDeleteMany, count: mocks.movementCount },
    closeSnapshot: { findMany: mocks.snapshotFindMany, findFirst: mocks.snapshotFindFirst },
    periodLock: { findUnique: mocks.periodLockFindUnique },
    statementLine: { deleteMany: mocks.lineDeleteMany, createMany: mocks.lineCreateMany },
    timingItem: { deleteMany: mocks.timingDeleteMany, createMany: mocks.timingCreateMany },
  }))
})

describe('createTaxClose', () => {
  it('rejects a non-four-digit year and empty accounts', async () => {
    await expect(createTaxClose('user-1', { taxYear: 999, accountIds: ['acct-1'] })).rejects.toMatchObject({ status: 400 })
    await expect(createTaxClose('user-1', { taxYear: 2025, accountIds: [] })).rejects.toMatchObject({ status: 400 })
    await expect(createTaxClose('user-1', { taxYear: 2025, accountIds: ['acct-1'], workspaceId: 'ws-x' })).rejects.toMatchObject({ status: 404 })
  })

  it('seeds one unverified period per account per month', async () => {
    const summary = await createTaxClose('user-1', { taxYear: 2025, accountIds: ['acct-1', 'acct-1'] })
    expect(summary.id).toBe('close-1')
    expect(summary.accountIds).toEqual(['acct-1'])
    const periods = mocks.periodCreateMany.mock.calls[0][0].data as { accountId: string; period: string }[]
    expect(periods).toHaveLength(12)
    expect(periods[0].period).toBe('2025-01')
    expect(periods[11].period).toBe('2025-12')
  })

  it('returns 404 when an account is not owned', async () => {
    mocks.accountFindMany.mockResolvedValue([])
    await expect(createTaxClose('user-1', { taxYear: 2025, accountIds: ['acct-x'] })).rejects.toMatchObject({ status: 404 })
  })

  it('maps an account lost to the in-transaction lock to the service 404, creating nothing', async () => {
    mocks.queryRaw.mockResolvedValue([])
    await expect(createTaxClose('user-1', { taxYear: 2025, accountIds: ['acct-1'] })).rejects.toMatchObject({ status: 404 })
    expect(mocks.taxCloseCreate).not.toHaveBeenCalled()
    expect(mocks.periodCreateMany).not.toHaveBeenCalled()
  })

  it('stores validated propertyOwners on create and rejects foreign workspace keys', async () => {
    mocks.workspaceFindFirst.mockResolvedValue({ id: 'ws-1' })
    await createTaxClose('user-1', { taxYear: 2025, accountIds: ['acct-1'], propertyOwners: { 'ws-1': '  Samuel  ' } })
    expect(mocks.taxCloseCreate).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ propertyOwners: { 'ws-1': 'Samuel' } }),
    }))

    mocks.workspaceFindFirst.mockResolvedValue(null)
    await expect(createTaxClose('user-1', { taxYear: 2025, accountIds: ['acct-1'], propertyOwners: { 'ws-x': 'Samuel' } }))
      .rejects.toMatchObject({ status: 404 })
  })
})

describe('listTaxCloses', () => {
  it('maps createdAt/updatedAt to ISO strings', async () => {
    mocks.taxCloseFindMany.mockResolvedValue([CLOSE])
    const [summary] = await listTaxCloses('user-1')
    expect(summary.taxYear).toBe(2025)
    expect(summary.propertyOwners).toBeNull()
    expect(typeof summary.createdAt).toBe('string')
  })

  it('surfaces stored propertyOwners, trimmed', async () => {
    mocks.taxCloseFindMany.mockResolvedValue([{ ...CLOSE, propertyOwners: { 'ws-1': '  Samuel ', 'ws-2': 'Alexandra' } }])
    const [summary] = await listTaxCloses('user-1')
    expect(summary.propertyOwners).toEqual({ 'ws-1': 'Samuel', 'ws-2': 'Alexandra' })
  })
})

describe('updateTaxClose', () => {
  const expected = () => CLOSE.updatedAt.toISOString()
  const accountsByIds = () => {
    mocks.accountFindMany.mockImplementation(async ({ where }: { where: { id: { in: string[] } } }) =>
      where.id.in.map(id => ({ id, name: `Account ${id}`, currency: 'USD' })))
  }

  it('rejects a stale expectedUpdatedAt before writing', async () => {
    await expect(updateTaxClose('user-1', { closeId: 'close-1', expectedUpdatedAt: '2000-01-01T00:00:00.000Z', filingOwner: 'Owner' }))
      .rejects.toMatchObject({ status: 409, code: 'STALE_CLOSE' })
    expect(mocks.taxCloseUpdateMany).not.toHaveBeenCalled()
  })

  it('refuses to edit a finalized close', async () => {
    mocks.snapshotFindFirst.mockResolvedValue({ id: 'snap-final' })
    await expect(updateTaxClose('user-1', { closeId: 'close-1', expectedUpdatedAt: expected(), filingOwner: 'Owner' }))
      .rejects.toMatchObject({ status: 409, code: 'CLOSE_FINALIZED' })
    expect(mocks.taxCloseUpdateMany).not.toHaveBeenCalled()
  })

  it('clears the filing owner with null and no-ops without any change', async () => {
    const cleared = await updateTaxClose('user-1', { closeId: 'close-1', expectedUpdatedAt: expected(), filingOwner: null })
    expect(cleared).toMatchObject({ id: 'close-1', addedAccountIds: [], seededPeriods: 0 })
    expect(mocks.taxCloseUpdateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: { filingOwner: null, updatedAt: expect.any(Date) },
    }))
    expect((mocks.taxCloseUpdateMany.mock.calls[0][0].data as { updatedAt: Date }).updatedAt.getTime())
      .toBeGreaterThan(CLOSE.updatedAt.getTime())

    vi.clearAllMocks()
    mocks.taxCloseFindFirst.mockResolvedValue(CLOSE)
    mocks.snapshotFindFirst.mockResolvedValue(null)
    mocks.runTransaction.mockImplementation(async (cb: (txn: unknown) => unknown) => cb({
      $queryRaw: mocks.queryRaw,
      taxClose: { findFirst: mocks.taxCloseFindFirst, updateMany: mocks.taxCloseUpdateMany },
      closeSnapshot: { findFirst: mocks.snapshotFindFirst },
    }))
    const noop = await updateTaxClose('user-1', { closeId: 'close-1', expectedUpdatedAt: expected() })
    expect(noop).toMatchObject({ id: 'close-1', removedPeriods: 0 })
    expect(mocks.taxCloseUpdateMany).not.toHaveBeenCalled()
  })

  it('refuses to remove an account carrying close work, naming the blockers', async () => {
    mocks.taxCloseFindFirst.mockResolvedValue({ ...CLOSE, accountIds: ['acct-1', 'acct-2'] })
    accountsByIds()
    mocks.txFindMany.mockResolvedValue([{ id: 'tx-9' }])
    mocks.periodCount.mockResolvedValue(2)
    mocks.setCount.mockResolvedValue(1)
    await expect(updateTaxClose('user-1', { closeId: 'close-1', expectedUpdatedAt: expected(), accountIds: ['acct-1'] }))
      .rejects.toMatchObject({ status: 409, code: 'ACCOUNT_HAS_CLOSE_WORK' })
    await expect(updateTaxClose('user-1', { closeId: 'close-1', expectedUpdatedAt: expected(), accountIds: ['acct-1'] }))
      .rejects.toThrowError(/acct-2/)
    expect(mocks.periodDeleteMany).not.toHaveBeenCalled()
    expect(mocks.taxCloseUpdateMany).not.toHaveBeenCalled()
  })

  it('prunes unverified periods for removed accounts and seeds added accounts', async () => {
    mocks.taxCloseFindFirst.mockResolvedValue({ ...CLOSE, accountIds: ['acct-1', 'acct-2'] })
    accountsByIds()
    mocks.txFindMany.mockResolvedValue([])
    mocks.periodLockFindUnique.mockResolvedValue(null)
    const result = await updateTaxClose('user-1', {
      closeId: 'close-1', expectedUpdatedAt: expected(), accountIds: ['acct-1', 'acct-3'],
    })
    expect(result).toMatchObject({ addedAccountIds: ['acct-3'], removedAccountIds: ['acct-2'], seededPeriods: 12, removedPeriods: 12 })
    expect(mocks.periodDeleteMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ accountId: { in: ['acct-2'] }, status: 'UNVERIFIED' }),
    }))
    const seeded = mocks.periodCreateMany.mock.calls[0][0].data as { accountId: string; period: string }[]
    expect(seeded).toHaveLength(12)
    expect(seeded.every(period => period.accountId === 'acct-3')).toBe(true)
    expect(mocks.taxCloseUpdateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ accountIds: ['acct-1', 'acct-3'] }),
    }))
  })

  it('stores trimmed propertyOwners, clears them with null or an empty map, and rejects foreign keys', async () => {
    mocks.workspaceFindFirst.mockResolvedValue({ id: 'ws-1' })
    await updateTaxClose('user-1', { closeId: 'close-1', expectedUpdatedAt: expected(), propertyOwners: { 'ws-1': '  Samuel  ' } })
    expect(mocks.taxCloseUpdateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: { propertyOwners: { 'ws-1': 'Samuel' }, updatedAt: expect.any(Date) },
    }))

    mocks.taxCloseUpdateMany.mockClear()
    await updateTaxClose('user-1', { closeId: 'close-1', expectedUpdatedAt: expected(), propertyOwners: null })
    expect(mocks.taxCloseUpdateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: { propertyOwners: Prisma.DbNull, updatedAt: expect.any(Date) },
    }))

    mocks.taxCloseUpdateMany.mockClear()
    await updateTaxClose('user-1', { closeId: 'close-1', expectedUpdatedAt: expected(), propertyOwners: {} })
    expect(mocks.taxCloseUpdateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: { propertyOwners: Prisma.DbNull, updatedAt: expect.any(Date) },
    }))

    mocks.workspaceFindFirst.mockResolvedValue(null)
    mocks.taxCloseUpdateMany.mockClear()
    await expect(updateTaxClose('user-1', { closeId: 'close-1', expectedUpdatedAt: expected(), propertyOwners: { 'ws-x': 'Samuel' } }))
      .rejects.toMatchObject({ status: 404 })
    expect(mocks.taxCloseUpdateMany).not.toHaveBeenCalled()
  })

  it('refuses a workspace change while active allocation sets exist, and allows it when none do', async () => {
    mocks.workspaceFindFirst.mockResolvedValue({ id: 'ws-1', userId: 'user-1' })
    mocks.setCount.mockResolvedValue(3)
    await expect(updateTaxClose('user-1', { closeId: 'close-1', expectedUpdatedAt: expected(), workspaceId: 'ws-1' }))
      .rejects.toMatchObject({ status: 409, code: 'WORKSPACE_IN_USE' })

    mocks.setCount.mockResolvedValue(0)
    const result = await updateTaxClose('user-1', { closeId: 'close-1', expectedUpdatedAt: expected(), workspaceId: 'ws-1' })
    expect(result).toMatchObject({ id: 'close-1' })
    expect(mocks.taxCloseUpdateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: { projectId: 'ws-1', updatedAt: expect.any(Date) },
    }))
  })
})

describe('upsertStatementPeriod', () => {
  it('rejects periods outside the close scope', async () => {
    mocks.taxCloseFindFirst.mockResolvedValue({ ...CLOSE, accountIds: ['acct-1'] })
    await expect(upsertStatementPeriod('user-1', {
      closeId: 'close-1', accountId: 'acct-2', period: '2025-01',
      openingBalanceCents: 0, closingBalanceCents: 0, lines: [], timingItems: [],
    })).rejects.toMatchObject({ status: 400 })
    await expect(upsertStatementPeriod('user-1', {
      closeId: 'close-1', accountId: 'acct-1', period: '2024-01',
      openingBalanceCents: 0, closingBalanceCents: 0, lines: [], timingItems: [],
    })).rejects.toMatchObject({ status: 400 })
  })

  it('creates the period with its lines and timing items', async () => {
    mocks.periodCreate.mockResolvedValue({ id: 'period-9' })
    const result = await upsertStatementPeriod('user-1', {
      closeId: 'close-1', accountId: 'acct-1', period: '2025-01',
      openingBalanceCents: 100_00, closingBalanceCents: 150_00,
      lines: [{ date: '2025-01-15', amountCents: 50_00, reference: 'check-1', transactionId: 'tx-1' }],
      timingItems: [{ amountCents: 5_00, reason: 'outstanding check' }],
    })
    expect(result).toEqual({ periodId: 'period-9', status: 'unverified' })
    expect(mocks.periodCreate).toHaveBeenCalledOnce()
    expect(mocks.lineCreateMany).toHaveBeenCalledWith({
      data: [expect.objectContaining({ periodId: 'period-9', amount: '50.00' })],
    })
    expect(mocks.timingCreateMany).toHaveBeenCalledWith({
      data: [expect.objectContaining({ periodId: 'period-9', state: 'OUTSTANDING' })],
    })
  })

  it('resets the period to unverified and replaces lines on update', async () => {
    mocks.periodFindFirst.mockResolvedValue({ id: 'period-1', userId: 'user-1' })
    mocks.periodUpdate.mockResolvedValue({ id: 'period-1' })
    await upsertStatementPeriod('user-1', {
      closeId: 'close-1', accountId: 'acct-1', period: '2025-03',
      openingBalanceCents: 0, closingBalanceCents: 10_00, lines: [], timingItems: [],
    })
    expect(mocks.periodUpdate).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'period-1' },
      data: expect.objectContaining({ status: 'UNVERIFIED' }),
    }))
    expect(mocks.lineDeleteMany).toHaveBeenCalled()
    expect(mocks.timingDeleteMany).toHaveBeenCalled()
  })
})

describe('listCloseTransactions', () => {
  it('joins active allocation sets onto in-scope transactions', async () => {
    mocks.txFindMany.mockResolvedValue([
      { id: 'tx-1', accountId: 'acct-1', date: new Date(Date.UTC(2025, 0, 15)), amount: money('2940.00'), description: 'Rent + deposit', splitRevision: 0, splits: [], account: { name: 'Checking', currency: 'USD' } },
    ])
    mocks.setFindMany.mockResolvedValue([
      {
        id: 'set-1', transactionId: 'tx-1', version: 2, isActive: true,
        lines: [{ amount: money('2940.00'), treatment: 'REFUNDABLE_DEPOSIT', projectId: null, filingOwner: null, tenantRef: null, depositRef: 'dep-1', evidenceRef: null }],
      },
    ])
    const page = await listCloseTransactions('user-1', 'close-1')
    expect(page).toMatchObject({ count: 1, totalCount: 1, limit: 100, offset: 0, nextOffset: null, truncated: false })
    const [row] = page.items
    expect(row.amountCents).toBe(294_000)
    expect(row.allocation?.revision).toBe(2)
    expect(row.allocation?.lines[0]).toMatchObject({ treatment: 'refundable_deposit', depositRef: 'dep-1' })
    expect(mocks.txFindMany).toHaveBeenCalledWith(expect.objectContaining({
      orderBy: [{ date: 'desc' }, { id: 'desc' }], skip: 0, take: 100,
    }))
  })

  it('pages deterministically through every row with no gaps or duplicates', async () => {
    const rows = Array.from({ length: 1_101 }, (_, index) => ({
      id: `tx-${String(index).padStart(4, '0')}`, accountId: 'acct-1',
      date: new Date(Date.UTC(2025, 11, 31) - index * 60_000), amount: money('1.00'), description: 'Row',
      splitRevision: 0, splits: [], account: { name: 'Checking', currency: 'USD' },
    }))
    mocks.txFindMany.mockImplementation(async ({ skip, take }: { skip: number; take: number }) =>
      rows.slice(skip, skip + take))
    mocks.txCount.mockResolvedValue(rows.length)
    mocks.setFindMany.mockResolvedValue([])

    const seen: string[] = []
    let offset: number | null = 0
    while (offset !== null) {
      const page = await listCloseTransactions('user-1', 'close-1', { limit: 250, offset })
      seen.push(...page.items.map(item => item.id))
      offset = page.nextOffset
    }
    expect(seen).toHaveLength(1_101)
    expect(new Set(seen).size).toBe(1_101)
  })
})

describe('proposeCloseMovements', () => {
  const transfer = [
    { id: 'tx-out', accountId: 'acct-1', date: new Date(Date.UTC(2025, 0, 10)), amount: money('-500.00'), description: 'Transfer to savings', account: { type: 'CHECKING', currency: 'USD', name: 'Checking', bankAccountHint: '4321' }, _count: { splits: 0 } },
    { id: 'tx-in', accountId: 'acct-2', date: new Date(Date.UTC(2025, 0, 12)), amount: money('500.00'), description: 'Transfer from checking', account: { type: 'SAVINGS', currency: 'USD', name: 'Savings', bankAccountHint: null }, _count: { splits: 0 } },
  ]
  it('proposes an exact opposite-leg transfer within the window', async () => {
    mocks.txFindMany.mockResolvedValue(transfer)
    const result = await proposeCloseMovements('user-1', 'close-1')
    expect(result.matches).toHaveLength(1)
    expect(result.matches[0]).toMatchObject({
      kind: 'TRANSFER', matchedCents: 50_000, remainderCents: 0,
      fromLeg: {
        transactionId: 'tx-out', accountId: 'acct-1', accountName: 'Checking', accountReference: '4321',
        date: '2025-01-10', description: 'Transfer to savings', amountCents: -50_000, currency: 'USD',
      },
      toLeg: {
        transactionId: 'tx-in', accountId: 'acct-2', accountName: 'Savings', accountReference: '#acct-2',
        date: '2025-01-12', description: 'Transfer from checking', amountCents: 50_000, currency: 'USD',
      },
    })
    expect(result.unmatchedTransactionIds).toEqual([])
    expect(mocks.txFindMany).toHaveBeenCalledWith(expect.objectContaining({
      select: expect.objectContaining({
        description: true,
        account: { select: { type: true, currency: true, name: true, bankAccountHint: true } },
      }),
    }))
  })

  it('tags credit-card legs as card settlements', async () => {
    mocks.txFindMany.mockResolvedValue([
      { id: 'tx-pay', accountId: 'acct-check', date: new Date(Date.UTC(2025, 0, 3)), amount: money('-800.00'), description: 'Card payment', account: { type: 'CHECKING', currency: 'USD', name: 'Checking', bankAccountHint: '1111' }, _count: { splits: 0 } },
      { id: 'tx-settle', accountId: 'acct-card', date: new Date(Date.UTC(2025, 0, 5)), amount: money('800.00'), description: 'Payment received', account: { type: 'CREDIT_CARD', currency: 'USD', name: 'Rewards card', bankAccountHint: null }, _count: { splits: 0 } },
    ])
    const result = await proposeCloseMovements('user-1', 'close-1')
    expect(result.matches[0]).toMatchObject({
      kind: 'CARD_SETTLEMENT',
      fromLeg: { accountName: 'Checking', accountReference: '1111', amountCents: -80_000, description: 'Card payment' },
      toLeg: { accountName: 'Rewards card', accountReference: '#t-card', amountCents: 80_000, description: 'Payment received' },
    })
  })

  it('excludes already-matched legs by default and re-includes them with includeMatched', async () => {
    mocks.txFindMany.mockResolvedValue(transfer)
    mocks.movementFindMany.mockResolvedValue([{ fromTransactionId: 'tx-out', toTransactionId: 'tx-in' }])

    const byDefault = await proposeCloseMovements('user-1', 'close-1')
    expect(byDefault.matches).toEqual([])
    expect(byDefault.unmatchedTransactionIds).toEqual([])
    expect(byDefault.alreadyMatchedPairCount).toBe(1)
    expect(mocks.movementFindMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { closeId: 'close-1', userId: 'user-1' },
    }))

    const included = await proposeCloseMovements('user-1', 'close-1', 5, { includeMatched: true })
    expect(included.matches).toHaveLength(1)
    expect(included.alreadyMatchedPairCount).toBe(1)

    mocks.txFindMany.mockResolvedValue([transfer[0], { ...transfer[1], _count: { splits: 2 } }])
    const legacy = await proposeCloseMovements('user-1', 'close-1', 5, { includeMatched: true })
    expect(legacy).toMatchObject({ matches: [], unmatchedTransactionIds: ['tx-out', 'tx-in'], alreadyMatchedPairCount: 1 })
  })
})

describe('applyMovementMatch', () => {
  beforeEach(() => {
    mocks.taxCloseFindFirst.mockResolvedValue({ ...CLOSE, accountIds: ['acct-1', 'acct-2'] })
  })

  const input = {
    closeId: 'close-1', expectedUpdatedAt: CLOSE.updatedAt.toISOString(),
    kind: 'TRANSFER' as const, fromTransactionId: 'tx-out', toTransactionId: 'tx-in',
    matchedCents: 50_000, remainderCents: 0, idempotencyKey: 'match-key-1',
  }
  it('creates an exact transfer match', async () => {
    const result = await applyMovementMatch('user-1', input)
    expect(result).toMatchObject({ matchId: 'match-1', matchedCents: 50_000 })
    expect(mocks.movementCreate).toHaveBeenCalledOnce()
  })

  it('returns the applied match on natural-key retry instead of writing again', async () => {
    mocks.movementFindMany.mockResolvedValue([{
      id: 'match-1', closeId: 'close-1', kind: 'TRANSFER', fromTransactionId: 'tx-out', toTransactionId: 'tx-in',
      matchedAmount: money('500.00'), remainderAmount: money('0.00'),
    }])
    const result = await applyMovementMatch('user-1', input)
    expect(result.matchId).toBe('match-1')
    expect(mocks.movementCreate).not.toHaveBeenCalled()
    expect(mocks.taxCloseUpdateMany).not.toHaveBeenCalled()
  })

  it('refuses a new match when the close revision is missing or stale', async () => {
    const { expectedUpdatedAt: _omitted, ...withoutRevision } = input
    await expect(applyMovementMatch('user-1', withoutRevision))
      .rejects.toMatchObject({ status: 409, code: 'STALE_CLOSE' })
    await expect(applyMovementMatch('user-1', { ...input, expectedUpdatedAt: '2000-01-01T00:00:00.000Z' }))
      .rejects.toMatchObject({ status: 409, code: 'STALE_CLOSE' })
    expect(mocks.movementCreate).not.toHaveBeenCalled()
    expect(mocks.taxCloseUpdateMany).not.toHaveBeenCalled()
  })

  it('reads an existing match back on replay without requiring a fresh revision', async () => {
    mocks.movementFindMany.mockResolvedValue([{
      id: 'match-1', closeId: 'close-1', kind: 'TRANSFER', fromTransactionId: 'tx-out', toTransactionId: 'tx-in',
      matchedAmount: money('500.00'), remainderAmount: money('0.00'),
    }])
    const { expectedUpdatedAt: _omitted, ...withoutRevision } = input
    await expect(applyMovementMatch('user-1', withoutRevision)).resolves.toMatchObject({ matchId: 'match-1' })
    await expect(applyMovementMatch('user-1', { ...input, expectedUpdatedAt: '2000-01-01T00:00:00.000Z' }))
      .resolves.toMatchObject({ matchId: 'match-1' })
    expect(mocks.movementCreate).not.toHaveBeenCalled()
    expect(mocks.taxCloseUpdateMany).not.toHaveBeenCalled()
  })

  it('refuses an ambiguous legacy replay even if one record is exact', async () => {
    const row = { ...input, matchedAmount: money('500'), remainderAmount: money('0') }
    mocks.movementFindMany.mockResolvedValue([{ ...row, id: 'one' }, { ...row, id: 'two', toTransactionId: 'other' }])
    await expect(applyMovementMatch('user-1', input)).rejects.toMatchObject({ status: 409 })
    expect(mocks.movementCreate).not.toHaveBeenCalled()
    expect(mocks.taxCloseUpdateMany).not.toHaveBeenCalled()
  })

  it('rejects locked dates in the application before attempting to insert', async () => {
    mocks.periodLockFindUnique.mockResolvedValue({ lockedThroughDate: new Date('2025-01-10') })
    await expect(applyMovementMatch('user-1', input)).rejects.toMatchObject({ status: 409, code: 'PERIOD_LOCKED', date: '2025-01-10' })
    expect(mocks.movementCreate).not.toHaveBeenCalled()
  })

  it('rejects an invalid key or incorrect partial remainder without a write', async () => {
    for (const idempotencyKey of [' ', 'x'.repeat(201)]) {
      await expect(applyMovementMatch('user-1', { ...input, idempotencyKey })).rejects.toMatchObject({ status: 400 })
    }
    expect(mocks.runTransaction).not.toHaveBeenCalled()
    await expect(applyMovementMatch('user-1', { ...input, remainderCents: -1 })).rejects.toThrow('remainderCents must be 0')
    expect(mocks.movementCreate).not.toHaveBeenCalled()
  })

  it('conflicts when a leg is already matched differently', async () => {
    mocks.movementFindMany.mockResolvedValue([{
      id: 'match-9', closeId: 'close-1', kind: 'TRANSFER', fromTransactionId: 'tx-out', toTransactionId: 'tx-other',
      matchedAmount: money('500.00'), remainderAmount: money('0.00'),
    }])
    await expect(applyMovementMatch('user-1', input)).rejects.toMatchObject({ status: 409 })
    expect(mocks.movementCreate).not.toHaveBeenCalled()
  })

  it('rejects same-account and cross-currency legs without writing', async () => {
    for (const currencies of ['same-account', 'cross-currency']) {
      mocks.txFindFirst.mockImplementation(async ({ where }: { where: { id: string } }) => ({
        id: where.id, accountId: currencies === 'cross-currency' && where.id === 'tx-in' ? 'acct-2' : 'acct-1',
        account: { type: 'CHECKING', currency: currencies === 'cross-currency' && where.id === 'tx-in' ? 'EUR' : 'USD' },
        amount: money(where.id === 'tx-in' ? '500.00' : '-500.00'), date: new Date(Date.UTC(2025, 0, 10)),
      }))
      await expect(applyMovementMatch('user-1', input)).rejects.toThrow('different accounts in the same currency')
    }
    expect(mocks.movementCreate).not.toHaveBeenCalled()
  })

  it('rejects same-direction, overmatched, and kind-mismatched legs', async () => {
    mocks.txFindFirst.mockImplementation(async ({ where }: { where: { id: string } }) => ({
      id: where.id, accountId: where.id === 'tx-in' ? 'acct-2' : 'acct-1', account: { type: 'CHECKING', currency: 'USD' },
      amount: money('-500.00'), date: new Date(Date.UTC(2025, 0, 10)),
    }))
    await expect(applyMovementMatch('user-1', input)).rejects.toMatchObject({ status: 400 })
    mocks.txFindFirst.mockImplementation(async ({ where }: { where: { id: string } }) => ({
      id: where.id, accountId: where.id === 'tx-in' ? 'acct-2' : 'acct-1', account: { type: 'CHECKING', currency: 'USD' },
      amount: money(where.id === 'tx-in' ? '500.00' : '-500.00'), date: new Date(Date.UTC(2025, 0, 10)),
    }))
    await expect(applyMovementMatch('user-1', { ...input, matchedCents: 60_000 })).rejects.toMatchObject({ status: 400 })
    await expect(applyMovementMatch('user-1', { ...input, kind: 'CARD_SETTLEMENT' })).rejects.toMatchObject({ status: 400 })
  })
})

describe('listCloseMovementMatches', () => {
  const legs = () => mocks.txFindMany.mockResolvedValue([
    { id: 'tx-out', accountId: 'acct-1', date: new Date(Date.UTC(2025, 0, 10)), amount: money('-500.00'), description: 'Transfer out',
      account: { type: 'CHECKING', currency: 'USD', name: 'Checking', bankAccountHint: '4321' } },
    { id: 'tx-in', accountId: 'acct-2', date: new Date(Date.UTC(2025, 0, 12)), amount: money('500.00'), description: 'Transfer in',
      account: { type: 'SAVINGS', currency: 'USD', name: 'Savings', bankAccountHint: null } },
  ])
  beforeEach(() => {
    mocks.taxCloseFindFirst.mockResolvedValue({ ...CLOSE, accountIds: ['acct-1', 'acct-2'] })
    mocks.movementFindMany.mockResolvedValue([{
      id: 'match-1', kind: 'TRANSFER', fromTransactionId: 'tx-out', toTransactionId: 'tx-in',
      matchedAmount: money('500.00'), remainderAmount: money('0.00'), createdAt: new Date('2025-01-12T00:00:00.000Z'),
    }])
    legs()
  })

  it('returns saved match legs, close revision and editability for recovery', async () => {
    const result = await listCloseMovementMatches('user-1', 'close-1')
    expect(result).toMatchObject({
      closeId: 'close-1', closeUpdatedAt: CLOSE.updatedAt.toISOString(), editable: true, lockedThroughDate: null,
      matches: [{
        id: 'match-1', kind: 'TRANSFER', matchedCents: 50_000, remainderCents: 0,
        fromLeg: { transactionId: 'tx-out', accountName: 'Checking', accountReference: '4321', date: '2025-01-10', amountCents: -50_000 },
        toLeg: { transactionId: 'tx-in', accountName: 'Savings', accountReference: '#acct-2', date: '2025-01-12', amountCents: 50_000 },
      }],
    })
    expect(mocks.txFindMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: { in: ['tx-out', 'tx-in'] }, account: { userId: 'user-1' } },
    }))
  })

  it('marks a finalized close and exposes the owner lock date without mutating', async () => {
    mocks.taxCloseFindFirst.mockResolvedValue({ ...CLOSE, status: 'RECONCILED' })
    mocks.periodLockFindUnique.mockResolvedValue({ lockedThroughDate: new Date('2025-01-10') })
    const result = await listCloseMovementMatches('user-1', 'close-1')
    expect(result).toMatchObject({ editable: false, lockedThroughDate: '2025-01-10' })
    expect(mocks.taxCloseUpdateMany).not.toHaveBeenCalled()
    expect(mocks.movementDeleteMany).not.toHaveBeenCalled()
  })

  it('masks a foreign or missing close as not found', async () => {
    mocks.taxCloseFindFirst.mockResolvedValue(null)
    await expect(listCloseMovementMatches('user-1', 'foreign')).rejects.toMatchObject({ status: 404 })
    expect(mocks.movementFindMany).not.toHaveBeenCalled()
  })
})

describe('unmatchMovementMatch', () => {
  const expected = () => CLOSE.updatedAt.toISOString()
  const input = { closeId: 'close-1', matchId: 'match-1', expectedUpdatedAt: expected() }
  const editableClose = () => ({ ...CLOSE, accountIds: ['acct-1', 'acct-2'] })
  const setLegs = () => mocks.txFindMany.mockResolvedValue([
    { id: 'tx-out', date: new Date(Date.UTC(2025, 0, 10)) },
    { id: 'tx-in', date: new Date(Date.UTC(2025, 0, 12)) },
  ])
  const setMatch = () => mocks.movementFindFirst.mockResolvedValue({
    id: 'match-1', closeId: 'close-1', userId: 'user-1',
    fromTransactionId: 'tx-out', toTransactionId: 'tx-in',
  })

  beforeEach(() => {
    mocks.taxCloseFindFirst.mockResolvedValue(editableClose())
    setLegs()
    setMatch()
  })

  it('deletes an owned match in an editable close and bumps updatedAt', async () => {
    const result = await unmatchMovementMatch('user-1', input)
    expect(result).toMatchObject({ matchId: 'match-1', closeId: 'close-1', deleted: true })
    expect(result.closeUpdatedAt).not.toBe(expected())
    expect(mocks.movementFindFirst).toHaveBeenCalledWith({
      where: { id: 'match-1', closeId: 'close-1', userId: 'user-1' },
      select: { id: true, fromTransactionId: true, toTransactionId: true },
    })
    expect(mocks.movementDeleteMany).toHaveBeenCalledWith({
      where: { id: 'match-1', closeId: 'close-1', userId: 'user-1' },
    })
    expect(mocks.taxCloseUpdateMany).toHaveBeenCalledWith({
      where: { id: 'close-1', userId: 'user-1', updatedAt: CLOSE.updatedAt },
      data: { updatedAt: new Date(result.closeUpdatedAt) },
    })
    expect(new Date(result.closeUpdatedAt).getTime()).toBeGreaterThan(CLOSE.updatedAt.getTime())
  })

  it('allows NEEDS_REVIEW closes and refuses finalized status or a finalized snapshot', async () => {
    mocks.taxCloseFindFirst.mockResolvedValue({ ...editableClose(), status: 'NEEDS_REVIEW' })
    await expect(unmatchMovementMatch('user-1', input)).resolves.toMatchObject({ deleted: true })

    vi.clearAllMocks()
    mocks.taxCloseFindFirst.mockResolvedValue({ ...editableClose(), status: 'RECONCILED' })
    setLegs()
    setMatch()
    await expect(unmatchMovementMatch('user-1', input)).rejects.toMatchObject({ status: 409, code: 'CLOSE_FINALIZED' })
    expect(mocks.movementDeleteMany).not.toHaveBeenCalled()

    vi.clearAllMocks()
    mocks.taxCloseFindFirst.mockResolvedValue(editableClose())
    setLegs()
    setMatch()
    mocks.snapshotFindFirst.mockResolvedValue({ id: 'snap-final' })
    await expect(unmatchMovementMatch('user-1', input)).rejects.toMatchObject({ status: 409, code: 'CLOSE_FINALIZED' })
    expect(mocks.movementDeleteMany).not.toHaveBeenCalled()
  })

  it('refuses a stale expectedUpdatedAt without deleting', async () => {
    await expect(unmatchMovementMatch('user-1', { ...input, expectedUpdatedAt: '2000-01-01T00:00:00.000Z' }))
      .rejects.toMatchObject({ status: 409, code: 'STALE_CLOSE' })
    expect(mocks.movementDeleteMany).not.toHaveBeenCalled()
    expect(mocks.taxCloseUpdateMany).not.toHaveBeenCalled()
  })

  it('treats a foreign, wrong-close or unknown match as not found', async () => {
    mocks.movementFindFirst.mockResolvedValue(null)
    await expect(unmatchMovementMatch('user-1', input)).rejects.toMatchObject({ status: 404 })
    expect(mocks.movementDeleteMany).not.toHaveBeenCalled()
    expect(mocks.movementFindFirst).toHaveBeenCalledWith({
      where: { id: 'match-1', closeId: 'close-1', userId: 'user-1' },
      select: { id: true, fromTransactionId: true, toTransactionId: true },
    })
  })

  it('refuses locked dates and missing legs before deleting', async () => {
    mocks.periodLockFindUnique.mockResolvedValue({ lockedThroughDate: new Date('2025-01-10') })
    await expect(unmatchMovementMatch('user-1', input)).rejects.toMatchObject({ status: 409, code: 'PERIOD_LOCKED' })
    expect(mocks.movementDeleteMany).not.toHaveBeenCalled()

    vi.clearAllMocks()
    mocks.taxCloseFindFirst.mockResolvedValue(editableClose())
    setMatch()
    mocks.txFindMany.mockResolvedValue([{ id: 'tx-out', date: new Date(Date.UTC(2025, 0, 10)) }])
    await expect(unmatchMovementMatch('user-1', input)).rejects.toMatchObject({ status: 404 })
    expect(mocks.movementDeleteMany).not.toHaveBeenCalled()
  })

  it('fails closed on a close CAS race and requires input fields', async () => {
    mocks.taxCloseUpdateMany.mockResolvedValue({ count: 0 })
    await expect(unmatchMovementMatch('user-1', input)).rejects.toMatchObject({ status: 409, code: 'STALE_CLOSE' })
    await expect(unmatchMovementMatch('user-1', { ...input, matchId: ' ' })).rejects.toMatchObject({ status: 400 })
  })
})

describe('deleteTaxClose', () => {
  it('refuses a foreign close and a close with frozen snapshots unless forced', async () => {
    mocks.queryRaw.mockResolvedValueOnce([]).mockResolvedValueOnce([])
    await expect(deleteTaxClose('user-1', 'close-1')).rejects.toMatchObject({ status: 404 })

    mocks.snapshotFindFirst.mockResolvedValueOnce({ id: 'frozen' })
    await expect(deleteTaxClose('user-1', 'close-1')).rejects.toMatchObject({ status: 409 })
    expect(mocks.taxCloseDeleteMany).not.toHaveBeenCalled()
  })

  it('deletes an owned close without snapshots', async () => {
    mocks.taxCloseDeleteMany.mockResolvedValueOnce({ count: 1 })
    await expect(deleteTaxClose('user-1', 'close-1')).resolves.toEqual({ id: 'close-1', deleted: true })
    expect(mocks.taxCloseDeleteMany).toHaveBeenCalledWith({ where: { id: 'close-1', userId: 'user-1' } })
  })

  it('forces deletion when frozen snapshots exist', async () => {
    mocks.snapshotFindFirst.mockResolvedValue({ id: 'frozen' })
    mocks.taxCloseDeleteMany.mockResolvedValueOnce({ count: 1 })
    await expect(deleteTaxClose('user-1', 'close-1', { force: true })).resolves.toEqual({ id: 'close-1', deleted: true })
  })
})
