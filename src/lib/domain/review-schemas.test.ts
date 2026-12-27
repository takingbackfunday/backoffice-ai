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
