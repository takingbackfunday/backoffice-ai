import { describe, it, expect } from 'vitest'
import {
  evaluateRulesHealth,
  diffActionFields,
  type RulesHealthAction,
  type RulesHealthRule,
  type RulesHealthTransaction,
} from './rules-health'
import { importFact } from './import-fact'

const SCOPE = { accountIds: ['acct-1'], dateFrom: '2026-12-01', dateTo: '2026-12-31' }

const descContains = (value: string) => [{ field: 'description', operator: 'contains', value }]

function makeRule(
  over: Omit<Partial<RulesHealthRule>, 'action'> & { action?: Partial<RulesHealthAction> } = {},
): RulesHealthRule {
  return {
    id: over.id ?? 'rule-1',
    name: over.name ?? 'Star rule',
    priority: over.priority ?? 10,
    isActive: over.isActive ?? true,
    conditions: over.conditions ?? { all: descContains('star') },
    action: {
      categoryName: 'Dining',
      categoryId: 'cat-dining',
      payeeId: null,
      projectId: null,
      notes: null,
      addTags: [],
      ...(over.action ?? {}),
    },
  }
}

function makeTx(over: Partial<RulesHealthTransaction> & { id: string }): RulesHealthTransaction {
  return {
    date: new Date('2026-12-01T00:00:00Z'),
    description: 'Star payment',
    amount: -12.5,
    account: { id: 'acct-1', name: 'Checking', currency: 'EUR' },
    storedPayee: null,
    ...over,
  }
}

const OWNED_PAYEES = new Set([
  'payee-1', 'payee-2', 'payee-a', 'payee-b', 'payee-other',
  'payee-coffee', 'payee-hardware', 'payee-x',
])
const OWNED_CATEGORIES = new Set(['cat-dining', 'cat-cafe', 'cat-other'])
const OWNED_PROJECTS = new Set(['proj-1', 'proj-2'])

function evaluate(over: {
  rules?: RulesHealthRule[]
  transactions?: RulesHealthTransaction[]
  ownedPayeeIds?: ReadonlySet<string>
  ownedCategoryIds?: ReadonlySet<string>
  ownedProjectIds?: ReadonlySet<string>
} = {}) {
  return evaluateRulesHealth({
    rules: over.rules ?? [],
    transactions: over.transactions ?? [],
    ownedPayeeIds: over.ownedPayeeIds ?? OWNED_PAYEES,
    ownedCategoryIds: over.ownedCategoryIds ?? OWNED_CATEGORIES,
    ownedProjectIds: over.ownedProjectIds ?? OWNED_PROJECTS,
    scope: SCOPE,
  })
}

