import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { CategorizationRule } from '@/generated/prisma/client'
import { money } from '@/lib/money'
import { ruleRevision } from '@/lib/mcp/saved-rule-domain'
import { ledgerChangeSets } from './service'

const requestId = '12345678-abcd-4333-8444-1234567890ab'

function competitorRule(overrides: Partial<CategorizationRule> = {}): CategorizationRule {
  return {
    id: 'rule-first', userId: 'user-1', name: 'Coffee', priority: 5,
    conditions: { all: [{ field: 'description', operator: 'contains', value: 'coffee' }] },
    categoryName: 'Food', categoryId: 'cat-other', payeeId: null, workspaceId: null,
    setNotes: null, addTags: [], isActive: true,
    createdAt: new Date('2025-01-01T00:00:00Z'), updatedAt: new Date('2025-01-01T00:00:00Z'),
    ...overrides,
  }
}

function selectedRule(overrides: Partial<CategorizationRule> = {}): CategorizationRule {
  return {
    id: 'rule-1', userId: 'user-1', name: 'Fuel', priority: 10,
    conditions: {
      any: [
        { field: 'notes', operator: 'contains', value: 'receipt' },
        { field: 'rawDescription', operator: 'contains', value: 'fuel' },
        { field: 'date', operator: 'equals', value: '2025-03-15' },
      ],
    },
    categoryName: 'Travel', categoryId: 'cat-target', payeeId: null, workspaceId: null,
    setNotes: null, addTags: [], isActive: true,
    createdAt: new Date('2025-01-01T00:00:00Z'), updatedAt: new Date('2025-03-01T00:00:00Z'),
    ...overrides,
  }
}

function txRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'tx-1', accountId: 'acct-1', date: new Date('2025-03-10T00:00:00Z'), amount: money('-12.34'),
    updatedAt: new Date('2025-03-10T01:00:00Z'), description: 'Fuel stop', notes: null as string | null,
    categoryId: null, category: 'Fuel', workspaceId: null, tags: [] as string[],
    account: { userId: 'user-1', name: 'Checking', currency: 'USD' },
    categoryRef: null, workspace: null, splits: [] as { id: string }[],
    payee: null, invoicePayment: null, invoicePaymentSuggestions: [] as { id: string }[], bill: null,
    ...overrides,
  }
}

const mocks = vi.hoisted(() => ({
  accountFindMany: vi.fn(), workspaceFindFirst: vi.fn(), categoryFindFirst: vi.fn(),
  periodLockFindUnique: vi.fn(), transactionFindMany: vi.fn(), transactionUpdateMany: vi.fn(),
  ruleFindMany: vi.fn(), ruleFindFirst: vi.fn(),
  findUnique: vi.fn(), retiredFindUnique: vi.fn(), count: vi.fn(), create: vi.fn(), updateMany: vi.fn(),
}))

type Mock = ReturnType<typeof vi.fn>
type FakeTx = {
  account: { findMany: Mock }
  workspace: { findFirst: Mock }
  category: { findFirst: Mock }
  periodLock: { findUnique: Mock }
  transaction: { findMany: Mock; updateMany: Mock }
  categorizationRule: { findMany: Mock; findFirst: Mock }
  ledgerChangeSet: { findUnique: Mock; count: Mock; create: Mock; updateMany: Mock }
  retiredLedgerChangeSetRequest: { findUnique: Mock }
}

function fakeDb() {
  const tx: FakeTx = {
    account: { findMany: mocks.accountFindMany },
    workspace: { findFirst: mocks.workspaceFindFirst },
    category: { findFirst: mocks.categoryFindFirst },
    periodLock: { findUnique: mocks.periodLockFindUnique },
    transaction: { findMany: mocks.transactionFindMany, updateMany: mocks.transactionUpdateMany },
    categorizationRule: { findMany: mocks.ruleFindMany, findFirst: mocks.ruleFindFirst },
    ledgerChangeSet: { findUnique: mocks.findUnique, count: mocks.count, create: mocks.create, updateMany: mocks.updateMany },
    retiredLedgerChangeSetRequest: { findUnique: mocks.retiredFindUnique },
  }
  const db = {
    ledgerChangeSet: tx.ledgerChangeSet,
    $transaction: vi.fn(async (cb: (tx: FakeTx) => unknown) => cb(tx)),
  }
  return { db: db as never, tx }
}

function runArgs(rule: CategorizationRule = selectedRule()) {
  return {
    requestId,
    ruleId: rule.id,
    expectedRevision: ruleRevision(rule),
    scope: { dateFrom: '2025-01-01', dateTo: '2025-12-31', accountIds: ['acct-1'] },
  }
}

