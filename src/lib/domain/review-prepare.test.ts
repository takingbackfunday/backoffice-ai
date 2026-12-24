import { describe, expect, it } from 'vitest'
import {
  simulateReviewDecision,
  type PrepareRow,
  type ReviewPrepareSnapshot,
} from './review-prepare'
import type { RuleWinner } from './review-schemas'

const categories = { id: 'cat-1', name: 'Food' }
const project = { projectId: 'proj-1', name: 'Client A', role: 'STANDARD' as const }

function makeRow(over: Partial<PrepareRow> = {}): PrepareRow {
  return {
    id: 'r-1', date: '2026-12-01', amount: '-20.00', currency: 'USD',
    categoryId: null, categoryName: null, projectId: null, projectRole: null,
    assignmentUndecided: true, personalLines: 0,
    locked: false, split: false, linked: false, hasPendingSuggestion: false,
    accountId: 'acc-1',
    ...over,
  }
}

function makeSnapshot(overrides: Omit<Partial<ReviewPrepareSnapshot>, 'item' | 'targets'> & {
  item?: Partial<ReviewPrepareSnapshot['item']>
  targets?: Partial<ReviewPrepareSnapshot['targets']>
} = {}): ReviewPrepareSnapshot {
  const { item, targets, ...rest } = overrides
  return {
    reviewId: 'rev-1',
    preparedVersion: 'prep-1',
    readVersion: 'read-1',
    truncated: false,
    warning: null,
    storedStatus: 'IN_PROGRESS',
    liveStatus: 'IN_PROGRESS',
    canComplete: false,
    gapCount: 0,
    mismatchCount: 0,
    decisionCounts: { open: 2, deferred: 1, dismissed: 1, unresolved: 3 },
    businessType: 'freelance',
    activeAllocationRowIds: [],
    closes: [],
    ruleWinners: null,
    activeRuleCount: null,
    ...rest,
    item: {
      itemType: 'CATEGORY_GROUP',
      itemKey: 'group:1',
      itemVersion: 'v-1',
      disposition: 'OPEN',
      entryCount: 2,
      totalAmount: '-50.00',
      currency: 'USD',
      rows: [
        makeRow({ id: 'r-1', amount: '-20.00' }),
        makeRow({ id: 'r-2', date: '2026-12-02', amount: '-30.00' }),
      ],
      ...item,
    },
    targets: { category: categories, project: null, ...targets },
  }
}

const categorize = { kind: 'CATEGORIZE', targetCategoryId: 'cat-1' } as const

function winner(over: Partial<RuleWinner> = {}): RuleWinner {
  return {
    ruleId: 'rule-1', ruleName: 'Coffee rule', priority: 10,
    categoryId: 'cat-1', categoryName: 'Food', transactionIds: ['r-1'],
    setsProject: false, projectName: null, setsPayee: false, projectId: null,
    ...over,
  }
}

type Disposition = 'OPEN' | 'DEFERRED' | 'DISMISSED'

