import { PeriodDetail, formatCents } from './fmt'

const STATUS_LABEL: Record<string, string> = {
  unverified: 'Unverified',
  reconciled: 'Reconciled',
  owner_attested: 'Owner-attested',
  needs_review: 'Needs review',
  mismatched: 'Mismatched',
}

const ATTESTATION_KIND_LABEL: Record<string, string> = {
  ZERO_ACTIVITY: 'zero activity',
  CLOSED_ACCOUNT: 'closed account',
  BALANCE_DECLARED: 'declared balance',
}

/**
 * Read-only live reconciliation preview for one statement period (Slice D3).
 * Purely presentational: it renders the `preview` computed by
 * `getStatementPeriodDetail` and offers no save/reconcile actions — "Edit
 * statement" and "Run verification" stay separate confirmed actions in the
 * editor below. Opening this panel never changes the stored status.
 *
 * Evidence honesty: `owner_attested` is never presented as bank-reconciled,
 * `missing_statement` is unavailable evidence rather than a failed check,
 * and unmatched lines are shown even when the net difference is zero.
 */
export function PeriodReconciliationSummary({ detail }: { detail: PeriodDetail }) {
  const preview = detail.preview
  if (!preview) return null

  const linesById = new Map(detail.lines.map(line => [line.id, line]))
  const ledgerById = new Map(detail.ledgerEntries.map(entry => [entry.id, entry]))
  const headingId = `period-preview-${detail.periodId}`

  if (preview.basis === 'owner_attested') {
    const kind = detail.attestationKind ? (ATTESTATION_KIND_LABEL[detail.attestationKind] ?? detail.attestationKind) : null
    return (
      <section aria-labelledby={headingId} className="space-y-1 border rounded p-4 text-xs">
        <h4 id={headingId} className="text-xs font-semibold">Owner-attested — not bank-reconciled</h4>
        <p>
          The owner attested this month{kind ? ` (${kind})` : ''}; it was not compared line-by-line with a bank statement.
          Opening this preview does not change the stored verification status.
        </p>
        {detail.attestationNote && <p>Attestation note: {detail.attestationNote}</p>}
        {detail.attestedAt && <p className="text-muted-foreground">Attested at {detail.attestedAt.slice(0, 10)}.</p>}
      </section>
    )
  }

  if (preview.basis === 'missing_statement') {
    return (
      <section aria-labelledby={headingId} className="space-y-1 border rounded p-4 text-xs">
        <h4 id={headingId} className="text-xs font-semibold">Bank comparison unavailable</h4>
        <p>
          There are no statement lines recorded for this month.
          This is missing evidence, not a failed check.
        </p>
        <p className="text-muted-foreground">
          {detail.ledgerEntries.length} ledger entr{detail.ledgerEntries.length === 1 ? 'y' : 'ies'} in this period{' '}
          {detail.ledgerEntries.length === 1 ? 'has' : 'have'} no statement to compare against.
        </p>
      </section>
    )
  }

  const unmatchedStatement = preview.unmatchedStatementLineIds
  const unexplainedLedger = preview.unexplainedLedgerEntryIds
  const netZeroWithUnmatched = preview.unexplainedDifferenceCents === 0 &&
    (unmatchedStatement.length > 0 || unexplainedLedger.length > 0)

  return (
    <section aria-labelledby={headingId} className="space-y-3 border rounded p-4 text-xs">
      <div className="space-y-1">
        <h4 id={headingId} className="text-xs font-semibold">
          Reconciliation preview (read-only) · {STATUS_LABEL[preview.status] ?? preview.status}
        </h4>
        <p>
          Computed live on {preview.asOf.slice(0, 10)} from current statement lines and ledger entries.
          Opening this preview does not change the stored verification status.
        </p>
        {preview.staleAgainstStoredStatus && (
          <p role="status" className="font-medium">
            Stored status ({STATUS_LABEL[preview.storedStatus] ?? preview.storedStatus}) no longer matches the live preview.
            The stored status has not changed — run verification below only if you want to update it.
          </p>
        )}
      </div>

      <div className="space-y-1">
        <h5 className="font-semibold">Statement balance</h5>
        {preview.balanceTies ? (
          <p>Statement balance ties: opening plus statement activity equals the closing balance.</p>
        ) : (
          <p>
            Statement balance does not tie. Opening plus statement activity does not equal the closing balance
            {' '}(difference {formatCents(preview.balanceDifferenceCents)} {detail.currency}).
          </p>
        )}
        <p className="text-muted-foreground">
          Opening {formatCents(preview.openingBalanceCents)} · expected closing {formatCents(preview.expectedClosingCents)} · closing {formatCents(preview.closingBalanceCents)} {detail.currency}
        </p>
      </div>

      <div className="space-y-1">
        <h5 className="font-semibold">Statement vs ledger activity ({detail.currency})</h5>
        <dl className="grid grid-cols-[180px_1fr] gap-y-0.5 tabular-nums">
          <dt className="text-muted-foreground">Statement activity</dt>
          <dd>{formatCents(preview.statementActivityCents)}</dd>
          <dt className="text-muted-foreground">Ledger activity</dt>
          <dd>{formatCents(preview.ledgerActivityCents)}</dd>
          <dt className="text-muted-foreground">Unexplained difference</dt>
          <dd>{formatCents(preview.unexplainedDifferenceCents)}</dd>
        </dl>
        {netZeroWithUnmatched && (
          <p className="font-medium">
            Net difference is 0, but unmatched lines remain — an equal net total does not prove every line matched.
          </p>
        )}
      </div>

      <div className="space-y-1">
        <h5 className="font-semibold">Statement-only lines ({unmatchedStatement.length})</h5>
        {unmatchedStatement.length === 0 ? <p className="text-muted-foreground">None.</p> : (
          <ul className="space-y-0.5 tabular-nums">
            {unmatchedStatement.map(id => {
              const line = linesById.get(id)
              return (
                <li key={id}>
                  {line ? `${line.date} · ${formatCents(line.amountCents)}${line.reference ? ` · ${line.reference}` : ''}` : id}
                </li>
              )
            })}
          </ul>
        )}
      </div>

      <div className="space-y-1">
        <h5 className="font-semibold">Unexplained ledger-only entries ({unexplainedLedger.length})</h5>
        {unexplainedLedger.length === 0 ? <p className="text-muted-foreground">None.</p> : (
          <ul className="space-y-0.5 tabular-nums">
            {unexplainedLedger.map(id => {
              const entry = ledgerById.get(id)
              return (
                <li key={id}>
                  {entry ? `${entry.date} · ${entry.description} · ${formatCents(entry.amountCents)}` : id}
                </li>
              )
            })}
          </ul>
        )}
      </div>

      <div className="space-y-1">
        <h5 className="font-semibold">Documented timing items ({preview.timingItems.length})</h5>
        {preview.timingItems.length === 0 ? <p className="text-muted-foreground">None.</p> : (
          <ul className="space-y-0.5 tabular-nums">
            {preview.timingItems.map((item, index) => (
              <li key={item.id ?? `timing-${index}`}>
                {formatCents(item.amountCents)} · {item.reason}
                {item.explainsLedgerEntryId
                  ? ` — explains ledger entry ${item.explainsLedgerEntryId}`
                  : ' — does not yet explain a ledger entry'}
                {item.cleared ? ' (cleared)' : ''}
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="space-y-1">
        <h5 className="font-semibold">Matched pairs ({preview.matches.length})</h5>
        {preview.matches.length === 0 ? <p className="text-muted-foreground">None.</p> : (
          <ul className="space-y-0.5 tabular-nums">
            {preview.matches.map(match => {
              const line = linesById.get(match.statementLineId)
              return (
                <li key={`${match.statementLineId}-${match.ledgerEntryId}`}>
                  {line ? `${line.date} · ${formatCents(line.amountCents)}` : match.statementLineId}
                  {' '}→ ledger entry {match.ledgerEntryId}
                </li>
              )
            })}
          </ul>
        )}
      </div>
    </section>
  )
}
