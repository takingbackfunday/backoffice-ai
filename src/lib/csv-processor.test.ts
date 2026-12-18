import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { processCSV, parseAmount, type CsvMapping } from '@/lib/csv-processor'
import { buildDuplicateHash } from '@/lib/dedup'

const fixture = (name: string) => readFileSync(join(__dirname, '__fixtures__', name), 'utf8')

const baseMapping: CsvMapping = {
  dateCol: 'Date',
  amountCol: 'Amount',
  descCol: 'Description',
  dateFormat: 'DD.MM.YYYY',
  amountSign: 'normal',
}

describe('processCSV — DD.MM.YYYY date format', () => {
  const csv = [
    'Date,Description,Amount',
    '23.07.2026,Grocery Store,-45.50',
    '01.01.2026,Salary,3200.00',
    '5.3.2026,No Padding Day,-1.25',
  ].join('\n')

  it('parses dot-separated dates', () => {
    const result = processCSV(csv, baseMapping, 'acct-1')
    expect(result.skippedCount).toBe(0)
    expect(result.rows).toHaveLength(3)
    expect(result.rows[0].date.toISOString().slice(0, 10)).toBe('2026-07-23')
    expect(result.rows[1].date.toISOString().slice(0, 10)).toBe('2026-01-01')
  })

  it('accepts non-padded day and month', () => {
    const result = processCSV(csv, baseMapping, 'acct-1')
    expect(result.rows[2].date.toISOString().slice(0, 10)).toBe('2026-03-05')
  })

  it('rejects invalid dot dates', () => {
    const bad = 'Date,Description,Amount\n45.07.2026,Bad Day,-1.00\n10.13.2026,Bad Month,-2.00'
    const result = processCSV(bad, baseMapping, 'acct-1')
    expect(result.rows).toHaveLength(0)
    expect(result.skippedCount).toBe(2)
  })

  it('does not parse dot dates under slash formats', () => {
    const result = processCSV(csv, { ...baseMapping, dateFormat: 'DD/MM/YYYY' }, 'acct-1')
    expect(result.rows).toHaveLength(0)
    expect(result.skippedCount).toBe(3)
  })

  it('slash dates still parse under their own format', () => {
    const slashCsv = 'Date,Description,Amount\n31/12/2024,Party,-99.00'
    const result = processCSV(slashCsv, { ...baseMapping, dateFormat: 'DD/MM/YYYY' }, 'acct-1')
    expect(result.rows).toHaveLength(1)
    expect(result.rows[0].date.toISOString().slice(0, 10)).toBe('2024-12-31')
  })
})

describe('parseAmount — US and European number formats', () => {
  it('parses US format with comma thousands', () => {
    expect(parseAmount('1,234.56', false)).toBe(1234.56)
    expect(parseAmount('$1,234.56', false)).toBe(1234.56)
  })

  it('parses European format with dot thousands and comma decimal', () => {
    expect(parseAmount('1.234,56', false)).toBe(1234.56)
    expect(parseAmount('€ 1.234,56', false)).toBe(1234.56)
  })

  it('parses a bare decimal comma', () => {
    expect(parseAmount('-45,50', false)).toBe(-45.5)
    expect(parseAmount('12,5', false)).toBe(12.5)
  })

  it('treats a lone comma grouping 3 digits as thousands', () => {
    expect(parseAmount('1,234', false)).toBe(1234)
  })

  it('parses multi-group thousands in both styles', () => {
    expect(parseAmount('1,234,567.89', false)).toBe(1234567.89)
    expect(parseAmount('1.234.567,89', false)).toBe(1234567.89)
  })

  it('parses plain dot decimals and integers', () => {
    expect(parseAmount('3200.00', false)).toBe(3200)
    expect(parseAmount('1234', false)).toBe(1234)
  })

  it('handles parenthesised negatives', () => {
    expect(parseAmount('(1.234,56)', false)).toBe(-1234.56)
    expect(parseAmount('(1,234.56)', false)).toBe(-1234.56)
  })

  it('handles trailing-minus negatives (German Soll style)', () => {
    expect(parseAmount('45,50-', false)).toBe(-45.5)
  })

  it('applies the inverted sign flag', () => {
    expect(parseAmount('12,50', true)).toBe(-12.5)
    expect(parseAmount('-12,50', true)).toBe(12.5)
  })

  it('returns null for non-numeric values', () => {
    expect(parseAmount('abc', false)).toBeNull()
    expect(parseAmount('', false)).toBeNull()
  })
})

