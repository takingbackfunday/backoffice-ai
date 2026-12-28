import { describe, expect, it } from 'vitest'
import { evaluateStatement, statementScope } from './evaluate'
import type { CheckInput, CheckLine, LedgerFact } from './check'
import type { SourceOutcomeCounts } from './policy'

const OBSERVED_LIMIT =
  'Checked imported rows only; no statement period was declared, so coverage is unknown.'

function line(partial: Partial<CheckLine> & { ordinal: number }): CheckLine {
  return {
    date: '2026-01-05',
    amount: '-12.50',
    description: 'Coffee',
    transactionId: null,
    outcome: 'INSERTED',
    bankHash: `hash-${partial.ordinal}`,
    occurrence: 0,
    ...partial,
  }
}

function ledger(id: string, partial: Partial<LedgerFact> = {}): LedgerFact {
  return { id, date: '2026-01-05', amount: '-12.50', ...partial }
}

type InputOver = Omit<Partial<CheckInput>, 'counts'> & { counts?: Partial<SourceOutcomeCounts> }

function makeInput(lines: CheckLine[], ledgerArr: LedgerFact[], over: InputOver = {}): CheckInput {
  const computed = {
    inserted: 0, matchedExisting: 0, sourceOnly: 0,
    excluded: 0, locked: 0, unreadable: 0, rejected: 0, ambiguous: 0,
  }
  for (const l of lines) {
    if (l.outcome === 'INSERTED') computed.inserted++
    else if (l.outcome === 'MATCHED_EXISTING') computed.matchedExisting++
    else if (l.outcome === 'SOURCE_ONLY') computed.sourceOnly++
    else if (l.outcome === 'EXCLUDED_OWNER') computed.excluded++
    else if (l.outcome === 'AMBIGUOUS_PENDING') computed.ambiguous++
  }
  const counts: SourceOutcomeCounts = { ...computed, ...(over.counts ?? {}) }
  const countOnly = (counts.locked ?? 0) + (counts.unreadable ?? 0) + (counts.rejected ?? 0)
  const inputCount = over.inputCount ?? lines.length + countOnly
  return {
    batchId: 'batch-1',
    accountId: 'acct-1',
    asOf: '2026-02-01T00:00:00.000Z',
    accountCurrency: 'EUR',
    currency: 'EUR',
    currencyBasis: 'ACCOUNT',
    basis: 'DECLARED_PERIOD',
    completeness: 'COMPLETE',
    start: '2026-01-01',
    end: '2026-01-31',
    opening: null,
    closing: null,
    credits: null,
    debits: null,
    lines,
    ledger: ledgerArr,
    repairs: [],
    ...over,
    counts,
    inputCount,
  }
}

describe('statementScope', () => {
  it('uses the declared interval when both sides exist, even if rows are wider', () => {
    const lines = [
      line({ ordinal: 0, date: '2025-12-01' }),
      line({ ordinal: 1, date: '2026-02-15' }),
    ]
    expect(statementScope({ start: '2026-01-01', end: '2026-01-31', lines })).toEqual({
      from: '2026-01-01',
      to: '2026-01-31',
    })
  })

  it.each([
    { start: '2026-01-01', end: null },
    { start: null, end: '2026-01-31' },
    { start: null, end: null },
  ])('falls back to the observed span with %s', (sides) => {
    const lines = [
      line({ ordinal: 0, date: '2026-01-20' }),
      line({ ordinal: 1, date: '2026-01-03' }),
      line({ ordinal: 2, date: '2026-01-31' }),
    ]
    expect(statementScope({ ...sides, lines })).toEqual({ from: '2026-01-03', to: '2026-01-31' })
  })

  it('returns null scope for empty lines without declared dates, declared scope when present', () => {
    expect(statementScope({ start: null, end: null, lines: [] })).toEqual({ from: null, to: null })
    expect(statementScope({ start: '2026-01-01', end: '2026-01-31', lines: [] })).toEqual({
      from: '2026-01-01',
      to: '2026-01-31',
    })
  })
})

