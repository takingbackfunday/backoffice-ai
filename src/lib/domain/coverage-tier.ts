/**
 * Stage C C2 (HA-F8 full) — 4-tier statement-interval coverage contract.
 *
 * Pure module (no I/O, no node built-ins) so client components can render
 * tier copy without pulling `node:crypto` / Prisma into the browser bundle.
 * The resolver itself lives in `observed-coverage.ts`; this file holds only
 * the tier vocabulary and its owner-visible copy.
 * Owner-confirmed dropped from v1 per owner decision 2026-12-17; the
 * reconciled tier covers genuine TaxClose OWNER_ATTESTED attestation.
 */

/** Coverage tiers, strongest first (see `resolveCoverageTier` precedence). */
export type CoverageTier = 'observed' | 'source-declared' | 'reconciled' | 'mismatched'

export const taxCloseCoverageLabel = 'Covered in Tax Close by bank reconciliation, owner attestation, or both'

export type CoverageEvidence = 'full' | 'unverified' | 'mismatched'

export function coverageEvidence(a: { statementIntervalTier?: CoverageTier | string }): CoverageEvidence {
  return a.statementIntervalTier === 'mismatched' ? 'mismatched'
    : a.statementIntervalTier === 'source-declared' || a.statementIntervalTier === 'reconciled' ? 'full' : 'unverified'
}

export type StatementIntervalSource = 'header' | 'statement-period'

export interface StatementIntervalCoverage {
  tier: CoverageTier
  periodStart: string
  periodEnd: string
  source: StatementIntervalSource
}

/** Owner-visible tier note for the coverage card (null for plain observed). */
export function tierNote(
  tier: CoverageTier,
  interval: Pick<StatementIntervalCoverage, 'periodStart' | 'periodEnd'> | null,
): string | null {
  const span = interval ? ` (${interval.periodStart} – ${interval.periodEnd})` : ''
  switch (tier) {
    case 'source-declared': return `Statement interval declared by the source${span}; observed records sit inside it. Not yet reconciled in Tax Close.`
    case 'reconciled': return `${taxCloseCoverageLabel}. The exact basis is unavailable here.`
    case 'mismatched': return `Tax Close reports a mismatch for this interval${span} — resolve it before finishing.`
    case 'observed': return null
  }
}