function createdData() {
  return mocks.create.mock.calls[0][0].data as Record<string, never> & { id: string; reviewVersion: string }
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.accountFindMany.mockResolvedValue([{ id: 'acct-1' }])
  mocks.workspaceFindFirst.mockResolvedValue(null)
  mocks.categoryFindFirst.mockImplementation(async ({ where }: { where: { id: string } }) =>
    where.id === 'cat-target' ? { id: 'cat-target', name: 'Travel' } : null)
  mocks.periodLockFindUnique.mockResolvedValue({ lockedThroughDate: new Date('2025-02-28T00:00:00Z') })
  mocks.ruleFindFirst.mockResolvedValue(selectedRule())
  mocks.ruleFindMany.mockResolvedValue([competitorRule(), selectedRule()])
  mocks.findUnique.mockResolvedValue(null)
  mocks.retiredFindUnique.mockResolvedValue(null)
  mocks.count.mockResolvedValue(0)
  mocks.updateMany.mockResolvedValue({ count: 1 })
  mocks.transactionUpdateMany.mockResolvedValue({ count: 1 })
  mocks.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
    id: data.id, state: 'PENDING', selectedCount: data.selectedCount, changedCount: data.changedCount,
    createdAt: data.createdAt, expiresAt: data.expiresAt, resolvedAt: null,
  }))
})

