import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { PeriodReconciliationSummary } from './period-reconciliation-summary'
import type { PeriodDetail, PeriodPreview } from './fmt'

// Slice D3: the read-only preview panel. Pure render assertions against the
// DTO shape `getStatementPeriodDetail` returns (no editor, no actions).

function preview(over: Partial<PeriodPreview> = {}): PeriodPreview {
  return {
    basis: 'bank_comparison', status: 'reconciled', storedStatus: 'reconciled',
    staleAgainstStoredStatus: false, asOf: '2026-12-27T10:00:00.000Z', statementProvided: true,
    statementActivityCents: 30_000, ledgerActivityCents: 30_000,
    openingBalanceCents: 100_000, closingBalanceCents: 130_000, expectedClosingCents: 130_000,
    balanceDifferenceCents: 0, balanceTies: true,
    matches: [{ statementLineId: 's1', ledgerEntryId: 'l1' }],
    unmatchedStatementLineIds: [], unmatchedLedgerEntryIds: [], unexplainedLedgerEntryIds: [],
    timingItems: [], unexplainedDifferenceCents: 0, reasons: [],
    ...over,
  }
}

function detail(over: Partial<PeriodDetail> = {}): PeriodDetail {
  return {
    periodId: 'period-1', closeId: 'close-1', accountId: 'acct-1', period: '2025-01',
    currency: 'EUR', status: 'reconciled',
    openingBalanceCents: 100_000, closingBalanceCents: 130_000, statementActivityCents: 30_000,
    sourceEvidence: 'january-statement.pdf',
    attestationKind: null, attestationNote: null, attestedAt: null,
    lines: [{ id: 's1', date: '2025-01-05', amountCents: 50_000, reference: 'rent', transactionId: 'l1' }],
    timingItems: [],
    ledgerEntries: [{ id: 'l1', date: '2025-01-05', amountCents: 50_000, description: 'Rent received' }],
    preview: preview(),
    ...over,
  }
}

const render = (value: PeriodDetail) => renderToStaticMarkup(<PeriodReconciliationSummary detail={value} />)
const occurrences = (html: string, needle: string) => html.split(needle).length - 1

describe('PeriodReconciliationSummary (D3)', () => {
  it('shows a reconciled preview as read-only with matched pairs', () => {
    const html = render(detail())
    expect(html).toContain('Reconciliation preview (read-only)')
    expect(html).toContain('Statement balance ties')
    expect(html).toContain('Statement activity')
    expect(html).toContain('Ledger activity')
    expect(html).toContain('Matched pairs (1)')
    expect(html).toContain('ledger entry l1')
    expect(html).toContain('does not change the stored verification status')
    expect(html).not.toContain('<button')
    expect(html).not.toContain('Save statement')
  })

  it('surfaces unmatched lines even when the net difference is zero (A3)', () => {
    const html = render(detail({
      status: 'reconciled',
      lines: [
        { id: 's1', date: '2025-01-05', amountCents: 50_000, reference: null, transactionId: null },
        { id: 's2', date: '2025-01-10', amountCents: -20_000, reference: null, transactionId: null },
      ],
      ledgerEntries: [
        { id: 'l1', date: '2025-01-06', amountCents: 80_000, description: 'Large credit' },
        { id: 'l2', date: '2025-01-11', amountCents: -50_000, description: 'Large debit' },
      ],
      preview: preview({
        status: 'mismatched', staleAgainstStoredStatus: true,
        statementActivityCents: 30_000, ledgerActivityCents: 30_000, unexplainedDifferenceCents: 0,
        matches: [], unmatchedStatementLineIds: ['s1', 's2'],
        unmatchedLedgerEntryIds: ['l1', 'l2'], unexplainedLedgerEntryIds: ['l1', 'l2'],
        reasons: ['unmatched_statement_lines', 'unmatched_ledger_entries'],
      }),
    }))
    expect(html).toContain('Net difference is 0, but unmatched lines remain')
    expect(html).toContain('Statement-only lines (2)')
    expect(html).toContain('Unexplained ledger-only entries (2)')
    expect(html).toContain('Large credit')
    expect(html).toContain('no longer matches the live preview')
    expect(html).toContain('stored status has not changed')
  })

  it('documents a timing item once and keeps its entry out of the unexplained list', () => {
    const html = render(detail({
      lines: [{ id: 's1', date: '2025-01-05', amountCents: 50_000, reference: null, transactionId: 'l1' }],
      ledgerEntries: [
        { id: 'l1', date: '2025-01-05', amountCents: 50_000, description: 'Rent received' },
        { id: 'l2', date: '2025-01-31', amountCents: -20_000, description: 'Outstanding check' },
      ],
      preview: preview({
        closingBalanceCents: 150_000, expectedClosingCents: 150_000,
        statementActivityCents: 50_000, ledgerActivityCents: 30_000,
        unmatchedLedgerEntryIds: ['l2'], unexplainedLedgerEntryIds: [],
        timingItems: [{ id: 't1', amountCents: -20_000, reason: 'outstanding check', cleared: false, explainsLedgerEntryId: 'l2' }],
      }),
    }))
    expect(occurrences(html, 'outstanding check')).toBe(1)
    expect(html).toContain('explains ledger entry l2')
    expect(html).toContain('Unexplained ledger-only entries (0)')
    expect(html).not.toContain('Outstanding check ·')
  })

  it('separates an internal balance failure from ledger matching', () => {
    const html = render(detail({
      preview: preview({
        status: 'mismatched', balanceTies: false, balanceDifferenceCents: 869_999,
        reasons: ['balance_mismatch'],
      }),
    }))
    expect(html).toContain('Statement balance does not tie')
    expect(html).toContain('Statement-only lines (0)')
    expect(html).toContain('Unexplained ledger-only entries (0)')
  })

  it('presents owner-attested months as attested, never bank-reconciled', () => {
    const html = render(detail({
      status: 'owner_attested', attestationKind: 'ZERO_ACTIVITY',
      attestationNote: 'Confirmed empty January', attestedAt: '2026-12-20T09:00:00.000Z',
      lines: [], ledgerEntries: [],
      preview: preview({
        basis: 'owner_attested', status: 'owner_attested', storedStatus: 'owner_attested',
        statementProvided: false, reasons: ['missing_statement'],
      }),
    }))
    expect(html).toContain('Owner-attested — not bank-reconciled')
    expect(html).toContain('Confirmed empty January')
    expect(html).not.toContain('Reconciliation preview (read-only) · Reconciled')
    expect(html).not.toContain('Statement balance does not tie')
  })

  it('explains missing statement evidence without calling it a failed check', () => {
    const html = render(detail({
      status: 'unverified', sourceEvidence: null, lines: [],
      ledgerEntries: [{ id: 'l1', date: '2025-01-05', amountCents: 5_000, description: 'Imported fee' }],
      preview: preview({
        basis: 'missing_statement', status: 'unverified', storedStatus: 'unverified',
        statementProvided: false, statementActivityCents: 0, ledgerActivityCents: 5_000,
        matches: [], unmatchedLedgerEntryIds: ['l1'], unexplainedLedgerEntryIds: ['l1'],
        reasons: ['missing_statement'],
      }),
    }))
    expect(html).toContain('Bank comparison unavailable')
    expect(html).toContain('no statement lines recorded for this month')
    expect(html).toContain('not a failed check')
    expect(html).not.toContain('Mismatched')
  })

  it('renders nothing for a legacy payload without a preview', () => {
    const legacy = detail()
    delete legacy.preview
    expect(render(legacy)).toBe('')
  })
})
