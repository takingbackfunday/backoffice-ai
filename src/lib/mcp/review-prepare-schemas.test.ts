import { describe, expect, it } from 'vitest'
import { z } from 'zod/v4'
import {
  previewReviewCategorizeOutputSchema,
  previewReviewDecisionOutputSchema,
  previewReviewDecisionSchema,
  previewReviewDispositionOutputSchema,
} from './review-prepare-schemas'

const stamp = '2026-12-24T10:00:00.000Z'
const hash = 'a'.repeat(64)
// Built dynamically so the rejected legacy alias never appears as a literal.
const legacyProjectAlias = `work${'space'}Id`

const view = {
  reviewId: 'rev-1',
  preparedVersion: 'prepared-v1',
  readVersion: 'read-v1',
  evaluatedAt: stamp,
  truncated: false,
  warning: null,
}

const counts = { open: 2, deferred: 1, dismissed: 1, unresolved: 3 }
const countsAfter = { open: 1, deferred: 1, dismissed: 1, unresolved: 2 }

const handoff = {
  available: true,
  reviewPath: '/review/rev-1?item=group%3Aabc',
  appUrl: 'https://backoffice.cv/review/rev-1',
}

const decision = {
  itemType: 'CATEGORY_GROUP',
  itemKey: 'group:abc',
  itemVersion: 'item-v1',
  label: 'category group · Coffee Shop · 2 entries',
  reason: 'Same payee or similar description.',
  disposition: 'OPEN',
  entryCount: 2,
  totalAmount: '-50.00',
  currency: 'USD',
  handoff,
}

const tail = {
  ready: true,
  blockers: [],
  warnings: [],
  decisionCountsBefore: counts,
  decisionCountsAfter: countsAfter,
  liveStatusBefore: 'IN_PROGRESS',
  liveStatusAfter: 'IN_PROGRESS',
  canCompleteBefore: false,
  canCompleteAfter: false,
  previewHash: hash,
}

const dispositionOutput = {
  ...view,
  action: { kind: 'SET_DISPOSITION', disposition: 'DEFERRED' },
  item: decision,
  before: { disposition: 'OPEN' },
  after: { disposition: 'DEFERRED' },
  ...tail,
}

function categorizeOutput(overrides: Record<string, unknown> = {}) {
  return {
    ...view,
    action: {
      kind: 'CATEGORIZE',
      targetCategoryId: 'cat-1',
      targetCategoryName: 'Food',
      projectId: null,
      targetProjectName: null,
    },
    item: decision,
    entryCount: 2,
    eligibleCount: 2,
    blockedCount: 0,
    excludedCount: 0,
    currency: 'USD',
    totalAmount: '-50.00',
    eligibleTotalAmount: '-50.00',
    blockedRows: [],
    blockedRowsTruncated: false,
    beforeCategories: [{ categoryId: null, categoryName: null, count: 2 }],
    assignment: { mode: 'unchanged' },
    undecidedAssignmentCount: 1,
    ruleCheck: null,
    ...tail,
    ...overrides,
  }
}

const checkedRuleCheck = {
  status: 'checked',
  activeRuleCount: 3,
  evaluatedCount: 2,
  matchedCount: 1,
  alignedCount: 0,
  conflictCount: 1,
  conflicts: [{
    ruleId: 'rule-1', ruleName: 'Coffee rule', priority: 10,
    categoryId: 'cat-other', categoryName: 'Other',
    setsProject: false, projectId: null, projectName: null,
    setsPayee: false, count: 1, conflictKinds: ['category'],
  }],
  conflictsTruncated: false,
}

const validInput = {
  reviewId: 'rev-1',
  itemType: 'CATEGORY_GROUP',
  itemKey: 'group:abc',
  itemVersion: 'item-v1',
  action: { kind: 'SET_DISPOSITION', disposition: 'DEFERRED' },
}

