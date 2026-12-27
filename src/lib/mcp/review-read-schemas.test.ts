import { describe, expect, it } from 'vitest'
import { z } from 'zod/v4'
import {
  getReviewItemOutputSchema, getReviewItemSchema, getReviewStatusOutputSchema, getReviewStatusSchema,
  listReviewItemsOutputSchema, listReviewItemsSchema, scopedListReviewsOutputSchema, scopedListReviewsSchema,
} from './review-read-schemas'
import {
  getObservedCoverageOutputSchema, getReviewOutputSchema, getReviewReceiptsOutputSchema,
  listReviewsOutputSchema, toolOutputs,
} from './output-schemas'

const cursor = 'cursor-token-1'
const stamp = '2026-12-24T10:00:00.000Z'

const handoff = { available: true, reviewPath: '/review/rev-1?item=group%3Aabc', appUrl: 'https://backoffice.cv/review/rev-1' }
const unavailableHandoff = { available: false, reason: 'Web Review is disabled.' }

const view = {
  reviewId: 'rev-1',
  preparedVersion: 'prepared-v1',
  readVersion: 'read-v1',
  evaluatedAt: stamp,
  truncated: false,
  warning: null,
}

const counts = { open: 2, deferred: 1, dismissed: 3, unresolved: 3 }

const decision = {
  itemType: 'CATEGORY_GROUP',
  itemKey: 'group:abc',
  itemVersion: 'item-v1',
  label: 'category group · Coffee Shop · 3 entries',
  reason: 'Same payee or similar description.',
  disposition: 'OPEN',
  entryCount: 3,
  totalAmount: '-180.00',
  currency: 'USD',
  handoff,
}

const legacyListReviews = {
  accounts: [{ id: 'acc-1', name: 'Checking', currency: 'USD' }],
  reviews: [{
    id: 'rev-1', periodStart: '2026-11-01', periodEnd: '2026-11-30', periodLabel: 'November 2026',
    accountIds: ['acc-1'], status: 'IN_PROGRESS',
    completedAt: null, lastReviewedAt: null, updatedAt: '2026-11-30T10:00:00.000Z',
  }],
  suggested: {
    periodStart: '2026-12-01', periodEnd: '2026-12-31', periodLabel: 'December 2026', accountIds: ['acc-1'],
  },
  statusNote: 'status is as of lastReviewedAt; call get_review for current status.',
}

const scopedListReviews = {
  ...legacyListReviews,
  accounts: [{
    id: 'acc-1', name: 'Checking', currency: 'USD',
    label: 'Checking · Bank · Checking · USD · ref abc123 · Archived',
    archived: true, rowCount: 42, previous: true, suggested: true,
  }],
  reviews: [{
    ...legacyListReviews.reviews[0],
    overlap: 'partial',
    storedStatus: 'IN_PROGRESS',
    statusSource: 'stored',
    handoff,
  }],
  statusNote: 'status is as of lastReviewedAt; check get_review_status for live completion.',
  discovery: {
    evaluatedAt: stamp,
    matchCount: 1,
    nextCursor: null,
    startHandoff: { available: true, reviewPath: '/review?start=1' },
  },
}

const statusOutput = {
  ...view,
  periodStart: '2026-11-01',
  periodEnd: '2026-11-30',
  periodLabel: 'November 2026',
  accounts: [{ id: 'acc-1', label: 'Checking', currency: 'USD', archived: false }],
  storedStatus: 'COMPLETED',
  liveStatus: 'IN_PROGRESS',
  lastReviewedAt: '2026-12-03T09:00:00.000Z',
  changedSinceReview: true,
  decisionCounts: counts,
  queueTotal: 501,
  coverage: [{
    accountId: 'acc-1',
    evidence: 'full',
    statementIntervalTier: 'source-declared',
    statementIntervalUnknown: false,
    rowCountInPeriod: 501,
    earliestTxDateInPeriod: '2026-11-01',
    latestTxDateInPeriod: '2026-11-30',
  }],
  coverageNote: 'Statement evidence is unverified for this scope.',
  gapCount: 0,
  mismatchCount: 0,
  totals: [{
    currency: 'USD', transactionCount: 501, inflow: '1000.00', outflow: '1234.50', net: '-234.50',
  }],
  canComplete: false,
  nextAction: { kind: 'OPEN_DECISION', message: '2 decisions are still open.' },
  nextDecision: {
    itemType: 'CATEGORY_GROUP', itemKey: 'group:abc', itemVersion: 'item-v1',
    label: decision.label, disposition: 'OPEN', handoff,
  },
  handoff,
}

