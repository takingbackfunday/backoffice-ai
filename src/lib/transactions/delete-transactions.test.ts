import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  deleteConflictFromError,
  deleteOwnedTransactions,
  deleteOwnedTransactionsInTx,
} from './delete-transactions'

const USER = 'owner-1'

type RowOverrides = {
  date?: Date
  bill?: { id: string } | null
  invoicePayment?: { id: string; voidedAt: Date | null } | null
  securityDepositEvent?: { id: string } | null
  splits?: number
  receipts?: number
}

function row(id: string, overrides: RowOverrides = {}) {
  return {
    id,
    date: overrides.date ?? new Date('2026-01-15T00:00:00.000Z'),
    description: `Entry ${id}`,
    amount: '-10.00',
    bill: overrides.bill ?? null,
    invoicePayment: overrides.invoicePayment ?? null,
    securityDepositEvent: overrides.securityDepositEvent ?? null,
    _count: { splits: overrides.splits ?? 0, receipts: overrides.receipts ?? 0 },
  }
}

function mockTx(rows: ReturnType<typeof row>[]) {
  const tx = {
    $queryRaw: vi.fn().mockResolvedValue([{ acquired: 1 }]),
    transaction: {
      findMany: vi.fn().mockResolvedValue(rows),
      delete: vi.fn().mockResolvedValue({}),
    },
    periodLock: { findUnique: vi.fn().mockResolvedValue(null) },
    movementMatch: { findMany: vi.fn().mockResolvedValue([]) },
    allocationSet: { findMany: vi.fn().mockResolvedValue([]) },
    statementLine: { findMany: vi.fn().mockResolvedValue([]) },
    timingItem: { findMany: vi.fn().mockResolvedValue([]) },
    fixedAssetSource: { findMany: vi.fn().mockResolvedValue([]) },
    escrowEntry: { findMany: vi.fn().mockResolvedValue([]) },
    maintenanceRequest: { findMany: vi.fn().mockResolvedValue([]) },
    propertyChangeIntent: { findMany: vi.fn().mockResolvedValue([]) },
    invoicePayment: { updateMany: vi.fn().mockResolvedValue({ count: 0 }) },
    invoicePaymentSuggestion: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }) },
  }
  return tx
}

type MockTx = ReturnType<typeof mockTx>

// The service accepts a bare transaction client or a $transaction client;
// tests cast the structural mocks at that boundary.
const asTx = (tx: MockTx) => tx as never
const asDb = (db: unknown) => db as never

beforeEach(() => {
  vi.clearAllMocks()
})

describe('deleteOwnedTransactionsInTx — clean deletes', () => {
  it('deletes three owned rows individually and reports exact counts', async () => {
    const tx = mockTx([row('a'), row('b'), row('c')])
    const result = await deleteOwnedTransactionsInTx(asTx(tx), USER, ['a', 'b', 'c'], { splitCount: 0, receiptCount: 0 })

    expect(result).toEqual({ ok: true, deletedIds: ['a', 'b', 'c'], deletedCount: 3, unlinkedReceiptCount: 0 })
    expect(tx.$queryRaw).toHaveBeenCalled()
    expect(tx.transaction.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: { in: ['a', 'b', 'c'] }, account: { userId: USER } },
      select: expect.objectContaining({
        bill: { select: { id: true } },
        invoicePayment: { select: { id: true, voidedAt: true } },
        securityDepositEvent: { select: { id: true } },
        _count: { select: { splits: true, receipts: true } },
      }),
    }))
    expect(tx.transaction.delete).toHaveBeenCalledTimes(3)
    for (const id of ['a', 'b', 'c']) {
      expect(tx.transaction.delete).toHaveBeenCalledWith({
        where: { id, account: { userId: USER }, invoicePayment: null, securityDepositEvent: null, bill: null },
      })
    }
    expect(tx.invoicePaymentSuggestion.deleteMany).toHaveBeenCalledWith({ where: { transactionId: { in: ['a', 'b', 'c'] } } })
  })

  it('dedupes repeated ids before loading and deleting', async () => {
    const tx = mockTx([row('a'), row('b')])
    const result = await deleteOwnedTransactionsInTx(asTx(tx), USER, ['a', 'a', 'b', 'a'])

    expect(result).toEqual({ ok: true, deletedIds: ['a', 'b'], deletedCount: 2, unlinkedReceiptCount: 0 })
    expect(tx.transaction.delete).toHaveBeenCalledTimes(2)
  })

  it('unlinks a voided invoice payment instead of dead-ending the delete', async () => {
    const voidedAt = new Date('2026-01-16T00:00:00.000Z')
    const tx = mockTx([row('a', { invoicePayment: { id: 'p1', voidedAt } })])

    const result = await deleteOwnedTransactionsInTx(asTx(tx), USER, ['a'])

    expect(result.ok).toBe(true)
    expect(tx.invoicePayment.updateMany).toHaveBeenCalledWith({
      where: { transactionId: { in: ['a'] }, voidedAt: { not: null } },
      data: { transactionId: null },
    })
    expect(tx.transaction.delete).toHaveBeenCalledTimes(1)
  })
})

