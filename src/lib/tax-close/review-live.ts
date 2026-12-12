import type { ReviewStage } from './review-progress'

/**
 * Derive per-stage live blockers from the tax-close assessment. The saved
 * checklist records what a human has reviewed; this module records what the
 * live books still require. Neither one replaces the other, and saved stage
 * completion never suppresses a live blocker.
 */

export type LiveReviewAction = {
  kind: string
  reason: string
  evidence: string[]
}

export type LiveReviewInput = {
  nextActions: LiveReviewAction[]
  unresolvedItems: { amountCents: number }[]
  periods: { status: string }[]
  proposedMovementCount: number
  depositCount: number
  snapshotCount: number
}

export type LiveReviewStage = {
  stage: ReviewStage
  pending: number
  blockers: string[]
  evidence: string[]
}

export type LiveReview = {
  stages: LiveReviewStage[]
  totalPending: number
  readyForHandoff: boolean
}

const stageOrder: ReviewStage[] = ['scope', 'rent', 'expenses', 'handoff']

export function deriveLiveReview(input: LiveReviewInput): LiveReview {
  const actions = (kind: string) => input.nextActions.filter(action => action.kind === kind)
  const reasons = (kind: string) => actions(kind).map(action => action.reason)
  const evidence = (kind: string) => [...new Set(actions(kind).flatMap(action => action.evidence))]

  const inflowItems = input.unresolvedItems.filter(item => item.amountCents > 0).length
  const outflowItems = input.unresolvedItems.filter(item => item.amountCents < 0).length
  // Phase C: owner-attested months are covered-but-disclosed, not unreconciled.
  const unreconciledPeriods = input.periods.filter(period => period.status !== 'reconciled' && period.status !== 'owner_attested').length

  const stages: Record<ReviewStage, LiveReviewStage> = {
    scope: {
      stage: 'scope',
      pending: actions('filing_ownership').length > 0 ? 1 : 0,
      blockers: reasons('filing_ownership'),
      evidence: evidence('filing_ownership'),
    },
    rent: {
      stage: 'rent',
      pending: inflowItems + (input.depositCount > 0 ? 1 : 0),
      blockers: [
        ...(inflowItems > 0 ? [`${inflowItems} unresolved inflow item(s) still need rent/deposit treatment.`] : []),
        ...(input.depositCount > 0 ? [reasons('deposit_substantiation')[0] ?? 'Deposit activity is present and needs substantiation.'] : []),
      ],
      evidence: [...new Set([...evidence('allocation_review'), ...evidence('deposit_substantiation')])],
    },
    expenses: {
      stage: 'expenses',
      pending: outflowItems + input.proposedMovementCount,
      blockers: [
        ...(outflowItems > 0 ? [`${outflowItems} unresolved outflow item(s) still need expense treatment.`] : []),
        ...(input.proposedMovementCount > 0
          ? [`${input.proposedMovementCount} proposed transfer/card movement(s) are not verified matches.`]
          : []),
      ],
      evidence: [...new Set([...evidence('movement_review'), ...evidence('allocation_review')])],
    },
    handoff: {
      stage: 'handoff',
      pending: unreconciledPeriods + (input.snapshotCount === 0 ? 1 : 0),
      blockers: [
        ...(unreconciledPeriods > 0
          ? [reasons('statement_coverage')[0] ?? `${unreconciledPeriods} account-month(s) are not reconciled.`]
          : []),
        ...(input.snapshotCount === 0 ? ['No frozen draft handoff snapshot exists yet.'] : []),
      ],
      evidence: evidence('statement_coverage'),
    },
  }

  const ordered = stageOrder.map(stage => stages[stage])
  return {
    stages: ordered,
    totalPending: ordered.reduce((sum, stage) => sum + stage.pending, 0),
    readyForHandoff: ordered.every(stage => stage.pending === 0),
  }
}