describe('previewReviewDecisionSchema (input)', () => {
  it('accepts disposition and categorize actions, with or without a project', () => {
    expect(previewReviewDecisionSchema.parse(validInput)).toEqual(validInput)
    const categoryOnly = {
      ...validInput,
      action: { kind: 'CATEGORIZE', targetCategoryId: 'cat-1' },
    }
    expect(previewReviewDecisionSchema.parse(categoryOnly)).toEqual(categoryOnly)
    const withProject = {
      ...validInput,
      action: { kind: 'CATEGORIZE', targetCategoryId: 'cat-1', projectId: 'proj-1' },
    }
    expect(previewReviewDecisionSchema.parse(withProject)).toEqual(withProject)
    for (const itemType of [
      'OVERLAP_AMBIGUOUS', 'RENT_CREDIT_EXCEPTION', 'CATEGORY_GROUP', 'OUTLIER_TX', 'UNDECIDED_ASSIGNMENT',
    ]) {
      expect(previewReviewDecisionSchema.safeParse({ ...validInput, itemType }).success, itemType).toBe(true)
    }
  })

  it('rejects subsets, batches, the legacy project alias, null project, RESOLVED and unknown kinds', () => {
    const rejected: unknown[] = [
      { ...validInput, selectedTransactionIds: ['r-1'] },
      { ...validInput, refs: [validInput] },
      { ...validInput, [legacyProjectAlias]: 'proj-1' },
      { ...validInput, action: { kind: 'CATEGORIZE', targetCategoryId: 'cat-1', projectId: null } },
      { ...validInput, action: { kind: 'CATEGORIZE', targetCategoryId: 'cat-1', [legacyProjectAlias]: 'proj-1' } },
      { ...validInput, action: { kind: 'SET_DISPOSITION', disposition: 'RESOLVED' } },
      { ...validInput, action: { kind: 'ASSIGN', projectId: 'proj-1' } },
      { ...validInput, action: { kind: 'RENT_CREDIT' } },
      { ...validInput, action: { kind: 'SET_DISPOSITION', disposition: 'OPEN', targetCategoryId: 'cat-1' } },
      { ...validInput, readVersion: 'read-v1' },
    ]
    for (const input of rejected) {
      expect(previewReviewDecisionSchema.safeParse(input).success, JSON.stringify(input)).toBe(false)
    }
  })

  it('rejects commit-only fields (confirmed, idempotencyKey, offerRule) at the top level and inside the action', () => {
    // These belong to the future commit tool, never to the read-only preview:
    // the strict input schema must reject them wherever a caller puts them.
    const commitOnlyFields: Record<string, unknown> = {
      confirmed: true,
      idempotencyKey: 'commit-key-1',
      offerRule: { keyword: 'Coffee Shop', excludedIds: ['r-1'] },
    }
    const categorizeBase = {
      ...validInput,
      action: { kind: 'CATEGORIZE', targetCategoryId: 'cat-1' },
    }
    // Guard against a vacuous rejection: both bases parse without the fields.
    expect(previewReviewDecisionSchema.safeParse(validInput).success).toBe(true)
    expect(previewReviewDecisionSchema.safeParse(categorizeBase).success).toBe(true)
    for (const [field, value] of Object.entries(commitOnlyFields)) {
      expect(
        previewReviewDecisionSchema.safeParse({ ...validInput, [field]: value }).success,
        `top-level ${field} (SET_DISPOSITION)`,
      ).toBe(false)
      expect(
        previewReviewDecisionSchema.safeParse({
          ...validInput, action: { ...validInput.action, [field]: value },
        }).success,
        `action.${field} (SET_DISPOSITION)`,
      ).toBe(false)
      expect(
        previewReviewDecisionSchema.safeParse({ ...categorizeBase, [field]: value }).success,
        `top-level ${field} (CATEGORIZE)`,
      ).toBe(false)
      expect(
        previewReviewDecisionSchema.safeParse({
          ...categorizeBase, action: { ...categorizeBase.action, [field]: value },
        }).success,
        `action.${field} (CATEGORIZE)`,
      ).toBe(false)
    }
    // The whole commit payload shape is rejected too, not just single fields.
    expect(previewReviewDecisionSchema.safeParse({
      ...categorizeBase, ...commitOnlyFields,
    }).success).toBe(false)
    expect(previewReviewDecisionSchema.safeParse({
      ...categorizeBase,
      action: { ...categorizeBase.action, ...commitOnlyFields },
    }).success).toBe(false)
  })

  it('requires the full flat Ref within the domain id bounds', () => {
    expect(previewReviewDecisionSchema.safeParse({ ...validInput, reviewId: '' }).success).toBe(false)
    expect(previewReviewDecisionSchema.safeParse({ ...validInput, itemKey: 'k'.repeat(201) }).success).toBe(false)
    expect(previewReviewDecisionSchema.safeParse({ ...validInput, itemType: 'GROUP' }).success).toBe(false)
    const { itemVersion: droppedVersion, ...withoutVersion } = validInput
    expect(droppedVersion).toBe('item-v1')
    expect(previewReviewDecisionSchema.safeParse(withoutVersion).success).toBe(false)
    expect(previewReviewDecisionSchema.safeParse({
      ...validInput, action: { kind: 'CATEGORIZE', targetCategoryId: '' },
    }).success).toBe(false)
  })
})

