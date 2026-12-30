import { beforeEach, describe, expect, it, vi } from 'vitest'
import Decimal from 'decimal.js'
import type { CategorizationRule, Prisma } from '@/generated/prisma/client'
import { FinanceInputError } from './finance-data'

const mocks = vi.hoisted(() => ({
  // Faithful stand-in for the peer domain's guard: active regex predicates
  // cannot be safely evaluated, inactive ones are never evaluated.
  assertEvaluable: vi.fn((rows: CategorizationRule[]) => {
    for (const row of rows.filter((r) => r.isActive)) {
      const group = row.conditions as { all?: { operator: string }[]; any?: { operator: string }[] }
      const defs = [...(group.all ?? []), ...(group.any ?? [])]
      if (defs.some((d) => d.operator === 'regex')) {
        throw new Error(`Rule ${row.id} cannot be safely evaluated.`)
      }
    }
  }),
}))

vi.mock('./saved-rule-domain', () => ({
  previewInput: {},
  assertEvaluable: mocks.assertEvaluable,
}))

import { simulateChange } from './saved-rule-simulation'
import { hydrateUserRules } from '@/lib/rules/user-rules'
import { categorizeRows } from '@/lib/rules/categorize-batch'

const USER = 'user-1'

const rule = (over: Partial<CategorizationRule> = {}): CategorizationRule => ({
  id: 'rule-1', userId: USER, name: 'ACME rule', priority: 50,
  conditions: { all: [{ field: 'description', operator: 'contains', value: 'acme' }] },
  categoryName: 'Misc', categoryId: 'cat-misc', payeeId: 'payee-1', projectId: null,
  setNotes: 'old note', addTags: ['old'], isActive: true,
  createdAt: new Date('2026-01-01T00:00:00Z'), updatedAt: new Date('2026-01-01T00:00:00Z'),
  ...over,
})

type TxRow = {
  id: string; date: Date; accountId: string; amount: Decimal; description: string
  tags: string[]; notes: string | null; categoryId: string | null; category: string | null
  categoryRef: { userId: string } | null
  account: { name: string; currency: string }
  payee: { name: string; userId: string } | null
}

const tx = (over: Partial<TxRow> = {}): TxRow => ({
  id: 'tx-1', date: new Date('2026-11-10T00:00:00Z'), accountId: 'acct-1',
  amount: new Decimal('-25.50'), description: 'ACME hosting', tags: [], notes: 'private tx note',
  categoryId: null, category: null, categoryRef: null,
  account: { name: 'Checking', currency: 'USD' }, payee: null,
  ...over,
})

const scope = (over: Record<string, unknown> = {}) => ({
  dateFrom: '2026-11-01', dateTo: '2026-11-30', accountIds: ['acct-1'], ...over,
})

function fakeDb(opts: { accounts?: { id: string }[]; project?: { id: string } | null; transactions?: TxRow[] } = {}) {
  const transactions = opts.transactions ?? []
  return {
    account: { findMany: vi.fn(async () => opts.accounts ?? [{ id: 'acct-1' }]) },
    project: { findFirst: vi.fn(async () => opts.project ?? null) },
    transaction: { findMany: vi.fn(async () => transactions) },
  }
}