const listItemsOutput = {
  ...view,
  disposition: 'OPEN',
  decisionCounts: counts,
  items: [decision],
  nextCursor: cursor,
}

const getItemOutput = {
  ...view,
  item: decision,
  rows: [{
    id: 'tx-1',
    date: '2026-11-02',
    description: 'Coffee Shop',
    amount: '-60.00',
    currency: 'USD',
    accountId: 'acc-1',
    accountLabel: 'Checking',
    category: null,
    assignment: 'Unassigned',
    locked: false,
    split: false,
    linked: false,
    version: { updatedAt: stamp, splitRevision: 0 },
  }],
  nextCursor: null,
}

describe('scopedListReviewsSchema (CAP-4)', () => {
  it('accepts {} as the legacy path without injecting the scoped default limit', () => {
    const parsed = scopedListReviewsSchema.parse({})
    expect(parsed).toEqual({})
    expect(parsed).not.toHaveProperty('limit')
  })

  it('defaults limit to 20 only on the scoped branch and keeps explicit paging', () => {
    expect(scopedListReviewsSchema.parse({ periodStart: '2026-11-01', periodEnd: '2026-11-30' }))
      .toEqual({ periodStart: '2026-11-01', periodEnd: '2026-11-30', limit: 20 })
    expect(scopedListReviewsSchema.parse({ periodStart: '2026-11-01', periodEnd: '2026-11-30', cursor, limit: 50 }))
      .toEqual({ periodStart: '2026-11-01', periodEnd: '2026-11-30', cursor, limit: 50 })
  })

  it('rejects partial scopes, paging without dates, and unknown keys', () => {
    for (const input of [
      { periodStart: '2026-11-01' },
      { periodEnd: '2026-11-30' },
      { limit: 20 },
      { cursor },
      { periodStart: '2026-11-01', periodEnd: '2026-11-30', reviewId: 'rev-1' },
    ]) {
      expect(scopedListReviewsSchema.safeParse(input).success, JSON.stringify(input)).toBe(false)
    }
  })

  it('rejects reversed and over-366-day ranges and out-of-range limits', () => {
    expect(scopedListReviewsSchema.safeParse({ periodStart: '2026-11-30', periodEnd: '2026-11-01' }).success).toBe(false)
    // 2028 is a leap year: Jan 1 – Dec 31 is exactly 366 inclusive days.
    expect(scopedListReviewsSchema.safeParse({ periodStart: '2028-01-01', periodEnd: '2028-12-31' }).success).toBe(true)
    expect(scopedListReviewsSchema.safeParse({ periodStart: '2028-01-01', periodEnd: '2029-01-01' }).success).toBe(false)
    for (const limit of [0, 51, 1.5]) {
      expect(scopedListReviewsSchema.safeParse({ periodStart: '2026-11-01', periodEnd: '2026-11-30', limit }).success, String(limit)).toBe(false)
    }
    expect(scopedListReviewsSchema.safeParse({ periodStart: '2026-02-30', periodEnd: '2026-11-30' }).success).toBe(false)
    expect(scopedListReviewsSchema.safeParse({ periodStart: '2026-11-01', periodEnd: '2026-11-30', cursor: '' }).success).toBe(false)
    expect(scopedListReviewsSchema.safeParse({ periodStart: '2026-11-01', periodEnd: '2026-11-30', cursor: 'x'.repeat(2049) }).success).toBe(false)
  })
})