describe('evaluateStatement — passes', () => {
  it('passes a complete declared statement with matching internal facts', () => {
    const lines = [
      line({ ordinal: 0, transactionId: 'tx1' }),
      line({
        ordinal: 1, date: '2026-01-06', amount: '100.00', description: 'Salary',
        transactionId: 'tx2', outcome: 'MATCHED_EXISTING',
      }),
    ]
    const result = evaluateStatement(makeInput(lines, [
      ledger('tx1'),
      ledger('tx2', { date: '2026-01-06', amount: '100.00' }),
    ], { opening: '0.00', closing: '87.50', credits: '100.00', debits: '12.50' }))

    expect(result.status).toBe('pass')
    expect(result.matched).toBe(2)
    expect(result.from).toBe('2026-01-01')
    expect(result.to).toBe('2026-01-31')
    expect(result.limit).toBeNull()
    expect(result.netDifference).toBe('0.00')
    expect(result.missing).toEqual([])
    expect(result.changed).toEqual([])
    expect(result.extra).toEqual([])
    expect(result.groups).toEqual([])
    expect(result.discrepancies).toEqual([])
    expect(result.batchId).toBe('batch-1')
    expect(result.currency).toBe('EUR')
    expect(result.basis).toBe('DECLARED_PERIOD')
  })

  it('passes two identical purchases linked to two distinct entries (matched by count)', () => {
    const lines = [
      line({ ordinal: 0, transactionId: 'tx1', description: 'Coffee A' }),
      line({ ordinal: 1, transactionId: 'tx2', description: 'Coffee B', bankHash: 'hash-1', occurrence: 1 }),
    ]
    const result = evaluateStatement(makeInput(lines, [ledger('tx2'), ledger('tx1')]))
    expect(result.status).toBe('pass')
    expect(result.matched).toBe(2)
  })

  it('passes an observed-span statement with the exact coverage caveat, never a month claim', () => {
    const lines = [line({ ordinal: 0, transactionId: 'tx1', date: '2026-01-05' })]
    const result = evaluateStatement(makeInput(lines, [ledger('tx1')], {
      start: null, end: null, basis: 'OBSERVED_SPAN',
    }))
    expect(result.status).toBe('pass')
    expect(result.from).toBe('2026-01-05')
    expect(result.to).toBe('2026-01-05')
    expect(result.limit).toBe(OBSERVED_LIMIT)
  })

  it('keeps refunds as separate signed groups from purchases', () => {
    const lines = [
      line({ ordinal: 0, transactionId: 'tx-purchase', amount: '-63.00', description: 'Refund purchase' }),
      line({ ordinal: 1, transactionId: 'tx-refund', amount: '63.00', description: 'Refund' }),
    ]
    const result = evaluateStatement(makeInput(lines, [
      ledger('tx-refund', { amount: '63.00' }),
      ledger('tx-purchase', { amount: '-63.00' }),
    ]))
    expect(result.status).toBe('pass')
    expect(result.matched).toBe(2)
  })

  it('does not clear an absent required link by amount', () => {
    const lines = [line({ ordinal: 0, transactionId: null, outcome: 'MATCHED_EXISTING' })]
    const result = evaluateStatement(makeInput(lines, [ledger('tx9')]))
    expect(result.status).toBe('unavailable')
    expect(result.matched).toBe(0)
    expect(result.extra).toEqual([])
  })

  it('repairs an unlinked source_only row via exact hash + occurrence on an unused live entry', () => {
    const lines = [line({ ordinal: 0, outcome: 'SOURCE_ONLY', bankHash: 'the-hash', occurrence: 2 })]
    const result = evaluateStatement(makeInput(lines, [ledger('tx-repaired')], {
      repairs: [{ bankHash: 'the-hash', occurrence: 2, transactionId: 'tx-repaired' }],
    }))
    expect(result.status).toBe('pass')
    expect(result.matched).toBe(1)
    expect(result.missing).toEqual([])
    expect(result.extra).toEqual([])
  })

  it('handles thousands of identical rows in linear time (reversed ledger order)', () => {
    const n = 2000
    const lines: CheckLine[] = []
    const ledgerArr: LedgerFact[] = []
    for (let i = 0; i < n; i++) {
      lines.push(line({ ordinal: i, transactionId: `tx-${i}`, bankHash: `h-${i}`, occurrence: i }))
    }
    for (let i = n - 1; i >= 0; i--) ledgerArr.push(ledger(`tx-${i}`))
    const result = evaluateStatement(makeInput(lines, ledgerArr))
    expect(result.status).toBe('pass')
    expect(result.matched).toBe(n)
  })
})