const asDb = (db: ReturnType<typeof fakeDb>) => db as unknown as Prisma.TransactionClient
// simulateChange returns summary: unknown; narrow it for assertions.
interface TargetState { active: boolean; predicateMatches: number; wins: number; shadowedMatches: number }
interface ExampleWinner { ruleId: string | null; ruleName: string | null; action: Record<string, unknown> | null }
interface ExampleRow {
  id: string; description: string; categoryState: string
  before: ExampleWinner; after: ExampleWinner; [key: string]: unknown
}
interface SimSummary {
  importEquivalent: {
    evaluatedCount: number
    target: { after: TargetState | null } | null
    competingRules: { ruleId: string; ruleName: string; priority: number; count: number }[]
    competingRulesTruncated: boolean
    actionChangeByField: Record<string, number>
  }
  candidateCount: number; evaluatedCount: number
  target: { ruleId: string; before: TargetState | null; after: TargetState | null } | null
  winnerChanges: number; actionChanges: number; changedCount: number
  actionChangeByField: Record<string, number>
  gainedWinnerCount: number; lostWinnerCount: number; replacedWinnerCount: number
  fallbackWinners: { ruleId: string | null; count: number }[]
  examples: ExampleRow[]; examplesTruncated: boolean
  [key: string]: unknown
}
const sim = async (...args: Parameters<typeof simulateChange>) => {
  const { summary, digest } = await simulateChange(...args)
  return { summary: summary as unknown as SimSummary, digest }
}

beforeEach(() => { mocks.assertEvaluable.mockClear() })