describe('deleteOwnedTransactionsInTx — missing / foreign ids', () => {
  it('reports NOT_FOUND for missing and foreign ids and deletes nothing', async () => {
    const tx = mockTx([row('a'), row('b')])

    const result = await deleteOwnedTransactionsInTx(asTx(tx), USER, ['a', 'foreign', 'b', 'gone'])

    expect(result).toEqual({
      ok: false,
      code: 'BULK_DELETE_BLOCKED',
      blockers: [
        { id: 'foreign', code: 'NOT_FOUND', message: 'Transaction not found or no longer exists.' },
        { id: 'gone', code: 'NOT_FOUND', message: 'Transaction not found or no longer exists.' },
      ],
    })
    expect(tx.transaction.delete).not.toHaveBeenCalled()
    expect(tx.invoicePayment.updateMany).not.toHaveBeenCalled()
  })

  it('runs every linked-record query strictly on owned ids, never foreign ids', async () => {
    const tx = mockTx([row('owned')])

    await deleteOwnedTransactionsInTx(asTx(tx), USER, ['owned', 'foreign'])

    expect(tx.movementMatch.findMany).toHaveBeenCalledWith({
      where: { userId: USER, OR: [{ fromTransactionId: { in: ['owned'] } }, { toTransactionId: { in: ['owned'] } }] },
      select: { id: true, fromTransactionId: true, toTransactionId: true },
    })
    expect(tx.allocationSet.findMany).toHaveBeenCalledWith({ where: { userId: USER, transactionId: { in: ['owned'] }, isActive: true }, select: { id: true, transactionId: true } })
    expect(tx.statementLine.findMany).toHaveBeenCalledWith({ where: { userId: USER, transactionId: { in: ['owned'] } }, select: { id: true, transactionId: true } })
    expect(tx.timingItem.findMany).toHaveBeenCalledWith({ where: { clearedTransactionId: { in: ['owned'] }, period: { userId: USER } }, select: { id: true, clearedTransactionId: true } })
    expect(tx.fixedAssetSource.findMany).toHaveBeenCalledWith({ where: { userId: USER, transactionId: { in: ['owned'] } }, select: { id: true, transactionId: true } })
    expect(tx.escrowEntry.findMany).toHaveBeenCalledWith({
      where: { sourceSplit: { transactionId: { in: ['owned'] } } },
      select: { sourceSplit: { select: { transactionId: true } } },
    })
    expect(tx.maintenanceRequest.findMany).toHaveBeenCalledWith({
      where: { transactionId: { in: ['owned'] }, status: { not: 'CANCELLED' }, unit: { propertyProfile: { project: { userId: USER } } } },
      select: { id: true, transactionId: true },
    })
    expect(tx.propertyChangeIntent.findMany).toHaveBeenCalledWith({ where: { userId: USER, transactionId: { in: ['owned'] }, state: 'PENDING' }, select: { id: true, transactionId: true } })
  })
})

describe('deleteOwnedTransactionsInTx — period lock', () => {
  it('blocks rows on or before the locked-through date with the locked message', async () => {
    const tx = mockTx([
      row('locked', { date: new Date('2026-01-31T00:00:00.000Z') }),
      row('open', { date: new Date('2026-02-01T00:00:00.000Z') }),
    ])
    tx.periodLock.findUnique.mockResolvedValue({ lockedThroughDate: new Date('2026-01-31T00:00:00.000Z') })

    const result = await deleteOwnedTransactionsInTx(asTx(tx), USER, ['locked', 'open'])

    expect(result).toEqual({
      ok: false,
      code: 'BULK_DELETE_BLOCKED',
      blockers: [{
        id: 'locked',
        code: 'PERIOD_LOCKED',
        date: '2026-01-31',
        message: 'The bookkeeping period for 2026-01-31 is locked. Review the lock in the Tax Hub (/tax#period-lock) before changing this row.',
      }],
    })
    expect(tx.transaction.delete).not.toHaveBeenCalled()
  })

  it('allows rows after the locked-through date', async () => {
    const tx = mockTx([row('open', { date: new Date('2026-02-01T00:00:00.000Z') })])
    tx.periodLock.findUnique.mockResolvedValue({ lockedThroughDate: new Date('2026-01-31T00:00:00.000Z') })

    const result = await deleteOwnedTransactionsInTx(asTx(tx), USER, ['open'])

    expect(result.ok).toBe(true)
  })
})