describe('getReviewStatusSchema / listReviewItemsSchema / getReviewItemSchema (CAP-5–7)', () => {
  it('requires a 1–200 char reviewId and rejects unknown keys and the legacy id alias', () => {
    expect(getReviewStatusSchema.parse({ reviewId: 'rev-1' })).toEqual({ reviewId: 'rev-1' })
    expect(getReviewStatusSchema.safeParse({}).success).toBe(false)
    expect(getReviewStatusSchema.safeParse({ reviewId: '' }).success).toBe(false)
    expect(getReviewStatusSchema.safeParse({ reviewId: 'r'.repeat(201) }).success).toBe(false)
    expect(getReviewStatusSchema.safeParse({ id: 'rev-1' }).success).toBe(false)
    expect(getReviewStatusSchema.safeParse({ reviewId: 'rev-1', cursor }).success).toBe(false)
  })

  it('defaults list_review_items disposition to OPEN and limit to 20 via Zod', () => {
    expect(listReviewItemsSchema.parse({ reviewId: 'rev-1' }))
      .toEqual({ reviewId: 'rev-1', disposition: 'OPEN', limit: 20 })
    expect(listReviewItemsSchema.parse({ reviewId: 'rev-1', disposition: 'DISMISSED', cursor, limit: 1 }))
      .toEqual({ reviewId: 'rev-1', disposition: 'DISMISSED', cursor, limit: 1 })
    expect(listReviewItemsSchema.safeParse({ reviewId: 'rev-1', disposition: 'ALL' }).success).toBe(false)
    expect(listReviewItemsSchema.safeParse({ reviewId: 'rev-1', limit: 51 }).success).toBe(false)
    expect(listReviewItemsSchema.safeParse({ reviewId: 'rev-1', itemType: 'CATEGORY_GROUP' }).success).toBe(false)
  })

  it('requires the full Ref on get_review_item and defaults limit to 25 (max 100)', () => {
    const ref = { reviewId: 'rev-1', itemType: 'CATEGORY_GROUP', itemKey: 'group:abc', itemVersion: 'item-v1' }
    expect(getReviewItemSchema.parse(ref)).toEqual({ ...ref, limit: 25 })
    expect(getReviewItemSchema.parse({ ...ref, cursor, limit: 100 })).toEqual({ ...ref, cursor, limit: 100 })
    for (const itemType of ['OVERLAP_AMBIGUOUS', 'RENT_CREDIT_EXCEPTION', 'CATEGORY_GROUP', 'OUTLIER_TX', 'UNDECIDED_ASSIGNMENT']) {
      expect(getReviewItemSchema.safeParse({ ...ref, itemType }).success, itemType).toBe(true)
    }
    expect(getReviewItemSchema.safeParse({ ...ref, itemType: 'GROUP' }).success).toBe(false)
    expect(getReviewItemSchema.safeParse({ ...ref, itemKey: '' }).success).toBe(false)
    expect(getReviewItemSchema.safeParse({ ...ref, itemVersion: 'v'.repeat(201) }).success).toBe(false)
    expect(getReviewItemSchema.safeParse({ ...ref, limit: 101 }).success).toBe(false)
    const { itemVersion: droppedVersion, ...withoutVersion } = ref
    expect(droppedVersion).toBe('item-v1')
    expect(getReviewItemSchema.safeParse(withoutVersion).success).toBe(false)
  })
})

describe('scopedListReviewsOutputSchema (CAP-4)', () => {
  it('accepts the legacy {} payload unchanged (parity with listReviewsOutputSchema)', () => {
    expect(listReviewsOutputSchema.parse(legacyListReviews)).toEqual(legacyListReviews)
    expect(scopedListReviewsOutputSchema.parse(legacyListReviews)).toEqual(legacyListReviews)
  })

  it('accepts the complete scoped payload', () => {
    expect(scopedListReviewsOutputSchema.parse(scopedListReviews)).toEqual(scopedListReviews)
    expect(scopedListReviewsOutputSchema.safeParse({
      ...scopedListReviews, accounts: [], reviews: [], discovery: { ...scopedListReviews.discovery, nextCursor: cursor },
    }).success).toBe(true)
  })

  it('enforces the all-or-none scoped branch on accounts, reviews and discovery', () => {
    // Scoped enrichment without discovery.
    expect(scopedListReviewsOutputSchema.safeParse({ ...scopedListReviews, discovery: undefined }).success).toBe(false)
    // Discovery present but legacy accounts.
    expect(scopedListReviewsOutputSchema.safeParse({ ...scopedListReviews, accounts: legacyListReviews.accounts }).success).toBe(false)
    // Discovery present but legacy reviews.
    expect(scopedListReviewsOutputSchema.safeParse({ ...scopedListReviews, reviews: legacyListReviews.reviews }).success).toBe(false)
    // Mixed accounts.
    expect(scopedListReviewsOutputSchema.safeParse({
      ...scopedListReviews,
      accounts: [...scopedListReviews.accounts, legacyListReviews.accounts[0]],
    }).success).toBe(false)
    // Partial scoped review (missing handoff is rejected by the strict shape).
    const [{ handoff: droppedHandoff, ...reviewWithoutHandoff }] = scopedListReviews.reviews
    expect(droppedHandoff.available).toBe(true)
    expect(scopedListReviewsOutputSchema.safeParse({ ...scopedListReviews, reviews: [reviewWithoutHandoff] }).success).toBe(false)
    // Unknown root field.
    expect(scopedListReviewsOutputSchema.safeParse({ ...scopedListReviews, limit: 20 }).success).toBe(false)
  })
})