describe('simulateChange', () => {
  it('separates ledger-only payee and tag winners from import matches, wins and changed actions', async () => {
    const earlier = rule({ id: 'earlier', name: 'Hosting renewals', priority: 10,
      conditions: { all: [{ field: 'notes', operator: 'contains', value: 'renewal' }] } })
    const linked = rule({ id: 'linked', priority: 1,
      conditions: { any: [{ field: 'payeeName', operator: 'equals', value: 'Acme Ltd' },
        { field: 'tag', operator: 'contains', value: 'booked' }] } })
    const proposed = rule({ id: 'new', priority: 40, projectId: 'project-1', categoryName: 'Hosting' })
    const transactions = Array.from({ length: 18 }, (_, i) => tx({
      id: `sample-${i}`, notes: i < 6 ? 'renewal' : 'private note',
      ...(i % 2 ? { tags: ['booked'] } : { payee: { userId: USER, name: 'Acme Ltd' } }),
    }))
    const db = fakeDb({ transactions })
    const { summary } = await sim(asDb(db), USER, scope(), [linked, earlier], null, proposed)
    expect(db.transaction.findMany).toHaveBeenCalledOnce()
    expect(summary.target?.after).toMatchObject({ predicateMatches: 18, wins: 0, shadowedMatches: 18 })
    expect(summary.actionChanges).toBe(0)
    expect(summary.importEquivalent).toMatchObject({
      evaluatedCount: 18, target: { after: { predicateMatches: 18, wins: 12, shadowedMatches: 6 } },
      competingRules: [{ ruleId: 'earlier', ruleName: 'Hosting renewals', priority: 10, count: 6 }],
      competingRulesTruncated: false, winnerChanges: 12, actionChanges: 12,
    })
    expect(summary.importEquivalent.actionChangeByField).toEqual({
      projectId: 12, categoryName: 12, categoryId: 12, payeeId: 12, notes: 12, addTags: 12,
    })
    const imported = categorizeRows(transactions.map(row => ({
      description: row.description, notes: row.notes, date: row.date.toISOString(), duplicateHash: row.id,
      accountName: row.account.name, currency: row.account.currency, amount: -25.50,
    })), hydrateUserRules([linked, earlier, proposed]))
    expect(imported.filter(row => row.matchedRuleId === proposed.id)).toHaveLength(12)
    expect(JSON.stringify(summary)).not.toMatch(/private note|Acme Ltd|booked/)
    expect(summary.importEquivalent).not.toHaveProperty('examples')
  })

  it('counts negative tag conditions on empty import tags and retains ledger drift in the digest', async () => {
    const proposed = rule({ conditions: { all: [{ field: 'tag', operator: 'not_contains', value: 'booked' }] } })
    const compare = (tags: string[]) => sim(asDb(fakeDb({ transactions: [tx({ tags })] })), USER, scope(), [], null, proposed)
    const booked = await compare(['booked'])
    const untagged = await compare([])
    expect(booked.summary.target?.after?.wins).toBe(0)
    expect(untagged.summary.target?.after?.wins).toBe(1)
    expect(booked.summary.importEquivalent.target?.after?.wins).toBe(1)
    expect(booked.summary.importEquivalent).toEqual(untagged.summary.importEquivalent)
    expect(booked.digest).not.toBe(untagged.digest)
  })

  it('caps competing rule details but counts every shadowed import in priority order', async () => {
    const transactions = Array.from({ length: 23 }, (_, i) => tx({ id: `id-${i}`, description: `ACME ${i}` }))
    const winners = transactions.map((row, i) => rule({
      id: `earlier-${i}`, priority: i + 1, conditions: { all: [{ field: 'description', operator: 'equals', value: row.description }] },
    }))
    const { summary } = await sim(asDb(fakeDb({ transactions })), USER, scope(), winners.reverse(), null, rule())
    expect(summary.importEquivalent.target?.after?.shadowedMatches).toBe(23)
    expect(summary.importEquivalent.competingRules).toHaveLength(20)
    expect(summary.importEquivalent.competingRules[0]).toMatchObject({ ruleId: 'earlier-0', count: 1 })
    expect(summary.importEquivalent.competingRulesTruncated).toBe(true)
  })

  it('create ahead of a general rule: new rule wins, losing the old actions counts as action changes', async () => {
    const general = rule({ id: 'general', priority: 50 })
    const created = rule({
      id: 'new-rule', name: 'ACME hosting', priority: 40,
      conditions: { all: [{ field: 'description', operator: 'contains', value: 'acme hosting' }] },
      categoryName: 'Software', categoryId: 'cat-software', payeeId: null, setNotes: null, addTags: [],
    })
    const db = fakeDb({
      transactions: [
        tx({ id: 't-1' }),
        tx({ id: 't-2', description: 'ACME other', date: new Date('2026-11-09T00:00:00Z') }),
        tx({ id: 't-3', description: 'Coffee', date: new Date('2026-11-08T00:00:00Z') }),
      ],
    })

    const { summary, digest } = await sim(asDb(db), USER, scope(), [general], null, created)

    expect(summary.evaluatedCount).toBe(3)
    expect(summary.candidateCount).toBe(3)
    expect(summary.target?.before).toBeNull()
    expect(summary.target?.after).toEqual({ active: true, predicateMatches: 1, wins: 1, shadowedMatches: 0 })
    expect(summary.winnerChanges).toBe(1)
    expect(summary.replacedWinnerCount).toBe(1)
    expect(summary.gainedWinnerCount).toBe(0)
    expect(summary.actionChanges).toBe(1)
    expect(summary.actionChangeByField).toEqual({
      categoryName: 1, categoryId: 1, payeeId: 1, workspaceId: 0, notes: 1, addTags: 1,
    })
    expect(summary.fallbackWinners).toEqual([])
    expect(summary.examples).toHaveLength(1)
    expect(summary.examples[0]).toMatchObject({
      id: 't-1', description: 'ACME hosting', categoryState: 'uncategorized',
      before: { ruleId: 'general', ruleName: 'ACME rule' },
      after: { ruleId: 'new-rule', ruleName: 'ACME hosting' },
    })
    expect(summary.examples[0].after.action).toMatchObject({ categoryName: 'Software', categoryId: 'cat-software', payeeId: null })
    // Transaction notes are never surfaced in examples.
    expect(JSON.stringify(summary)).not.toContain('private tx note')
    expect(digest).toMatch(/^[0-9a-f]{64}$/)

    const again = await sim(asDb(fakeDb({ transactions: [tx({ id: 't-1' })] })), USER, scope(), [general], null, created)
    expect(again.digest).not.toBe(digest)
    const repeat = await sim(asDb(db), USER, scope(), [general], null, created)
    expect(repeat.digest).toBe(digest)
  })

  it('pause falls back to the next rule and counts the target as inactive afterwards', async () => {
    const target = rule({ id: 'target', priority: 10 })
    const fallback = rule({ id: 'fallback', priority: 20, categoryName: 'Hosting', categoryId: 'cat-hosting', payeeId: null, setNotes: null, addTags: [] })
    const paused = { ...target, isActive: false }
    const db = fakeDb({ transactions: [tx()] })

    const { summary } = await sim(asDb(db), USER, scope(), [target, fallback], target, paused)

    expect(summary.target?.before).toEqual({ active: true, predicateMatches: 1, wins: 1, shadowedMatches: 0 })
    expect(summary.target?.after).toEqual({ active: false, predicateMatches: 0, wins: 0, shadowedMatches: 0 })
    expect(summary.winnerChanges).toBe(1)
    expect(summary.fallbackWinners).toEqual([{ ruleId: 'fallback', count: 1 }])
    expect(summary.examples[0].after.ruleId).toBe('fallback')
  })

  it('delete to no winner reports a lost winner and a null fallback', async () => {
    const target = rule({ id: 'target', priority: 10 })
    const db = fakeDb({ transactions: [tx()] })

    const { summary } = await sim(asDb(db), USER, scope(), [target], target, null)

    expect(summary.target?.after).toBeNull()
    expect(summary.lostWinnerCount).toBe(1)
    expect(summary.fallbackWinners).toEqual([{ ruleId: null, count: 1 }])
    expect(summary.examples[0].after).toEqual({ ruleId: null, ruleName: null, action: null })
  })

  it('shadowed create: predicate matches but an earlier rule still wins', async () => {
    const early = rule({ id: 'early', priority: 10 })
    const created = rule({ id: 'later', priority: 40 })
    const db = fakeDb({ transactions: [tx()] })

    const { summary } = await sim(asDb(db), USER, scope(), [early], null, created)

    expect(summary.target?.after).toEqual({ active: true, predicateMatches: 1, wins: 0, shadowedMatches: 1 })
    expect(summary.winnerChanges).toBe(0)
    expect(summary.actionChanges).toBe(0)
    expect(summary.examples).toEqual([])
  })

  it('action-only update changes actions without changing the winner', async () => {
    const before = rule({ id: 'same', priority: 10 })
    const after = { ...before, categoryName: 'Software', categoryId: 'cat-software' }
    const db = fakeDb({ transactions: [tx()] })

    const { summary } = await sim(asDb(db), USER, scope(), [before], before, after)

    expect(summary.winnerChanges).toBe(0)
    expect(summary.actionChanges).toBe(1)
    expect(summary.actionChangeByField.categoryName).toBe(1)
    expect(summary.actionChangeByField.categoryId).toBe(1)
    expect(summary.changedCount).toBe(1)
    expect(summary.examples).toHaveLength(1)
  })

  it('projects only example actions for unverifiable assignments, leaving the digest plan untouched', async () => {
    const before = rule({ id: 'same', priority: 10, projectId: 'proj-foreign' })
    const after = { ...before, projectId: 'proj-1' }
    const db = fakeDb({ transactions: [tx()] })

    const masked = await sim(asDb(db), USER, scope(), [before], before, after, new Set(['proj-1']))
    const noOwnershipProof = await sim(asDb(db), USER, scope(), [before], before, after)

    // The foreign assignment appears nowhere in the masked summary, while
    // the owned after-action assignment is preserved in the example.
    expect(JSON.stringify(masked.summary.examples)).not.toContain('proj-foreign')
    expect(JSON.stringify(masked.summary.examples)).toContain('proj-1')
    expect(masked.summary.examples[0].before.action).toMatchObject({ categoryId: 'cat-misc' })
    expect(JSON.stringify(noOwnershipProof.summary)).not.toMatch(/proj-foreign|proj-1/)

    // Counting and the digest plan use the raw actions either way.
    expect(masked.summary.actionChanges).toBe(noOwnershipProof.summary.actionChanges)
    expect(masked.summary.actionChanges).toBe(1)
    expect(masked.digest).toBe(noOwnershipProof.digest)
  })

  it('ties break by rule ID even when the proposed row is inserted out of order', async () => {
    const bRule = rule({ id: 'b-rule', priority: 10, categoryName: 'B' })
    const aRule = rule({ id: 'a-rule', priority: 10, categoryName: 'A' })
    const created = rule({ id: 'aa-rule', priority: 10, categoryName: 'New' })
    const db = fakeDb({ transactions: [tx()] })

    const { summary } = await sim(asDb(db), USER, scope(), [bRule, aRule], null, created)

    // a-rule still wins the tie, so the created rule is shadowed.
    expect(summary.target?.after).toEqual({ active: true, predicateMatches: 1, wins: 0, shadowedMatches: 1 })
    expect(summary.winnerChanges).toBe(0)
  })

  it('categoryState filters candidates after the 2,000 cap is applied', async () => {
    const r = rule({ id: 'r', priority: 10 })
    const db = fakeDb({
      transactions: [
        tx({ id: 'legacy', category: 'Old label' }),
        tx({ id: 'uncat' }),
      ],
    })

    const { summary } = await sim(asDb(db), USER, scope({ categoryState: 'uncategorized' }), [r], null, r)

    expect(summary.candidateCount).toBe(2)
    expect(summary.evaluatedCount).toBe(1)
    expect(summary.target?.after?.wins).toBe(1)
  })

  it('examples are capped at 20, newest first, with truncation reported', async () => {
    const created = rule({ id: 'new', priority: 10 })
    const transactions = Array.from({ length: 25 }, (_, i) =>
      tx({ id: `t-${String(i + 1).padStart(2, '0')}`, date: new Date(`2026-11-${String(25 - i).padStart(2, '0')}T00:00:00Z`) }))
    const db = fakeDb({ transactions })

    const { summary } = await sim(asDb(db), USER, scope(), [], null, created)

    expect(summary.changedCount).toBe(25)
    expect(summary.examples).toHaveLength(20)
    expect(summary.examplesTruncated).toBe(true)
    expect(summary.examples[0].id).toBe('t-01')
  })

  it('digest is stable for the same plan regardless of fetch order', async () => {
    const created = rule({ id: 'new', priority: 10 })
    const a = [tx({ id: 'a' }), tx({ id: 'b', description: 'Coffee' })]
    const first = await sim(asDb(fakeDb({ transactions: a })), USER, scope(), [], null, created)
    const second = await sim(asDb(fakeDb({ transactions: [...a].reverse() })), USER, scope(), [], null, created)
    expect(first.digest).toBe(second.digest)
  })
})