describe('simulateReviewDecision · SET_DISPOSITION matrix', () => {
  const dispositions: Disposition[] = ['OPEN', 'DEFERRED', 'DISMISSED']
  for (const from of dispositions) {
    for (const to of dispositions) {
      it(`moves counts ${from} -> ${to}`, () => {
        const result = simulateReviewDecision(
          makeSnapshot({ item: { disposition: from } }),
          { kind: 'SET_DISPOSITION', disposition: to },
        )
        expect(result.before).toEqual({ disposition: from })
        expect(result.after).toEqual({ disposition: to })
        if (from === to) {
          expect(result.ready).toBe(false)
          expect(result.blockers.map(b => b.code)).toEqual(['NO_DISPOSITION_CHANGE'])
          expect(result.decisionCountsAfter).toEqual(result.decisionCountsBefore)
          expect(result.liveStatusAfter).toBe(result.liveStatusBefore)
        } else {
          expect(result.ready).toBe(true)
          expect(result.blockers).toEqual([])
          const expected = { open: 2, deferred: 1, dismissed: 1 }
          expected[from === 'OPEN' ? 'open' : from === 'DEFERRED' ? 'deferred' : 'dismissed'] -= 1
          expected[to === 'OPEN' ? 'open' : to === 'DEFERRED' ? 'deferred' : 'dismissed'] += 1
          expect(result.decisionCountsAfter).toEqual({
            ...expected, unresolved: expected.open + expected.deferred,
          })
        }
      })
    }
  }

  it('is valid for all five item types', () => {
    for (const itemType of [
      'OVERLAP_AMBIGUOUS', 'RENT_CREDIT_EXCEPTION', 'CATEGORY_GROUP', 'OUTLIER_TX', 'UNDECIDED_ASSIGNMENT',
    ] as const) {
      const result = simulateReviewDecision(
        makeSnapshot({ item: { itemType } }),
        { kind: 'SET_DISPOSITION', disposition: 'DEFERRED' },
      )
      expect(result.ready, itemType).toBe(true)
    }
  })

  it('dismissing the last open decision can complete only with full coverage', () => {
    const base = {
      decisionCounts: { open: 1, deferred: 0, dismissed: 0, unresolved: 1 },
      item: { disposition: 'OPEN' as const },
    }
    const clean = simulateReviewDecision(
      makeSnapshot({ ...base, gapCount: 0, mismatchCount: 0 }),
      { kind: 'SET_DISPOSITION', disposition: 'DISMISSED' },
    )
    expect(clean.canCompleteAfter).toBe(true)
    const gapped = simulateReviewDecision(
      makeSnapshot({ ...base, gapCount: 1, mismatchCount: 0 }),
      { kind: 'SET_DISPOSITION', disposition: 'DISMISSED' },
    )
    expect(gapped.canCompleteAfter).toBe(false)
    const mismatched = simulateReviewDecision(
      makeSnapshot({ ...base, gapCount: 0, mismatchCount: 1 }),
      { kind: 'SET_DISPOSITION', disposition: 'DISMISSED' },
    )
    expect(mismatched.canCompleteAfter).toBe(false)
  })

  it('deferring the last open decision never completes', () => {
    const result = simulateReviewDecision(
      makeSnapshot({
        decisionCounts: { open: 1, deferred: 0, dismissed: 0, unresolved: 1 },
        item: { disposition: 'OPEN' },
      }),
      { kind: 'SET_DISPOSITION', disposition: 'DEFERRED' },
    )
    expect(result.decisionCountsAfter).toEqual({ open: 0, deferred: 1, dismissed: 0, unresolved: 1 })
    expect(result.canCompleteAfter).toBe(false)
  })

  it('reopens a saved completion on an effective change, stored status untouched in output', () => {
    const result = simulateReviewDecision(
      makeSnapshot({ storedStatus: 'COMPLETED', liveStatus: 'COMPLETED' }),
      { kind: 'SET_DISPOSITION', disposition: 'DISMISSED' },
    )
    expect(result.ready).toBe(true)
    expect(result.liveStatusBefore).toBe('COMPLETED')
    expect(result.liveStatusAfter).toBe('IN_PROGRESS')
  })
})