describe('proposeSavedRuleRun', () => {
  it('freezes a v4 category-only proposal for rows the selected rule wins against the whole active set', async () => {
    mocks.transactionFindMany.mockResolvedValue([
      txRow({ id: 'tx-won-notes', description: 'Shell', notes: 'receipt 123' }),
      txRow({ id: 'tx-won-raw', description: 'FUEL STOP' }),
      txRow({ id: 'tx-won-date', description: 'Other', date: new Date('2025-03-15T00:00:00Z') }),
      txRow({ id: 'tx-shadowed', description: 'Coffee fuel', notes: 'receipt' }),
      txRow({ id: 'tx-split-won', splits: [{ id: 'split-1' }] }),
      txRow({ id: 'tx-locked-won', date: new Date('2025-02-01T00:00:00Z') }),
      txRow({ id: 'tx-already-won', categoryId: 'cat-target', category: null,
        categoryRef: { userId: 'user-1', name: 'Travel' } }),
      txRow({ id: 'tx-unmatched', description: 'Groceries' }),
    ])
    const { db } = fakeDb()
    const result = await ledgerChangeSets(db).proposeSavedRuleRun('user-1', runArgs())
    expect(result).toMatchObject({
      status: 'pending', ruleId: 'rule-1', truncated: false, remainingCount: 0, eligibleCount: 3,
      matchedCount: 7, wonCount: 6, shadowedCount: 1,
      exceptions: { splitCount: 1, lockedCount: 1, alreadyInTargetCount: 1, ineligibleCount: 0, unsupportedActionsCount: 0 },
    })
    expect(mocks.ruleFindFirst).toHaveBeenCalledWith({ where: { id: 'rule-1', userId: 'user-1' } })
    expect(mocks.ruleFindMany).toHaveBeenCalledWith({
      where: { userId: 'user-1', isActive: true }, orderBy: [{ priority: 'asc' }, { id: 'asc' }],
    })
    const data = createdData() as unknown as { payloadVersion: number; payload: {
      version: number; ruleId: string; targets: unknown; rows: { id: string; after: Record<string, unknown> }[]
    } }
    expect(data.payloadVersion).toBe(4)
    expect(data.payload.version).toBe(4)
    expect(data.payload.ruleId).toBe('rule-1')
    expect(data.payload.targets).toEqual({ category: { id: 'cat-target', name: 'Travel' } })
    expect(data.payload.rows.map(row => row.id)).toEqual(['tx-won-date', 'tx-won-notes', 'tx-won-raw'])
    expect(data.payload.rows[0].after).toMatchObject({ categoryId: 'cat-target', legacyCategory: null, categoryName: 'Travel' })
    // Proposal writes no ledger rows; the change set is the only creation.
    expect(mocks.transactionUpdateMany).not.toHaveBeenCalled()
  })

  it('refuses a stale revision before loading candidates or creating a proposal', async () => {
    mocks.transactionFindMany.mockResolvedValue([txRow()])
    const { db } = fakeDb()
    await expect(ledgerChangeSets(db).proposeSavedRuleRun('user-1',
      { ...runArgs(), expectedRevision: 'a'.repeat(64) }))
      .rejects.toMatchObject({ status: 409, message: expect.stringContaining('rule changed') })
    expect(mocks.transactionFindMany).not.toHaveBeenCalled()
    expect(mocks.create).not.toHaveBeenCalled()
  })

  it('returns not-found for a missing or foreign rule without creating a proposal', async () => {
    mocks.ruleFindFirst.mockResolvedValue(null)
    const { db } = fakeDb()
    await expect(ledgerChangeSets(db).proposeSavedRuleRun('user-1', runArgs()))
      .rejects.toMatchObject({ status: 404, message: 'Record not found.' })
    expect(mocks.create).not.toHaveBeenCalled()
  })

  it('refuses a paused rule even when its revision matches', async () => {
    const paused = selectedRule({ isActive: false })
    mocks.ruleFindFirst.mockResolvedValue(paused)
    mocks.ruleFindMany.mockResolvedValue([competitorRule()])
    const { db } = fakeDb()
    await expect(ledgerChangeSets(db).proposeSavedRuleRun('user-1', runArgs(paused)))
      .rejects.toMatchObject({ status: 400, message: expect.stringContaining('not active') })
    expect(mocks.transactionFindMany).not.toHaveBeenCalled()
    expect(mocks.create).not.toHaveBeenCalled()
  })

  it('fails closed when another active rule cannot be evaluated safely', async () => {
    const unsafe = competitorRule({
      conditions: { all: [{ field: 'description', operator: 'regex', value: '.*' }] },
    })
    mocks.ruleFindMany.mockResolvedValue([unsafe, selectedRule()])
    mocks.transactionFindMany.mockResolvedValue([txRow()])
    const { db } = fakeDb()
    await expect(ledgerChangeSets(db).proposeSavedRuleRun('user-1', runArgs()))
      .rejects.toMatchObject({ status: 400, message: expect.stringContaining('cannot be safely evaluated') })
    expect(mocks.create).not.toHaveBeenCalled()
  })

  it.each([
    ['payee', { payeeId: 'payee-1' }],
    ['project', { workspaceId: 'proj-1' }],
    ['notes', { setNotes: 'filed' }],
    ['tags', { addTags: ['fuel'] }],
  ] satisfies [string, Partial<CategorizationRule>][])(
    'excludes the entire winner when it also sets %s (unsupported_actions)',
    async (_label, patch) => {
      const rule = selectedRule(patch)
      mocks.ruleFindFirst.mockResolvedValue(rule)
      mocks.ruleFindMany.mockResolvedValue([competitorRule(), rule])
      mocks.transactionFindMany.mockResolvedValue([txRow()])
      const { db } = fakeDb()
      await expect(ledgerChangeSets(db).proposeSavedRuleRun('user-1', runArgs(rule)))
        .rejects.toMatchObject({ status: 400, message: expect.stringContaining('unsupported_actions') })
      expect(mocks.create).not.toHaveBeenCalled()
    })

  it('rejects when no won transaction would change', async () => {
    mocks.transactionFindMany.mockResolvedValue([txRow({ description: 'Groceries' })])
    const { db } = fakeDb()
    await expect(ledgerChangeSets(db).proposeSavedRuleRun('user-1', runArgs()))
      .rejects.toMatchObject({ status: 400, message: 'No transactions won by this rule would change.' })
    expect(mocks.create).not.toHaveBeenCalled()
  })

  it('rejects a scope with a foreign account as not found', async () => {
    mocks.accountFindMany.mockResolvedValue([])
    mocks.transactionFindMany.mockResolvedValue([txRow()])
    const { db } = fakeDb()
    await expect(ledgerChangeSets(db).proposeSavedRuleRun('user-1', runArgs()))
      .rejects.toMatchObject({ status: 404, message: 'Record not found.' })
    expect(mocks.create).not.toHaveBeenCalled()
  })

  it('rejects malformed input before touching the proposal store', async () => {
    const { db } = fakeDb()
    await expect(ledgerChangeSets(db).proposeSavedRuleRun('user-1',
      { ...runArgs(), requestId: 'not-a-uuid' } as never))
      .rejects.toMatchObject({ status: 400 })
    expect(mocks.findUnique).not.toHaveBeenCalled()
    expect(mocks.create).not.toHaveBeenCalled()
  })

  it('rejects 201 eligible rows rather than silently freezing only the first 200', async () => {
    const rows = Array.from({ length: 201 }, (_, i) => txRow({ id: `tx-${String(i).padStart(3, '0')}` }))
    mocks.transactionFindMany.mockResolvedValueOnce(rows).mockResolvedValueOnce(rows.slice(0, 200))
    const { db } = fakeDb()
    await expect(ledgerChangeSets(db).proposeSavedRuleRun('user-1', runArgs())).rejects.toThrow(/Narrow the scope/)
    expect(mocks.create).not.toHaveBeenCalled()
    const result = await ledgerChangeSets(db).proposeSavedRuleRun('user-1', runArgs())
    expect(result).toMatchObject({
      truncated: false, remainingCount: 0, eligibleCount: 200, selectedCount: 200, changedCount: 200,
    })
    const data = createdData() as unknown as { payload: { rows: unknown[] } }
    expect(data.payload.rows).toHaveLength(200)
  })

  it('replays an identical request without re-reading the rule, and rejects a different payload under the same key', async () => {
    mocks.transactionFindMany.mockResolvedValue([txRow({ id: 'tx-won', description: 'Fuel' })])
    const { db } = fakeDb()
    const sets = ledgerChangeSets(db)
    const first = await sets.proposeSavedRuleRun('user-1', runArgs())
    const stored = { ...(createdData() as unknown as Record<string, unknown>), state: 'PENDING' }
    const ruleReads = mocks.ruleFindFirst.mock.calls.length + mocks.ruleFindMany.mock.calls.length
    mocks.findUnique.mockResolvedValue(stored)
    await expect(sets.proposeSavedRuleRun('user-1', runArgs())).resolves.toMatchObject({ id: first.id, status: 'pending' })
    expect(mocks.create).toHaveBeenCalledTimes(1)
    expect(mocks.ruleFindFirst.mock.calls.length + mocks.ruleFindMany.mock.calls.length).toBe(ruleReads)
    await expect(sets.proposeSavedRuleRun('user-1', {
      ...runArgs(), scope: { dateFrom: '2025-01-01', dateTo: '2025-11-30', accountIds: ['acct-1'] },
    })).rejects.toMatchObject({ status: 409, message: expect.stringContaining('already used') })
    expect(mocks.create).toHaveBeenCalledTimes(1)
  })

  it('applies only the frozen edits through normal C2 approval even if the rule changed since proposal', async () => {
    const rows = [
      txRow({ id: 'tx-won-a', description: 'Fuel' }),
      txRow({ id: 'tx-won-b', description: 'Fuel again' }),
    ]
    mocks.transactionFindMany.mockResolvedValue(rows)
    const { db } = fakeDb()
    const sets = ledgerChangeSets(db)
    await sets.proposeSavedRuleRun('user-1', runArgs())
    const stored = createdData()
    mocks.findUnique.mockResolvedValue({ ...stored, state: 'PENDING' })
    // The rule is edited after proposal; approval must not re-run it.
    mocks.ruleFindFirst.mockResolvedValue(selectedRule({
      priority: 99, updatedAt: new Date('2025-04-01T00:00:00Z'),
    }))
    mocks.ruleFindMany.mockResolvedValue([])
    const ruleReads = mocks.ruleFindFirst.mock.calls.length + mocks.ruleFindMany.mock.calls.length
    const applied = await sets.resolve('user-1', stored.id, stored.reviewVersion, 'apply')
    expect(applied.status).toBe('applied')
    expect(mocks.ruleFindFirst.mock.calls.length + mocks.ruleFindMany.mock.calls.length).toBe(ruleReads)
    expect(mocks.transactionUpdateMany).toHaveBeenCalledTimes(2)
    const writtenIds = mocks.transactionUpdateMany.mock.calls.map(([args]) => args.where.id).sort()
    expect(writtenIds).toEqual(['tx-won-a', 'tx-won-b'])
    for (const [args] of mocks.transactionUpdateMany.mock.calls) {
      expect(args.data).toEqual({ categoryId: 'cat-target', category: null })
    }
  })

  it('rejects approval as stale when a frozen row changed, writing nothing', async () => {
    mocks.transactionFindMany.mockResolvedValue([txRow({ id: 'tx-won', description: 'Fuel' })])
    const { db } = fakeDb()
    const sets = ledgerChangeSets(db)
    await sets.proposeSavedRuleRun('user-1', runArgs())
    const stored = createdData()
    mocks.findUnique.mockResolvedValue({ ...stored, state: 'PENDING' })
    mocks.transactionFindMany.mockResolvedValue([txRow({ id: 'tx-won', description: 'Fuel revised' })])
    await expect(sets.resolve('user-1', stored.id, stored.reviewVersion, 'apply'))
      .rejects.toMatchObject({ status: 409 })
    expect(mocks.transactionUpdateMany).not.toHaveBeenCalled()
    expect(mocks.updateMany).not.toHaveBeenCalled()
  })
})
