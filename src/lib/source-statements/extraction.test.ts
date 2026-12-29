import { describe, expect, it } from 'vitest'
import {
  CONFLICTING_CURRENCY_PREFIX,
  amountHasUnsupportedPrecision,
  extractDeclaredFacts,
  isDateValueUnambiguous,
} from './extraction'

describe('amountHasUnsupportedPrecision — exact Decimal cents, no tolerance', () => {
  it.each([0, 1.2, -45.5, 1234, 999999999999.99, 1e21])('%s is cent-exact', (amount) => {
    expect(amountHasUnsupportedPrecision(amount)).toBe(false)
  })

  it.each([1.234, -45.505, 123456789.505])('%s needs more than cents', (amount) => {
    expect(amountHasUnsupportedPrecision(amount)).toBe(true)
  })

  it('non-finite amounts are unsupported', () => {
    expect(amountHasUnsupportedPrecision(Number.NaN)).toBe(true)
    expect(amountHasUnsupportedPrecision(Number.POSITIVE_INFINITY)).toBe(true)
  })
})

describe('isDateValueUnambiguous — via the shared date registry', () => {
  it.each(['2026-01-01', '31.01.2026', '01/31/2026', '01 Jan 2026'])('%s reads one way', (raw) => {
    expect(isDateValueUnambiguous(raw)).toBe(true)
  })

  it.each(['05/06/2024', '01.08.2026', 'not a date', ''])('%s does not read one way', (raw) => {
    expect(isDateValueUnambiguous(raw)).toBe(false)
  })
})

describe('extractDeclaredFacts — nullable declarations', () => {
  it('preserves closing-only and zero without inventing the other side', () => {
    const facts = extractDeclaredFacts([['Ending balance as of 01/31/2026', '', '0.00']], [], [])
    expect(facts).toMatchObject({
      declaredPeriodStart: null,
      declaredPeriodEnd: '2026-01-31',
      declaredOpeningBalance: null,
      declaredClosingBalance: 0,
      ambiguous: false,
    })
  })

  it('keeps a one-sided zero total, no zero-fill', () => {
    const facts = extractDeclaredFacts([['Total credits', '', '0.00']], [], [])
    expect(facts.declaredCredits).toBe(0)
    expect(facts.declaredDebits).toBeNull()
  })

  it('reads amounts embedded in single-cell label rows', () => {
    const facts = extractDeclaredFacts(
      [['Total credits: 2,000.00'], ['Total debits: (555.00)'], ['Opening balance: 1,000.00']],
      [],
      [],
    )
    expect(facts).toMatchObject({ declaredCredits: 2000, declaredDebits: -555, declaredOpeningBalance: 1000, ambiguous: false })
  })

  it('reads an explicit statement period row', () => {
    const facts = extractDeclaredFacts([['Statement period', '01/01/2026', '01/31/2026']], [], [])
    expect(facts).toMatchObject({ declaredPeriodStart: '2026-01-01', declaredPeriodEnd: '2026-01-31', ambiguous: false })
  })

  it('keeps complete year-first dates and month names with short years', () => {
    expect(extractDeclaredFacts([['Statement from 2024/01/01 to 2024.01.31'],
      ['Previous balance', '500'], ['New balance', '600']], [], [])).toMatchObject({
      declaredPeriodStart: '2024-01-01', declaredPeriodEnd: '2024-01-31',
      declaredOpeningBalance: 500, declaredClosingBalance: 600, ambiguous: false,
    })
    expect(extractDeclaredFacts([['Closing balance as of 31 Jan 26', '900']], [], []))
      .toMatchObject({ declaredPeriodEnd: '2026-01-31', ambiguous: false })
  })

  it('does not certify malformed grouping, ambiguous fractions or unknown balance labels', () => {
    for (const row of [['Total credits', '12,345'], ['Closing balance', '12.34.56'], ['Carryover balance', '175']]) {
      expect(extractDeclaredFacts([row], [], []).ambiguous).toBe(true)
    }
  })

  it('conflicting duplicates become null and ambiguous', () => {
    const facts = extractDeclaredFacts(
      [['Beginning balance as of 01/01/2026', '', '100.00'], ['Beginning balance as of 01/01/2026', '', '200.00']],
      [],
      [],
    )
    expect(facts.declaredOpeningBalance).toBeNull()
    expect(facts.ambiguous).toBe(true)
  })

  it('unparseable, multiple-amount, and invalid-date declarations fail closed', () => {
    expect(extractDeclaredFacts([['Opening balance', 'garbage']], [], [])).toMatchObject({
      declaredOpeningBalance: null, ambiguous: true,
    })
    expect(extractDeclaredFacts([['Opening balance', '100.00', '200.00']], [], [])).toMatchObject({
      declaredOpeningBalance: null, ambiguous: true,
    })
    expect(extractDeclaredFacts([['Ending balance as of 99/99/2026', '', '2,445.00']], [], [])).toMatchObject({
      declaredPeriodEnd: null, declaredClosingBalance: 2445, ambiguous: true,
    })
  })
})