describe('getReviewStatusOutputSchema (CAP-5)', () => {
  it('accepts a complete status payload, including omitted tier fields and a null next decision', () => {
    expect(getReviewStatusOutputSchema.parse(statusOutput)).toEqual(statusOutput)
    const minimal = {
      ...statusOutput,
      coverage: [{
        accountId: 'acc-1', evidence: 'unverified', rowCountInPeriod: 0,
        earliestTxDateInPeriod: null, latestTxDateInPeriod: null,
      }],
      nextDecision: null,
      handoff: unavailableHandoff,
      coverageNote: 'Statement-interval checks are unavailable.',
      gapCount: 1,
    }
    expect(getReviewStatusOutputSchema.parse(minimal)).toEqual(minimal)
    for (const kind of [
      'NARROW_SCOPE', 'COVERAGE_UNAVAILABLE', 'RESOLVE_STATEMENT_MISMATCH', 'ADD_EVIDENCE',
      'OPEN_DECISION', 'FINISH_IN_APP', 'FINISH_WITH_OPEN_ITEMS', 'REVIEW_REMAINING', 'DONE',
    ]) {
      expect(getReviewStatusOutputSchema.safeParse({ ...statusOutput, nextAction: { kind, message: 'x' } }).success, kind).toBe(true)
    }
  })

  it('rejects unknown fields, bad amounts, bad kinds and broken counts', () => {
    expect(getReviewStatusOutputSchema.safeParse({ ...statusOutput, businessType: 'personal' }).success).toBe(false)
    expect(getReviewStatusOutputSchema.safeParse({ ...statusOutput, nextAction: { kind: 'UNKNOWN', message: 'x' } }).success).toBe(false)
    expect(getReviewStatusOutputSchema.safeParse({
      ...statusOutput, totals: [{ ...statusOutput.totals[0], net: '-234.5' }],
    }).success).toBe(false)
    expect(getReviewStatusOutputSchema.safeParse({
      ...statusOutput, decisionCounts: { open: 2, deferred: 1, dismissed: 3 },
    }).success).toBe(false)
    expect(getReviewStatusOutputSchema.safeParse({
      ...statusOutput, coverage: [{ ...statusOutput.coverage[0], accountName: 'Checking' }],
    }).success).toBe(false)
    expect(getReviewStatusOutputSchema.safeParse({ ...statusOutput, liveStatus: 'DONE' }).success).toBe(false)
  })
})

describe('listReviewItemsOutputSchema / getReviewItemOutputSchema (CAP-6/7)', () => {
  it('accepts decision pages and item detail with a nullable cursor', () => {
    expect(listReviewItemsOutputSchema.parse(listItemsOutput)).toEqual(listItemsOutput)
    expect(getReviewItemOutputSchema.parse(getItemOutput)).toEqual(getItemOutput)
    expect(listReviewItemsOutputSchema.safeParse({ ...listItemsOutput, items: [], nextCursor: null }).success).toBe(true)
    expect(getReviewItemOutputSchema.safeParse({ ...getItemOutput, rows: [] }).success).toBe(true)
  })

  it('rejects unprojected row/decision fields and non-fixed-two amounts', () => {
    // Domain rows carry projectId/personalLines; the MCP row projection must not.
    expect(getReviewItemOutputSchema.safeParse({
      ...getItemOutput, rows: [{ ...getItemOutput.rows[0], projectId: 'prop-1' }],
    }).success).toBe(false)
    expect(getReviewItemOutputSchema.safeParse({
      ...getItemOutput, rows: [{ ...getItemOutput.rows[0], amount: '-60' }],
    }).success).toBe(false)
    expect(listReviewItemsOutputSchema.safeParse({
      ...listItemsOutput, items: [{ ...decision, rows: [] }],
    }).success).toBe(false)
    expect(listReviewItemsOutputSchema.safeParse({ ...listItemsOutput, evaluatedAt: '2026-12-24' }).success).toBe(false)
    expect(getReviewItemOutputSchema.safeParse({
      ...getItemOutput,
      rows: [{ ...getItemOutput.rows[0], version: { updatedAt: 'not-a-timestamp', splitRevision: 0 } }],
    }).success).toBe(false)
  })
})

