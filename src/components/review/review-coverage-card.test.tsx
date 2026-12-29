import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { ReviewCoverageCard } from './review-coverage-card'
import { SCOPE_LIMIT_BATCH_ID, SCOPE_LIMIT_MESSAGE } from '@/lib/source-statements/check'
import type { ScopedCheck, ScopedStatementChecks } from '@/lib/source-statements/check'
import type { ReviewDetail } from '@/lib/domain/review-schemas'

const AS_OF = '2026-12-28T10:15:00.000Z'

function check(overrides: Partial<Extract<ScopedCheck, { status: string }>> = {}): ScopedCheck {
  return {
    status: 'pass',
    batchId: 'batch-1',
    accountId: 'acc-1',
    asOf: AS_OF,
    currency: 'EUR',
    currencyBasis: 'ACCOUNT',
    basis: 'DECLARED_PERIOD',
    from: '2026-01-01',
    to: '2026-01-31',
    limit: null,
    matched: 2,
    netDifference: '0.00',
    missing: [],
    changed: [],
    extra: [],
    groups: [],
    discrepancies: [],
    deliveryCount: 1,
    ...overrides,
  } as ScopedCheck
}

function coverage(): ReviewDetail['coverage'] {
  return [{
    accountId: 'acc-1',
    accountName: 'Checking',
    currency: 'EUR',
    rowCountInPeriod: 2,
    earliestTxDateInPeriod: '2026-01-05',
    latestTxDateInPeriod: '2026-01-10',
    latestTxDateOverall: '2026-01-10',
    lastImportAt: null,
    hasZeroRowsInPeriod: false,
    hasTrailingGap: false,
    reconciliationNote: 'observed only',
  }]
}

function render(sourceChecks?: ScopedStatementChecks) {
  return renderToStaticMarkup(
    <ReviewCoverageCard
      coverage={coverage()}
      reviewId="review-1"
      periodStart="2026-01-01"
      periodEnd="2026-01-31"
      sourceChecks={sourceChecks}
    />,
  )
}

describe('ReviewCoverageCard automatic bank check note (F4)', () => {
  it('is silent when sourceChecks is absent (flag off) or has zero deliveries', () => {
    const absent = render(undefined)
    const empty = render({ asOf: AS_OF, checks: [] })
    expect(absent).not.toContain('Automatic bank check (read-only)')
    expect(empty).not.toContain('Automatic bank check (read-only)')
    // The second render is byte-identical to the flag-off markup.
    expect(empty).toBe(absent)
  })

  it('renders pass headings, basis dates, asOf UTC, collapsed count, and the full-period link', () => {
    const html = render({ asOf: AS_OF, checks: [check({ deliveryCount: 3 })] })
    expect(html).toContain('Automatic bank check (read-only)')
    expect(html).toContain('Bank check passed')
    expect(html).toContain('×3 deliveries')
    expect(html).toContain('Declared statement period: 2026-01-01 to 2026-01-31.')
    expect(html).toContain(`dateTime="${AS_OF}"`)
    expect(html).toContain('As of 2026-12-28 10:15 UTC')
    expect(html).toContain('Matched 2')
    expect(html).toContain('href="/transactions?accountId=acc-1&amp;dateFrom=2026-01-01&amp;dateTo=2026-01-31"')
    expect(html).toContain('Open full statement period (2026-01-01 to 2026-01-31)')
  })

  it('does not show a collapsed marker for a single delivery', () => {
    const html = render({ asOf: AS_OF, checks: [check()] })
    expect(html).not.toContain('deliveries')
    expect(html).not.toContain('×1')
  })

  it('explains a bounded-history limit result without claiming a pass', () => {
    const html = render({
      asOf: AS_OF,
      checks: [{ status: 'failed', batchId: SCOPE_LIMIT_BATCH_ID, asOf: AS_OF, deliveryCount: 1 }],
    })
    expect(html).toContain('Bank check failed')
    expect(html).toContain(SCOPE_LIMIT_MESSAGE)
    expect(html).not.toContain('Bank check passed')
  })

  it('renders difference, unavailable, and failed headings with count summaries', () => {
    const html = render({
      asOf: AS_OF,
      checks: [
        check({
          status: 'difference',
          batchId: 'b-diff',
          matched: 1,
          missing: [{ date: '2026-01-05', amount: '-1.00', ordinal: 0, description: 'Coffee' }],
        }),
        check({ status: 'internal_mismatch', batchId: 'b-int', discrepancies: [{ field: 'closing', declared: '1.00', calculated: '2.00' }] }),
        check({ status: 'unavailable', batchId: 'b-unavail', basis: 'UNKNOWN', from: null, to: null, matched: 0, netDifference: null }),
        { status: 'failed', batchId: 'b-fail', asOf: AS_OF, deliveryCount: 1 },
      ],
    })
    expect(html).toContain('Bank check found differences')
    expect(html).toContain('Statement-only 1')
    expect(html).toContain('Internal discrepancies 1')
    expect(html).toContain('Bank check unavailable')
    expect(html).toContain('Basis unavailable: no usable statement period is available for this check.')
    expect(html).toContain('Bank check failed')
  })

  it('sanitizes displayed limit text', () => {
    const html = render({
      asOf: AS_OF,
      checks: [check({
        status: 'difference',
        basis: 'DECLARED_PERIOD',
        limit: 'Limit\u0000with\u202Econtrols\ttext',
      })],
    })
    expect(html).not.toContain('\u0000')
    expect(html).not.toContain('\u202E')
    expect(html).not.toContain('\t')
    expect(html).toContain('Limit with controls text')
  })

  it('leaves the formal coverage tier untouched beside the note', () => {
    const without = render(undefined)
    const withNote = render({ asOf: AS_OF, checks: [check()] })
    // Formal label from observed coverage is unchanged by a passing check…
    expect(withNote).toContain('Coverage unverified')
    expect(withNote).toContain('Observed in period: 2026-01-05 – 2026-01-10.')
    // …and the note itself never claims the formal status.
    const note = withNote.slice(withNote.indexOf('Automatic bank check (read-only)'))
    expect(note).not.toContain('Bank-reconciled')
    expect(note.toLowerCase()).not.toContain('verified')
    expect(without).not.toContain('Bank check passed')
  })
})
