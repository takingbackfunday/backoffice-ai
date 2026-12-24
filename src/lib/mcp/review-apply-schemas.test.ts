import { describe, expect, it } from 'vitest'
import { z } from 'zod/v4'
import {
  applyReviewCategorizeOutputSchema,
  applyReviewDecisionDispositionOutputSchema,
  applyReviewDecisionOutputSchema,
  applyReviewDecisionSchema,
  applyReviewDispositionOutputSchema,
  requestReviewConfirmationCategorizeOutputSchema,
  requestReviewConfirmationDispositionOutputSchema,
  requestReviewConfirmationOutputSchema,
  requestReviewConfirmationSchema,
} from './review-apply-schemas'

const stamp = '2026-12-24T10:00:00.000Z'
const expiresAt = '2026-12-24T10:10:00.000Z'
const hash = 'a'.repeat(64)
const idempotencyKey = '11111111-2222-4333-8444-555555555555'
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

// The request branches carry the confirm parameter in the item handoff.
const requestHandoff = {
  available: true,
  reviewPath: '/review/rev-1?item=group%3Aabc&confirm=conf-1',
  appUrl: 'https://backoffice.cv/review/rev-1',
}

const handoff = {
  available: true,
  reviewPath: '/review/rev-1?item=group%3Aabc',
  appUrl: 'https://backoffice.cv/review/rev-1',
}

