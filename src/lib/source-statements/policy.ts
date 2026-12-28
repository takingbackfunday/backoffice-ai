/**
 * Increment 2 F1 — source statement storage policy (pure core).
 *
 * Policy defaults (docs/proposals/sdd-bank-to-books-increment-2.md §4/§7):
 * - Only server-parsed CSV extraction can ever be COMPLETE. Excel, PDF,
 *   mixed-format and unverifiable parsing are UNKNOWN, never a heuristic
 *   fallback: unknown evidence maps to "Basis unavailable".
 * - Unknown outcome counts are null, never zero ("absent is not zero").
 * - No filename and no raw file are stored; lines keep only the parsed bank
 *   description, the original duplicate key and its input occurrence.
 * - Records are retained while the bank account is active. Approved owner
 *   erasure is a verified full purge including superseded records; backups
 *   expire on the provider cycle and are never rewritten.
 */

export const BASIS_UNAVAILABLE_LABEL = 'Basis unavailable' as const

export const SOURCE_STATEMENT_ERASURE_WORDING: string =
  'Deleting a transaction keeps the uploaded evidence for comparison. ' +
  'Approved owner erasure removes all automatic-check evidence for that owner, including earlier versions.'

export const SOURCE_STATEMENT_RETENTION_NOTE: string =
  'Source statement records are retained while the bank account is active. ' +
  'No filename or raw file is stored. Approved owner erasure purges all source statement records, ' +
  'including superseded versions; backups expire on the provider cycle and are never rewritten.'

/** Mirrors the Prisma `SourceStatementCompleteness` enum values. */
export type SourceCompleteness = 'COMPLETE' | 'INCOMPLETE' | 'UNKNOWN'

/** Mirrors the Prisma `SourceStatementBasis` enum values. */
export type SourceBasis = 'DECLARED_PERIOD' | 'OBSERVED_SPAN' | 'UNKNOWN'

/** Closed list of replacement reasons (mirrors the Prisma `SourceStatementReasonCode` enum). */
export const SOURCE_STATEMENT_REASON_CODES = ['WRONG_MAPPING', 'CORRECTED_FILE'] as const
export type SourceStatementReasonCode = (typeof SOURCE_STATEMENT_REASON_CODES)[number]

/** Mirrors the Prisma `SourceStatementLineOutcome` enum values. */
export type SourceLineOutcome =
  | 'INSERTED'
  | 'MATCHED_EXISTING'
  | 'SOURCE_ONLY'
  | 'EXCLUDED_OWNER'
  | 'AMBIGUOUS_PENDING'

/**
 * Per-outcome input accounting. A null count means UNKNOWN — never zero.
 * Disqualifying outcomes are excluded/locked/unreadable/rejected/ambiguous.
 */
export interface SourceOutcomeCounts {
  inserted: number | null
  matchedExisting: number | null
  sourceOnly: number | null
  excluded: number | null
  locked: number | null
  unreadable: number | null
  rejected: number | null
  ambiguous: number | null
}

export interface DeriveCompletenessInput {
  /** Server-known input medium; only exactly 'csv' can ever pass. */
  sourceKind: string
  /** True only when the server verified that every input record was accounted for. */
  extractionVerified: boolean
  inputCount: number
  counts: SourceOutcomeCounts
}

const COUNT_KEYS = [
  'inserted', 'matchedExisting', 'sourceOnly',
  'excluded', 'locked', 'unreadable', 'rejected', 'ambiguous',
] as const

/**
 * Derive completeness for one captured delivery. COMPLETE requires
 * server-verified CSV extraction, every outcome count known, zero
 * disqualifying outcomes, and counts summing exactly to inputCount.
 * Verified-but-disqualified evidence is INCOMPLETE; anything unverifiable
 * (non-CSV, unverified extraction, unknown or negative counts, inconsistent
 * sums) is UNKNOWN. There is deliberately no heuristic fallback.
 */
export function deriveCompleteness(input: DeriveCompletenessInput): SourceCompleteness {
  const { sourceKind, extractionVerified, inputCount, counts } = input
  if (sourceKind !== 'csv') return 'UNKNOWN'
  if (!extractionVerified) return 'UNKNOWN'
  if (!Number.isInteger(inputCount) || inputCount < 0) return 'UNKNOWN'
  for (const key of COUNT_KEYS) {
    const value = counts[key]
    if (value === null) return 'UNKNOWN'
    if (!Number.isInteger(value) || value < 0) return 'UNKNOWN'
  }
  const known = counts as Record<(typeof COUNT_KEYS)[number], number>
  if (known.excluded > 0 || known.locked > 0 || known.unreadable > 0 || known.rejected > 0 || known.ambiguous > 0) {
    return 'INCOMPLETE'
  }
  const sum = COUNT_KEYS.reduce((total, key) => total + known[key], 0)
  if (sum !== inputCount) return 'UNKNOWN'
  if (inputCount === 0) return 'INCOMPLETE'
  return 'COMPLETE'
}

/** A pass requires COMPLETE evidence. Nothing else ever passes. */
export function canPassWithCompleteness(completeness: SourceCompleteness): boolean {
  return completeness === 'COMPLETE'
}

/**
 * The display basis when evidence cannot support a pass. COMPLETE has no
 * unavailable label (the evaluator states its declared/observed basis);
 * INCOMPLETE deliveries may still name known differences in F3, but they
 * never pass and this label is the honest basis from F1's pure core.
 */
export function basisUnavailableLabel(completeness: SourceCompleteness): string | null {
  return completeness === 'COMPLETE' ? null : BASIS_UNAVAILABLE_LABEL
}
