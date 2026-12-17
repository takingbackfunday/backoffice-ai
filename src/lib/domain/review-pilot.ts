import { missing } from './errors'

/**
 * Financial review is available to all owners. Set REVIEW_PILOT_ENABLED=0 as an
 * emergency kill switch. Pagination + the undecided-assignment guard ship with
 * the global enablement so large ledgers and pre-Stage-B accounts are safe.
 */
export function reviewPilotEnabled() {
  return process.env.REVIEW_PILOT_ENABLED !== '0'
}

export function requireReviewPilot() {
  if (!reviewPilotEnabled()) throw missing()
}

/**
 * Stage C C5a: owner-selectable multi-row assignment batches inside a review.
 * Opt-in per deployment; off unless REVIEW_BROAD_BATCH_ENABLED=1.
 */
export function broadBatchEnabled() {
  return process.env.REVIEW_BROAD_BATCH_ENABLED === '1'
}

/**
 * Stage C C3: freelancer invoice follow-up drafts. Opt-in per deployment;
 * off unless REVIEW_FREELANCER_ENABLED=1. Drafts never send email (Stage D).
 */
export function freelancerEnabled() {
  return process.env.REVIEW_FREELANCER_ENABLED === '1'
}

/**
 * Stage C C4: personal spending & FX explanations (HA-C2). Opt-in per
 * deployment; off unless REVIEW_SPENDING_FX_ENABLED=1. Domain-only/unwired
 * in this increment — no route, MCP, or UI surface yet.
 */
export function spendingFxEnabled() {
  return process.env.REVIEW_SPENDING_FX_ENABLED === '1'
}
