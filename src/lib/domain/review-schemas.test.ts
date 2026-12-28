import { describe, expect, it } from 'vitest'
import { PatchReviewBodySchema, ReviewDetailSchema } from './review-schemas'

describe('PatchReviewBodySchema preparedVersion', () => {
  it.each(['COMPLETED', 'COMPLETED_WITH_OPEN_ITEMS'] as const)('requires preparedVersion to finish with %s', status => {
    expect(PatchReviewBodySchema.safeParse({ status }).success).toBe(false)
    expect(PatchReviewBodySchema.safeParse({ status, preparedVersion: 'pv-1' }).success).toBe(true)
  })

  it('does not require preparedVersion to reopen or edit scope', () => {
    expect(PatchReviewBodySchema.safeParse({ status: 'IN_PROGRESS' }).success).toBe(true)
    expect(PatchReviewBodySchema.safeParse({ periodLabel: 'Renamed' }).success).toBe(true)
    expect(PatchReviewBodySchema.safeParse({ accountIds: ['a1'] }).success).toBe(true)
  })
})

const coverageRow = {
  accountId: 'a1', accountName: 'Checking', currency: 'USD', rowCountInPeriod: 1,
  earliestTxDateInPeriod: '2026-12-01', latestTxDateInPeriod: '2026-12-01', latestTxDateOverall: '2026-12-01',
  lastImportAt: null, hasZeroRowsInPeriod: false, hasTrailingGap: false, reconciliationNote: 'note',
}

function detailWith(coverage: Record<string, unknown>[]) {
  return ReviewDetailSchema.parse({
    id: 'r1', status: 'IN_PROGRESS', periodStart: '2026-12-01', periodEnd: '2026-12-31',
    periodLabel: 'December 2026', accountIds: ['a1'], businessType: 'personal',
    preparedVersion: 'pv', canComplete: false, gapCount: 0, openItems: 0, deferred: 0,
    categories: [], receipts: [], importBatchIds: [], features: { broadBatch: false },
    queue: { groups: [], exceptions: [], personal: [], undecided: [], alreadyCategorized: [], total: 0, truncated: false, warning: null },
    coverage,
    totals: [],
  })
}

const sourceChecks = {
  asOf: '2026-12-28T10:15:00.000Z',
  checks: [
    {
      status: 'difference', batchId: 'batch-1', accountId: 'a1', asOf: '2026-12-28T10:15:00.000Z',
      currency: 'USD', currencyBasis: 'ACCOUNT', basis: 'DECLARED_PERIOD',
      from: '2026-12-01', to: '2026-12-31', limit: null, matched: 3, netDifference: '-5.00',
      missing: [{ date: '2026-12-05', amount: '-5.00', ordinal: 0, description: 'Coffee' }],
      changed: [], extra: [], groups: [], discrepancies: [], deliveryCount: 2,
    },
    { status: 'failed', batchId: 'batch-2', asOf: '2026-12-28T10:15:00.000Z', deliveryCount: 1 },
  ],
}

describe('ReviewDetailSchema sourceChecks (F4)', () => {
  it('retains the optional read-only bank check when present', () => {
    const parsed = detailWith([{ ...coverageRow, sourceChecks }])
    // `sourceChecks` belongs on the detail, not the coverage row: the row
    // strips it, the detail-level field below is the real assertion path.
    expect(parsed.coverage[0]).not.toHaveProperty('sourceChecks')
    const withChecks = ReviewDetailSchema.parse({
      id: 'r1', status: 'IN_PROGRESS', periodStart: '2026-12-01', periodEnd: '2026-12-31',
      periodLabel: 'December 2026', accountIds: ['a1'], businessType: 'personal',
      preparedVersion: 'pv', canComplete: false, gapCount: 0, openItems: 0, deferred: 0,
      categories: [], receipts: [], importBatchIds: [], features: { broadBatch: false },
      queue: { groups: [], exceptions: [], personal: [], undecided: [], alreadyCategorized: [], total: 0, truncated: false, warning: null },
      coverage: [coverageRow],
      totals: [],
      sourceChecks,
    })
    expect(withChecks.sourceChecks).toEqual(sourceChecks)
  })

  it('parses unchanged when sourceChecks is absent (flag off)', () => {
    const parsed = detailWith([{ ...coverageRow }])
    expect(parsed).not.toHaveProperty('sourceChecks')
  })
})

describe('ReviewDetailSchema coverage (Slice D1)', () => {
  it('preserves the new optional evidence fields through the .strip() coverage object', () => {
    const close = { closeId: 'close-a', periodId: 'sp-a', period: '2026-12', status: 'MISMATCHED' }
    const parsed = detailWith([{
      ...coverageRow, statementIntervalTier: 'mismatched',
      statementEvidence: { months: 1, bankReconciled: 0, ownerAttested: 0, mismatched: 1, unresolved: 0 },
      overlappingCloses: [close], mismatchedClose: close,
      archivedAt: '2026-11-30T00:00:00.000Z', institutionName: 'Monzo',
      bankAccountHint: '··1234', accountRef: '··1234',
    }])
    expect(parsed.coverage[0]).toMatchObject({
      statementEvidence: { months: 1, bankReconciled: 0, ownerAttested: 0, mismatched: 1, unresolved: 0 },
      overlappingCloses: [close], mismatchedClose: close,
      archivedAt: '2026-11-30T00:00:00.000Z', institutionName: 'Monzo',
      bankAccountHint: '··1234', accountRef: '··1234',
    })
  })

  it('parses flag-off rows carrying only evidenceBasisUnavailable', () => {
    const parsed = detailWith([{ ...coverageRow, evidenceBasisUnavailable: true }])
    expect(parsed.coverage[0].evidenceBasisUnavailable).toBe(true)
    expect(parsed.coverage[0].statementEvidence).toBeUndefined()
  })

  it('parses legacy coverage rows without any new fields', () => {
    const parsed = detailWith([{ ...coverageRow }])
    expect(parsed.coverage[0].accountName).toBe('Checking')
    expect(parsed.coverage[0].statementEvidence).toBeUndefined()
  })
})