describe('simulateReviewDecision · CATEGORIZE happy paths', () => {
  it('previews a one-row outlier category-only with whole-item totals', () => {
    const result = simulateReviewDecision(makeSnapshot({
      item: {
        itemType: 'OUTLIER_TX', entryCount: 1, totalAmount: '-20.00',
        rows: [makeRow()],
      },
    }), categorize)
    expect(result.ready).toBe(true)
    expect(result).toMatchObject({
      entryCount: 1, eligibleCount: 1, blockedCount: 0, excludedCount: 0,
      currency: 'USD', totalAmount: '-20.00', eligibleTotalAmount: '-20.00',
      blockedRows: [], blockedRowsTruncated: false,
      beforeCategories: [{ categoryId: null, categoryName: null, count: 1 }],
      assignment: { mode: 'unchanged' },
      undecidedAssignmentCount: 1,
      ruleCheck: null,
    })
    expect(result.warnings.map(w => w.code)).toEqual(['RULE_CHECK_DISABLED'])
    expect(result.action).toEqual({
      kind: 'CATEGORIZE', targetCategoryId: 'cat-1', targetCategoryName: 'Food',
      projectId: null, targetProjectName: null,
    })
  })

  it('sums eligible amounts cents-exactly', () => {
    const rows = [
      makeRow({ id: 'r-1', amount: '-10.01' }),
      makeRow({ id: 'r-2', amount: '20.02' }),
      makeRow({ id: 'r-3', amount: '-0.01' }),
    ]
    const result = simulateReviewDecision(makeSnapshot({
      item: { entryCount: 3, totalAmount: '10.00', rows },
    }), categorize)
    expect(result.eligibleTotalAmount).toBe('10.00')
    // Zero-sum and negative mixed cents stay exact.
    const zero = simulateReviewDecision(makeSnapshot({
      item: {
        entryCount: 2, totalAmount: '0.00',
        rows: [makeRow({ id: 'r-1', amount: '-5.25' }), makeRow({ id: 'r-2', amount: '5.25' })],
      },
    }), categorize)
    expect(zero.eligibleTotalAmount).toBe('0.00')
  })

  it('aggregates before categories in first-appearance order', () => {
    const rows = [
      makeRow({ id: 'r-1', categoryId: 'cat-a', categoryName: 'Alpha' }),
      makeRow({ id: 'r-2' }),
      makeRow({ id: 'r-3', categoryId: 'cat-a', categoryName: 'Alpha' }),
    ]
    const result = simulateReviewDecision(makeSnapshot({
      item: { entryCount: 3, totalAmount: '-60.00', rows },
    }), categorize)
    expect(result.beforeCategories).toEqual([
      { categoryId: 'cat-a', categoryName: 'Alpha', count: 2 },
      { categoryId: null, categoryName: null, count: 1 },
    ])
  })

  it('counts reassignments, pending suggestions and draft close impact in set mode', () => {
    const rows = [
      makeRow({ id: 'r-1', projectId: 'proj-old', projectRole: 'STANDARD' }),
      makeRow({ id: 'r-2', projectId: 'proj-1', projectRole: 'STANDARD', hasPendingSuggestion: true }),
      makeRow({ id: 'r-3', projectId: 'proj-x', projectRole: 'UNATTRIBUTED' }),
      makeRow({ id: 'r-4', hasPendingSuggestion: true }),
    ]
    const result = simulateReviewDecision(makeSnapshot({
      item: { entryCount: 4, totalAmount: '-80.00', rows },
      targets: { project },
      closes: [
        { closeId: 'close-2', taxYear: 2026, accountIds: ['acc-1'], status: 'DRAFT' },
        { closeId: 'close-1', taxYear: 2026, accountIds: ['acc-1'], status: 'DRAFT' },
        { closeId: 'close-9', taxYear: 2025, accountIds: ['acc-1'], status: 'DRAFT' },
        { closeId: 'close-8', taxYear: 2026, accountIds: ['acc-2'], status: 'DRAFT' },
      ],
    }), { ...categorize, projectId: 'proj-1' })
    expect(result.ready).toBe(true)
    expect(result.assignment).toEqual({
      mode: 'set', projectId: 'proj-1', projectName: 'Client A', projectRole: 'STANDARD',
      reassignCount: 1, pendingSuggestionCount: 2,
      closeImpact: [
        { closeId: 'close-1', taxYear: 2026 },
        { closeId: 'close-2', taxYear: 2026 },
      ],
    })
    expect(result.undecidedAssignmentCount).toBe(0)
    expect(result.action).toMatchObject({ projectId: 'proj-1', targetProjectName: 'Client A' })
  })

  it('counts undecided assignments over eligible rows in unchanged mode', () => {
    const result = simulateReviewDecision(makeSnapshot({
      item: {
        entryCount: 2, totalAmount: '-50.00',
        rows: [
          makeRow({ id: 'r-1', assignmentUndecided: true }),
          makeRow({ id: 'r-2', assignmentUndecided: false }),
        ],
      },
    }), categorize)
    expect(result.undecidedAssignmentCount).toBe(1)
  })

  it('removes the item from its disposition bucket when ready', () => {
    const result = simulateReviewDecision(makeSnapshot(), categorize)
    expect(result.decisionCountsBefore).toEqual({ open: 2, deferred: 1, dismissed: 1, unresolved: 3 })
    expect(result.decisionCountsAfter).toEqual({ open: 1, deferred: 1, dismissed: 1, unresolved: 2 })
  })
})

