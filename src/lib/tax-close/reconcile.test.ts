import { describe, expect, it } from 'vitest'
import { reconcilePeriod } from './reconcile'

const jan = (over: Partial<Parameters<typeof reconcilePeriod>[0]['statement']> = {}) => ({
  accountId: 'acct-1',
  period: '2025-01',
  currency: 'USD',
  openingBalanceCents: 100_000,
  closingBalanceCents: 130_000,
  lines: [
    { id: 's1', date: '2025-01-05', amountCents: 50_000 },
    { id: 's2', date: '2025-01-10', amountCents: -20_000 },
  ],
  ...over,
})

describe('reconcilePeriod — Rule 1', () => {
  it('leaves a period unverified when no statement exists, even with zero activity', () => {
    const result = reconcilePeriod({ ledgerEntries: [] })
    expect(result.status).toBe('unverified')
    expect(result.statementProvided).toBe(false)
    expect(result.reasons).toContain('missing_statement')
  })

  it('reconciles when the balance ties and every entry matches', () => {
    const result = reconcilePeriod({
      statement: jan(),
      ledgerEntries: [
        { id: 'l1', date: '2025-01-05', amountCents: 50_000 },
        { id: 'l2', date: '2025-01-10', amountCents: -20_000 },
      ],
    })
    expect(result.status).toBe('reconciled')
    expect(result.balanceTies).toBe(true)
    expect(result.matches).toHaveLength(2)
    expect(result.unmatchedLedgerEntryIds).toEqual([])
    expect(result.unexplainedDifferenceCents).toBe(0)
  })

  it('is not fooled by equal net totals that hide an omitted debit and credit', () => {
    const result = reconcilePeriod({
      statement: jan(), // net +30,000
      ledgerEntries: [
        { id: 'l1', date: '2025-01-06', amountCents: 80_000 },
        { id: 'l2', date: '2025-01-11', amountCents: -50_000 },
      ], // net +30,000 too, but different entries
    })
    expect(result.balanceTies).toBe(true)
    expect(result.unexplainedDifferenceCents).toBe(0)
    expect(result.status).toBe('mismatched')
    expect(result.reasons).toContain('unmatched_ledger_entries')
    expect(result.reasons).toContain('unmatched_statement_lines')
  })

  it('reconciles when an outstanding difference is explained by a documented timing item', () => {
    const result = reconcilePeriod({
      statement: jan({
        lines: [{ id: 's1', date: '2025-01-05', amountCents: 50_000 }],
        closingBalanceCents: 150_000,
        timingItems: [{ id: 't1', amountCents: -20_000, reason: 'outstanding check' }],
      }),
      ledgerEntries: [
        { id: 'l1', date: '2025-01-05', amountCents: 50_000 },
        { id: 'l2', date: '2025-01-31', amountCents: -20_000 },
      ],
    })
    expect(result.status).toBe('reconciled')
    expect(result.unexplainedDifferenceCents).toBe(0)
    expect(result.timingItems[0]).toMatchObject({ reason: 'outstanding check', cleared: false, explainsLedgerEntryId: 'l2' })
  })

  it('flags an unexplained difference as mismatched', () => {
    const result = reconcilePeriod({
      statement: jan({
        lines: [{ id: 's1', date: '2025-01-05', amountCents: 50_000 }],
        closingBalanceCents: 150_000,
      }),
      ledgerEntries: [
        { id: 'l1', date: '2025-01-05', amountCents: 50_000 },
        { id: 'l2', date: '2025-01-31', amountCents: -20_000 },
      ],
    })
    expect(result.status).toBe('mismatched')
    expect(result.unexplainedDifferenceCents).toBe(-20_000)
    expect(result.reasons).toContain('unexplained_difference')
  })

  it('marks a previously reconciled period for review after a later import', () => {
    const result = reconcilePeriod({
      statement: jan(),
      ledgerEntries: [
        { id: 'l1', date: '2025-01-05', amountCents: 50_000 },
        { id: 'l2', date: '2025-01-10', amountCents: -20_000 },
      ],
      reviewRequired: true,
    })
    expect(result.status).toBe('needs_review')
  })

  it('flags a statement whose own balance does not tie', () => {
    const result = reconcilePeriod({
      statement: jan({ closingBalanceCents: 999_999 }),
      ledgerEntries: [
        { id: 'l1', date: '2025-01-05', amountCents: 50_000 },
        { id: 'l2', date: '2025-01-10', amountCents: -20_000 },
      ],
    })
    expect(result.balanceTies).toBe(false)
    expect(result.status).toBe('mismatched')
    expect(result.reasons).toContain('balance_mismatch')
  })

  it('honours an explicit statement↔ledger link even when the date differs', () => {
    const result = reconcilePeriod({
      statement: jan({
        lines: [
          { id: 's1', date: '2025-01-05', amountCents: 50_000, transactionId: 'l1' },
          { id: 's2', date: '2025-01-10', amountCents: -20_000, transactionId: 'l2' },
        ],
      }),
      ledgerEntries: [
        { id: 'l1', date: '2025-01-04', amountCents: 50_000 },
        { id: 'l2', date: '2025-01-11', amountCents: -20_000 },
      ],
    })
    expect(result.matches).toEqual([
      { statementLineId: 's1', ledgerEntryId: 'l1' },
      { statementLineId: 's2', ledgerEntryId: 'l2' },
    ])
    expect(result.status).toBe('reconciled')
  })

  it('rejects explicit links to mismatched amounts even when the net ties', () => {
    const result = reconcilePeriod({
      statement: jan({ lines: [
        { id: 's1', date: '2025-01-05', amountCents: 50_000, transactionId: 'l1' },
        { id: 's2', date: '2025-01-10', amountCents: -20_000, transactionId: 'l2' },
      ] }),
      ledgerEntries: [
        { id: 'l1', date: '2025-01-05', amountCents: 60_000 },
        { id: 'l2', date: '2025-01-10', amountCents: -30_000 },
      ],
    })
    expect(result.status).toBe('mismatched')
    expect(result.unexplainedDifferenceCents).toBe(0)
    expect(result.matches).toEqual([])
  })

  it('does not accept an unmatched statement line hidden by a timing item', () => {
    const result = reconcilePeriod({
      statement: jan({ lines: [{ id: 's1', date: '2025-01-05', amountCents: 30_000 }],
        timingItems: [{ id: 't1', amountCents: -30_000, reason: 'unmatched offset' }] }),
      ledgerEntries: [],
    })
    expect(result.unexplainedDifferenceCents).toBe(0)
    expect(result.status).toBe('mismatched')
    expect(result.reasons).toContain('unmatched_statement_lines')
  })
})