describe('JSON Schema conversion (MCP registration)', () => {
  it('converts every new input and output schema for both io modes', () => {
    const schemas = [
      scopedListReviewsSchema, getReviewStatusSchema, listReviewItemsSchema, getReviewItemSchema,
      scopedListReviewsOutputSchema, getReviewStatusOutputSchema, listReviewItemsOutputSchema, getReviewItemOutputSchema,
    ]
    for (const schema of schemas) {
      expect(z.toJSONSchema(schema, { io: 'input' })).toBeDefined()
      expect(z.toJSONSchema(schema, { io: 'output' })).toBeDefined()
    }
  })
})

describe('legacy review outputs in output-schemas.ts', () => {
  const coverageRow = {
    statementEvidence: { months: 1, bankReconciled: 0, ownerAttested: 1, mismatched: 0, unresolved: 0 },
    overlappingCloses: ['a', 'b'].map(closeId => ({
      closeId, periodId: `nov-${closeId}`, period: '2026-11', status: 'OWNER_ATTESTED',
    })),
    accountId: 'acc-1', accountName: 'Checking', currency: 'USD',
    rowCountInPeriod: 3, earliestTxDateInPeriod: '2026-11-01', latestTxDateInPeriod: '2026-11-30',
    latestTxDateOverall: '2026-11-30', lastImportAt: null,
    hasZeroRowsInPeriod: false, hasTrailingGap: false,
    reconciliationNote: 'Observed from bank records. Statement reconciliation is separate in Tax Close.',
    statementIntervalTier: 'source-declared',
    statementInterval: { tier: 'source-declared', periodStart: '2026-11-01', periodEnd: '2026-11-30', source: 'header' },
    statementIntervalUnknown: false,
    evidence: 'full',
  }
  const receiptRow = {
    id: 'receipt-1', actionType: 'CATEGORY_BATCH_APPLY', summary: 'Applied', createdAt: stamp,
    targetIds: ['tx-1'], beforeState: {}, afterState: {},
    reversesReceiptId: null, reversedByReceipt: null,
    idempotencyKey: '12345678-abcd-4333-8444-1234567890ab',
  }

  it('keep parity: the four named schemas validate the pre-migration payloads', () => {
    expect(listReviewsOutputSchema.parse(legacyListReviews)).toEqual(legacyListReviews)

    const review = {
      id: 'rev-1', status: 'IN_PROGRESS',
      periodStart: '2026-11-01', periodEnd: '2026-11-30', periodLabel: '2026-11', accountIds: ['acc-1'],
      businessType: 'personal', preparedVersion: 'v1', canComplete: false,
      openItems: 1, deferred: 0, dismissed: 0, gapCount: 0,
      coverage: [coverageRow],
      totals: [{
        currency: 'USD', transactionCount: 3, truncated: false,
        inflow: '10.00', outflow: '4.00', net: '6.00',
        assignedInflow: '10.00', assignedOutflow: '4.00',
        personalNet: '0.00', overheadNet: '0.00', undecidedLines: 1,
        undecidedInflow: '0.00', undecidedOutflow: '0.00',
      }],
      queue: {
        groups: [], exceptions: [], personal: [], alreadyCategorized: [], undecided: [],
        total: 0, truncated: false, warning: null,
      },
      categories: [], receipts: [receiptRow], importBatchIds: [],
      features: { broadBatch: false },
      reviewPath: '/review/rev-1',
      // get_review was a loose object: extra domain keys survive, as before.
      ruleOffers: [],
    }
    expect(getReviewOutputSchema.parse(review)).toMatchObject(review)

    const coverage = {
      periodStart: '2026-11-01', periodEnd: '2026-11-30', accountIds: ['acc-1'],
      items: [coverageRow], coverage: [coverageRow],
    }
    expect(getObservedCoverageOutputSchema.parse(coverage)).toEqual(coverage)

    const receipts = { items: [receiptRow], receipts: [receiptRow], nextPage: null, reviewId: 'rev-1' }
    expect(getReviewReceiptsOutputSchema.parse(receipts)).toEqual(receipts)
  })

  it('are removed from the toolOutputs lookup as the family migrates', () => {
    for (const toolName of ['list_reviews', 'get_review', 'get_observed_coverage', 'get_review_receipts']) {
      expect(toolOutputs[toolName], toolName).toBeUndefined()
    }
  })
})