describe('evaluateRulesHealth', () => {
  it('1. empty scope with zero rules completes with no findings', () => {
    const result = evaluate({ rules: [], transactions: [] })

    expect(result.scope).toEqual(SCOPE)
    expect(result.checkedCount).toBe(0)
    expect(result.activeRuleCount).toBe(0)
    expect(result.evaluatedAtLabel).toBe('if imported today')
    expect(result.overlap).toEqual({ distinctTransactionCount: 0, ruleStats: [] })
    expect(result.redundancy).toEqual([])
    expect(result.ineffective).toEqual({ zeroMatches: [], zeroWins: [] })
    expect(result.missingAutomation).toEqual([])
    expect(result.broadMatches).toEqual([])
  })

  it('1b. a completed evaluation with no findings reports empty findings', () => {
    const result = evaluate({
      rules: [makeRule({
        conditions: { all: descContains('coffee') },
        action: { payeeId: 'payee-x' },
      })],
      transactions: [makeTx({
        id: 'tx-1',
        description: 'Coffee shop',
        storedPayee: { id: 'payee-x', name: 'Coffee Shop', isOwned: true },
      })],
    })

    expect(result.checkedCount).toBe(1)
    expect(result.activeRuleCount).toBe(1)
    expect(result.overlap.distinctTransactionCount).toBe(0)
    expect(result.overlap.ruleStats).toEqual([
      { ruleId: 'rule-1', name: 'Star rule', priority: 10, matches: 1, wins: 1, losses: 0, lostTo: [] },
    ])
    expect(result.redundancy).toEqual([])
    expect(result.ineffective).toEqual({ zeroMatches: [], zeroWins: [] })
    expect(result.missingAutomation).toEqual([])
    expect(result.broadMatches).toEqual([])
  })

  it('2. three rules matching the same transaction count as one distinct overlap', () => {
    const result = evaluate({
      rules: [
        makeRule({ id: 'rule-0', priority: 1, isActive: false }),
        makeRule({ id: 'rule-1', priority: 30 }),
        makeRule({ id: 'rule-2', priority: 10 }),
        makeRule({ id: 'rule-3', priority: 20 }),
      ],
      transactions: [makeTx({ id: 'tx-1', description: 'Star bakery' })],
    })

    expect(result.activeRuleCount).toBe(3)
    expect(result.overlap.distinctTransactionCount).toBe(1)
    expect(result.overlap.ruleStats.map((s) => [s.ruleId, s.matches, s.wins, s.losses])).toEqual([
      ['rule-2', 1, 1, 0],
      ['rule-3', 1, 0, 1],
      ['rule-1', 1, 0, 1],
    ])
  })

  it('3. equal priority without shared matches produces zero overlaps', () => {
    const result = evaluate({
      rules: [
        makeRule({ id: 'rule-b', priority: 10, conditions: { all: descContains('hardware') } }),
        makeRule({ id: 'rule-a', priority: 10, conditions: { all: descContains('coffee') } }),
      ],
      transactions: [
        makeTx({ id: 'tx-1', description: 'Coffee shop' }),
        makeTx({ id: 'tx-2', description: 'Hardware store' }),
      ],
    })

    expect(result.overlap.distinctTransactionCount).toBe(0)
    // Equal priorities fall back to lexicographic rule id order.
    expect(result.overlap.ruleStats.map((s) => s.ruleId)).toEqual(['rule-a', 'rule-b'])
    expect(result.overlap.ruleStats.map((s) => s.wins)).toEqual([1, 1])
  })

  describe('4. complete action comparison', () => {
    const differingActionCases: Array<{ label: string; field: string; laterAction: Partial<RulesHealthAction> }> = [
      { label: 'different projectId', field: 'project', laterAction: { projectId: 'proj-2' } },
      { label: 'different payeeId', field: 'payee', laterAction: { payeeId: 'payee-2' } },
      { label: 'different notes', field: 'notes', laterAction: { notes: 'a later note' } },
      { label: 'different addTags', field: 'tags', laterAction: { addTags: ['extra'] } },
      { label: 'different categoryId', field: 'category', laterAction: { categoryId: 'cat-cafe' } },
    ]

    for (const c of differingActionCases) {
      it(`same category with ${c.label} is not redundant`, () => {
        const baseAction: Partial<RulesHealthAction> = {
          categoryName: 'Dining',
          categoryId: 'cat-dining',
          payeeId: 'payee-1',
          projectId: 'proj-1',
          notes: null,
          addTags: [],
        }
        const result = evaluate({
          rules: [
            makeRule({ id: 'rule-1', priority: 10, action: baseAction }),
            makeRule({ id: 'rule-2', priority: 20, action: { ...baseAction, ...c.laterAction } }),
          ],
          transactions: [makeTx({ id: 'tx-1' })],
        })

        expect(result.redundancy).toEqual([])
        expect(result.overlap.ruleStats[1].lostTo[0].differingFields).toContain(c.field)
      })
    }
  })

  it('5. identical nonempty match sets with identical complete actions are redundant', () => {
    const result = evaluate({
      rules: [
        makeRule({ id: 'rule-1', priority: 10, action: { addTags: ['b', 'a', 'a'] } }),
        makeRule({ id: 'rule-2', priority: 20, action: { addTags: ['a', 'b'] } }),
      ],
      transactions: [makeTx({ id: 'tx-1' })],
    })

    expect(result.redundancy).toHaveLength(1)
    expect(result.redundancy[0]).toMatchObject({
      earlierRuleId: 'rule-1',
      earlierRuleName: 'Star rule',
      earlierRulePriority: 10,
      laterRuleId: 'rule-2',
      laterRuleName: 'Star rule',
      laterRulePriority: 20,
      matchCount: 1,
    })
    expect(result.redundancy[0].examples.total).toBe(1)
    expect(result.redundancy[0].examples.items[0].transactionId).toBe('tx-1')
  })

  it('5b. identical actions with empty match sets are not redundant', () => {
    const result = evaluate({
      rules: [
        makeRule({ id: 'rule-1', priority: 10, conditions: { all: descContains('nomatch') } }),
        makeRule({ id: 'rule-2', priority: 20, conditions: { all: descContains('nomatch') } }),
      ],
      transactions: [makeTx({ id: 'tx-1' })],
    })

    expect(result.redundancy).toEqual([])
    expect(result.ineffective.zeroMatches.map((e) => e.ruleId)).toEqual(['rule-1', 'rule-2'])
  })

  it('6. a Payee-only condition cannot match a fresh import', () => {
    const tx = makeTx({
      id: 'tx-1',
      description: 'Star Coffee',
      storedPayee: { id: 'payee-coffee', name: 'Star Coffee', isOwned: true },
    })
    const result = evaluate({
      rules: [
        makeRule({
          id: 'rule-payee',
          conditions: { all: [{ field: 'payeeName', operator: 'equals', value: 'Star Coffee' }] },
        }),
        makeRule({
          id: 'rule-tag',
          priority: 20,
          conditions: { all: [{ field: 'tag', operator: 'contains', value: 'food' }] },
        }),
      ],
      transactions: [tx],
    })

    expect(result.overlap.ruleStats.map((s) => s.matches)).toEqual([0, 0])
    expect(result.ineffective.zeroMatches).toHaveLength(2)
    expect(result.ineffective.zeroMatches[0]).toMatchObject({
      ruleId: 'rule-payee',
      unavailableImportFields: ['payeeName'],
      allConditionsUnavailable: true,
    })
    expect(result.ineffective.zeroMatches[1]).toMatchObject({
      ruleId: 'rule-tag',
      unavailableImportFields: ['tags'],
      allConditionsUnavailable: true,
    })

    // The stored Payee is never injected into the import-time fact.
    const fact = importFact({
      description: tx.description,
      notes: tx.notes ?? null,
      amount: tx.amount,
      date: tx.date,
      account: { name: tx.account.name, currency: tx.account.currency },
    })
    expect(fact.payeeName).toBeNull()
    expect(fact.tags).toEqual([])
  })

  it('7. an OR condition still matches via description', () => {
    const result = evaluate({
      rules: [makeRule({
        conditions: {
          any: [
            { field: 'payeeName', operator: 'equals', value: 'Star Coffee' },
            { field: 'description', operator: 'contains', value: 'star' },
          ],
        },
      })],
      transactions: [makeTx({ id: 'tx-1', description: 'Star Coffee Shop' })],
    })

    expect(result.overlap.ruleStats[0]).toMatchObject({ matches: 1, wins: 1, losses: 0 })
    expect(result.ineffective.zeroMatches).toEqual([])
    expect(result.ineffective.zeroWins).toEqual([])
  })

  it('8. zeroWins is separated from zeroMatches, with lostTo details and no raw notes leaked', () => {
    const result = evaluate({
      rules: [
        makeRule({
          id: 'rule-1',
          priority: 10,
          name: 'Winner',
          action: {
            categoryName: 'Dining',
            categoryId: 'cat-dining',
            notes: 'winner secret note',
            addTags: ['winner-tag'],
          },
        }),
        makeRule({
          id: 'rule-2',
          priority: 20,
          name: 'Loser',
          action: {
            categoryName: 'Cafe',
            categoryId: 'cat-cafe',
            notes: 'loser secret note',
            addTags: ['loser-tag'],
          },
        }),
      ],
      transactions: [makeTx({ id: 'tx-1' })],
    })

    expect(result.ineffective.zeroMatches).toEqual([])
    expect(result.ineffective.zeroWins).toHaveLength(1)
    const zeroWin = result.ineffective.zeroWins[0]
    expect(zeroWin).toMatchObject({ ruleId: 'rule-2', name: 'Loser', matches: 1, wins: 0, losses: 1 })
    expect(zeroWin.lostTo).toHaveLength(1)
    expect(zeroWin.lostTo[0]).toMatchObject({
      winningRuleId: 'rule-1',
      winningRuleName: 'Winner',
      winningRulePriority: 10,
      count: 1,
      differingFields: ['category', 'notes', 'tags'],
    })
    expect(zeroWin.lostTo[0].examples.items[0].transactionId).toBe('tx-1')

    const serialized = JSON.stringify(result)
    expect(serialized).not.toContain('loser secret note')
    expect(serialized).not.toContain('winner secret note')
    expect(serialized).not.toContain('loser-tag')
    expect(serialized).not.toContain('winner-tag')
  })

  it('9. missingAutomation separates absent from conflicting and ignores unowned stored Payees', () => {
    const result = evaluate({
      rules: [
        makeRule({
          id: 'rule-beta',
          priority: 10,
          conditions: { all: descContains('beta') },
          action: { payeeId: 'payee-other' },
        }),
        makeRule({
          id: 'rule-gamma',
          priority: 20,
          conditions: { all: descContains('gamma') },
          action: { payeeId: 'payee-a' },
        }),
      ],
      transactions: [
        makeTx({ id: 'tx-alpha-1', description: 'Alpha payment one', storedPayee: { id: 'payee-a', name: 'Alpha', isOwned: true } }),
        makeTx({ id: 'tx-alpha-2', description: 'Alpha payment two', storedPayee: { id: 'payee-a', name: 'Alpha', isOwned: true } }),
        makeTx({ id: 'tx-beta-1', description: 'Beta payment', storedPayee: { id: 'payee-b', name: 'Beta', isOwned: true } }),
        makeTx({ id: 'tx-gamma-1', description: 'Gamma payment', storedPayee: { id: 'payee-a', name: 'Alpha', isOwned: true } }),
        makeTx({ id: 'tx-unowned-1', description: 'Alpha unowned', storedPayee: { id: 'payee-c', name: 'Someone Else', isOwned: false } }),
      ],
    })

    expect(result.missingAutomation).toHaveLength(2)
    // Sorted by count descending: absent (2) before conflicting (1).
    expect(result.missingAutomation[0]).toMatchObject({
      payeeId: 'payee-a', payeeName: 'Alpha', kind: 'absent', count: 2,
    })
    expect(result.missingAutomation[0].examples.items.map((e) => e.transactionId))
      .toEqual(['tx-alpha-1', 'tx-alpha-2'])
    expect(result.missingAutomation[1]).toMatchObject({
      payeeId: 'payee-b', payeeName: 'Beta', kind: 'conflicting', count: 1,
    })
    expect(result.missingAutomation[1].examples.items.map((e) => e.transactionId))
      .toEqual(['tx-beta-1'])
  })

  it('10. broadMatches flags a broad text match spanning two distinct owned Payees', () => {
    const result = evaluate({
      rules: [
        makeRule({ id: 'rule-star', priority: 10, conditions: { all: descContains('Star') } }),
        makeRule({ id: 'rule-coffee', priority: 20, conditions: { all: descContains('coffee') } }),
      ],
      transactions: [
        makeTx({ id: 'tx-01', description: 'Star Coffee Downtown', storedPayee: { id: 'payee-coffee', name: 'Star Coffee', isOwned: true } }),
        makeTx({ id: 'tx-02', description: 'Star Hardware Store', storedPayee: { id: 'payee-hardware', name: 'Star Hardware', isOwned: true } }),
        makeTx({ id: 'tx-03', description: 'Star Coffee Uptown', storedPayee: { id: 'payee-coffee', name: 'Star Coffee', isOwned: true } }),
        makeTx({ id: 'tx-04', description: 'Star Unknown Outlet', storedPayee: { id: 'payee-unknown', name: 'Unknown', isOwned: false } }),
      ],
    })

    expect(result.broadMatches).toHaveLength(1)
    expect(result.broadMatches[0]).toMatchObject({ ruleId: 'rule-star', name: 'Star rule', priority: 10, matchCount: 3 })
    expect(result.broadMatches[0].distinctPayees).toEqual([
      { payeeId: 'payee-coffee', payeeName: 'Star Coffee', count: 2 },
      { payeeId: 'payee-hardware', payeeName: 'Star Hardware', count: 1 },
    ])
    expect(result.broadMatches[0].examples.total).toBe(3)
    expect(result.broadMatches[0].examples.items.map((e) => e.transactionId))
      .toEqual(['tx-01', 'tx-02', 'tx-03'])
  })

  it('11. examples are capped at 20 with deterministic ordering', () => {
    const transactions: RulesHealthTransaction[] = []
    for (let n = 25; n >= 1; n--) {
      const id = `tx-${String(n).padStart(2, '0')}`
      transactions.push(makeTx({
        id,
        description: n === 1 ? 'x'.repeat(300) : `Payment ${n}`,
        storedPayee: { id: 'payee-a', name: 'Alpha', isOwned: true },
      }))
    }
    const result = evaluate({ rules: [], transactions })

    expect(result.checkedCount).toBe(25)
    expect(result.missingAutomation).toHaveLength(1)
    const entry = result.missingAutomation[0]
    expect(entry).toMatchObject({ payeeId: 'payee-a', kind: 'absent', count: 25 })
    expect(entry.examples.total).toBe(25)
    expect(entry.examples.truncated).toBe(true)
    expect(entry.examples.items).toHaveLength(20)
    expect(entry.examples.items[0].transactionId).toBe('tx-01')
    expect(entry.examples.items[19].transactionId).toBe('tx-20')
    // Descriptions are capped at 240 chars.
    expect(entry.examples.items[0].description).toHaveLength(240)
    // Ordering is by transaction id regardless of input order.
    expect(entry.examples.items.map((e) => e.transactionId)).toEqual(
      Array.from({ length: 20 }, (_, i) => `tx-${String(i + 1).padStart(2, '0')}`),
    )
  })
})