describe('extractDeclaredFacts — ambiguous preamble rows', () => {
  it('fails closed on a two-cell date+amount row', () => {
    const facts = extractDeclaredFacts([['2026-01-01', '-9.99']], [], [])
    expect(facts.ambiguous).toBe(true)
    expect(facts.declaredOpeningBalance).toBeNull()
  })

  it('fails closed on a date-first transaction whose memo contains declared words', () => {
    const facts = extractDeclaredFacts([['2026-01-01', 'Opening balance refund', '-9.99']], [], [])
    expect(facts.ambiguous).toBe(true)
    expect(facts.declaredOpeningBalance).toBeNull()
    expect(facts.declaredPeriodStart).toBeNull()
  })

  it('still accepts a clean label-first balance row with whole-cell date and amount', () => {
    const facts = extractDeclaredFacts([['Opening balance', '2026-01-01', '1000.00']], [], [])
    expect(facts).toMatchObject({ declaredPeriodStart: '2026-01-01', declaredOpeningBalance: 1000, ambiguous: false })
  })
})

describe('extractDeclaredFacts — explicit currency (Intl.supportedValuesOf)', () => {
  it('reads bracketed and labelled declarations', () => {
    expect(extractDeclaredFacts([], ['Betrag (EUR)'], []).declaredCurrency).toBe('EUR')
    expect(extractDeclaredFacts([['Account currency', 'USD']], [], []).declaredCurrency).toBe('USD')
    expect(extractDeclaredFacts([], ['Amount USD'], []).declaredCurrency).toBe('USD')
    expect(extractDeclaredFacts([], ['eur Amount'], []).declaredCurrency).toBe('EUR')
    expect(extractDeclaredFacts([['Opening balance', '€1000.00']], [], []).declaredCurrency).toBe('EUR')
    expect(extractDeclaredFacts([['Opening balance (EUR)', '1000.00']], [], []).declaredCurrency).toBe('EUR')
    expect(extractDeclaredFacts([['Amounts in usd']], [], []).declaredCurrency).toBe('USD')
    expect(extractDeclaredFacts([['Starting balance', '$12.50']], [], []).ambiguous).toBe(true)
  })

  it('does not invent a currency from ordinary header words', () => {
    for (const header of ['Net Amount', 'All Amount']) {
      const facts = extractDeclaredFacts([], ['Date', 'Description', header], [])
      expect(facts.declaredCurrency).toBeNull()
      expect(facts.ambiguous).toBe(false)
    }
  })

  it('an explicit unsupported code (XYZ) is an invalid declaration, not silence', () => {
    const facts = extractDeclaredFacts([['Currency: XYZ']], [], [])
    expect(facts.declaredCurrency).toBeNull()
    expect(facts.ambiguous).toBe(true)
  })

  it('conflicting codes report the INVALID sentinel', () => {
    const facts = extractDeclaredFacts(
      [],
      ['Date', 'Description', 'Amount', 'Currency'],
      [['2026-01-01', 'A', '1.00', 'USD'], ['2026-01-02', 'B', '2.00', 'EUR']],
    )
    expect(facts.declaredCurrency).toBe(`${CONFLICTING_CURRENCY_PREFIX}EUR,USD`)
    expect(facts.ambiguous).toBe(true)
  })
})