describe('deleteOwnedTransactionsInTx — linked-record blockers', () => {
  it.each([
    ['bill', (tx: MockTx) => { tx.transaction.findMany.mockResolvedValue([row('a', { bill: { id: 'bill-1' } })]) }, 'LINKED_BILL', 'Linked to a bill. Unlink or correct the bill first.'],
    ['active invoice payment', (tx: MockTx) => { tx.transaction.findMany.mockResolvedValue([row('a', { invoicePayment: { id: 'p1', voidedAt: null } })]) }, 'LINKED_INVOICE_PAYMENT', 'Linked to an active invoice payment. Void the payment first.'],
    ['security deposit', (tx: MockTx) => { tx.transaction.findMany.mockResolvedValue([row('a', { securityDepositEvent: { id: 'd1' } })]) }, 'LINKED_DEPOSIT', 'Linked to a security deposit event.'],
  ] as const)('blocks a %s link and deletes nothing', async (_label, setup, code, message) => {
    const tx = mockTx([row('a')])
    setup(tx)

    const result = await deleteOwnedTransactionsInTx(asTx(tx), USER, ['a'])

    expect(result).toEqual({ ok: false, code: 'BULK_DELETE_BLOCKED', blockers: [{ id: 'a', code, message }] })
    expect(tx.transaction.delete).not.toHaveBeenCalled()
  })

  it.each([
    ['movement match (from leg)', 'movementMatch', [{ id: 'm1', fromTransactionId: 'a', toTransactionId: 'elsewhere' }], 'LINKED_MOVEMENT_MATCH', 'Part of a saved transfer or card-settlement match in Tax Close.'],
    ['movement match (to leg)', 'movementMatch', [{ id: 'm1', fromTransactionId: 'elsewhere', toTransactionId: 'a' }], 'LINKED_MOVEMENT_MATCH', 'Part of a saved transfer or card-settlement match in Tax Close.'],
    ['active allocation', 'allocationSet', [{ id: 's1', transactionId: 'a' }], 'LINKED_ALLOCATION', 'Has an active Tax Close allocation.'],
    ['statement line', 'statementLine', [{ id: 'l1', transactionId: 'a' }], 'LINKED_STATEMENT_LINE', 'Linked to a Tax Close statement line.'],
    ['timing item', 'timingItem', [{ id: 't1', clearedTransactionId: 'a' }], 'LINKED_TIMING_ITEM', 'Referenced by a Tax Close timing item.'],
    ['fixed asset source', 'fixedAssetSource', [{ id: 'f1', transactionId: 'a' }], 'LINKED_FIXED_ASSET', 'Linked to a fixed asset record.'],
    ['escrow entry via split', 'escrowEntry', [{ sourceSplit: { transactionId: 'a' } }], 'LINKED_ESCROW', 'Has split lines tied to an escrow reserve entry.'],
    ['active maintenance request', 'maintenanceRequest', [{ id: 'mr1', transactionId: 'a' }], 'LINKED_MAINTENANCE', 'Linked to a maintenance request.'],
    ['pending property change', 'propertyChangeIntent', [{ id: 'pc1', transactionId: 'a' }], 'LINKED_PENDING_CHANGE', 'Has a pending property reassignment.'],
  ] as const)('blocks on a %s and deletes nothing', async (_label, delegate, found, code, message) => {
    const clean = mockTx([row('a'), row('b'), row('c')])
    clean[delegate].findMany.mockResolvedValue(found)

    const result = await deleteOwnedTransactionsInTx(asTx(clean), USER, ['a', 'b', 'c'])

    expect(result).toEqual({ ok: false, code: 'BULK_DELETE_BLOCKED', blockers: [{ id: 'a', code, message }] })
    expect(clean.transaction.delete).not.toHaveBeenCalled()
  })

  it('emits one movement-match blocker per owned leg when both legs are selected', async () => {
    const tx = mockTx([row('a'), row('b')])
    tx.movementMatch.findMany.mockResolvedValue([{ id: 'm1', fromTransactionId: 'a', toTransactionId: 'b' }])

    const result = await deleteOwnedTransactionsInTx(asTx(tx), USER, ['a', 'b'])

    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.blockers.map(b => [b.id, b.code])).toEqual([
        ['a', 'LINKED_MOVEMENT_MATCH'],
        ['b', 'LINKED_MOVEMENT_MATCH'],
      ])
    }
  })

  it('aggregates multiple blockers per row in deterministic order', async () => {
    const tx = mockTx([row('a', { bill: { id: 'bill-1' }, date: new Date('2026-01-10T00:00:00.000Z') })])
    tx.periodLock.findUnique.mockResolvedValue({ lockedThroughDate: new Date('2026-01-31T00:00:00.000Z') })
    tx.statementLine.findMany.mockResolvedValue([{ id: 'l1', transactionId: 'a' }])

    const result = await deleteOwnedTransactionsInTx(asTx(tx), USER, ['a'])

    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.blockers.map(b => b.code)).toEqual(['PERIOD_LOCKED', 'LINKED_BILL', 'LINKED_STATEMENT_LINE'])
    }
    expect(tx.transaction.delete).not.toHaveBeenCalled()
  })

  it('is all-or-nothing: a blocked middle row keeps every selected row', async () => {
    const tx = mockTx([row('a'), row('b', { bill: { id: 'bill-1' } }), row('c')])

    const result = await deleteOwnedTransactionsInTx(asTx(tx), USER, ['a', 'b', 'c'], { splitCount: 0, receiptCount: 0 })

    expect(result).toEqual({
      ok: false,
      code: 'BULK_DELETE_BLOCKED',
      blockers: [{ id: 'b', code: 'LINKED_BILL', message: 'Linked to a bill. Unlink or correct the bill first.' }],
    })
    expect(tx.transaction.delete).not.toHaveBeenCalled()
    expect(tx.invoicePayment.updateMany).not.toHaveBeenCalled()
    expect(tx.invoicePaymentSuggestion.deleteMany).not.toHaveBeenCalled()
  })
})

