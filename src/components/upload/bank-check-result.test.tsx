import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { BankCheckResult } from './bank-check-result'
import type { StatementCheck, UploadChecks } from '@/lib/source-statements/check'

const AS_OF = '2026-12-28T10:15:00.000Z'

function makeCheck(overrides: Partial<StatementCheck> = {}): StatementCheck {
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
    ...overrides,
  }
}

function render(checks: UploadChecks) {
  return renderToStaticMarkup(<BankCheckResult checks={checks} onOpenDay={vi.fn()} />)
}

describe('BankCheckResult', () => {
  it('shows a pass inline with basis, asOf, matched count, and assumed account currency', () => {
    const html = render({ kind: 'checked', results: [makeCheck()] })
    expect(html).toContain('Bank check passed')
    expect(html).toContain('Declared statement period: 2026-01-01 to 2026-01-31.')
    expect(html).toContain(`dateTime="${AS_OF}"`)
    expect(html).not.toContain('Net difference')
    expect(html).toContain('Currency assumed from the account: EUR (not declared in the file).')
    expect(html).toContain('Matched 2')
    expect(html).not.toContain('File 1')
    expect(html.toLowerCase()).not.toContain('verified')
    expect(html.toLowerCase()).not.toContain('bank-reconciled')
  })

  it('uses the imported-rows-only basis wording and names a declared currency', () => {
    const html = render({
      kind: 'checked',
      results: [
        makeCheck({ basis: 'OBSERVED_SPAN', from: '2026-01-03', to: '2026-01-20', currencyBasis: 'DECLARED' }),
      ],
    })
    expect(html).toContain(
      'Checked imported rows only; no statement period was declared, so coverage is unknown.',
    )
    expect(html).toContain('Observed rows: 2026-01-03 to 2026-01-20.')
    expect(html).toContain('Currency declared in the file: EUR.')
    expect(html).not.toContain('Currency assumed')
  })

  it('puts exceptions first in multi-file results and labels each file', () => {
    const passing = makeCheck({ batchId: 'batch-pass' })
    const differing = makeCheck({
      batchId: 'batch-diff',
      status: 'difference',
      netDifference: '-12.50',
      missing: [
        { date: '2026-01-05', amount: '-12.50', ordinal: 1, description: 'Coffee shop', possibleRepairId: 'tx-9' },
      ],
    })
    const html = render({ kind: 'checked', results: [passing, differing] })
    expect(html).toContain('File 1')
    expect(html).toContain('File 2')
    expect(html.indexOf('Bank check found differences')).toBeLessThan(html.indexOf('Bank check passed'))
    expect(html).toContain('2026-01-05 · -12.50 EUR · Coffee shop')
    expect(html).toContain('Possible repair: entry tx-9 is in the ledger.')
    expect(html).toContain('Open day 2026-01-05')
    expect(html).toContain('explanatory only; it does not decide the result')
  })

  it('sanitizes descriptions as plain text', () => {
    const html = render({
      kind: 'checked',
      results: [
        makeCheck({
          status: 'difference',
          missing: [
            { date: '2026-01-06', amount: '-1.00', ordinal: 1, description: '<script>alert(1)</script>\u0000\u202E\tCoffee' },
          ],
        }),
      ],
    })
    expect(html).not.toContain('<script>alert(1)</script>')
    expect(html).not.toContain('\u0000')
    expect(html).not.toContain('\u202E')
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt; Coffee')
  })

  it('shows both facts for changed entries and offers each live date', () => {
    const html = render({
      kind: 'checked',
      results: [
        makeCheck({
          status: 'difference',
          changed: [
            {
              statement: { date: '2026-01-07', amount: '-20.00', ordinal: 3, description: 'Original bank text' },
              ledger: { date: '2026-01-08', amount: '-21.00', id: 'tx-3' },
            },
          ],
        }),
      ],
    })
    expect(html).toContain('Changed entries (1)')
    expect(html).toContain('Statement 2026-01-07 · -20.00 EUR · Original bank text')
    expect(html).toContain('Entry 2026-01-08 · -21.00 EUR')
    expect(html).toContain('Open day 2026-01-07')
    expect(html).toContain('Open day 2026-01-08')
  })

  it('shows ledger-only entries and group excess counts without inventing a pairing', () => {
    const html = render({
      kind: 'checked',
      results: [
        makeCheck({
          status: 'difference',
          extra: [{ date: '2026-01-09', amount: '5.00', id: 'tx-extra' }],
          groups: [
            { date: '2026-01-10', amount: '-12.50', side: 'statement', count: 2 },
            { date: '2026-01-11', amount: '7.00', side: 'ledger', count: 1 },
          ],
        }),
      ],
    })
    expect(html).toContain('In entries but not in statement (ledger-only) (1)')
    expect(html).toContain('2026-01-09 · 5.00 EUR · entry tx-extra')
    expect(html).toContain('Open day 2026-01-09')
    expect(html).toContain('Counts by date and amount (2)')
    expect(html).toContain('In statement only: 2 excess rows on 2026-01-10 for -12.50 EUR')
    expect(html).toContain('In entries only: 1 excess row on 2026-01-11 for 7.00 EUR')
    expect(html).toContain('Open day 2026-01-10')
    expect(html).toContain('Open day 2026-01-11')
  })

  it('shows an internal discrepancy before known differences, with net zero still not a pass', () => {
    const html = render({
      kind: 'checked',
      results: [
        makeCheck({
          status: 'internal_mismatch',
          netDifference: '0.00',
          discrepancies: [
            { field: 'closing', declared: '100.00', calculated: '90.00' },
            { field: 'debits', declared: '-40.00', calculated: '-30.00' },
          ],
          missing: [
            { date: '2026-01-12', amount: '-10.00', ordinal: 2, description: 'Known missing row' },
          ],
        }),
      ],
    })
    expect(html).toContain('Internal discrepancy (2)')
    expect(html).toContain('Closing balance: declared 100.00 EUR, calculated 90.00 EUR')
    expect(html).toContain('Debits: declared -40.00 EUR, calculated -30.00 EUR')
    expect(html.indexOf('Internal discrepancy')).toBeLessThan(html.indexOf('Missing from entries'))
    expect(html.indexOf('Closing balance')).toBeLessThan(html.indexOf('Known missing row'))
    expect(html).toContain('2026-01-12 · -10.00 EUR · Known missing row')
    expect(html).toContain('Bank check found differences')
    expect(html).not.toContain('Bank check passed')
    expect(html).toContain('Net difference:</span> 0.00 EUR — explanatory only')
  })

  it('renders only the first page of a large difference set', () => {
    const missing = Array.from({ length: 30 }, (_, i) => ({
      date: '2026-01-15',
      amount: '-1.00',
      ordinal: i + 1,
      description: `missing-desc-${String(i).padStart(2, '0')}`,
    }))
    const html = render({
      kind: 'checked',
      results: [makeCheck({ status: 'difference', missing })],
    })
    expect(html).toContain('Missing from entries (statement-only) (30)')
    expect(html).toContain('missing-desc-00')
    expect(html).toContain('missing-desc-19')
    expect(html).not.toContain('missing-desc-20')
    expect(html).not.toContain('missing-desc-29')
    expect(html).toContain('Showing 20 of 30')
    expect(html).toContain('Show more')
  })

  it('states basis unavailable without claiming a pass', () => {
    const html = render({
      kind: 'checked',
      results: [makeCheck({ status: 'unavailable', basis: 'UNKNOWN', from: null, to: null, matched: 0, netDifference: null })],
    })
    expect(html).toContain('Bank check unavailable')
    expect(html).toContain('As of 2026-12-28 10:15 UTC')
    expect(html).toContain('Basis unavailable: no usable statement period is available for this check.')
    expect(html).not.toContain('Bank check passed')
    expect(html).not.toContain('Net difference:')
  })

  it('handles top-level unavailable and failed honestly', () => {
    const unavailable = render({ kind: 'unavailable', asOf: AS_OF })
    expect(unavailable).toContain('Bank check unavailable')
    expect(unavailable).toContain('As of 2026-12-28 10:15 UTC')
    expect(unavailable).toContain('no saved CSV statement')
    expect(unavailable).not.toContain('Bank check passed')

    const failed = render({ kind: 'failed', asOf: AS_OF })
    expect(failed).toContain('Bank check failed')
    expect(failed).toContain('As of 2026-12-28 10:15 UTC')
    expect(failed).toContain('Your import is complete.')
    expect(failed).not.toContain('Bank check passed')
  })

  it('does not invent a result when no checks are present', () => {
    const html = render({ kind: 'checked', results: [] })
    expect(html).toContain('Bank check unavailable')
    expect(html).toContain('No statement check result is available.')
    expect(html).not.toContain('Bank check passed')
  })
})