describe('processCSV — European semicolon CSV with comma decimals', () => {
  it('parses amounts and dot dates correctly', () => {
    const csv = [
      'Date;Description;Amount',
      '23.07.2026;Grocery Store;-45,50',
      '01.01.2026;Salary;3.200,00',
    ].join('\n')
    const result = processCSV(csv, baseMapping, 'acct-1')
    expect(result.skippedCount).toBe(0)
    expect(result.rows).toHaveLength(2)
    expect(result.rows[0].amount).toBe(-45.5)
    expect(result.rows[1].amount).toBe(3200)
    expect(result.rows[0].date.toISOString().slice(0, 10)).toBe('2026-07-23')
  })
})

describe('processCSV — automatic date format detection (no dateFormat in mapping)', () => {
  const autoMapping: CsvMapping = {
    dateCol: 'Date',
    amountCol: 'Amount',
    descCol: 'Description',
    amountSign: 'normal',
  }

  it('detects DD.MM.YYYY from the data', () => {
    const csv = 'Date,Description,Amount\n23.07.2026,Grocery,-45.50\n01.01.2026,Salary,3200.00'
    const result = processCSV(csv, autoMapping, 'acct-1')
    expect(result.skippedCount).toBe(0)
    expect(result.rows[0].date.toISOString().slice(0, 10)).toBe('2026-07-23')
    expect(result.rows[1].date.toISOString().slice(0, 10)).toBe('2026-01-01')
  })

  it('detects ISO dates and ISO datetimes', () => {
    const csv = 'Date,Description,Amount\n2026-07-23,Grocery,-45.50\n2026-01-01T00:00:00,Salary,3200.00'
    const result = processCSV(csv, autoMapping, 'acct-1')
    expect(result.skippedCount).toBe(0)
    expect(result.rows[0].date.toISOString().slice(0, 10)).toBe('2026-07-23')
    expect(result.rows[1].date.toISOString().slice(0, 10)).toBe('2026-01-01')
  })

  it('detects MM/DD/YYYY when a day > 12 disambiguates', () => {
    const csv = 'Date,Description,Amount\n12/31/2024,Party,-99.00\n01/15/2025,Rent,-500.00'
    const result = processCSV(csv, autoMapping, 'acct-1')
    expect(result.skippedCount).toBe(0)
    expect(result.rows[0].date.toISOString().slice(0, 10)).toBe('2024-12-31')
    expect(result.rows[1].date.toISOString().slice(0, 10)).toBe('2025-01-15')
  })

  it('applies the US prior for fully ambiguous slash dates', () => {
    const csv = 'Date,Description,Amount\n05/06/2024,Ambiguous,-10.00'
    const result = processCSV(csv, autoMapping, 'acct-1')
    expect(result.skippedCount).toBe(0)
    expect(result.rows[0].date.toISOString().slice(0, 10)).toBe('2024-05-06')
  })

  it('parses stray rows that deviate from the file main format', () => {
    const csv = [
      'Date,Description,Amount',
      '23.07.2026,A,-1.00',
      '01.08.2026,B,-2.00',
      '15.08.2026,C,-3.00',
      '31.08.2026,D,-4.00',
      '2026-09-01T00:00:00,Stray ISO,-5.00',
    ].join('\n')
    const result = processCSV(csv, autoMapping, 'acct-1')
    expect(result.skippedCount).toBe(0)
    expect(result.rows).toHaveLength(5)
    expect(result.rows[4].date.toISOString().slice(0, 10)).toBe('2026-09-01')
  })

  it('skips unrecognisable dates with a clear error', () => {
    const csv = 'Date,Description,Amount\nnot-a-date,Grocery,-45.50\nstill-not,Salary,3200.00'
    const result = processCSV(csv, autoMapping, 'acct-1')
    expect(result.rows).toHaveLength(0)
    expect(result.skippedCount).toBe(2)
    expect(result.errors.some((e) => e.includes('not a recognisable date'))).toBe(true)
  })
})