describe('deleteOwnedTransactionsInTx — cascade confirmation', () => {
  it('returns CONFIRMATION_STALE with fresh counts when confirmation is missing', async () => {
    const tx = mockTx([row('a', { splits: 2 }), row('b', { receipts: 1 })])

    const result = await deleteOwnedTransactionsInTx(asTx(tx), USER, ['a', 'b'], null)

    expect(result).toEqual({
      ok: false,
      code: 'CONFIRMATION_STALE',
      blockers: [],
      cascadeCounts: { splitCount: 2, receiptCount: 1 },
    })
    expect(tx.transaction.delete).not.toHaveBeenCalled()
  })

  it('returns CONFIRMATION_STALE when confirmed counts drift (second-tab attach)', async () => {
    const tx = mockTx([row('a', { splits: 2, receipts: 3 })])

    const result = await deleteOwnedTransactionsInTx(asTx(tx), USER, ['a'], { splitCount: 2, receiptCount: 1 })

    expect(result).toEqual({
      ok: false,
      code: 'CONFIRMATION_STALE',
      blockers: [],
      cascadeCounts: { splitCount: 2, receiptCount: 3 },
    })
    expect(tx.transaction.delete).not.toHaveBeenCalled()
  })

  it('proceeds when confirmed counts match the server-side actual counts', async () => {
    const tx = mockTx([row('a', { splits: 2 }), row('b', { receipts: 1 })])

    const result = await deleteOwnedTransactionsInTx(asTx(tx), USER, ['a', 'b'], { splitCount: 2, receiptCount: 1 })

    expect(result).toEqual({ ok: true, deletedIds: ['a', 'b'], deletedCount: 2, unlinkedReceiptCount: 1 })
    expect(tx.transaction.delete).toHaveBeenCalledTimes(2)
  })

  it('skips the cascade check entirely when confirmCascade is false (single-row path)', async () => {
    const tx = mockTx([row('a', { splits: 2, receipts: 1 })])

    const result = await deleteOwnedTransactionsInTx(asTx(tx), USER, ['a'], false)

    expect(result).toEqual({ ok: true, deletedIds: ['a'], deletedCount: 1, unlinkedReceiptCount: 1 })
  })

  it('does not require confirmation when there is nothing to cascade', async () => {
    const tx = mockTx([row('a')])

    const result = await deleteOwnedTransactionsInTx(asTx(tx), USER, ['a'], null)

    expect(result.ok).toBe(true)
  })
})