describe('preview output schemas', () => {
  it('accepts both branches through the union and the named branch schemas', () => {
    expect(previewReviewDispositionOutputSchema.parse(dispositionOutput)).toEqual(dispositionOutput)
    expect(previewReviewCategorizeOutputSchema.parse(categorizeOutput())).toEqual(categorizeOutput())
    expect(previewReviewDecisionOutputSchema.parse(dispositionOutput)).toEqual(dispositionOutput)
    expect(previewReviewDecisionOutputSchema.parse(categorizeOutput())).toEqual(categorizeOutput())
    expect(previewReviewDecisionOutputSchema.parse(categorizeOutput({
      ruleCheck: checkedRuleCheck,
      warnings: [{ code: 'RULE_CONFLICTS_PRESENT', message: '1 matched entry differs.' }],
    }))).toBeTruthy()
  })

  it('accepts a set-mode categorize payload whose echo matches the assignment', () => {
    const output = categorizeOutput({
      action: {
        kind: 'CATEGORIZE', targetCategoryId: 'cat-1', targetCategoryName: 'Food',
        projectId: 'proj-1', targetProjectName: 'Client A',
      },
      assignment: {
        mode: 'set', projectId: 'proj-1', projectName: 'Client A', projectRole: 'STANDARD',
        reassignCount: 1, pendingSuggestionCount: 0,
        closeImpact: [{ closeId: 'close-1', taxYear: 2026 }],
      },
      undecidedAssignmentCount: 0,
    })
    expect(previewReviewCategorizeOutputSchema.parse(output)).toEqual(output)
  })

  it('rejects categorize fields that disagree with the item projection', () => {
    expect(previewReviewCategorizeOutputSchema.safeParse(categorizeOutput({ entryCount: 3 })).success).toBe(false)
    expect(previewReviewCategorizeOutputSchema.safeParse(categorizeOutput({ currency: 'EUR' })).success).toBe(false)
    expect(previewReviewCategorizeOutputSchema.safeParse(categorizeOutput({ totalAmount: '-40.00' })).success).toBe(false)
  })

  it('rejects assignment and action echo mismatches', () => {
    // Set assignment with a null action project.
    expect(previewReviewCategorizeOutputSchema.safeParse(categorizeOutput({
      assignment: {
        mode: 'set', projectId: 'proj-1', projectName: 'Client A', projectRole: 'STANDARD',
        reassignCount: 0, pendingSuggestionCount: 0, closeImpact: [],
      },
    })).success).toBe(false)
    // Unchanged assignment with a non-null action project.
    expect(previewReviewCategorizeOutputSchema.safeParse(categorizeOutput({
      action: {
        kind: 'CATEGORIZE', targetCategoryId: 'cat-1', targetCategoryName: 'Food',
        projectId: 'proj-1', targetProjectName: 'Client A',
      },
    })).success).toBe(false)
  })

  it('rejects broken blocked-row, rule-count and truncation arithmetic', () => {
    const oneBlocked = [{ id: 'r-1', reason: 'Locked period' }]
    // Flag disagrees with blockedCount vs listed rows.
    expect(previewReviewCategorizeOutputSchema.safeParse(categorizeOutput({
      blockedCount: 2, blockedRows: oneBlocked, blockedRowsTruncated: false,
    })).success).toBe(false)
    expect(previewReviewCategorizeOutputSchema.safeParse(categorizeOutput({
      blockedCount: 1, blockedRows: oneBlocked, blockedRowsTruncated: true,
    })).success).toBe(false)
    // Rule counts must add up and evaluate the whole item.
    expect(previewReviewCategorizeOutputSchema.safeParse(categorizeOutput({
      ruleCheck: { ...checkedRuleCheck, matchedCount: 2 },
    })).success).toBe(false)
    expect(previewReviewCategorizeOutputSchema.safeParse(categorizeOutput({
      ruleCheck: { ...checkedRuleCheck, evaluatedCount: 1 },
    })).success).toBe(false)
    // Truncation flag must reflect listed conflicts vs conflictCount.
    expect(previewReviewCategorizeOutputSchema.safeParse(categorizeOutput({
      ruleCheck: { ...checkedRuleCheck, conflicts: [], conflictsTruncated: false },
    })).success).toBe(false)
  })

  it('rejects over-cap lists, nonzero exclusions and malformed hashes', () => {
    const manyBlocked = Array.from({ length: 51 }, (_, i) => ({ id: `r-${i + 1}`, reason: 'Locked period' }))
    expect(previewReviewCategorizeOutputSchema.safeParse(categorizeOutput({
      blockedCount: 51, blockedRows: manyBlocked, blockedRowsTruncated: false,
    })).success).toBe(false)
    expect(previewReviewCategorizeOutputSchema.safeParse(categorizeOutput({
      excludedCount: 1,
    })).success).toBe(false)
    expect(previewReviewDispositionOutputSchema.safeParse({
      ...dispositionOutput, previewHash: 'not-hex',
    }).success).toBe(false)
    expect(previewReviewDispositionOutputSchema.safeParse({
      ...dispositionOutput, previewHash: 'A'.repeat(64),
    }).success).toBe(false)
  })

  it('rejects unknown fields and cross-branch fields on both branches', () => {
    expect(previewReviewDispositionOutputSchema.safeParse({
      ...dispositionOutput, entryCount: 2,
    }).success).toBe(false)
    expect(previewReviewCategorizeOutputSchema.safeParse(categorizeOutput({
      before: { disposition: 'OPEN' },
    })).success).toBe(false)
    expect(previewReviewDispositionOutputSchema.safeParse({
      ...dispositionOutput, blockers: [{ code: 'RESOLVED', message: 'x' }],
    }).success).toBe(false)
    expect(previewReviewDispositionOutputSchema.safeParse({
      ...dispositionOutput, warnings: [{ code: 'UNKNOWN', message: 'x' }],
    }).success).toBe(false)
  })
})

describe('JSON Schema conversion (MCP registration)', () => {
  it('converts the input and both output branches for input and output modes', () => {
    for (const schema of [
      previewReviewDecisionSchema,
      previewReviewDispositionOutputSchema,
      previewReviewCategorizeOutputSchema,
      previewReviewDecisionOutputSchema,
    ]) {
      expect(z.toJSONSchema(schema, { io: 'input' })).toBeDefined()
      expect(z.toJSONSchema(schema, { io: 'output' })).toBeDefined()
    }
  })
})