describe('processCSV — statement preamble + row repair', () => {
  const chaseMapping: CsvMapping = {
    dateCol: 'Date',
    amountCol: 'Amount',
    descCol: 'Description',
    amountSign: 'normal',
  }

  it('skips the summary preamble, real header detected, repairs unquoted-comma memos', () => {
    const result = processCSV(fixture('chase-statement-preamble.csv'), chaseMapping, 'acct-1')
    // 4 real transactions; the beginning-balance marker row (empty amount) is skipped
    expect(result.totalParsed).toBe(5)
    expect(result.rows).toHaveLength(4)
    expect(result.skippedCount).toBe(1)
    expect(result.rows.map((r) => r.amount)).toEqual([2000, -300, -155, -100])
    expect(result.rows.map((r) => r.date.toISOString().slice(0, 10))).toEqual([
      '2026-01-02',
      '2026-01-03',
      '2026-01-04',
      '2026-01-05',
    ])
    // Memo text re-joined across the unquoted comma
    expect(result.rows[1].description).toContain('yard work')
    expect(result.rows[1].description).toContain('Conf# DEF456')
    expect(result.rows[2].description).toContain('clean air handler')
    expect(result.rows[2].description).toContain('Conf# GHI789')
  })

  it('reconciles parsed totals against the statement summary', () => {
    const result = processCSV(fixture('chase-statement-preamble.csv'), chaseMapping, 'acct-1')
    expect(result.reconciliation).toBeDefined()
    expect(result.reconciliation!.expectedCredits).toBe(2000)
    expect(result.reconciliation!.expectedDebits).toBe(-555)
    expect(result.reconciliation!.actualCredits).toBe(2000)
    expect(result.reconciliation!.actualDebits).toBe(-555)
    expect(result.reconciliation!.matched).toBe(true)
  })

  it('reconciles statement totals when the mapped amount sign is inverted', () => {
    const result = processCSV(
      fixture('chase-statement-preamble.csv'),
      { ...chaseMapping, amountSign: 'inverted' },
      'acct-1',
    )
    expect(result.reconciliation?.matched).toBe(true)
  })

  it('handles a German semicolon statement with a preamble', () => {
    const mapping: CsvMapping = {
      dateCol: 'Buchungstag',
      amountCol: 'Betrag (EUR)',
      descCol: 'Verwendungszweck',
      amountSign: 'normal',
    }
    const result = processCSV(fixture('n26-semicolon-preamble.csv'), mapping, 'acct-1')
    expect(result.skippedCount).toBe(0)
    expect(result.rows).toHaveLength(2)
    expect(result.rows[0].amount).toBe(-45.5)
    expect(result.rows[1].amount).toBe(3200)
    expect(result.rows[0].date.toISOString().slice(0, 10)).toBe('2026-01-23')
    expect(result.reconciliation).toBeUndefined() // no declared totals in this statement
  })
})

describe('processCSV — prose rows fail loudly once a format is established', () => {
  it('does not let the native Date parser invent dates from summary prose', () => {
    const autoMapping: CsvMapping = {
      dateCol: 'Date',
      amountCol: 'Amount',
      descCol: 'Description',
      amountSign: 'normal',
    }
    const csv = [
      'Date,Description,Amount',
      '01/05/2026,A,1.00',
      '01/06/2026,B,2.00',
      '01/07/2026,C,3.00',
      '01/08/2026,D,4.00',
      'Beginning balance as of 01/09/2026,E,5.00',
    ].join('\n')
    const result = processCSV(csv, autoMapping, 'acct-1')
    expect(result.rows).toHaveLength(4)
    expect(result.skippedCount).toBe(1)
    expect(result.errors.some((e) => e.includes('not a recognisable date'))).toBe(true)
  })
})