describe('evaluateStatement — known differences', () => {
  it('shows one statement-only row for 2 identical purchases against 1 ledger entry, not ambiguity', () => {
    const lines = [
      line({ ordinal: 0, transactionId: 'tx1' }),
      line({ ordinal: 1, transactionId: 'tx-gone', description: 'Coffee second', bankHash: 'hash-1', occurrence: 1 }),
    ]
    const result = evaluateStatement(makeInput(lines, [ledger('tx1')]))
    expect(result.status).toBe('difference')
    expect(result.matched).toBe(1)
    expect(result.missing).toEqual([
      { ordinal: 1, date: '2026-01-05', amount: '-12.50', description: 'Coffee second' },
    ])
    expect(result.groups).toEqual([])
  })

  it('never passes on net zero: changed links with offsetting amounts are differences', () => {
    const lines = [
      line({ ordinal: 0, amount: '500.00', transactionId: 'tx1' }),
      line({ ordinal: 1, amount: '-200.00', transactionId: 'tx2' }),
    ]
    const result = evaluateStatement(makeInput(lines, [
      ledger('tx1', { amount: '800.00' }),
      ledger('tx2', { amount: '-500.00' }),
    ]))
    expect(result.status).toBe('difference')
    expect(result.netDifference).toBe('0.00')
    expect(result.matched).toBe(0)
    expect(result.changed).toHaveLength(2)
    expect(result.extra).toEqual([])
  })

  it('shows a changed date/amount link with both facts, even when moved outside the period', () => {
    const lines = [line({ ordinal: 0, transactionId: 'tx1' })]
    const result = evaluateStatement(makeInput(lines, [
      ledger('tx1', { date: '2026-02-05', amount: '-10.00' }),
    ]))
    expect(result.status).toBe('difference')
    expect(result.changed).toEqual([{
      statement: { ordinal: 0, date: '2026-01-05', amount: '-12.50', description: 'Coffee' },
      ledger: { id: 'tx1', date: '2026-02-05', amount: '-10.00' },
    }])
    // Moved entry is reserved by the link: not a period extra, excluded from net.
    expect(result.extra).toEqual([])
    expect(result.netDifference).toBe('-12.50')
    expect(result.matched).toBe(0)
  })

  it('never transfers a missing explicit ID by amount: same-facts replacement stays missing + extra', () => {
    const lines = [line({ ordinal: 0, transactionId: 'tx-gone' })]
    const result = evaluateStatement(makeInput(lines, [ledger('tx-other')]))
    expect(result.status).toBe('difference')
    expect(result.matched).toBe(0)
    expect(result.missing).toEqual([
      { ordinal: 0, date: '2026-01-05', amount: '-12.50', description: 'Coffee' },
    ])
    expect(result.missing[0]).not.toHaveProperty('possibleRepairId')
    expect(result.extra).toEqual([{ id: 'tx-other', date: '2026-01-05', amount: '-12.50' }])
    expect(result.groups).toEqual([])
  })

  it('annotates a missing explicit ID with possibleRepairId when a proven re-import exists, still a difference', () => {
    const lines = [line({ ordinal: 0, transactionId: 'tx-gone', bankHash: 'h1', occurrence: 0 })]
    const result = evaluateStatement(makeInput(lines, [ledger('tx-new')], {
      repairs: [{ bankHash: 'h1', occurrence: 0, transactionId: 'tx-new' }],
    }))
    expect(result.status).toBe('difference')
    expect(result.matched).toBe(0)
    expect(result.missing).toEqual([{
      ordinal: 0, date: '2026-01-05', amount: '-12.50', description: 'Coffee', possibleRepairId: 'tx-new',
    }])
    // The possible repair is consumed as identified, not also listed as extra.
    expect(result.extra).toEqual([])
  })

  it.each([
    ['wrong occurrence', [{ bankHash: 'h1', occurrence: 1, transactionId: 'tx-new' }], [ledger('tx-new')]],
    ['wrong hash', [{ bankHash: 'other', occurrence: 0, transactionId: 'tx-new' }], [ledger('tx-new')]],
    ['repair entry absent from ledger', [{ bankHash: 'h1', occurrence: 0, transactionId: 'tx-new' }], []],
    ['repair amount mismatch', [{ bankHash: 'h1', occurrence: 0, transactionId: 'tx-new' }], [ledger('tx-new', { amount: '-9.99' })]],
    ['repair date mismatch', [{ bankHash: 'h1', occurrence: 0, transactionId: 'tx-new' }], [ledger('tx-new', { date: '2026-01-06' })]],
  ])('missing explicit ID gets no possibleRepairId with %s', (_label, repairs, ledgerArr) => {
    const lines = [line({ ordinal: 0, transactionId: 'tx-gone', bankHash: 'h1', occurrence: 0 })]
    const result = evaluateStatement(makeInput(lines, ledgerArr, { repairs }))
    expect(result.status).toBe('difference')
    expect(result.missing).toHaveLength(1)
    expect(result.missing[0]).not.toHaveProperty('possibleRepairId')
  })

  it('does not guess a possibleRepairId when two repair candidates match', () => {
    const lines = [line({ ordinal: 0, transactionId: 'tx-gone', bankHash: 'h1', occurrence: 0 })]
    const result = evaluateStatement(makeInput(lines, [ledger('tx-a'), ledger('tx-b')], {
      repairs: [
        { bankHash: 'h1', occurrence: 0, transactionId: 'tx-a' },
        { bankHash: 'h1', occurrence: 0, transactionId: 'tx-b' },
      ],
    }))
    expect(result.status).toBe('difference')
    expect(result.missing[0]).not.toHaveProperty('possibleRepairId')
    expect(result.extra.map((e) => e.id)).toEqual(['tx-a', 'tx-b'])
  })

  it('does not annotate a repair whose entry is already reserved by another link', () => {
    const lines = [
      line({ ordinal: 0, transactionId: 'tx-gone', bankHash: 'h1', occurrence: 0 }),
      line({ ordinal: 1, transactionId: 'tx-b', bankHash: 'h2', occurrence: 0, description: 'Other' }),
    ]
    const result = evaluateStatement(makeInput(lines, [ledger('tx-b')], {
      repairs: [{ bankHash: 'h1', occurrence: 0, transactionId: 'tx-b' }],
    }))
    expect(result.status).toBe('difference')
    expect(result.matched).toBe(1)
    expect(result.missing).toHaveLength(1)
    expect(result.missing[0]).not.toHaveProperty('possibleRepairId')
    expect(result.extra).toEqual([])
  })

  it('keeps an unresolved source_only row missing even when an entry ties its count', () => {
    const lines = [line({ ordinal: 0, outcome: 'SOURCE_ONLY', bankHash: 'h1', occurrence: 0 })]
    const result = evaluateStatement(makeInput(lines, [ledger('tx-unrelated')]))
    expect(result.status).toBe('difference')
    expect(result.matched).toBe(0)
    expect(result.missing).toHaveLength(1)
    expect(result.extra).toEqual([{ id: 'tx-unrelated', date: '2026-01-05', amount: '-12.50' }])
  })

  it('does not repair a source_only row from an ambiguous repair set', () => {
    const lines = [line({ ordinal: 0, outcome: 'SOURCE_ONLY', bankHash: 'h1', occurrence: 0 })]
    const result = evaluateStatement(makeInput(lines, [ledger('tx-a'), ledger('tx-b')], {
      repairs: [
        { bankHash: 'h1', occurrence: 0, transactionId: 'tx-a' },
        { bankHash: 'h1', occurrence: 0, transactionId: 'tx-b' },
      ],
    }))
    expect(result.status).toBe('difference')
    expect(result.matched).toBe(0)
    expect(result.missing).toHaveLength(1)
    expect(result.extra.map((e) => e.id)).toEqual(['tx-a', 'tx-b'])
  })

  it('does not let a repair clear two rows: one unused entry repairs at most one row', () => {
    const lines = [
      line({ ordinal: 0, outcome: 'SOURCE_ONLY', bankHash: 'h1', occurrence: 0 }),
      line({ ordinal: 1, transactionId: null, outcome: 'SOURCE_ONLY', bankHash: 'h2', occurrence: 0 }),
    ]
    const result = evaluateStatement(makeInput(lines, [ledger('tx1')], {
      repairs: ['h1', 'h2'].map(bankHash => ({ bankHash, occurrence: 0, transactionId: 'tx1' })),
    }))
    // The same entry must never cover both rows.
    expect(result.status).toBe('difference')
    expect(result.matched).toBe(1)
    expect(result.missing.map((m) => m.ordinal)).toEqual([1])
  })

  it('names an excluded owner row as missing (difference) even when evidence is incomplete, and hides ledger extras', () => {
    const lines = [
      line({ ordinal: 0, transactionId: 'tx1' }),
      line({ ordinal: 1, outcome: 'EXCLUDED_OWNER', description: 'Skipped by owner' }),
    ]
    const result = evaluateStatement(makeInput(lines, [
      ledger('tx1'),
      ledger('tx-extra', { date: '2026-01-10', amount: '5.00' }),
    ], { completeness: 'INCOMPLETE' }))
    expect(result.status).toBe('difference')
    expect(result.missing.map((m) => m.ordinal)).toEqual([1])
    expect(result.extra).toEqual([])
    expect(result.limit).toContain('incomplete')
  })

  it('does not call an ambiguous row missing or matched when counts tie', () => {
    const lines = [line({ ordinal: 0, outcome: 'AMBIGUOUS_PENDING' })]
    const result = evaluateStatement(makeInput(lines, [ledger('tx1')], { completeness: 'INCOMPLETE' }))
    expect(result.status).toBe('unavailable')
    expect(result.matched).toBe(0)
    expect(result.missing).toHaveLength(0)
    expect(result.extra).toEqual([])
  })

  it('reports only the excess count when no identity is provable', () => {
    const rows = ['A', 'B'].map((description, ordinal) => line({ description, ordinal, outcome: 'AMBIGUOUS_PENDING' }))
    const result = evaluateStatement(makeInput(rows, [ledger('tx1')], { completeness: 'INCOMPLETE' }))
    expect(result.status).toBe('difference')
    expect(result.groups).toEqual([{ date: '2026-01-05', amount: '-12.50', side: 'statement', count: 1 }])
    expect(result.missing).toEqual([])
    expect(result.netDifference).toBeNull()
  })

  it('reports excess ledger entries as a difference only with complete evidence', () => {
    const lines = [line({ ordinal: 0, transactionId: 'tx1' })]
    const result = evaluateStatement(makeInput(lines, [
      ledger('tx1'),
      ledger('tx-extra', { date: '2026-01-10', amount: '5.00' }),
    ]))
    expect(result.status).toBe('difference')
    expect(result.matched).toBe(1)
    expect(result.extra).toEqual([{ id: 'tx-extra', date: '2026-01-10', amount: '5.00' }])
    expect(result.groups).toEqual([])
    expect(result.netDifference).toBe('-5.00')
  })

  it('reserves a linked entry once: a duplicate claim on the same ID stays missing', () => {
    const lines = [
      line({ ordinal: 0, transactionId: 'tx1' }),
      line({ ordinal: 1, transactionId: 'tx1', bankHash: 'hash-1', occurrence: 1 }),
    ]
    const result = evaluateStatement(makeInput(lines, [ledger('tx1')]))
    expect(result.status).toBe('difference')
    expect(result.matched).toBe(1)
    expect(result.missing.map((m) => m.ordinal)).toEqual([1])
    expect(result.limit).toContain('duplicated')
  })
})