describe('deleteOwnedTransactions — transaction ownership and retry', () => {
  function dbWithTx(tx: MockTx) {
    const $transaction = vi.fn(async (fn: (tx: unknown) => Promise<unknown>, options?: unknown) => {
      void options
      return fn(tx)
    })
    return { db: { $transaction }, $transaction }
  }

  it('runs inside one Serializable transaction', async () => {
    const tx = mockTx([row('a')])
    const { db, $transaction } = dbWithTx(tx)

    const result = await deleteOwnedTransactions(asDb(db), USER, ['a'])

    expect(result.ok).toBe(true)
    expect($transaction).toHaveBeenCalledTimes(1)
    expect($transaction.mock.calls[0][1]).toEqual({ isolationLevel: 'Serializable', timeout: 30_000 })
  })

  it('retries exactly once on P2034 with fresh reads', async () => {
    const tx = mockTx([row('a')])
    const conflict = Object.assign(new Error('serialization failure'), { code: 'P2034' })
    const $transaction = vi.fn()
      .mockRejectedValueOnce(conflict)
      .mockImplementationOnce(async (fn: (tx: unknown) => Promise<unknown>) => fn(tx))
    const result = await deleteOwnedTransactions(asDb({ $transaction }), USER, ['a'])

    expect(result.ok).toBe(true)
    expect($transaction).toHaveBeenCalledTimes(2)
    expect(tx.transaction.findMany).toHaveBeenCalledTimes(1)
  })

  it('propagates an exhausted P2034 after one retry', async () => {
    const conflict = Object.assign(new Error('serialization failure'), { code: 'P2034' })
    const $transaction = vi.fn().mockRejectedValue(conflict)

    await expect(deleteOwnedTransactions(asDb({ $transaction }), USER, ['a']))
      .rejects.toMatchObject({ code: 'P2034' })
    expect($transaction).toHaveBeenCalledTimes(2)
  })

  it('does not retry non-serialization errors', async () => {
    const boom = new Error('boom')
    const $transaction = vi.fn().mockRejectedValue(boom)

    await expect(deleteOwnedTransactions(asDb({ $transaction }), USER, ['a'])).rejects.toBe(boom)
    expect($transaction).toHaveBeenCalledTimes(1)
  })

  it('runs directly on a bare transaction client without $transaction', async () => {
    const tx = mockTx([row('a')])

    const result = await deleteOwnedTransactions(asTx(tx), USER, ['a'])

    expect(result).toEqual({ ok: true, deletedIds: ['a'], deletedCount: 1, unlinkedReceiptCount: 0 })
  })

  it('propagates a per-row P2025 link race so the caller transaction rolls back', async () => {
    const tx = mockTx([row('a'), row('b')])
    const race = Object.assign(new Error('Record to delete does not exist.'), { code: 'P2025' })
    tx.transaction.delete.mockRejectedValueOnce(race)

    await expect(deleteOwnedTransactionsInTx(asTx(tx), USER, ['a', 'b'])).rejects.toMatchObject({ code: 'P2025' })
  })
})

describe('deleteConflictFromError', () => {
  it('maps a DB period-lock trigger error to one PERIOD_LOCKED blocker per id', () => {
    const error = new Error('PERIOD_LOCKED:2026-01-31')
    const mapped = deleteConflictFromError(error, ['a', 'b', 'a'])

    expect(mapped?.code).toBe('BULK_DELETE_BLOCKED')
    expect(mapped?.blockers).toEqual([
      {
        id: 'a',
        code: 'PERIOD_LOCKED',
        date: '2026-01-31',
        message: 'The bookkeeping period for 2026-01-31 is locked. Review the lock in the Tax Hub (/tax#period-lock) before changing this row.',
      },
      {
        id: 'b',
        code: 'PERIOD_LOCKED',
        date: '2026-01-31',
        message: 'The bookkeeping period for 2026-01-31 is locked. Review the lock in the Tax Hub (/tax#period-lock) before changing this row.',
      },
    ])
  })

  it('maps exhausted serialization conflicts and P2025 races to an empty-blocker conflict', () => {
    for (const error of [
      Object.assign(new Error('serialization failure'), { code: 'P2034' }),
      Object.assign(new Error('Record to delete does not exist.'), { code: 'P2025' }),
    ]) {
      expect(deleteConflictFromError(error, ['a'])).toEqual({
        message: 'Transactions changed while deleting. Refresh and try again.',
        blockers: [],
        code: 'BULK_DELETE_BLOCKED',
      })
    }
  })

  it('returns null for unrelated errors', () => {
    expect(deleteConflictFromError(new Error('boom'), ['a'])).toBeNull()
  })
})