describe('processCSV — error reporting', () => {
  it('rejects an empty mapped header instead of binding to a blank column', () => {
    const result = processCSV('Date,,Amount\n2026-01-01,x,1.00', {
      ...baseMapping,
      descCol: '',
    }, 'acct-1')

    expect(result.errors.some((error) => error.includes('Column(s) not found'))).toBe(true)
    expect(result.rows).toHaveLength(0)
  })

  it('reports file positions for errors after a preamble', () => {
    const csv = [
      'Statement for account',
      'Account,123',
      'Period,2026',
      'Date,Description,Amount',
      '2026-01-01,A,1.00',
      'bad-date,B,2.00',
    ].join('\n')
    const result = processCSV(csv, {
      dateCol: 'Date',
      amountCol: 'Amount',
      descCol: 'Description',
      amountSign: 'normal',
    }, 'acct-1')

    expect(result.errors.some((error) => error.includes('Row 6:'))).toBe(true)
  })

  it('caps the error list and notes the overflow', () => {
    const autoMapping: CsvMapping = {
      dateCol: 'Date',
      amountCol: 'Amount',
      descCol: 'Description',
      amountSign: 'normal',
    }
    const rows = Array.from({ length: 25 }, (_, i) => `junk-${i},Row ${i},1.00`)
    const csv = ['Date,Description,Amount', ...rows].join('\n')
    const result = processCSV(csv, autoMapping, 'acct-1')
    expect(result.skippedCount).toBe(25)
    expect(result.errors.some((e) => e.includes('and 5 more row(s) failed to parse'))).toBe(true)
  })
})

describe('processCSV — repeated transactions', () => {
  const csv = 'Date,Description,Amount\n2026-01-05,Metro fare,-2.75\n2026-01-05,Metro fare,-2.75\n2026-01-06,Metro fare,-2.75'
  const mapping: CsvMapping = {
    dateCol: 'Date',
    amountCol: 'Amount',
    descCol: 'Description',
    amountSign: 'normal',
  }

  it('assigns distinct hashes to genuine repeats while preserving the first hash', () => {
    const accountId = 'acct-repeats'
    const { rows } = processCSV(csv, mapping, accountId)
    expect(rows).toHaveLength(3)
    expect(rows.map((row) => row.occurrence)).toEqual([0, 1, 0])
    expect(new Set(rows.map((row) => row.duplicateHash)).size).toBe(3)
    expect(rows[0].duplicateHash).toBe(buildDuplicateHash({
      accountId,
      date: rows[0].date,
      amount: -2.75,
      description: 'Metro fare',
    }))
  })

  it('is deterministic when processing the same CSV more than once', () => {
    const first = processCSV(csv, mapping, 'acct-repeats').rows.map((row) => row.duplicateHash)
    const second = processCSV(csv, mapping, 'acct-repeats').rows.map((row) => row.duplicateHash)
    expect(first).toEqual(second)
  })
})