describe('diffActionFields', () => {
  const base: RulesHealthAction = {
    categoryName: 'Dining',
    categoryId: 'cat-dining',
    payeeId: 'payee-1',
    projectId: 'proj-1',
    notes: null,
    addTags: ['a'],
  }

  it('returns an empty list for identical complete actions', () => {
    expect(diffActionFields(base, { ...base, addTags: ['a', 'a'] })).toEqual([])
  })

  it('returns every changed field in sorted order', () => {
    const other: RulesHealthAction = {
      categoryName: 'Cafe',
      categoryId: 'cat-cafe',
      payeeId: 'payee-2',
      projectId: 'proj-2',
      notes: 'changed',
      addTags: ['b'],
    }
    expect(diffActionFields(base, other, {
      ownedPayeeIds: OWNED_PAYEES,
      ownedCategoryIds: OWNED_CATEGORIES,
      ownedProjectIds: OWNED_PROJECTS,
    })).toEqual(['category', 'notes', 'payee', 'project', 'tags'])
  })

  it('masks unowned targets when ownership sets are supplied', () => {
    const result = diffActionFields(
      { ...base, payeeId: 'payee-foreign-1' },
      { ...base, payeeId: 'payee-foreign-2' },
      { ownedPayeeIds: new Set<string>() },
    )
    expect(result).not.toContain('payee')
  })

  it('defaults owned sets to empty in the evaluator, masking unowned targets', () => {
    const result = evaluateRulesHealth({
      rules: [
        makeRule({ id: 'rule-1', priority: 10, action: { payeeId: 'payee-foreign-1' } }),
        makeRule({ id: 'rule-2', priority: 20, action: { payeeId: 'payee-foreign-2' } }),
      ],
      transactions: [makeTx({ id: 'tx-1' })],
      scope: SCOPE,
    })
    // Both payee ids are unowned, so neither is exposed or treated as differing.
    expect(result.overlap.ruleStats[1].lostTo[0].differingFields).toEqual([])
    expect(JSON.stringify(result)).not.toContain('payee-foreign')
  })
})
