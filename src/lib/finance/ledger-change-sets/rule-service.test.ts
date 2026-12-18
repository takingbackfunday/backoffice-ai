import { beforeEach, describe, expect, it, vi } from 'vitest'
import { money } from '@/lib/money'
import { ledgerChangeSets } from './service'

const requestId = '12345678-abcd-4333-8444-1234567890ab'

function txRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'tx-1', accountId: 'acct-1', date: new Date('2025-03-10T00:00:00Z'), amount: money('-12.34'),
    updatedAt: new Date('2025-03-10T01:00:00Z'), description: 'Fuel stop', categoryId: null, category: 'Fuel',
    workspaceId: null, tags: [] as string[],
    account: { userId: 'user-1', name: 'Checking', currency: 'USD' },
    categoryRef: null, workspace: null, splits: [] as { id: string }[],
    payee: null, invoicePayment: null, invoicePaymentSuggestions: [] as { id: string }[], bill: null,
    ...overrides,
  }
}

const mocks = vi.hoisted(() => ({
  accountFindMany: vi.fn(), workspaceFindFirst: vi.fn(), categoryFindFirst: vi.fn(),
  periodLockFindUnique: vi.fn(), transactionFindMany: vi.fn(),
  findUnique: vi.fn(), retiredFindUnique: vi.fn(), count: vi.fn(), create: vi.fn(),
}))

function fakeDb() {
  const tx = {
    account: { findMany: mocks.accountFindMany },
    workspace: { findFirst: mocks.workspaceFindFirst },
    category: { findFirst: mocks.categoryFindFirst },
    periodLock: { findUnique: mocks.periodLockFindUnique },
    transaction: { findMany: mocks.transactionFindMany },
    ledgerChangeSet: { findUnique: mocks.findUnique, count: mocks.count, create: mocks.create },
    retiredLedgerChangeSetRequest: { findUnique: mocks.retiredFindUnique },
  }
  const db = {
    ledgerChangeSet: tx.ledgerChangeSet,
    $transaction: vi.fn(async (cb: (client: typeof tx) => unknown) => cb(tx)),
  }
  return { db: db as never, tx }
}

const input = {
  requestId, dateFrom: '2025-01-01', dateTo: '2025-12-31', accountIds: ['acct-1'],
  conditions: { op: 'and' as const, defs: [{ field: 'description', operator: 'contains', value: 'fuel' } as const] },
  targetCategoryId: 'cat-target',
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.accountFindMany.mockResolvedValue([{ id: 'acct-1' }])
  mocks.categoryFindFirst.mockResolvedValue({ id: 'cat-target', name: 'Travel' })
  mocks.periodLockFindUnique.mockResolvedValue({ lockedThroughDate: new Date('2025-02-28T00:00:00Z') })
  mocks.findUnique.mockResolvedValue(null)
  mocks.retiredFindUnique.mockResolvedValue(null)
  mocks.count.mockResolvedValue(0)
  mocks.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
    id: data.id, state: 'PENDING', selectedCount: data.selectedCount, changedCount: 2,
    createdAt: data.createdAt, expiresAt: data.expiresAt, resolvedAt: null,
  }))
})

describe('proposeRuleCategorization', () => {
  it('proposes a v3 category-only payload, skipping split/locked/already-target rows with counts', async () => {
    mocks.transactionFindMany.mockResolvedValue([
      txRow({ id: 'tx-eligible-b' }),
      txRow({ id: 'tx-split', splits: [{ id: 'split-1' }] }),
      txRow({ id: 'tx-locked', date: new Date('2025-02-01T00:00:00Z') }),
      txRow({ id: 'tx-already', categoryId: 'cat-target', category: null,
        categoryRef: { userId: 'user-1', name: 'Travel' } }),
      txRow({ id: 'tx-eligible-a' }),
      txRow({ id: 'tx-other', description: 'Groceries' }),
    ])
    const { db } = fakeDb()
    const result = await ledgerChangeSets(db).proposeRuleCategorization('user-1', input)
    expect(result).toMatchObject({
      status: 'pending', truncated: false, remainingCount: 0, eligibleCount: 2,
      exceptions: { splitCount: 1, lockedCount: 1, alreadyInTargetCount: 1, ineligibleCount: 0 },
    })
    const data = mocks.create.mock.calls[0][0].data
    expect(data.payloadVersion).toBe(3)
    expect(data.payload.targets).toEqual({ category: { id: 'cat-target', name: 'Travel' } })
    // Stored rows are id-sorted (readPayload invariant), regardless of preview order.
    expect(data.payload.rows.map((row: { id: string }) => row.id)).toEqual(['tx-eligible-a', 'tx-eligible-b'])
    expect(data.payload.rows[0].after).toMatchObject({ categoryId: 'cat-target', legacyCategory: null, categoryName: 'Travel' })
  })

  it('rejects when no matching row would change', async () => {
    mocks.transactionFindMany.mockResolvedValue([txRow({ description: 'Groceries' })])
    const { db } = fakeDb()
    await expect(ledgerChangeSets(db).proposeRuleCategorization('user-1', input))
      .rejects.toMatchObject({ status: 400 })
  })

  it('rejects a foreign target category', async () => {
    mocks.categoryFindFirst.mockResolvedValue(null)
    mocks.transactionFindMany.mockResolvedValue([txRow()])
    const { db } = fakeDb()
    await expect(ledgerChangeSets(db).proposeRuleCategorization('user-1', input))
      .rejects.toMatchObject({ status: 404 })
  })
})
