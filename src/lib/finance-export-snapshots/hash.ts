/**
 * Pure fingerprint / preview-hash helpers for saved accountant handoffs
 * (H2b SDD §§3–5). No Prisma, no I/O: the same canonical JSON rules that
 * freeze a snapshot here decide whether a save still matches its preview.
 */

import { createHash } from 'node:crypto'
import { hashCanonical } from '@/lib/tax-close/snapshot'

/**
 * Non-statement warning (H2b-3, SDD §5): workbook totals are unclassified
 * workbook totals, not classified financial-statement figures, and the
 * export is not a reconciliation or statement tie-out (deferred to v2).
 */
export const NON_STATEMENT_WARNING =
  'These workbook totals are unclassified workbook totals, not classified financial-statement figures, '
  + 'and this export is not a reconciliation to bank statements or a statement tie-out (deferred to v2).'

/** The scope fields that decide a saved-version revision sequence. */
export type ExportScopeFingerprintInput = {
  dateFrom: string
  dateTo: string
  accountIds: readonly string[]
  /** Omitted = all lines, `null` = unassigned only, string = that project. */
  projectId?: string | null
  businessOnly?: boolean
  /** Ignored on purpose: a builder bump must not reset the revision sequence. */
  builderVersion?: string
}

/**
 * SHA-256 of the canonical scope (SDD §4). Insensitive to account order;
 * sensitive to the omitted-vs-`null` project distinction; independent of
 * `builderVersion`. Callers must canonicalize any legacy alias spelling
 * before calling (via `parseFinanceExportScope` / `normalizeProjectFields`).
 */
export function computeExportScopeFingerprint(scope: ExportScopeFingerprintInput): string {
  const projectId = scope.projectId
  const project = projectId === undefined
    ? { kind: 'all' }
    : projectId === null
      ? { kind: 'unassigned' }
      : { kind: 'project', id: projectId }
  return hashCanonical({
    dateFrom: scope.dateFrom,
    dateTo: scope.dateTo,
    accountIds: [...scope.accountIds].sort(),
    project,
    businessOnly: Boolean(scope.businessOnly),
  })
}

/** SHA-256 hex of raw bytes (workbook integrity hashes). */
export function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

/** Structural view of a sanitized snapshot payload for preview hashing. */
export type ExportPreviewHashInput = {
  builderVersion?: string
  scopeFingerprint?: string
  scope?: ExportScopeFingerprintInput
  rows?: readonly { lineId: string; id: string; splitId: string | null; receiptCount: number | null }[]
  currencies?: unknown
  categoryTotals?: unknown
  pivots?: unknown
  coverage?: unknown
  warnings?: unknown
  exceptions?: unknown
  evidenceIndex?: readonly { lineId: string; transactionId: string; splitId: string | null; receiptCount: number | null }[]
  // Excluded from the hash (accepted here only so callers can pass a whole
  // payload/dataset object without stripping first):
  generatedAt?: string
  label?: string | null
  unresolvedByCurrency?: unknown
  downloadPath?: string
  appUrl?: string
}

/**
 * Preview hash (SDD §4): SHA-256 of canonical JSON over the sanitized
 * dataset fields only — `builderVersion`, `scopeFingerprint`, `scope`,
 * `rows`, `currencies`, `categoryTotals`, `pivots`, `coverage`, `warnings`,
 * `exceptions`, `evidenceIndex`. `generatedAt`, `label`,
 * `unresolvedByCurrency`, `downloadPath` and `appUrl` never enter the hash,
 * so identical books preview identically regardless of preview second.
 */
export function computeExportPreviewHash(payload: ExportPreviewHashInput): string {
  const scopeFingerprint = payload.scopeFingerprint
    ?? (payload.scope ? computeExportScopeFingerprint(payload.scope) : undefined)
  const evidenceIndex = payload.evidenceIndex
    ?? payload.rows?.map(row => ({
      lineId: row.lineId,
      transactionId: row.id,
      splitId: row.splitId,
      receiptCount: row.receiptCount,
    }))
  return hashCanonical({
    builderVersion: payload.builderVersion,
    scopeFingerprint,
    scope: payload.scope,
    rows: payload.rows,
    currencies: payload.currencies,
    categoryTotals: payload.categoryTotals,
    pivots: payload.pivots,
    coverage: payload.coverage,
    warnings: payload.warnings,
    exceptions: payload.exceptions,
    evidenceIndex,
  })
}