describe('simulateReviewDecision · blocked rows', () => {
  const cases: Array<{ name: string; snapshot: () => ReviewPrepareSnapshot; reason: string }> = [
    {
      name: 'locked', reason: 'Locked period',
      snapshot: () => makeSnapshot({
        item: { entryCount: 1, totalAmount: '-20.00', rows: [makeRow({ locked: true })] },
      }),
    },
    {
      name: 'split', reason: 'Split transaction',
      snapshot: () => makeSnapshot({
        item: { entryCount: 1, totalAmount: '-20.00', rows: [makeRow({ split: true })] },
      }),
    },
    {
      name: 'linked', reason: 'Linked transaction',
      snapshot: () => makeSnapshot({
        item: { entryCount: 1, totalAmount: '-20.00', rows: [makeRow({ linked: true })] },
      }),
    },
    {
      name: 'personal lines', reason: 'Personal entry',
      snapshot: () => makeSnapshot({
        item: { entryCount: 1, totalAmount: '-20.00', rows: [makeRow({ personalLines: 1 })] },
      }),
    },
    {
      name: 'active allocation', reason: 'Active tax allocation',
      snapshot: () => makeSnapshot({
        activeAllocationRowIds: ['r-1'],
        item: { entryCount: 1, totalAmount: '-20.00', rows: [makeRow()] },
      }),
    },
  ]
  for (const { name, snapshot, reason } of cases) {
    it(`blocks a ${name} row with the web-exact reason`, () => {
      const result = simulateReviewDecision(snapshot(), categorize)
      expect(result.ready).toBe(false)
      expect(result.blockers.map(b => b.code)).toContain('BLOCKED_ROWS')
      expect(result.blockedRows).toEqual([{ id: 'r-1', reason }])
      expect(result.eligibleCount).toBe(0)
      expect(result.decisionCountsAfter).toEqual(result.decisionCountsBefore)
    })
  }

  it('blocks on a non-draft close only when assigning a project', () => {
    const closes = [{ closeId: 'close-1', taxYear: 2026, accountIds: ['acc-1'], status: 'RECONCILED' }]
    const item = { entryCount: 1, totalAmount: '-20.00', rows: [makeRow()] }
    const categoryOnly = simulateReviewDecision(makeSnapshot({ item, closes }), categorize)
    expect(categoryOnly.ready).toBe(true)
    expect(categoryOnly.blockedRows).toEqual([])

    const withProject = simulateReviewDecision(
      makeSnapshot({ item, closes, targets: { project } }),
      { ...categorize, projectId: 'proj-1' },
    )
    expect(withProject.ready).toBe(false)
    expect(withProject.blockedRows).toEqual([
      { id: 'r-1', reason: 'Review the closed period before changing this assignment.' },
    ])
  })

  it('applies first-match precedence locked > split > linked > personal > allocation > closed', () => {
    const all = {
      locked: true, split: true, linked: true, personalLines: 2,
    }
    const closedSnap = (row: PrepareRow) => makeSnapshot({
      item: { entryCount: 1, totalAmount: '-20.00', rows: [row] },
      targets: { project },
      activeAllocationRowIds: ['r-1'],
      closes: [{ closeId: 'close-1', taxYear: 2026, accountIds: ['acc-1'], status: 'FILED' }],
    })
    const action = { ...categorize, projectId: 'proj-1' }
    const expectations: Array<[PrepareRow, string]> = [
      [makeRow(all), 'Locked period'],
      [makeRow({ split: true, linked: true, personalLines: 2 }), 'Split transaction'],
      [makeRow({ linked: true, personalLines: 2 }), 'Linked transaction'],
      [makeRow({ personalLines: 2 }), 'Personal entry'],
      [makeRow(), 'Active tax allocation'],
    ]
    for (const [row, reason] of expectations) {
      const result = simulateReviewDecision(closedSnap(row), action)
      expect(result.blockedRows).toEqual([{ id: 'r-1', reason }])
    }
    const closedOnly = simulateReviewDecision(
      makeSnapshot({
        item: { entryCount: 1, totalAmount: '-20.00', rows: [makeRow()] },
        targets: { project },
        closes: [{ closeId: 'close-1', taxYear: 2026, accountIds: ['acc-1'], status: 'FILED' }],
      }),
      action,
    )
    expect(closedOnly.blockedRows).toEqual([
      { id: 'r-1', reason: 'Review the closed period before changing this assignment.' },
    ])
  })

  it('caps the blocked list at 50 while keeping exact counts', () => {
    const rows = Array.from({ length: 60 }, (_, i) =>
      makeRow({ id: `r-${i + 1}`, locked: true, amount: '-1.00' }))
    const result = simulateReviewDecision(makeSnapshot({
      item: { entryCount: 60, totalAmount: '-60.00', rows },
    }), categorize)
    expect(result.blockedCount).toBe(60)
    expect(result.blockedRows).toHaveLength(50)
    expect(result.blockedRowsTruncated).toBe(true)
    expect(result.eligibleCount).toBe(0)
    expect(result.eligibleTotalAmount).toBe('0.00')
    expect(result.decisionCountsAfter).toEqual(result.decisionCountsBefore)
  })
})