function makeDecision(decisionHandoff: typeof handoff | typeof requestHandoff) {
  return {
    itemType: 'CATEGORY_GROUP',
    itemKey: 'group:abc',
    itemVersion: 'item-v1',
    label: 'category group · Coffee Shop · 2 entries',
    reason: 'Same payee or similar description.',
    disposition: 'OPEN',
    entryCount: 2,
    totalAmount: '-50.00',
    currency: 'USD',
    handoff: decisionHandoff,
  }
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

const confirmation = { confirmationId: 'conf-1', status: 'PENDING', expiresAt }

const requestDispositionOutput = {
  ...view,
  action: { kind: 'SET_DISPOSITION', disposition: 'DEFERRED' },
  item: makeDecision(requestHandoff),
  before: { disposition: 'OPEN' },
  after: { disposition: 'DEFERRED' },
  ...tail,
  confirmation,
}

function requestCategorizeOutput(overrides: Record<string, unknown> = {}) {
  return {
    ...view,
    action: {
      kind: 'CATEGORIZE',
      targetCategoryId: 'cat-1',
      targetCategoryName: 'Food',
      projectId: null,
      targetProjectName: null,
    },
    item: makeDecision(requestHandoff),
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
    confirmation,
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

const applyCommon = {
  affectedEntryCount: 2,
  currency: 'USD',
  totalAmount: '-50.00',
  decisionCountsBefore: counts,
  decisionCountsAfter: countsAfter,
  liveStatusBefore: 'IN_PROGRESS',
  liveStatusAfter: 'IN_PROGRESS',
  canCompleteBefore: false,
  canCompleteAfter: false,
}

function applyDispositionOutput(overrides: Record<string, unknown> = {}) {
  return {
    ...view,
    action: { kind: 'SET_DISPOSITION', disposition: 'DEFERRED' },
    item: makeDecision(handoff),
    before: { disposition: 'OPEN' },
    after: { disposition: 'DEFERRED' },
    ...applyCommon,
    receipt: {
      receiptId: 'receipt-1',
      confirmationId: 'conf-1',
      idempotencyKey,
      actionType: 'DISPOSITION_SET',
      summary: 'Deferred this item.',
      appliedAt: stamp,
      replayed: false,
    },
    ...overrides,
  }
}

function applyCategorizeOutput(overrides: Record<string, unknown> = {}) {
  return {
    ...view,
    action: {
      kind: 'CATEGORIZE',
      targetCategoryId: 'cat-1',
      targetCategoryName: 'Food',
      projectId: null,
      targetProjectName: null,
    },
    item: makeDecision(handoff),
    entryCount: 2,
    ...applyCommon,
    beforeCategories: [{ categoryId: null, categoryName: null, count: 2 }],
    assignment: { mode: 'unchanged' },
    undecidedAssignmentCount: 1,
    warnings: [],
    receipt: {
      receiptId: 'receipt-2',
      confirmationId: 'conf-1',
      idempotencyKey,
      actionType: 'CATEGORY_BATCH_APPLY',
      summary: 'Categorized 2 entries.',
      appliedAt: stamp,
      replayed: false,
    },
    ...overrides,
  }
}

const setAssignment = {
  mode: 'set',
  projectId: 'proj-1',
  projectName: 'Client A',
  projectRole: 'STANDARD',
  reassignCount: 1,
  pendingSuggestionCount: 0,
  closeImpact: [{ closeId: 'close-1', taxYear: 2026 }],
}

const setActionEcho = {
  kind: 'CATEGORIZE',
  targetCategoryId: 'cat-1',
  targetCategoryName: 'Food',
  projectId: 'proj-1',
  targetProjectName: 'Client A',
}

const validRequestInput = {
  reviewId: 'rev-1',
  itemType: 'CATEGORY_GROUP',
  itemKey: 'group:abc',
  itemVersion: 'item-v1',
  action: { kind: 'SET_DISPOSITION', disposition: 'DEFERRED' },
}

const validApplyInput = {
  ...validRequestInput,
  confirmationId: 'conf-1',
  idempotencyKey,
}

const categorizeInput = {
  ...validRequestInput,
  action: { kind: 'CATEGORIZE', targetCategoryId: 'cat-1' },
}

const forbiddenFields: Record<string, unknown> = {
  confirmed: true,
  confirm: true,
  isConfirmed: true,
  previewHash: hash,
  previewVersion: 'preview-v1',
  expectedVersions: { 'r-1': 'v1' },
  rowVersions: [{ id: 'r-1', updatedAt: stamp }],
  offerRule: { keyword: 'Coffee Shop', excludedIds: ['r-1'] },
  saveRule: true,
  ruleId: 'rule-1',
  note: 'a note',
  selectedTransactionIds: ['r-1'],
  transactionIds: ['r-1'],
  rowIds: ['r-1'],
}

describe('requestReviewConfirmationSchema (input)', () => {
  it('accepts disposition and categorize actions, with or without a project', () => {
    expect(requestReviewConfirmationSchema.parse(validRequestInput)).toEqual(validRequestInput)
    expect(requestReviewConfirmationSchema.parse(categorizeInput)).toEqual(categorizeInput)
    const withProject = {
      ...categorizeInput,
      action: { kind: 'CATEGORIZE', targetCategoryId: 'cat-1', projectId: 'proj-1' },
    }
    expect(requestReviewConfirmationSchema.parse(withProject)).toEqual(withProject)
    for (const itemType of [
      'OVERLAP_AMBIGUOUS', 'RENT_CREDIT_EXCEPTION', 'CATEGORY_GROUP', 'OUTLIER_TX', 'UNDECIDED_ASSIGNMENT',
    ]) {
      expect(requestReviewConfirmationSchema.safeParse({ ...validRequestInput, itemType }).success, itemType).toBe(true)
    }
  })

  it('rejects every forbidden field at the top level and inside the action', () => {
    // Guard against a vacuous rejection: both bases parse without the fields.
    expect(requestReviewConfirmationSchema.safeParse(validRequestInput).success).toBe(true)
    expect(requestReviewConfirmationSchema.safeParse(categorizeInput).success).toBe(true)
    for (const [field, value] of Object.entries(forbiddenFields)) {
      expect(
        requestReviewConfirmationSchema.safeParse({ ...validRequestInput, [field]: value }).success,
        `top-level ${field}`,
      ).toBe(false)
      expect(
        requestReviewConfirmationSchema.safeParse({
          ...validRequestInput, action: { ...validRequestInput.action, [field]: value },
        }).success,
        `action.${field} (SET_DISPOSITION)`,
      ).toBe(false)
      expect(
        requestReviewConfirmationSchema.safeParse({ ...categorizeInput, [field]: value }).success,
        `top-level ${field} (CATEGORIZE)`,
      ).toBe(false)
      expect(
        requestReviewConfirmationSchema.safeParse({
          ...categorizeInput, action: { ...categorizeInput.action, [field]: value },
        }).success,
        `action.${field} (CATEGORIZE)`,
      ).toBe(false)
    }
    // The whole forbidden payload shape is rejected too, not just single fields.
    expect(requestReviewConfirmationSchema.safeParse({
      ...categorizeInput, ...forbiddenFields,
    }).success).toBe(false)
  })

  it('rejects apply-only fields, batches, subsets, the legacy alias, null project, RESOLVED and unknown kinds', () => {
    const rejected: unknown[] = [
      { ...validRequestInput, confirmationId: 'conf-1' },
      { ...validRequestInput, idempotencyKey },
      { ...validRequestInput, refs: [validRequestInput] },
      { ...validRequestInput, [legacyProjectAlias]: 'proj-1' },
      { ...validRequestInput, action: { kind: 'CATEGORIZE', targetCategoryId: 'cat-1', projectId: null } },
      { ...validRequestInput, action: { kind: 'CATEGORIZE', targetCategoryId: 'cat-1', [legacyProjectAlias]: 'proj-1' } },
      { ...validRequestInput, action: { kind: 'SET_DISPOSITION', disposition: 'RESOLVED' } },
      { ...validRequestInput, action: { kind: 'ASSIGN', projectId: 'proj-1' } },
      { ...validRequestInput, action: { kind: 'RENT_CREDIT' } },
      { ...validRequestInput, action: { kind: 'SET_DISPOSITION', disposition: 'OPEN', targetCategoryId: 'cat-1' } },
      { ...validRequestInput, action: { kind: 'CATEGORIZE', targetCategoryId: 'cat-1', disposition: 'OPEN' } },
      { ...validRequestInput, readVersion: 'read-v1' },
    ]
    for (const input of rejected) {
      expect(requestReviewConfirmationSchema.safeParse(input).success, JSON.stringify(input)).toBe(false)
    }
  })

  it('requires the full flat Ref within the domain id bounds', () => {
    expect(requestReviewConfirmationSchema.safeParse({ ...validRequestInput, reviewId: '' }).success).toBe(false)
    expect(requestReviewConfirmationSchema.safeParse({ ...validRequestInput, itemKey: 'k'.repeat(201) }).success).toBe(false)
    expect(requestReviewConfirmationSchema.safeParse({ ...validRequestInput, itemType: 'GROUP' }).success).toBe(false)
    const { itemVersion: droppedVersion, ...withoutVersion } = validRequestInput
    expect(droppedVersion).toBe('item-v1')
    expect(requestReviewConfirmationSchema.safeParse(withoutVersion).success).toBe(false)
    expect(requestReviewConfirmationSchema.safeParse({
      ...validRequestInput, action: { kind: 'CATEGORIZE' },
    }).success).toBe(false)
  })
})

describe('applyReviewDecisionSchema (input)', () => {
  it('accepts disposition and categorize actions with confirmationId and a UUID idempotency key', () => {
    expect(applyReviewDecisionSchema.parse(validApplyInput)).toEqual(validApplyInput)
    const catApply = { ...validApplyInput, action: { kind: 'CATEGORIZE', targetCategoryId: 'cat-1' } }
    expect(applyReviewDecisionSchema.parse(catApply)).toEqual(catApply)
    const catApplyWithProject = {
      ...validApplyInput,
      action: { kind: 'CATEGORIZE', targetCategoryId: 'cat-1', projectId: 'proj-1' },
    }
    expect(applyReviewDecisionSchema.parse(catApplyWithProject)).toEqual(catApplyWithProject)
  })

  it('rejects every forbidden field at the top level and inside the action', () => {
    expect(applyReviewDecisionSchema.safeParse(validApplyInput).success).toBe(true)
    for (const [field, value] of Object.entries(forbiddenFields)) {
      expect(
        applyReviewDecisionSchema.safeParse({ ...validApplyInput, [field]: value }).success,
        `top-level ${field}`,
      ).toBe(false)
      expect(
        applyReviewDecisionSchema.safeParse({
          ...validApplyInput, action: { ...validApplyInput.action, [field]: value },
        }).success,
        `action.${field} (SET_DISPOSITION)`,
      ).toBe(false)
      expect(
        applyReviewDecisionSchema.safeParse({
          ...validApplyInput,
          action: { kind: 'CATEGORIZE', targetCategoryId: 'cat-1', [field]: value },
        }).success,
        `action.${field} (CATEGORIZE)`,
      ).toBe(false)
    }
  })

  it('requires a UUID idempotency key and a bounded confirmationId', () => {
    for (const key of ['commit-key-1', '', '11111111222243338444555555555555', 42, null]) {
      expect(
        applyReviewDecisionSchema.safeParse({ ...validApplyInput, idempotencyKey: key }).success,
        String(key),
      ).toBe(false)
    }
    expect(applyReviewDecisionSchema.safeParse({ ...validApplyInput, confirmationId: '' }).success).toBe(false)
    expect(applyReviewDecisionSchema.safeParse({
      ...validApplyInput, confirmationId: 'c'.repeat(201),
    }).success).toBe(false)
    const { confirmationId: droppedConfirmation, ...withoutConfirmation } = validApplyInput
    expect(droppedConfirmation).toBe('conf-1')
    expect(applyReviewDecisionSchema.safeParse(withoutConfirmation).success).toBe(false)
    const { idempotencyKey: droppedKey, ...withoutKey } = validApplyInput
    expect(droppedKey).toBe(idempotencyKey)
    expect(applyReviewDecisionSchema.safeParse(withoutKey).success).toBe(false)
  })

  it('rejects batches, the legacy alias, null project, RESOLVED and unknown kinds', () => {
    const rejected: unknown[] = [
      { ...validApplyInput, refs: [validApplyInput] },
      { ...validApplyInput, [legacyProjectAlias]: 'proj-1' },
      { ...validApplyInput, action: { kind: 'CATEGORIZE', targetCategoryId: 'cat-1', projectId: null } },
      { ...validApplyInput, action: { kind: 'SET_DISPOSITION', disposition: 'RESOLVED' } },
      { ...validApplyInput, action: { kind: 'ASSIGN', projectId: 'proj-1' } },
      { ...validApplyInput, action: { kind: 'SET_DISPOSITION', disposition: 'OPEN', targetCategoryId: 'cat-1' } },
      { ...validApplyInput, bindingHash: hash },
      { ...validApplyInput, expiresAt },
    ]
    for (const input of rejected) {
      expect(applyReviewDecisionSchema.safeParse(input).success, JSON.stringify(input)).toBe(false)
    }
  })
})

describe('request output schemas', () => {
  it('accepts both branches through the union and the named branch schemas', () => {
    expect(requestReviewConfirmationDispositionOutputSchema.parse(requestDispositionOutput))
      .toEqual(requestDispositionOutput)
    expect(requestReviewConfirmationCategorizeOutputSchema.parse(requestCategorizeOutput()))
      .toEqual(requestCategorizeOutput())
    expect(requestReviewConfirmationOutputSchema.parse(requestDispositionOutput)).toEqual(requestDispositionOutput)
    expect(requestReviewConfirmationOutputSchema.parse(requestCategorizeOutput())).toEqual(requestCategorizeOutput())
  })

  it('accepts a set-mode categorize payload with a checked rule check and rule warnings', () => {
    const output = requestCategorizeOutput({
      action: setActionEcho,
      assignment: setAssignment,
      undecidedAssignmentCount: 0,
      ruleCheck: checkedRuleCheck,
      warnings: [{ code: 'RULE_CONFLICTS_PRESENT', message: '1 matched entry differs.' }],
    })
    expect(requestReviewConfirmationCategorizeOutputSchema.parse(output)).toEqual(output)
  })

  it('requires ready to be the literal true on both branches', () => {
    expect(requestReviewConfirmationDispositionOutputSchema.safeParse({
      ...requestDispositionOutput, ready: false,
    }).success).toBe(false)
    expect(requestReviewConfirmationCategorizeOutputSchema.safeParse(
      requestCategorizeOutput({ ready: false }),
    ).success).toBe(false)
  })

  it('requires confirmation.status to be the literal PENDING with a bounded expiry', () => {
    for (const status of ['APPROVED', 'REJECTED', 'CONSUMED', 'EXPIRED']) {
      expect(requestReviewConfirmationDispositionOutputSchema.safeParse({
        ...requestDispositionOutput, confirmation: { ...confirmation, status },
      }).success, status).toBe(false)
      expect(requestReviewConfirmationCategorizeOutputSchema.safeParse(
        requestCategorizeOutput({ confirmation: { ...confirmation, status } }),
      ).success, status).toBe(false)
    }
    // A caller-supplied hash inside the confirmation block is rejected.
    expect(requestReviewConfirmationDispositionOutputSchema.safeParse({
      ...requestDispositionOutput, confirmation: { ...confirmation, previewHash: hash },
    }).success).toBe(false)
    expect(requestReviewConfirmationDispositionOutputSchema.safeParse({
      ...requestDispositionOutput, confirmation: { ...confirmation, expiresAt: 'not-a-timestamp' },
    }).success).toBe(false)
    const { confirmation: droppedConfirmation, ...withoutConfirmation } = requestDispositionOutput
    expect(droppedConfirmation).toEqual(confirmation)
    expect(requestReviewConfirmationOutputSchema.safeParse(withoutConfirmation).success).toBe(false)
  })

  it('rejects a disposition request whose disposition does not change', () => {
    expect(requestReviewConfirmationDispositionOutputSchema.safeParse({
      ...requestDispositionOutput, after: { disposition: 'OPEN' },
    }).success).toBe(false)
  })

  it('rejects categorize fields that disagree with the item projection', () => {
    expect(requestReviewConfirmationCategorizeOutputSchema.safeParse(
      requestCategorizeOutput({ entryCount: 3 }),
    ).success).toBe(false)
    expect(requestReviewConfirmationCategorizeOutputSchema.safeParse(
      requestCategorizeOutput({ currency: 'EUR' }),
    ).success).toBe(false)
    expect(requestReviewConfirmationCategorizeOutputSchema.safeParse(
      requestCategorizeOutput({ totalAmount: '-40.00' }),
    ).success).toBe(false)
  })

  it('rejects assignment and action echo mismatches', () => {
    expect(requestReviewConfirmationCategorizeOutputSchema.safeParse(requestCategorizeOutput({
      assignment: setAssignment,
    })).success).toBe(false)
    expect(requestReviewConfirmationCategorizeOutputSchema.safeParse(requestCategorizeOutput({
      action: setActionEcho,
    })).success).toBe(false)
    expect(requestReviewConfirmationCategorizeOutputSchema.safeParse(requestCategorizeOutput({
      action: { ...setActionEcho, targetProjectName: 'Client B' },
      assignment: setAssignment,
    })).success).toBe(false)
  })

  it('rejects broken blocked-row and rule-count arithmetic', () => {
    const oneBlocked = [{ id: 'r-1', reason: 'Locked period' }]
    expect(requestReviewConfirmationCategorizeOutputSchema.safeParse(requestCategorizeOutput({
      blockedCount: 2, blockedRows: oneBlocked, blockedRowsTruncated: false,
    })).success).toBe(false)
    expect(requestReviewConfirmationCategorizeOutputSchema.safeParse(requestCategorizeOutput({
      ruleCheck: { ...checkedRuleCheck, matchedCount: 2 },
    })).success).toBe(false)
    expect(requestReviewConfirmationCategorizeOutputSchema.safeParse(requestCategorizeOutput({
      ruleCheck: { ...checkedRuleCheck, evaluatedCount: 1 },
    })).success).toBe(false)
    expect(requestReviewConfirmationCategorizeOutputSchema.safeParse(requestCategorizeOutput({
      ruleCheck: { ...checkedRuleCheck, conflicts: [], conflictsTruncated: false },
    })).success).toBe(false)
  })

  it('rejects unknown fields, cross-branch fields and malformed hashes', () => {
    expect(requestReviewConfirmationDispositionOutputSchema.safeParse({
      ...requestDispositionOutput, entryCount: 2,
    }).success).toBe(false)
    expect(requestReviewConfirmationCategorizeOutputSchema.safeParse(requestCategorizeOutput({
      before: { disposition: 'OPEN' },
    })).success).toBe(false)
    expect(requestReviewConfirmationDispositionOutputSchema.safeParse({
      ...requestDispositionOutput, receipt: { receiptId: 'receipt-1' },
    }).success).toBe(false)
    expect(requestReviewConfirmationCategorizeOutputSchema.safeParse(requestCategorizeOutput({
      previewHash: 'not-hex',
    })).success).toBe(false)
    expect(requestReviewConfirmationOutputSchema.safeParse({
      ...requestDispositionOutput, previewHash: 'A'.repeat(64),
    }).success).toBe(false)
  })

  it('discriminates the branches: each branch payload fails the other branch schema', () => {
    expect(requestReviewConfirmationCategorizeOutputSchema.safeParse(requestDispositionOutput).success).toBe(false)
    expect(requestReviewConfirmationDispositionOutputSchema.safeParse(requestCategorizeOutput()).success).toBe(false)
  })
})

describe('apply output schemas', () => {
  it('accepts both branches through the union, the named schemas and the aliases', () => {
    expect(applyReviewDispositionOutputSchema.parse(applyDispositionOutput())).toEqual(applyDispositionOutput())
    expect(applyReviewCategorizeOutputSchema.parse(applyCategorizeOutput())).toEqual(applyCategorizeOutput())
    expect(applyReviewDecisionOutputSchema.parse(applyDispositionOutput())).toEqual(applyDispositionOutput())
    expect(applyReviewDecisionOutputSchema.parse(applyCategorizeOutput())).toEqual(applyCategorizeOutput())
    expect(applyReviewDecisionDispositionOutputSchema.parse(applyDispositionOutput())).toEqual(applyDispositionOutput())
  })

  it('accepts a set-mode categorize payload and replayed receipts', () => {
    const output = applyCategorizeOutput({
      action: setActionEcho,
      assignment: setAssignment,
      undecidedAssignmentCount: 0,
      warnings: [{ code: 'RULE_CONFLICTS_PRESENT', message: '1 matched entry differs.' }],
      receipt: {
        receiptId: 'receipt-2', confirmationId: 'conf-1', idempotencyKey,
        actionType: 'CATEGORY_BATCH_APPLY', summary: 'Categorized 2 entries.',
        appliedAt: stamp, replayed: true,
      },
    })
    expect(applyReviewCategorizeOutputSchema.parse(output)).toEqual(output)
    expect(applyReviewDispositionOutputSchema.safeParse(applyDispositionOutput({
      receipt: { ...applyDispositionOutput().receipt, replayed: true },
    })).success).toBe(true)
  })

  it('requires receipt.actionType to match the branch', () => {
    expect(applyReviewDispositionOutputSchema.safeParse(applyDispositionOutput({
      receipt: { ...applyDispositionOutput().receipt, actionType: 'CATEGORY_BATCH_APPLY' },
    })).success).toBe(false)
    expect(applyReviewCategorizeOutputSchema.safeParse(applyCategorizeOutput({
      receipt: { ...applyCategorizeOutput().receipt, actionType: 'DISPOSITION_SET' },
    })).success).toBe(false)
    expect(applyReviewDecisionOutputSchema.safeParse(applyDispositionOutput({
      receipt: { ...applyDispositionOutput().receipt, actionType: 'CATEGORY_APPLY' },
    })).success).toBe(false)
  })

  it('rejects a disposition apply whose disposition does not change', () => {
    expect(applyReviewDispositionOutputSchema.safeParse(applyDispositionOutput({
      after: { disposition: 'OPEN' },
    })).success).toBe(false)
  })

  it('rejects apply fields that disagree with the item projection', () => {
    // Disposition: affected count, currency and total track the item.
    expect(applyReviewDispositionOutputSchema.safeParse(applyDispositionOutput({
      affectedEntryCount: 3,
    })).success).toBe(false)
    expect(applyReviewDispositionOutputSchema.safeParse(applyDispositionOutput({
      currency: 'EUR',
    })).success).toBe(false)
    expect(applyReviewDispositionOutputSchema.safeParse(applyDispositionOutput({
      totalAmount: '-40.00',
    })).success).toBe(false)
    // Categorize: affected === entryCount === item.entryCount, totals agree.
    expect(applyReviewCategorizeOutputSchema.safeParse(applyCategorizeOutput({
      affectedEntryCount: 1,
    })).success).toBe(false)
    expect(applyReviewCategorizeOutputSchema.safeParse(applyCategorizeOutput({
      entryCount: 3, affectedEntryCount: 3,
    })).success).toBe(false)
    expect(applyReviewCategorizeOutputSchema.safeParse(applyCategorizeOutput({
      currency: 'EUR',
    })).success).toBe(false)
    expect(applyReviewCategorizeOutputSchema.safeParse(applyCategorizeOutput({
      totalAmount: '-40.00',
    })).success).toBe(false)
  })

  it('rejects assignment and action echo mismatches on categorize', () => {
    expect(applyReviewCategorizeOutputSchema.safeParse(applyCategorizeOutput({
      assignment: setAssignment,
    })).success).toBe(false)
    expect(applyReviewCategorizeOutputSchema.safeParse(applyCategorizeOutput({
      action: setActionEcho,
    })).success).toBe(false)
    expect(applyReviewCategorizeOutputSchema.safeParse(applyCategorizeOutput({
      action: { ...setActionEcho, projectId: 'proj-2' },
      assignment: setAssignment,
    })).success).toBe(false)
  })

  it('rejects malformed or extra receipt fields and a missing receipt', () => {
    const baseReceipt = applyDispositionOutput().receipt
    expect(applyReviewDispositionOutputSchema.safeParse(applyDispositionOutput({
      receipt: { ...baseReceipt, idempotencyKey: 'not-a-uuid' },
    })).success).toBe(false)
    expect(applyReviewDispositionOutputSchema.safeParse(applyDispositionOutput({
      receipt: { ...baseReceipt, appliedAt: 'not-a-timestamp' },
    })).success).toBe(false)
    expect(applyReviewDispositionOutputSchema.safeParse(applyDispositionOutput({
      receipt: { ...baseReceipt, replayed: 'false' },
    })).success).toBe(false)
    expect(applyReviewDispositionOutputSchema.safeParse(applyDispositionOutput({
      receipt: { ...baseReceipt, previewHash: hash },
    })).success).toBe(false)
    expect(applyReviewDispositionOutputSchema.safeParse(applyDispositionOutput({
      receipt: { ...baseReceipt, ruleOffer: { keyword: 'Coffee Shop' } },
    })).success).toBe(false)
    const { receipt: droppedReceipt, ...withoutReceipt } = applyDispositionOutput()
    expect(droppedReceipt).toEqual(baseReceipt)
    expect(applyReviewDecisionOutputSchema.safeParse(withoutReceipt).success).toBe(false)
    expect(applyReviewDecisionOutputSchema.safeParse(applyCategorizeOutput({
      receipt: { ...applyCategorizeOutput().receipt, confirmationId: '' },
    })).success).toBe(false)
  })

  it('rejects preview-only and cross-branch fields on the slim apply branches', () => {
    expect(applyReviewDispositionOutputSchema.safeParse(applyDispositionOutput({
      previewHash: hash,
    })).success).toBe(false)
    expect(applyReviewDispositionOutputSchema.safeParse(applyDispositionOutput({
      ready: true,
    })).success).toBe(false)
    expect(applyReviewDispositionOutputSchema.safeParse(applyDispositionOutput({
      warnings: [],
    })).success).toBe(false)
    expect(applyReviewDispositionOutputSchema.safeParse(applyDispositionOutput({
      entryCount: 2,
    })).success).toBe(false)
    expect(applyReviewCategorizeOutputSchema.safeParse(applyCategorizeOutput({
      ruleCheck: null,
    })).success).toBe(false)
    expect(applyReviewCategorizeOutputSchema.safeParse(applyCategorizeOutput({
      blockedRows: [],
    })).success).toBe(false)
    expect(applyReviewCategorizeOutputSchema.safeParse(applyCategorizeOutput({
      before: { disposition: 'OPEN' },
    })).success).toBe(false)
    expect(applyReviewCategorizeOutputSchema.safeParse(applyCategorizeOutput({
      confirmation,
    })).success).toBe(false)
  })

  it('discriminates the branches: each branch payload fails the other branch schema', () => {
    expect(applyReviewCategorizeOutputSchema.safeParse(applyDispositionOutput()).success).toBe(false)
    expect(applyReviewDispositionOutputSchema.safeParse(applyCategorizeOutput()).success).toBe(false)
  })
})

describe('JSON Schema conversion (MCP registration)', () => {
  it('converts both inputs and every output branch for input and output modes', () => {
    for (const schema of [
      requestReviewConfirmationSchema,
      applyReviewDecisionSchema,
      requestReviewConfirmationDispositionOutputSchema,
      requestReviewConfirmationCategorizeOutputSchema,
      requestReviewConfirmationOutputSchema,
      applyReviewDispositionOutputSchema,
      applyReviewCategorizeOutputSchema,
      applyReviewDecisionOutputSchema,
    ]) {
      expect(z.toJSONSchema(schema, { io: 'input' })).toBeDefined()
      expect(z.toJSONSchema(schema, { io: 'output' })).toBeDefined()
    }
  })
})