describe('processCSV — split debit/credit columns', () => {
  const splitMapping: CsvMapping = {
    dateCol: 'Date',
    descCol: 'Description',
    amountMode: 'split',
    debitCol: 'Paid out',
    creditCol: 'Paid in',
    dateFormat: 'DD/MM/YYYY',
    amountSign: 'normal',
  }
  const csv = [
    'Date,Description,Paid out,Paid in,Balance',
    '01/03/2026,Tesco,45.20,,954.80',
    '02/03/2026,Salary,,2000.00,2954.80',
    '03/03/2026,Refund,0.00,12.00,2966.80',
  ].join('\n')

  it('parses money out as negative and money in as positive', () => {
    const result = processCSV(csv, splitMapping, 'acct-split')
    expect(result.rows.map((row) => row.amount)).toEqual([-45.2, 2000, 12])
    expect(result.skippedCount).toBe(0)
  })

  it('reports both empty and both non-zero cells instead of guessing', () => {
    const input = [
      'Date,Description,Paid out,Paid in,Balance',
      '01/03/2026,Empty,,,0',
      '02/03/2026,Ambiguous,10,5,15',
    ].join('\n')
    const result = processCSV(input, splitMapping, 'acct-split')
    expect(result.rows).toHaveLength(0)
    expect(result.errors.some((e) => e.includes('both "Paid out" and "Paid in" are empty'))).toBe(true)
    expect(result.errors.some((e) => e.includes('expected only one'))).toBe(true)
  })

  it('rejects a non-numeric value in either split column', () => {
    const result = processCSV('Date,Description,Paid out,Paid in,Balance\n01/03/2026,Invalid,abc,,100', splitMapping, 'acct-split')
    expect(result.rows).toHaveLength(0)
    expect(result.errors.some((error) => error.includes('"abc" in "Paid out" is not a valid number'))).toBe(true)
  })

  it('ignores amountSign in split mode', () => {
    const result = processCSV(csv, { ...splitMapping, amountSign: 'inverted' }, 'acct-split')
    expect(result.rows.map((row) => row.amount)).toEqual([-45.2, 2000, 12])
  })

  it('produces the same duplicate hash as a single signed amount column', () => {
    const split = processCSV(csv, splitMapping, 'acct-split').rows[0]
    const single = processCSV('Date,Description,Amount\n01/03/2026,Tesco,-45.20', {
      dateCol: 'Date', amountCol: 'Amount', descCol: 'Description', dateFormat: 'DD/MM/YYYY', amountSign: 'normal',
    }, 'acct-split').rows[0]
    expect(split.duplicateHash).toBe(single.duplicateHash)
  })

  it('reports missing split columns', () => {
    const result = processCSV(csv, { ...splitMapping, debitCol: 'Nope' }, 'acct-split')
    expect(result.errors[0]).toMatch(/^Column\(s\) not found/)
  })

  it('repairs unquoted description delimiters and reconciles split statement totals', () => {
    const result = processCSV(fixture('split-statement-preamble.csv'), {
      ...splitMapping,
      debitCol: 'Debit',
      creditCol: 'Credit',
    }, 'acct-split')
    expect(result.rows.map((row) => row.amount)).toEqual([2000, -300, -155, -100])
    expect(result.rows[2].description).toContain('clean air handler')
    expect(result.reconciliation?.matched).toBe(true)
  })
})

describe('processCSV — statement-header drafts (Stage C C2)', () => {
  const chaseMapping: CsvMapping = {
    dateCol: 'Date',
    amountCol: 'Amount',
    descCol: 'Description',
    amountSign: 'normal',
  }

  it('emits the declared interval, balances and totals from explicit as-of labels', () => {
    const result = processCSV(fixture('chase-statement-preamble.csv'), chaseMapping, 'acct-1')
    expect(result.statementHeader).toEqual({
      periodStart: '2026-01-01',
      periodEnd: '2026-01-31',
      declaredOpeningBalance: 1000,
      declaredClosingBalance: 2445,
      declaredTotals: { credits: 2000, debits: -555 },
      hasDeclaredValues: true,
    })
  })

  it('emits an all-null draft (nothing declared, never persisted) without as-of labels', () => {
    const result = processCSV(fixture('n26-semicolon-preamble.csv'), {
      dateCol: 'Buchungstag',
      amountCol: 'Betrag (EUR)',
      descCol: 'Verwendungszweck',
      amountSign: 'normal',
    }, 'acct-1')
    // Transaction dates (23.01 / 24.01.2026) must not become a period.
    expect(result.statementHeader).toEqual({
      periodStart: null,
      periodEnd: null,
      declaredOpeningBalance: null,
      declaredClosingBalance: null,
      declaredTotals: null,
      hasDeclaredValues: false,
    })
  })

  it('emits an all-null draft for a clean file with no preamble', () => {
    const result = processCSV('Date,Description,Amount\n2026-01-01,A,1.00', chaseMapping, 'acct-1')
    expect(result.statementHeader.hasDeclaredValues).toBe(false)
    expect(result.statementHeader.periodStart).toBeNull()
  })

  it('still declares totals when only totals are present, without inventing a period', () => {
    const csv = [
      'Description,,Summary Amt.',
      'Total credits,,"2,000.00"',
      'Total debits,,"-555.00"',
      '',
      'Date,Description,Amount',
      '1/2/2026,A,2000.00',
      '1/3/2026,B,-555.00',
    ].join('\n')
    const result = processCSV(csv, chaseMapping, 'acct-1')
    expect(result.statementHeader.periodStart).toBeNull()
    expect(result.statementHeader.declaredTotals).toEqual({ credits: 2000, debits: -555 })
    expect(result.statementHeader.hasDeclaredValues).toBe(true)
  })
})