describe('simulateReviewDecision · guards', () => {
  for (const itemType of ['OVERLAP_AMBIGUOUS', 'RENT_CREDIT_EXCEPTION', 'UNDECIDED_ASSIGNMENT'] as const) {
    it(`rejects categorizing a ${itemType} item but keeps disposition previewable`, () => {
      const result = simulateReviewDecision(makeSnapshot({ item: { itemType } }), categorize)
      expect(result.ready).toBe(false)
      expect(result.blockers.map(b => b.code)).toEqual(['ITEM_TYPE_NOT_CATEGORIZABLE'])
      expect(result.eligibleCount).toBe(0)
      expect(result.blockedRows).toEqual([])
      expect(result.ruleCheck).toBeNull()
      expect(result.warnings).toEqual([])
      const disposition = simulateReviewDecision(
        makeSnapshot({ item: { itemType } }),
        { kind: 'SET_DISPOSITION', disposition: 'DISMISSED' },
      )
      expect(disposition.ready).toBe(true)
    })
  }

  const manyRows = (count: number) => Array.from({ length: count }, (_, i) =>
    makeRow({ id: `r-${i + 1}`, amount: '1.00', assignmentUndecided: false }))

  it('allows 500 entries and blocks 501 with the too-large rule warning', () => {
    const at500 = simulateReviewDecision(makeSnapshot({
      item: { entryCount: 500, totalAmount: '500.00', rows: manyRows(500) },
    }), categorize)
    expect(at500.blockers.map(b => b.code)).not.toContain('ENTRY_COUNT_OVER_LIMIT')

    const at501 = simulateReviewDecision(makeSnapshot({
      item: { entryCount: 501, totalAmount: '501.00', rows: manyRows(501) },
    }), categorize)
    expect(at501.ready).toBe(false)
    expect(at501.blockers.map(b => b.code)).toContain('ENTRY_COUNT_OVER_LIMIT')
    expect(at501.ruleCheck).toBeNull()
    expect(at501.warnings.map(w => w.code)).toEqual(['RULE_CHECK_SKIPPED_TOO_LARGE'])
  })

  it('blocks a mixed-currency item defensively', () => {
    const result = simulateReviewDecision(makeSnapshot({
      item: {
        entryCount: 2, totalAmount: '-50.00',
        rows: [makeRow({ id: 'r-1' }), makeRow({ id: 'r-2', currency: 'EUR' })],
      },
    }), categorize)
    expect(result.ready).toBe(false)
    expect(result.blockers.map(b => b.code)).toContain('MIXED_CURRENCY')
  })

  it('blocks an already-categorized whole item in unchanged and set modes', () => {
    const rows = [
      makeRow({ id: 'r-1', categoryId: 'cat-1', categoryName: 'Food', projectId: 'proj-1', projectRole: 'STANDARD' }),
      makeRow({ id: 'r-2', categoryId: 'cat-1', categoryName: 'Food', projectId: 'proj-1', projectRole: 'STANDARD' }),
    ]
    const unchanged = simulateReviewDecision(makeSnapshot({
      item: { entryCount: 2, totalAmount: '-50.00', rows },
    }), categorize)
    expect(unchanged.blockers.map(b => b.code)).toContain('NO_CATEGORY_CHANGE')

    const setMode = simulateReviewDecision(makeSnapshot({
      item: { entryCount: 2, totalAmount: '-50.00', rows },
      targets: { project },
    }), { ...categorize, projectId: 'proj-1' })
    expect(setMode.blockers.map(b => b.code)).toContain('NO_CATEGORY_CHANGE')

    const differentProject = simulateReviewDecision(makeSnapshot({
      item: {
        entryCount: 2, totalAmount: '-50.00',
        rows: rows.map(row => ({ ...row, projectId: 'proj-other' })),
      },
      targets: { project },
    }), { ...categorize, projectId: 'proj-1' })
    expect(differentProject.blockers.map(b => b.code)).not.toContain('NO_CATEGORY_CHANGE')
    expect(differentProject.ready).toBe(true)
  })

  it('blocks a truncated snapshot and keeps after-values at before-values', () => {
    const result = simulateReviewDecision(makeSnapshot({
      truncated: true,
      warning: 'Only the first 10,000 bank records are shown. Narrow the period or accounts.',
    }), categorize)
    expect(result.ready).toBe(false)
    expect(result.blockers[0]).toEqual({
      code: 'TRUNCATED',
      message: 'Only the first 10,000 bank records are shown. Narrow the period or accounts.',
    })
    expect(result.ruleCheck).toBeNull()
    expect(result.warnings).toEqual([])
    expect(result.decisionCountsAfter).toEqual(result.decisionCountsBefore)
    expect(result.liveStatusAfter).toBe(result.liveStatusBefore)
    expect(result.canCompleteAfter).toBe(false)
  })

  it('throws a generic error when categorize targets are unresolved', () => {
    expect(() => simulateReviewDecision(
      makeSnapshot({ targets: { category: null } }), categorize,
    )).toThrow()
    expect(() => simulateReviewDecision(
      makeSnapshot({ targets: { project: null } }),
      { ...categorize, projectId: 'proj-1' },
    )).toThrow()
  })
})