describe('scope validation (mirrors finance-rule-preview)', () => {
  const created = rule({ id: 'new', priority: 10 })

  it('rejects a foreign or missing account as Record not found', async () => {
    const db = fakeDb({ accounts: [], transactions: [tx()] })
    await expect(simulateChange(asDb(db), USER, scope() as never, [], null, created)).rejects.toThrow('Record not found.')
    await expect(simulateChange(asDb(db), USER, scope() as never, [], null, created)).rejects.toBeInstanceOf(FinanceInputError)
  })

  it('rejects a foreign project as Record not found', async () => {
    const db = fakeDb({ project: null, transactions: [tx()] })
    await expect(simulateChange(asDb(db), USER, scope({ projectId: 'proj-foreign' }) as never, [], null, created))
      .rejects.toThrow('Record not found.')
  })

  it('accepts an owned project', async () => {
    const db = fakeDb({ project: { id: 'proj-1' }, transactions: [tx()] })
    const { summary } = await sim(asDb(db), USER, scope({ projectId: 'proj-1' }), [], null, created)
    expect(summary.evaluatedCount).toBe(1)
  })

  it('rejects duplicate account IDs before any ownership lookup', async () => {
    const db = fakeDb({ transactions: [tx()] })
    await expect(simulateChange(asDb(db), USER, scope({ accountIds: ['acct-1', 'acct-1'] }) as never, [], null, created))
      .rejects.toThrow('distinct')
    expect(db.account.findMany).not.toHaveBeenCalled()
  })

  it('rejects more than 366 inclusive days', async () => {
    const db = fakeDb({ transactions: [] })
    await expect(simulateChange(asDb(db), USER, scope({ dateFrom: '2025-01-01', dateTo: '2026-01-02' }) as never, [], null, created))
      .rejects.toThrow('366')
  })

  it('requires currency with amount bounds (transactionFilter)', async () => {
    const db = fakeDb({ transactions: [] })
    await expect(simulateChange(asDb(db), USER, scope({ amountMin: '-5.00' }) as never, [], null, created))
      .rejects.toThrow('Specify currency when filtering by amount.')
  })

  it('rejects 2,001 candidates but accepts exactly 2,000', async () => {
    const many = (n: number) => fakeDb({
      transactions: Array.from({ length: n }, (_, i) => tx({ id: `t-${i}` })),
    })
    await expect(simulateChange(asDb(many(2001)), USER, scope() as never, [], null, created))
      .rejects.toThrow('exceeds 2000 candidate transactions')

    const { summary } = await sim(asDb(many(2000)), USER, scope(), [], null, created)
    expect(summary.candidateCount).toBe(2000)
    expect(summary.evaluatedCount).toBe(2000)
    expect(summary.winnerChanges).toBe(2000)
    expect(summary.gainedWinnerCount).toBe(2000)
  })
})

