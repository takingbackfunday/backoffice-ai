import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { SourceCheckSummary, type SourceCheckSummaryProps } from './source-check-summary'
import { SCOPE_LIMIT_BATCH_ID, SCOPE_LIMIT_MESSAGE } from '@/lib/source-statements/check'
import type { ScopedCheck, ScopedStatementChecks, StatementCheck } from '@/lib/source-statements/check'

const AS_OF = '2026-12-28T10:15:00.000Z'

function makeCheck(overrides: Partial<StatementCheck> & { deliveryCount?: number } = {}): ScopedCheck {
  const { deliveryCount = 1, ...rest } = overrides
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
    ...rest,
    deliveryCount,
  } as ScopedCheck
}

function render(overrides: Partial<SourceCheckSummaryProps> = {}) {
  return renderToStaticMarkup(
    <SourceCheckSummary
      enabled
      accountId="acc-1"
      checks={null}
      loading={false}
      error={null}
      {...overrides}
    />,
  )
}

const scoped = (checks: ScopedCheck[]): ScopedStatementChecks => ({ asOf: AS_OF, checks })

describe('SourceCheckSummary', () => {
  it('is silent with no intersecting deliveries, while disabled, without an account, and while loading', () => {
    expect(render()).toBe('')
    expect(render({ checks: scoped([]) })).toBe('')
    expect(render({ enabled: false, checks: scoped([makeCheck()]) })).toBe('')
    expect(render({ accountId: null, checks: scoped([makeCheck()]) })).toBe('')
    expect(render({ accountId: '', checks: scoped([makeCheck()]) })).toBe('')
    // While loading, a prior result is never flashed.
    expect(render({ loading: true, checks: scoped([makeCheck()]) })).toBe('')
  })

  it('shows a concise failure notice on error, never a pass or stale result', () => {
    const html = render({ error: 'Record not found.', checks: scoped([makeCheck()]) })
    expect(html).toContain('Bank check failed')
    expect(html).toContain('The bank check could not be loaded. Your transactions are unaffected.')
    expect(html).not.toContain('Bank check passed')
  })

  it('explains a bounded-history limit result without claiming a pass', () => {
    const html = render({
      checks: scoped([{ status: 'failed', batchId: SCOPE_LIMIT_BATCH_ID, asOf: AS_OF, deliveryCount: 1 }]),
    })
    expect(html).toContain('Bank check failed')
    expect(html).toContain(SCOPE_LIMIT_MESSAGE)
    expect(html).not.toContain('Bank check passed')
  })

  it('shows a pass with basis, currency assumption, asOf, and matched count', () => {
    const html = render({ checks: scoped([makeCheck()]) })
    expect(html).toContain('Bank check passed')
    expect(html).toContain('Declared statement period: 2026-01-01 to 2026-01-31.')
    expect(html).toContain('Currency assumed from the account: EUR (not declared in the file).')
    expect(html).toContain(`dateTime="${AS_OF}"`)
    expect(html).toContain('As of 2026-12-28 10:15 UTC')
    expect(html).toContain('Matched 2')
    expect(html).not.toContain('deliveries')
    expect(html.toLowerCase()).not.toContain('verified')
    expect(html.toLowerCase()).not.toContain('bank-reconciled')
    expect(html).not.toContain('/upload')
  })

  it('badges collapsed equivalent deliveries with ×N deliveries', () => {
    const html = render({ checks: scoped([makeCheck({ deliveryCount: 3 })]) })
    expect(html).toContain('×3 deliveries')
  })

  it('uses the observed-span basis wording with the scope limit', () => {
    const html = render({
      checks: scoped([makeCheck({ basis: 'OBSERVED_SPAN', from: '2026-01-03', to: '2026-01-20', currencyBasis: 'DECLARED' })]),
    })
    expect(html).toContain('Checked imported rows only; no statement period was declared, so coverage is unknown.')
    expect(html).toContain('Observed rows: 2026-01-03 to 2026-01-20.')
    expect(html).toContain('Currency declared in the file: EUR.')
  })

  it('shows full per-row details when the filter covers the statement period', () => {
    const html = render({
      dateFrom: '2026-01-01',
      dateTo: '2026-01-31',
      checks: scoped([makeCheck({
        status: 'difference',
        netDifference: '-12.50',
        missing: [{ date: '2026-01-05', amount: '-12.50', ordinal: 1, description: 'Coffee shop', possibleRepairId: 'tx-9' }],
        changed: [{
          statement: { date: '2026-01-07', amount: '-20.00', ordinal: 3, description: 'Original bank text' },
          ledger: { date: '2026-01-08', amount: '-21.00', id: 'tx-3' },
        }],
        extra: [{ date: '2026-01-09', amount: '5.00', id: 'tx-extra' }],
        groups: [{ date: '2026-01-10', amount: '-12.50', side: 'statement', count: 2 }],
      })]),
    })
    expect(html).toContain('Bank check found differences')
    expect(html).toContain('Missing from entries (statement-only) (1)')
    expect(html).toContain('2026-01-05 · -12.50 EUR · Coffee shop')
    expect(html).toContain('Possible repair: entry tx-9 is in the ledger.')
    expect(html).toContain('Changed entries (1)')
    expect(html).toContain('Statement 2026-01-07 · -20.00 EUR · Original bank text')
    expect(html).toContain('Entry 2026-01-08 · -21.00 EUR')
    expect(html).toContain('In entries but not in statement (ledger-only) (1)')
    expect(html).toContain('2026-01-09 · 5.00 EUR · entry tx-extra')
    expect(html).toContain('Counts by date and amount (1)')
    expect(html).toContain('In statement only: 2 excess rows on 2026-01-10 for -12.50 EUR')
    expect(html).toContain('Net difference:</span> -12.50 EUR — explanatory only; it does not decide the result.')
    expect(html).not.toContain('Open full statement period')
  })

  it('sanitizes descriptions as plain text (control/format chars stripped, markup escaped)', () => {
    const html = render({
      checks: scoped([makeCheck({
        status: 'difference',
        missing: [{ date: '2026-01-06', amount: '-1.00', ordinal: 1, description: '<script>alert(1)</script>\u0000\u202E\tCoffee' }],
      })]),
    })
    expect(html).not.toContain('<script>alert(1)</script>')
    expect(html).not.toContain('\u0000')
    expect(html).not.toContain('\u202E')
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt; Coffee')
  })

  it('shows internal discrepancies under the differences heading', () => {
    const html = render({
      checks: scoped([makeCheck({
        status: 'internal_mismatch',
        discrepancies: [{ field: 'closing', declared: '100.00', calculated: '90.00' }],
      })]),
    })
    expect(html).toContain('Bank check found differences')
    expect(html).toContain('Internal discrepancy (1)')
    expect(html).toContain('Closing balance: declared 100.00 EUR, calculated 90.00 EUR')
    expect(html).not.toContain('Bank check passed')
  })

  it('states basis unavailable without claiming a pass', () => {
    const html = render({
      checks: scoped([makeCheck({ status: 'unavailable', basis: 'UNKNOWN', from: null, to: null, matched: 0, netDifference: null })]),
    })
    expect(html).toContain('Bank check unavailable')
    expect(html).toContain('Basis unavailable: no usable statement period is available for this check.')
    expect(html).not.toContain('Bank check passed')
    expect(html).not.toContain('Net difference:')
  })

  it('renders a failed delivery without inventing details', () => {
    const html = render({
      checks: scoped([{ status: 'failed', batchId: 'batch-bad', asOf: AS_OF, deliveryCount: 1 }]),
    })
    expect(html).toContain('Bank check failed')
    expect(html).toContain(`dateTime="${AS_OF}"`)
    expect(html).not.toContain('Bank check passed')
  })

  it('puts exceptions first', () => {
    const html = render({
      checks: scoped([
        makeCheck({ batchId: 'batch-pass' }),
        makeCheck({ batchId: 'batch-diff', status: 'difference' }),
      ]),
    })
    expect(html.indexOf('Bank check found differences')).toBeLessThan(html.indexOf('Bank check passed'))
  })

  it('gates out-of-range details behind the full-period link for a narrow filter', () => {
    const html = render({
      dateFrom: '2026-01-10',
      dateTo: '2026-01-20',
      checks: scoped([makeCheck({
        status: 'difference',
        matched: 4,
        missing: [{ date: '2026-01-02', amount: '-3.00', ordinal: 1, description: 'Out of range row' }],
        extra: [{ date: '2026-01-25', amount: '9.00', id: 'tx-out' }],
      })]),
    })
    expect(html).toContain('Bank check found differences')
    expect(html).toContain('Declared statement period: 2026-01-01 to 2026-01-31.')
    expect(html).toContain('Matched 4 · Missing 1 · Changed 0 · In entries but not in statement 1 · Count groups 0 · Internal discrepancies 0')
    expect(html).toContain('Open full statement period (2026-01-01 to 2026-01-31)')
    expect(html).toContain('href="/transactions?accountId=acc-1&amp;dateFrom=2026-01-01&amp;dateTo=2026-01-31"')
    // Out-of-range row details stay hidden behind the gate.
    expect(html).not.toContain('Out of range row')
    expect(html).not.toContain('tx-out')
    expect(html).not.toContain('Missing from entries')
  })

  it('gates when only the end extends beyond the filter, using a button when a callback is given', () => {
    const onOpenFullPeriod = vi.fn()
    const html = render({
      dateTo: '2026-01-15',
      checks: scoped([makeCheck({ status: 'difference', missing: [{ date: '2026-01-03', amount: '-1.00', ordinal: 1, description: 'hidden-row' }] })]),
      onOpenFullPeriod,
    })
    expect(html).toContain('Open full statement period (2026-01-01 to 2026-01-31)')
    expect(html).toContain('<button')
    expect(html).not.toContain('hidden-row')
    expect(onOpenFullPeriod).not.toHaveBeenCalled()
  })

  it('renders only the first page of a large difference set', () => {
    const missing = Array.from({ length: 30 }, (_, i) => ({
      date: '2026-01-15',
      amount: '-1.00',
      ordinal: i + 1,
      description: `missing-desc-${String(i).padStart(2, '0')}`,
    }))
    const html = render({ checks: scoped([makeCheck({ status: 'difference', missing })]) })
    expect(html).toContain('Missing from entries (statement-only) (30)')
    expect(html).toContain('missing-desc-00')
    expect(html).toContain('missing-desc-19')
    expect(html).not.toContain('missing-desc-20')
    expect(html).not.toContain('missing-desc-29')
    expect(html).toContain('Showing 20 of 30')
    expect(html).toContain('Show more')
  })
})