describe('simulateReviewDecision · rule summary', () => {
  const withWinners = (winners: RuleWinner[], over = {}) => makeSnapshot({
    ruleWinners: winners,
    activeRuleCount: 3,
    ...over,
  })

  it('reports an aligned winner without warnings', () => {
    const result = simulateReviewDecision(
      withWinners([winner({ transactionIds: ['r-1', 'r-2'] })]), categorize,
    )
    expect(result.ruleCheck).toEqual({
      status: 'checked', activeRuleCount: 3, evaluatedCount: 2,
      matchedCount: 2, alignedCount: 2, conflictCount: 0,
      conflicts: [], conflictsTruncated: false,
    })
    expect(result.warnings).toEqual([])
    expect(result.ready).toBe(true)
  })

  it('flags category conflicts including a null-category winner, without blocking', () => {
    const result = simulateReviewDecision(
      withWinners([winner({ categoryId: null, categoryName: null })]), categorize,
    )
    expect(result.ready).toBe(true)
    expect(result.ruleCheck).toMatchObject({ matchedCount: 1, alignedCount: 0, conflictCount: 1 })
    expect(result.ruleCheck?.conflicts[0]?.conflictKinds).toEqual(['category'])
    expect(result.warnings.map(w => w.code)).toEqual(['RULE_CONFLICTS_PRESENT'])
    expect(result.warnings[0].message).toContain('Coffee rule')
  })

  it('flags project conflicts only in set mode', () => {
    const projectWinner = winner({
      setsProject: true, projectId: 'proj-other', projectName: 'Other',
    })
    const categoryOnly = simulateReviewDecision(withWinners([projectWinner]), categorize)
    expect(categoryOnly.ruleCheck).toMatchObject({ matchedCount: 1, alignedCount: 1, conflictCount: 0 })

    const setMode = simulateReviewDecision(
      withWinners([projectWinner], { targets: { project } }),
      { ...categorize, projectId: 'proj-1' },
    )
    expect(setMode.ruleCheck?.conflicts[0]?.conflictKinds).toEqual(['project'])
    expect(setMode.ruleCheck).toMatchObject({ conflictCount: 1, alignedCount: 0 })
  })

  it('flags payee-only winners as conflicts', () => {
    const result = simulateReviewDecision(
      withWinners([winner({ setsPayee: true })]), categorize,
    )
    expect(result.ruleCheck?.conflicts[0]?.conflictKinds).toEqual(['payee'])
    expect(result.ready).toBe(true)
  })

  it('counts partial winners and ignores winner ids outside the item', () => {
    const partial = simulateReviewDecision(
      withWinners([winner({ transactionIds: ['foreign', 'r-2'] })]), categorize,
    )
    expect(partial.ruleCheck).toMatchObject({ evaluatedCount: 2, matchedCount: 1 })

    const foreignOnly = simulateReviewDecision(
      withWinners([winner({ transactionIds: ['foreign'], categoryId: 'cat-other' })]), categorize,
    )
    expect(foreignOnly.ruleCheck).toMatchObject({
      matchedCount: 0, alignedCount: 0, conflictCount: 0, conflicts: [],
    })
    expect(foreignOnly.warnings).toEqual([])
  })

  it('caps conflicts at 50 rules and flags truncation', () => {
    const rows = Array.from({ length: 51 }, (_, i) =>
      makeRow({ id: `r-${i + 1}`, amount: '-1.00', assignmentUndecided: false }))
    const winners = rows.map((row, i) => winner({
      ruleId: `rule-${i + 1}`, ruleName: `Rule ${i + 1}`, priority: i + 1,
      categoryId: 'cat-other', categoryName: 'Other', transactionIds: [row.id],
    }))
    const result = simulateReviewDecision(makeSnapshot({
      item: { entryCount: 51, totalAmount: '-51.00', rows },
      ruleWinners: winners, activeRuleCount: 51,
    }), categorize)
    expect(result.ruleCheck?.conflictCount).toBe(51)
    expect(result.ruleCheck?.conflicts).toHaveLength(50)
    expect(result.ruleCheck?.conflictsTruncated).toBe(true)
    expect(result.ready).toBe(true)
  })

  it('warns by cause when winners are null: disabled vs too large', () => {
    const disabled = simulateReviewDecision(makeSnapshot(), categorize)
    expect(disabled.ruleCheck).toBeNull()
    expect(disabled.warnings.map(w => w.code)).toEqual(['RULE_CHECK_DISABLED'])
  })
})