describe('assertEvaluable guard', () => {
  it('fails closed on an unsafe active predicate before touching transactions', async () => {
    const unsafe = rule({
      id: 'unsafe',
      conditions: { all: [{ field: 'description', operator: 'regex', value: '(a+)+$' }] },
    })
    const db = fakeDb({ transactions: [tx()] })

    await expect(simulateChange(asDb(db), USER, scope() as never, [unsafe], null, unsafe))
      .rejects.toThrow('cannot be safely evaluated')
    expect(db.transaction.findMany).not.toHaveBeenCalled()
  })

  it('allows an unsafe predicate on a paused rule, which is never evaluated', async () => {
    const paused = rule({
      id: 'paused', isActive: false,
      conditions: { all: [{ field: 'description', operator: 'regex', value: '(a+)+$' }] },
    })
    const db = fakeDb({ transactions: [tx()] })

    const { summary } = await sim(asDb(db), USER, scope(), [paused], null, null)
    expect(summary.evaluatedCount).toBe(1)
    expect(summary.winnerChanges).toBe(0)
  })
})

describe('hydrateUserRules (extracted pure hydration)', () => {
  it('keeps only active rules, preserves order, and maps actions', () => {
    const active = rule({ id: 'a', priority: 10, projectId: 'proj-1' })
    const paused = rule({ id: 'p', priority: 5, isActive: false })
    const hydrated = hydrateUserRules([paused, active])

    expect(hydrated.map((r) => r.id)).toEqual(['a'])
    const fact = {
      description: 'An ACME payment', payeeName: null, amount: -1, currency: 'USD',
      date: new Date(), rawDescription: 'An ACME payment', accountName: 'Checking', notes: null, tags: [],
    }
    expect(hydrated[0].condition(fact)).toBe(true)
    expect(hydrated[0].condition({ ...fact, description: 'Other' })).toBe(false)
    expect(hydrated[0].action(fact)).toEqual({
      categoryName: 'Misc', categoryId: 'cat-misc', payeeId: 'payee-1', workspaceId: 'proj-1',
      notes: 'old note', addTags: ['old'], confidence: 'high', ruleId: 'a',
    })
  })
})
