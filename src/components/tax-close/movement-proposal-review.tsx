import { formatCents, type MovementProposal, type ProposedMatch, type ProposedMatchLeg } from './fmt'

export function kindLabel(kind: 'TRANSFER' | 'CARD_SETTLEMENT'): string {
  return kind === 'CARD_SETTLEMENT' ? 'Card settlement' : 'Transfer'
}

export function ProposalLeg({ label, leg }: { label: string; leg: ProposedMatchLeg }) {
  return (
    <div className="space-y-0.5">
      <p className="font-medium">{label}</p>
      <p>
        <span className="font-medium">{leg.accountName}</span>{' '}
        <span className="text-muted-foreground">· {leg.accountReference}</span>
      </p>
      <p className="tabular-nums">
        <time dateTime={leg.date}>{leg.date}</time> · {formatCents(leg.amountCents)} {leg.currency}
      </p>
      <p className="break-words text-muted-foreground">{leg.description || 'No description'}</p>
    </div>
  )
}

/** Read-only owner review of movement candidates. Never renders a save action. */
export function MovementProposalReview({ proposal }: { proposal: MovementProposal }) {
  const { matches } = proposal
  if (!matches.every((match): match is Required<ProposedMatch> => !!match.fromLeg && !!match.toLeg)) {
    return (
      <p role="status" className="border rounded p-4 text-xs">
        Match details are unavailable. Refresh the page and scan movement matches again. Nothing was saved.
      </p>
    )
  }
  const shown = matches.slice(0, 50)
  return (
    <section aria-labelledby="movement-proposal-heading" className="border rounded p-4 text-xs space-y-2">
      <h3 id="movement-proposal-heading" className="font-semibold">Proposed matches (not yet saved)</h3>
      <p className="text-muted-foreground">
        {proposal.matches.length} match{proposal.matches.length === 1 ? '' : 'es'} ·{' '}
        {proposal.unmatchedTransactionIds.length} unmatched. Saving matches is a separate, gated step.
      </p>
      {proposal.matches.length === 0 ? (
        <p className="text-muted-foreground">No candidate matches found. Nothing was saved.</p>
      ) : (
        <ul className="space-y-2">
          {shown.map(match => (
            <li key={`${match.fromTransactionId}-${match.toTransactionId}`} className="border-t pt-2 first:border-t-0 first:pt-0">
              <p className="font-medium">
                {kindLabel(match.kind)} · matched {formatCents(match.matchedCents)} {match.fromLeg.currency}
                {match.remainderCents !== 0
                  ? ` · remainder on larger leg ${formatCents(match.remainderCents)} ${match.fromLeg.currency}`
                  : ''}
              </p>
              <div className="mt-1 grid gap-2 sm:grid-cols-2">
                <ProposalLeg label="From (outflow)" leg={match.fromLeg} />
                <ProposalLeg label="To (inflow)" leg={match.toLeg} />
              </div>
            </li>
          ))}
        </ul>
      )}
      {proposal.matches.length > 50 && (
        <p className="text-muted-foreground">Showing first 50 of {proposal.matches.length} candidate matches.</p>
      )}
    </section>
  )
}