describe('evaluateStatement — internal statement facts', () => {
  it('reports a closing mismatch before ledger differences, alongside known missing rows', () => {
    const lines = [
      line({ ordinal: 0, transactionId: 'tx1' }),
      line({ ordinal: 1, transactionId: 'tx-gone', date: '2026-01-07', amount: '-2.50', bankHash: 'h2' }),
    ]
    const result = evaluateStatement(makeInput(lines, [ledger('tx1')], {
      opening: '100.00', closing: '86.00',
    }))
    expect(result.status).toBe('internal_mismatch')
    expect(result.discrepancies).toEqual([
      { field: 'closing', declared: '86.00', calculated: '85.00' },
    ])
    expect(result.missing.map((m) => m.ordinal)).toEqual([1])
    expect(result.limit).toBeNull()
  })

  it('reports credits and debits discrepancies; debits compare by magnitude', () => {
    const lines = [
      line({ ordinal: 0, amount: '100.00', transactionId: 'tx1' }),
      line({ ordinal: 1, amount: '-40.00', transactionId: 'tx2' }),
    ]
    const tied = evaluateStatement(makeInput(lines, [
      ledger('tx1', { amount: '100.00' }),
      ledger('tx2', { amount: '-40.00' }),
    ], { credits: '100.00', debits: '40.00' }))
    expect(tied.status).toBe('pass')
    expect(tied.discrepancies).toEqual([])

    const off = evaluateStatement(makeInput(lines, [
      ledger('tx1', { amount: '100.00' }),
      ledger('tx2', { amount: '-40.00' }),
    ], { credits: '90.00', debits: '50.00' }))
    expect(off.status).toBe('internal_mismatch')
    expect(off.discrepancies).toEqual([
      { field: 'credits', declared: '90.00', calculated: '100.00' },
      { field: 'debits', declared: '50.00', calculated: '40.00' },
    ])
  })

  it('does not manufacture an internal mismatch from a locked row omitted from captured lines', () => {
    const lines = [line({ ordinal: 0, transactionId: 'tx1' })]
    const result = evaluateStatement(makeInput(lines, [ledger('tx1')], {
      completeness: 'INCOMPLETE',
      counts: { locked: 1 },
      // Closing reflects the full file including the locked -7.50 row.
      opening: '100.00', closing: '80.00',
    }))
    expect(result.discrepancies).toEqual([])
    expect(result.status).toBe('unavailable')
    expect(result.limit).toContain('incomplete')
    expect(result.limit).toContain('1 locked')
    expect(result.netDifference).toBeNull()
  })

  it('includes excluded rows in internal sums (all contributing rows known)', () => {
    const lines = [
      line({ ordinal: 0, transactionId: 'tx1' }),
      line({ ordinal: 1, outcome: 'EXCLUDED_OWNER', amount: '-7.50', date: '2026-01-08' }),
    ]
    const tied = evaluateStatement(makeInput(lines, [ledger('tx1')], {
      completeness: 'INCOMPLETE',
      opening: '100.00', closing: '80.00',
    }))
    expect(tied.discrepancies).toEqual([])
    expect(tied.status).toBe('difference')

    const off = evaluateStatement(makeInput(lines, [ledger('tx1')], {
      completeness: 'INCOMPLETE',
      opening: '100.00', closing: '87.50',
    }))
    expect(off.status).toBe('internal_mismatch')
    expect(off.discrepancies).toEqual([
      { field: 'closing', declared: '87.50', calculated: '80.00' },
    ])
  })

  it('treats absent declared balances/totals as not checked, not failed', () => {
    const lines = [line({ ordinal: 0, transactionId: 'tx1' })]
    const result = evaluateStatement(makeInput(lines, [ledger('tx1')], {
      opening: '100.00', closing: null, credits: null, debits: null,
    }))
    expect(result.status).toBe('pass')
    expect(result.discrepancies).toEqual([])
  })
})

