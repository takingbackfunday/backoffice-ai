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
/**
 * Monthly Review Release 3: rules in Review — existing-rule check before a
 * category is picked, plus opt-in "save for future imports" rule offers after
 * a category apply. Opt-in per deployment; off unless
 * REVIEW_RULES_ENABLED=1. Routes additionally require the review pilot.
 */
export function reviewRulesEnabled() {
  return process.env.REVIEW_RULES_ENABLED === '1'
}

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

/**
 * Stage C C2: 4-tier statement-interval coverage (HA-F8 full). Opt-in per
 * deployment; off unless STATEMENT_INTERVAL_COVERAGE_ENABLED=1. When off,
 * getObservedCoverage returns Stage B observed-only rows and performs no
 * reads against the C2 statement-header table.
 */
export function statementIntervalCoverageEnabled() {
  return process.env.STATEMENT_INTERVAL_COVERAGE_ENABLED === '1'
}

/**
 * Stage C C1: proactive monitoring & cadence (HA-P1–P6, HA-D4). Opt-in per
 * deployment; off unless PROACTIVE_MONITORS_ENABLED=1. When off, the
 * /api/monitors routes 404 and imports enqueue no proactive-monitor jobs.
 */
export function proactiveMonitorsEnabled() {
  return process.env.PROACTIVE_MONITORS_ENABLED === '1'
}

/**
 * Stage C C6: global IA (HA-U8) — top-level nav groups
 * `Review | My finances | Activity`, where `Activity` is a unified feed
 * over `ReviewReceipt` + `MonitorFinding`. Opt-in per deployment; off
 * unless GLOBAL_IA_V2_ENABLED=1. When off, navigation renders the Stage B
 * groups unchanged and /activity 404s. See goals + rich cards (HA-C5,
 * HA-U7) which ship ungated as additive UI; only the nav grouping and the
 * Activity surface are behind this flag.
 */
export function globalIaV2Enabled() {
  return process.env.GLOBAL_IA_V2_ENABLED === '1'
}
