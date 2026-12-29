import { formatCents, type MovementCandidate, type MovementProposal, type ProposedMatchLeg } from './fmt'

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

type DetailedMovement = MovementCandidate & { fromLeg: ProposedMatchLeg; toLeg: ProposedMatchLeg }
export type ReviewedMovement = DetailedMovement & { reviewHash: string }

function canConfirm(match: DetailedMovement): match is ReviewedMovement {
  const { fromLeg, toLeg, matchedCents, reviewHash } = match
  return typeof reviewHash === 'string' && /^[a-f0-9]{64}$/.test(reviewHash) &&
    match.remainderCents === 0 && Number.isSafeInteger(matchedCents) && matchedCents > 0 &&
    fromLeg.transactionId === match.fromTransactionId && toLeg.transactionId === match.toTransactionId &&
    fromLeg.transactionId !== toLeg.transactionId && fromLeg.accountId !== toLeg.accountId &&
    fromLeg.currency === toLeg.currency && fromLeg.amountCents === -matchedCents && toLeg.amountCents === matchedCents
}

export function MovementProposalReview({ proposal, closeId, busy, onConfirm }: {
  proposal: MovementProposal
  closeId?: string
  busy?: boolean
  onConfirm?: (pair: ReviewedMovement) => void
}) {
  const { matches } = proposal
  if (!matches.every((match): match is DetailedMovement => !!match.fromLeg && !!match.toLeg)) {
    return (
      <p role="status" className="border rounded p-4 text-xs">
        Match details are unavailable. Refresh the page and scan movement matches again. Nothing was saved.
      </p>
    )
  }
  const shown = matches.slice(0, 50)
  const canReview = onConfirm && closeId && proposal.closeId === closeId && proposal.closeUpdatedAt
  return (
    <section aria-labelledby="movement-proposal-heading" className="border rounded p-4 text-xs space-y-2">
      <h3 id="movement-proposal-heading" className="font-semibold">Proposed matches (not yet saved)</h3>
      <p className="text-muted-foreground">
        {proposal.matches.length} match{proposal.matches.length === 1 ? '' : 'es'} ·{' '}
        {proposal.unmatchedTransactionIds.length} unmatched.{' '}
        {canReview
          ? 'Check both bank entries. Equal amounts and nearby dates alone do not prove a transfer. Leave refunds and unrelated entries unmatched.'
          : 'Read-only review. Scan again to get current match details.'}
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
              {match.refundLabelConflict && <p className="mt-2 font-medium text-amber-800">
                The incoming entry is labeled as a refund. Verify both statements before confirming. A merchant refund is not a transfer.
              </p>}
              {canReview && (match.blockedReason ? (
                <p className="mt-2 text-muted-foreground">{match.blockedReason}</p>
              ) : canConfirm(match) ? (
                <button type="button" disabled={busy} className="mt-2 font-medium border rounded px-2 py-1 disabled:opacity-50"
                  onClick={() => onConfirm(match)}>
                  Confirm {kindLabel(match.kind).toLowerCase()}
                </button>
              ) : <p className="mt-2 text-muted-foreground">Scan again to review this pair.</p>)}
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