describe('evaluateStatement — basis unavailable and never-pass guards', () => {
  it.each([
    { ordinal: 999 }, { bankHash: '' }, { occurrence: -1 }, { outcome: 'SOURCE_ONLY' as const },
  ])('rejects inconsistent identity %o even with matching facts', override => {
    const row = line({ ordinal: 0, transactionId: 'tx1', ...override })
    expect(evaluateStatement(makeInput([row], [ledger('tx1')])).status).not.toBe('pass')
  })

  it('never uses out-of-period rows to manufacture a closing balance mismatch', () => {
    const lines = [line({ ordinal: 0, transactionId: 'a' }), line({ ordinal: 1, transactionId: 'b', date: '2026-02-01' })]
    const result = evaluateStatement(makeInput(lines, [ledger('a'), ledger('b', { date: '2026-02-01' })],
      { opening: '100.00', closing: '87.50', completeness: 'UNKNOWN' }))
    expect(result).toMatchObject({ status: 'unavailable', discrepancies: [], netDifference: null })
  })

  it('checks explicitly declared zero credits rather than treating zero as absent', () => {
    const row = line({ ordinal: 0, transactionId: 'tx1', amount: '1.00' })
    expect(evaluateStatement(makeInput([row], [ledger('tx1', { amount: '1.00' })],
      { credits: '0.00' })).status).toBe('internal_mismatch')
  })

  it('is unavailable (not pass) when incomplete evidence matches but a locked row exists', () => {
    const lines = [line({ ordinal: 0, transactionId: 'tx1' })]
    const result = evaluateStatement(makeInput(lines, [ledger('tx1')], {
      completeness: 'INCOMPLETE',
      counts: { locked: 1 },
    }))
    expect(result.status).toBe('unavailable')
    expect(result.matched).toBe(1)
    expect(result.limit).toContain('incomplete')
    expect(result.extra).toEqual([])
  })

  it('never passes with an unknown (null) count even if completeness claims COMPLETE', () => {
    const lines = [line({ ordinal: 0, transactionId: 'tx1' })]
    const result = evaluateStatement(makeInput(lines, [ledger('tx1')], {
      counts: { locked: null },
    }))
    expect(result.status).toBe('unavailable')
    expect(result.limit).toContain('counts')
  })

  it('never passes when counts do not sum to inputCount', () => {
    const lines = [line({ ordinal: 0, transactionId: 'tx1' })]
    const result = evaluateStatement(makeInput(lines, [ledger('tx1')], { inputCount: 5 }))
    expect(result.status).toBe('unavailable')
    expect(result.limit).toContain('counts')
  })

  it('never passes when per-outcome counts disagree with the captured lines', () => {
    const lines = [line({ ordinal: 0, transactionId: 'tx1' })]
    const result = evaluateStatement(makeInput(lines, [ledger('tx1')], {
      counts: { inserted: 0, matchedExisting: 1 },
    }))
    expect(result.status).toBe('unavailable')
    expect(result.limit).toContain('counts')
  })

  it('never passes a COMPLETE claim carrying a disqualifying outcome', () => {
    const lines = [line({ ordinal: 0, transactionId: 'tx1' })]
    const result = evaluateStatement(makeInput(lines, [ledger('tx1')], {
      counts: { locked: 1 },
    }))
    expect(result.status).toBe('unavailable')
  })

  it('empty input cannot pass and explains itself', () => {
    const result = evaluateStatement(makeInput([], [ledger('tx1', { amount: '10.00' })], {
      completeness: 'INCOMPLETE',
    }))
    expect(result.status).toBe('unavailable')
    expect(result.matched).toBe(0)
    expect(result.from).toBe('2026-01-01')
    expect(result.limit).toContain('No statement rows')
  })

  it('one-sided declared dates block a pass and use the observed scope', () => {
    const lines = [line({ ordinal: 0, transactionId: 'tx1' })]
    const result = evaluateStatement(makeInput(lines, [ledger('tx1')], {
      start: '2026-01-01', end: null, basis: 'OBSERVED_SPAN',
    }))
    expect(result.status).toBe('unavailable')
    expect(result.from).toBe('2026-01-05')
    expect(result.limit).toContain('only one period date')
  })

  it('inverted declared dates block a pass, keep declared scope verbatim, and null the net', () => {
    const lines = [line({ ordinal: 0, transactionId: 'tx1' })]
    const result = evaluateStatement(makeInput(lines, [ledger('tx1')], {
      start: '2026-01-31', end: '2026-01-01',
    }))
    expect(result.status).toBe('unavailable')
    expect(result.from).toBe('2026-01-31')
    expect(result.to).toBe('2026-01-01')
    expect(result.netDifference).toBeNull()
    expect(result.limit).toContain('end before start')
  })

  it('a row outside the declared bounds blocks a pass even when linked and matching', () => {
    const lines = [line({ ordinal: 0, transactionId: 'tx1', date: '2026-02-05' })]
    const result = evaluateStatement(makeInput(lines, [
      ledger('tx1', { date: '2026-02-05' }),
    ]))
    expect(result.status).toBe('unavailable')
    expect(result.matched).toBe(1)
    expect(result.limit).toContain('outside the declared')
  })

  it('changed account currency blocks a pass', () => {
    const lines = [line({ ordinal: 0, transactionId: 'tx1' })]
    const result = evaluateStatement(makeInput(lines, [ledger('tx1')], { currency: 'USD' }))
    expect(result.status).toBe('unavailable')
    expect(result.limit).toContain('currency does not match')
  })

  it('UNKNOWN basis blocks a pass', () => {
    const lines = [line({ ordinal: 0, transactionId: 'tx1' })]
    const result = evaluateStatement(makeInput(lines, [ledger('tx1')], { basis: 'UNKNOWN' }))
    expect(result.status).toBe('unavailable')
    expect(result.limit).toContain('basis')
  })

  it('invalid (>2dp) amounts never match and block the net/internal comparison', () => {
    const lines = [line({ ordinal: 0, transactionId: 'tx1', amount: '1.005' })]
    const result = evaluateStatement(makeInput(lines, [
      ledger('tx1', { amount: '1.005' }),
    ], { opening: '0.00', closing: '1.00' }))
    expect(result.status).not.toBe('pass')
    expect(result.matched).toBe(0)
    expect(result.changed).toHaveLength(1)
    expect(result.netDifference).toBeNull()
    expect(result.discrepancies).toEqual([])
  })

  it('invalid calendar dates never count as matched', () => {
    const lines = [line({ ordinal: 0, transactionId: 'tx1', date: '2026-02-30' })]
    const result = evaluateStatement(makeInput(lines, [
      ledger('tx1', { date: '2026-02-30' }),
    ]))
    expect(result.status).not.toBe('pass')
    expect(result.matched).toBe(0)
    expect(result.changed).toHaveLength(1)
  })

  it('filters unused out-of-period ledger entries from extras, groups and net', () => {
    const lines = [line({ ordinal: 0, transactionId: 'tx1' })]
    const result = evaluateStatement(makeInput(lines, [
      ledger('tx1'),
      ledger('tx-old', { date: '2025-12-15', amount: '999.00' }),
    ]))
    expect(result.status).toBe('pass')
    expect(result.extra).toEqual([])
    expect(result.groups).toEqual([])
    expect(result.netDifference).toBe('0.00')
  })
})

