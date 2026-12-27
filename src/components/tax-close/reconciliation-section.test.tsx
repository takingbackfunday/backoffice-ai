import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { PeriodDetailPanel, ReconciliationSection } from './reconciliation-section'
import type { PeriodDetail } from './fmt'

// Editor gating: a loaded/preselected period shows the read-only summary
// only. The mutating PeriodEditor (Save statement / Reconcile) mounts
// solely after the explicit "Edit statement" action.

function detail(): PeriodDetail {
  return {
    periodId: 'period-1', closeId: 'close-1', accountId: 'acct-1', period: '2025-01',
    currency: 'EUR', status: 'reconciled',
    openingBalanceCents: 100_000, closingBalanceCents: 130_000, statementActivityCents: 30_000,
    sourceEvidence: 'january-statement.pdf',
    attestationKind: null, attestationNote: null, attestedAt: null,
    lines: [{ id: 's1', date: '2025-01-05', amountCents: 50_000, reference: 'rent', transactionId: 'l1' }],
    timingItems: [],
    ledgerEntries: [{ id: 'l1', date: '2025-01-05', amountCents: 50_000, description: 'Rent received' }],
    preview: {
      basis: 'bank_comparison', status: 'reconciled', storedStatus: 'reconciled',
      staleAgainstStoredStatus: false, asOf: '2026-12-27T10:00:00.000Z', statementProvided: true,
      statementActivityCents: 30_000, ledgerActivityCents: 30_000,
      openingBalanceCents: 100_000, closingBalanceCents: 130_000, expectedClosingCents: 130_000,
      balanceDifferenceCents: 0, balanceTies: true,
      matches: [{ statementLineId: 's1', ledgerEntryId: 'l1' }],
      unmatchedStatementLineIds: [], unmatchedLedgerEntryIds: [], unexplainedLedgerEntryIds: [],
      timingItems: [], unexplainedDifferenceCents: 0, reasons: [],
    },
  }
}

const panel = (editing: boolean) => renderToStaticMarkup(
  <PeriodDetailPanel
    closeId="close-1"
    detail={detail()}
    accountName="Checking"
    editing={editing}
    onToggleEditing={vi.fn()}
    onSaved={vi.fn()}
  />,
)

describe('PeriodDetailPanel editor gating', () => {
  it('shows only the read-only summary until Edit statement is chosen', () => {
    const html = panel(false)
    expect(html).toContain('Reconciliation preview (read-only)')
    expect(html).toContain('Edit statement')
    expect(html).not.toContain('Save statement')
    expect(html).not.toContain('Opening balance')
    expect(html).not.toContain('Close editor')
  })

  it('mounts the mutating editor only when editing is on', () => {
    const html = panel(true)
    expect(html).toContain('Reconciliation preview (read-only)')
    expect(html).toContain('Close editor')
    expect(html).toContain('Save statement')
    expect(html).toContain('Opening balance')
    expect(html).not.toContain('Edit statement')
  })

  it('renders no editor for a URL-preselected section before its detail loads', () => {
    const html = renderToStaticMarkup(
      <ReconciliationSection
        closeId="close-1"
        status={{
          closeId: 'close-1', taxYear: 2025, projectId: null, status: 'DRAFT',
          periods: [{ periodId: 'period-1', accountId: 'acct-1', period: '2025-01', currency: 'EUR', status: 'reconciled' }],
          counts: { unverified: 0, reconciled: 1, owner_attested: 0, needs_review: 0, mismatched: 0 },
        }}
        accounts={[{ id: 'acct-1', name: 'Checking' }]}
        onChanged={vi.fn()}
        initialPeriodId="period-1"
      />,
    )
    expect(html).toContain('2025-01')
    expect(html).not.toContain('Save statement')
    expect(html).not.toContain('>Edit statement</button>')
  })
})