describe('simulateReviewDecision · preview hash', () => {
  it('is deterministic for equal snapshots and matches the hex shape', () => {
    const a = simulateReviewDecision(makeSnapshot(), categorize)
    const b = simulateReviewDecision(makeSnapshot(), categorize)
    expect(a.previewHash).toMatch(/^[0-9a-f]{64}$/)
    expect(b.previewHash).toBe(a.previewHash)
  })

  it('changes with target, item version, blockers, counts and rule summary', () => {
    const base = simulateReviewDecision(makeSnapshot(), categorize).previewHash
    const renamed = simulateReviewDecision(makeSnapshot({
      targets: { category: { id: 'cat-1', name: 'Groceries' } },
    }), categorize).previewHash
    const newVersion = simulateReviewDecision(makeSnapshot({
      item: { itemVersion: 'v-2' },
    }), categorize).previewHash
    const blocked = simulateReviewDecision(makeSnapshot({
      item: {
        rows: [makeRow({ id: 'r-1', locked: true }), makeRow({ id: 'r-2' })],
      },
    }), categorize).previewHash
    const otherCounts = simulateReviewDecision(makeSnapshot({
      decisionCounts: { open: 5, deferred: 0, dismissed: 0, unresolved: 5 },
    }), categorize).previewHash
    const withRules = simulateReviewDecision(makeSnapshot({
      ruleWinners: [winner()], activeRuleCount: 1,
    }), categorize).previewHash
    for (const hash of [renamed, newVersion, blocked, otherCounts, withRules]) {
      expect(hash).not.toBe(base)
    }
  })

  it('binds blocked rows beyond the 50-row display cap', () => {
    const build = (blockedBeyondCap: boolean) => {
      const rows = Array.from({ length: 60 }, (_, i) => makeRow({
        id: `r-${i + 1}`, amount: '-1.00',
        locked: i < 50 || blockedBeyondCap,
      }))
      return simulateReviewDecision(makeSnapshot({
        item: { entryCount: 60, totalAmount: '-60.00', rows },
      }), categorize)
    }
    const a = build(false)
    const b = build(true)
    expect(a.blockedRows).toEqual(b.blockedRows)
    expect(a.previewHash).not.toBe(b.previewHash)
  })
})