describe('evaluateStatement — DTO privacy and purity', () => {
  it('never leaks private statement fields in missing/changed DTOs', () => {
    const lines = [
      line({ ordinal: 0, transactionId: 'tx1', bankHash: 'secret-hash', occurrence: 3 }),
      line({ ordinal: 1, transactionId: 'tx-gone', bankHash: 'secret-hash-2', occurrence: 0 }),
    ]
    const result = evaluateStatement(makeInput(lines, [
      ledger('tx1', { amount: '-1.00' }),
    ]))
    expect(Object.keys(result.changed[0].statement).sort()).toEqual(
      ['amount', 'date', 'description', 'ordinal'],
    )
    expect(Object.keys(result.changed[0].ledger).sort()).toEqual(['amount', 'date', 'id'])
    expect(Object.keys(result.missing[0]).sort()).toEqual(
      ['amount', 'date', 'description', 'ordinal'],
    )
    const serialized = JSON.stringify(result)
    expect(serialized).not.toContain('secret-hash')
    expect(serialized).not.toContain('transactionId')
    expect(serialized).not.toContain('bankHash')
    expect(serialized).not.toContain('occurrence')
    expect(serialized).not.toContain('EXCLUDED')
  })

  it('does not mutate its input', () => {
    const lines = [
      line({ ordinal: 0, outcome: 'SOURCE_ONLY', bankHash: 'h1' }),
      line({ ordinal: 1, transactionId: null, outcome: 'INSERTED', bankHash: 'h2' }),
    ]
    const input = makeInput(lines, [ledger('tx1'), ledger('tx2')], {
      repairs: [{ bankHash: 'h1', occurrence: 0, transactionId: 'tx1' }],
    })
    const before = structuredClone(input)
    evaluateStatement(input)
    expect(input).toEqual(before)
  })
})
