import { describe, expect, it } from 'vitest'
import { assembleBridge, readinessFor } from './tax-close-bridge'

describe('readinessFor', () => {
  it('keeps bank tiers distinct and only overlays review evidence on unverified months', () => {
    expect(readinessFor('RECONCILED', [])).toBe('bank_reconciled')
    expect(readinessFor('OWNER_ATTESTED', [])).toBe('owner_attested')
    expect(readinessFor('NEEDS_REVIEW', ['r1'])).toBe('bank_needs_review')
    expect(readinessFor('MISMATCHED', [])).toBe('bank_mismatched')
    expect(readinessFor('UNVERIFIED', ['r1'])).toBe('unverified_reviewed')
    expect(readinessFor('UNVERIFIED', [])).toBe('unverified_unreviewed')
  })
})

describe('assembleBridge', () => {
  it('links completed reviews and coverage into per-period readiness', () => {
    const bridge = assembleBridge({
      close: { id: 'close-1', taxYear: 2026, status: 'DRAFT', workspaceId: null, accountIds: ['acc-1'] },
      periods: [
        { id: 'p1', accountId: 'acc-1', period: '2026-01', currency: 'USD', status: 'RECONCILED' },
        { id: 'p2', accountId: 'acc-1', period: '2026-02', currency: 'USD', status: 'UNVERIFIED' },
        { id: 'p3', accountId: 'acc-1', period: '2026-03', currency: 'USD', status: 'UNVERIFIED' },
      ],
      reviews: [{
        id: 'review-1', status: 'COMPLETED',
        periodStart: new Date('2026-01-01'), periodEnd: new Date('2026-02-28'), accountIds: ['acc-1'],
        receiptCount: 2, receiptActionTypes: {}, reversedReceiptCount: 0,
      }],
      coverage: [{ accountId: 'acc-1', rowCountInPeriod: 10, hasZeroRowsInPeriod: false,
        hasTrailingGap: false, latestTxDateInPeriod: '2026-03-31' }],
    })
    expect(bridge.periods.map(p => p.readiness)).toEqual(['bank_reconciled', 'unverified_reviewed', 'unverified_unreviewed'])
    expect(bridge.note).toContain('does not reconcile')
  })
})
