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

/**
 * Canonical statement-evidence breakdown (sdd-canonical-evidence-status.md,
 * executed by sdd-bank-to-books.md Slice D1). Counts are account-months over
 * the requested scope: the four buckets always sum to `months`. A missing
 * breakdown means the basis is unknown — never read it as zero.
 */
export interface StatementEvidenceBreakdown {
  months: number
  bankReconciled: number
  ownerAttested: number
  mismatched: number
  unresolved: number
}

/** Prisma `StatementPeriodStatus` names, kept as literals so this pure
 * client-safe module stays free of runtime Prisma imports. */
export type StatementPeriodStatusName =
  | 'UNVERIFIED' | 'RECONCILED' | 'OWNER_ATTESTED' | 'NEEDS_REVIEW' | 'MISMATCHED'

/** One Tax Close statement period covering an account-month, before any
 * cross-close precedence collapse. `periodId` is the StatementPeriod row id,
 * `period` its 'YYYY-MM' month. */
export interface StatementCloseRef {
  closeId: string
  periodId: string
  period: string
  status: StatementPeriodStatusName
}

/** "Bank-reconciled" is reserved strictly for a fully bank-reconciled scope:
 * every month bank-reconciled and none mismatched. Owner-attested months
 * never satisfy this, however the legacy tier reads. */
export function isFullyBankReconciled(evidence: StatementEvidenceBreakdown | undefined | null): boolean {
  return !!evidence && evidence.months > 0 && evidence.bankReconciled === evidence.months && evidence.mismatched === 0
}

const monthWord = (count: number) => (count === 1 ? 'month' : 'months')

/**
 * Pure copy for a statement-evidence breakdown, shared by the Review
 * coverage card and monitor grouping. Leads with any mismatch; distinguishes
 * bank reconciliation from owner attestation; unresolved months are never
 * presented as covered. A header can declare dates but never changes these
 * counts, so no header context is taken here.
 */
export function statementEvidenceNote(evidence: StatementEvidenceBreakdown): string {
  const { months, bankReconciled, ownerAttested, mismatched, unresolved } = evidence
  if (months <= 0) return 'Statement interval unknown; no bank reconciliation recorded.'
  const bucket = (count: number, label: string) => `${count} ${monthWord(count)} ${label}`
  if (mismatched > 0) {
    const rest = [
      bankReconciled > 0 ? bucket(bankReconciled, 'bank-reconciled') : null,
      ownerAttested > 0 ? bucket(ownerAttested, 'owner-attested') : null,
      unresolved > 0 ? bucket(unresolved, 'unresolved') : null,
    ].filter(Boolean)
    return `${bucket(mismatched, 'mismatched in Tax Close')}.${rest.length ? ` ${rest.join(', ')}.` : ''}`
  }
  if (unresolved === 0) {
    if (bankReconciled === months) return `Bank-reconciled for all ${months} ${monthWord(months)}.`
    if (ownerAttested === months) return `${months} of ${months} ${monthWord(months)} owner-attested; none bank-reconciled.`
    return `Covered: ${bucket(bankReconciled, 'bank-reconciled')}, ${bucket(ownerAttested, 'owner-attested')}.`
  }
  if (bankReconciled === 0 && ownerAttested === 0) {
    return `${bucket(unresolved, 'unresolved')}; no bank reconciliation recorded.`
  }
  const parts = [
    bankReconciled > 0 ? bucket(bankReconciled, 'bank-reconciled') : null,
    ownerAttested > 0 ? bucket(ownerAttested, 'owner-attested') : null,
    bucket(unresolved, 'unresolved'),
  ].filter(Boolean)
  return `${parts.join(', ')}.`
}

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
