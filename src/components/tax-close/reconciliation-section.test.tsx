import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { PeriodDetailPanel, ReconciliationSection } from './reconciliation-section'
import { SCOPE_LIMIT_BATCH_ID, SCOPE_LIMIT_MESSAGE } from '@/lib/source-statements/check'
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

const AS_OF = '2026-12-28T10:15:00.000Z'

function passCheck() {
  return {
    status: 'pass' as const,
    batchId: 'batch-1',
    accountId: 'acct-1',
    asOf: AS_OF,
    currency: 'EUR',
    currencyBasis: 'ACCOUNT' as const,
    basis: 'DECLARED_PERIOD' as const,
    from: '2025-01-01',
    to: '2025-01-31',
    limit: null,
    matched: 4,
    netDifference: '0.00',
    missing: [],
    changed: [],
    extra: [],
    groups: [],
    discrepancies: [],
    deliveryCount: 2,
  }
}

const panelWith = (sourceChecks: PeriodDetail['sourceChecks']) => renderToStaticMarkup(
  <PeriodDetailPanel
    closeId="close-1"
    detail={{ ...detail(), sourceChecks }}
    accountName="Checking"
    editing={false}
    onToggleEditing={vi.fn()}
    onSaved={vi.fn()}
  />,
)

describe('PeriodDetailPanel automatic bank check section (F4)', () => {
  it('is silent when sourceChecks is absent or has zero deliveries (byte-identical flag-off markup)', () => {
    const absent = panelWith(undefined)
    const empty = panelWith({ asOf: AS_OF, checks: [] })
    expect(absent).not.toContain('Automatic bank check (read-only')
    expect(empty).toBe(absent)
  })

  it('renders the separate read-only section after the formal summary, with its own formal status intact', () => {
    const html = panelWith({ asOf: AS_OF, checks: [passCheck()] })
    expect(html).toContain('Automatic bank check (read-only — separate from formal Tax Close reconciliation)')
    expect(html).toContain('Bank check passed')
    expect(html).toContain('×2 deliveries')
    expect(html).toContain('Declared statement period: 2025-01-01 to 2025-01-31.')
    expect(html).toContain(`dateTime="${AS_OF}"`)
    expect(html).toContain('As of 2026-12-28 10:15 UTC')
    expect(html).toContain('Matched 4')
    expect(html).toContain('href="/transactions?accountId=acct-1&amp;dateFrom=2025-01-01&amp;dateTo=2025-01-31"')
    expect(html).toContain('Open full statement period (2025-01-01 to 2025-01-31)')
    // Formal summary stays primary and precedes the sibling section.
    expect(html).toContain('Reconciliation preview (read-only)')
    expect(html.indexOf('Reconciliation preview (read-only)')).toBeLessThan(html.indexOf('Automatic bank check (read-only'))
    const section = html.slice(html.indexOf('Automatic bank check (read-only'))
    expect(section).not.toContain('Bank-reconciled')
    expect(section.toLowerCase()).not.toContain('verified')
  })

  it('renders difference, unavailable, and failed headings with sanitized limit text and counts', () => {
    const html = panelWith({
      asOf: AS_OF,
      checks: [
        {
          ...passCheck(), status: 'difference' as const, batchId: 'b-diff', deliveryCount: 1,
          limit: 'Limit\u0000with\u202Econtrols',
          missing: [{ date: '2025-01-05', amount: '-1.00', ordinal: 0, description: 'Coffee' }],
          extra: [{ date: '2025-01-06', amount: '2.00', id: 'tx-9' }],
        },
        { ...passCheck(), status: 'unavailable' as const, batchId: 'b-unavail', basis: 'UNKNOWN' as const, from: null, to: null, matched: 0, netDifference: null },
        { status: 'failed' as const, batchId: 'b-fail', asOf: AS_OF, deliveryCount: 1 },
      ],
    })
    expect(html).toContain('Bank check found differences')
    expect(html).toContain('Limit with controls')
    expect(html).not.toContain('\u0000')
    expect(html).not.toContain('\u202E')
    expect(html).toContain('Statement-only 1')
    expect(html).toContain('Ledger-only 1')
    expect(html).toContain('Bank check unavailable')
    expect(html).toContain('Basis unavailable: no usable statement period is available for this check.')
    expect(html).toContain('Bank check failed')
    expect(html).not.toContain('×1 deliveries')
  })

  it('explains a bounded-history limit result without claiming a pass', () => {
    const html = panelWith({
      asOf: AS_OF,
      checks: [{ status: 'failed', batchId: SCOPE_LIMIT_BATCH_ID, asOf: AS_OF, deliveryCount: 1 }],
    })
    expect(html).toContain('Bank check failed')
    expect(html).toContain(SCOPE_LIMIT_MESSAGE)
    expect(html).not.toContain('Bank check passed')
  })
})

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