describe('extractDeclaredFacts — currency symbols with explicit declarations', () => {
  it('does not treat ordinary words or unmapped memo labels as split currency declarations', () => {
    const facts = extractDeclaredFacts([], ['Memo CAD', 'All debits', 'Credits'], [['£5', '$4.50', '']], [1, 2])
    expect(facts).toMatchObject({ declaredCurrency: null, ambiguous: true })
    expect(extractDeclaredFacts([], ['ALL DEBITS', 'Top up'], [['', '1.00']], [0, 1]))
      .toMatchObject({ declaredCurrency: null, ambiguous: false })
    expect(extractDeclaredFacts([], ['Debit (ALL)', 'Credit (TOP)'], [], [0, 1]))
      .toMatchObject({ declaredCurrency: 'INVALID:ALL,TOP', ambiguous: true })
  })

  it.each(['Debit XYZ', 'Credit (XYZ)'])('does not confirm an unsupported code on %s with a separate USD declaration', header => {
    expect(extractDeclaredFacts([], [header, 'Currency'], [['$4.50', 'USD']], [0])).toMatchObject({ ambiguous: true })
  })

  it('includes a plural currency column when checking a mapped monetary header', () => {
    expect(extractDeclaredFacts([], ['Paid out CAD', 'Currencies'], [['$4.50', 'USD']], [0]))
      .toMatchObject({ declaredCurrency: 'INVALID:CAD,USD', ambiguous: true })
  })

  it('counts a conflicting credit header even if all amounts are debits', () => {
    const facts = extractDeclaredFacts([['Currency', 'USD']], ['Money out', 'Money in CAD'], [['$4.50', '']], [0, 1])
    expect(facts).toMatchObject({ declaredCurrency: 'INVALID:CAD,USD', ambiguous: true })
  })

  it('confirms $ amounts with an explicit USD header', () => {
    const facts = extractDeclaredFacts(
      [],
      ['Date', 'Description', 'Amount USD'],
      [['2026-01-01', 'Coffee', '$12.50'], ['2026-01-02', 'Refund', '($3.00)']],
      [2],
    )
    expect(facts).toMatchObject({ declaredCurrency: 'USD', ambiguous: false })
  })

  it('confirms £ amounts with an explicit GBP declaration', () => {
    const facts = extractDeclaredFacts(
      [['Account currency', 'GBP']],
      ['Date', 'Description', 'Amount (£)'],
      [['2026-01-01', 'Coffee', '-£12.50']],
      [2],
    )
    expect(facts).toMatchObject({ declaredCurrency: 'GBP', ambiguous: false })
  })

  it('accepts another explicitly declared dollar currency with $ symbols', () => {
    const facts = extractDeclaredFacts([], ['Date', 'Description', 'Amount CAD'], [['2026-01-01', 'Coffee', '$12.50']], [2])
    expect(facts).toMatchObject({ declaredCurrency: 'CAD', ambiguous: false })
  })

  it('keeps bare $ and £ fail-closed without an explicit code', () => {
    expect(extractDeclaredFacts([], ['Date', 'Description', 'Amount ($)'], [['2026-01-01', 'Coffee', '$12.50']], [2]))
      .toMatchObject({ declaredCurrency: null, ambiguous: true })
    expect(extractDeclaredFacts([], ['Date', 'Description', 'Amount (£)'], [['2026-01-01', 'Coffee', '£12.50']], [2]))
      .toMatchObject({ declaredCurrency: null, ambiguous: true })
  })

  it('keeps conflicting code and symbol declarations fail-closed', () => {
    const facts = extractDeclaredFacts([], ['Date', 'Description', 'Amount USD'], [['2026-01-01', 'Coffee', '£12.50']], [2])
    expect(facts.declaredCurrency).toBe(`${CONFLICTING_CURRENCY_PREFIX}GBP,USD`)
    expect(facts.ambiguous).toBe(true)
  })

  it('keeps a mismatched $ symbol against a non-dollar code fail-closed', () => {
    const facts = extractDeclaredFacts([], ['Date', 'Description', 'Amount EUR'], [['2026-01-01', 'Coffee', '$12.50']], [2])
    expect(facts.ambiguous).toBe(true)
  })

  it('keeps a mixture of $ and £ with one explicit code fail-closed', () => {
    const facts = extractDeclaredFacts([], ['Date', 'Description', 'Amount USD'], [['2026-01-01', 'Coffee', '$12.50'], ['2026-01-02', 'Tea', '£3.00']], [2])
    expect(facts).toMatchObject({ declaredCurrency: `${CONFLICTING_CURRENCY_PREFIX}GBP,USD`, ambiguous: true })
  })

  it('ignores currency symbols outside the amount columns (memo text)', () => {
    const facts = extractDeclaredFacts(
      [],
      ['Date', 'Description', 'Amount USD'],
      [['2026-01-01', 'Tea £3', '$12.50']],
      [2],
    )
    expect(facts).toMatchObject({ declaredCurrency: 'USD', ambiguous: false })
  })
})
