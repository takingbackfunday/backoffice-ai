import type { ReconciliationMeta } from './reconciliation-notices'

/**
 * Everyday import outcomes (SDD bank-to-books §1 + Slice D hard stop-line),
 * written in short, plain sentences.
 *
 * Preview and legacy imports compare only the file's own declared totals.
 * Captured statements have a separate post-commit result in ImportSummary.
 * Files without declared totals were not checked here, so partial
 * coverage is always stated as a count (or the mismatching files are named).
 * No outcome here means bank-reconciled.
 */

export type ImportEvidence =
  | { kind: 'statement_totals_matched'; matched: ReconciliationMeta[]; checked: number; totalFiles: number }
  | { kind: 'statement_totals_mismatch'; mismatched: ReconciliationMeta[]; matched: ReconciliationMeta[]; checked: number; totalFiles: number }
  | { kind: 'no_bank_comparison'; checked: 0; totalFiles: number }

export const IMPORT_OUTCOME_NO_COMPARISON =
  'Entries added. No bank check was done. No statement lines are saved for this import.'

export const IMPORT_OUTCOME_NOTHING_ADDED = 'No new entries were added.'

export const IMPORT_OUTCOME_NOTHING_NEW =
  'No new entries were added. Duplicate entries were skipped.'

export const PREVIEW_NO_COMPARISON =
  'This file has no statement totals to compare.'

/** `totalFiles` 0/undefined means the file count is unknown — never claim “all”. */
export function classifyImportEvidence(
  reconciliations: readonly ReconciliationMeta[] | null | undefined,
  totalFiles?: number,
): ImportEvidence {
  const total = totalFiles ?? 0
  if (!reconciliations?.length) return { kind: 'no_bank_comparison', checked: 0, totalFiles: total }
  const mismatched = reconciliations.filter((item) => !item.matched)
  const matched = reconciliations.filter((item) => item.matched)
  if (mismatched.length > 0) {
    return { kind: 'statement_totals_mismatch', mismatched, matched, checked: reconciliations.length, totalFiles: total }
  }
  return { kind: 'statement_totals_matched', matched, checked: reconciliations.length, totalFiles: total }
}

function matchedMessage(evidence: Extract<ImportEvidence, { kind: 'statement_totals_matched' }>): string {
  const { checked, totalFiles } = evidence
  if (totalFiles > 0 && checked >= totalFiles) {
    return totalFiles === 1
      ? 'Totals match in this file. That does not prove each line is right.'
      : `Totals match in all ${totalFiles} files. That does not prove each line is right.`
  }
  if (totalFiles > checked) {
    return `Totals match in ${checked} of ${totalFiles} files. The rest had no totals to check. That does not prove each line is right.`
  }
  return 'Totals match in the files checked. That does not prove each line is right.'
}

function mismatchMessage(evidence: Extract<ImportEvidence, { kind: 'statement_totals_mismatch' }>): string {
  const names = evidence.mismatched.map((item) => item.filename).join(', ')
  const base = `Totals differ in ${names}. Check the entries against your statement.`
  return evidence.totalFiles > evidence.checked
    ? `${base} Only ${evidence.checked} of ${evidence.totalFiles} files had totals to check.`
    : base
}

export function importOutcomeMessage(evidence: ImportEvidence): string {
  switch (evidence.kind) {
    case 'statement_totals_matched':
      return matchedMessage(evidence)
    case 'statement_totals_mismatch':
      return mismatchMessage(evidence)
    case 'no_bank_comparison':
      return IMPORT_OUTCOME_NO_COMPARISON
  }
}

/** Preview wording: nothing is imported yet, so the no-evidence line looks forward. */
export function previewEvidenceMessage(evidence: ImportEvidence): string {
  return evidence.kind === 'no_bank_comparison'
    ? PREVIEW_NO_COMPARISON
    : importOutcomeMessage(evidence)
}

export function zeroImportedMessage(duplicates?: number | null): string {
  return duplicates && duplicates > 0 ? IMPORT_OUTCOME_NOTHING_NEW : IMPORT_OUTCOME_NOTHING_ADDED
}

export type ImportInputKind = 'csv' | 'excel' | 'pdf' | 'bank'

export interface UncapturedCheckDetail {
  importStatus: string
  reason: string
  recovery: string
}

/**
 * Completion detail when entries imported (or were skipped) but no CSV
 * statement evidence was saved for the automatic bank check. Never claims
 * entries were added when imported === 0, and never turns the check limit
 * into a re-upload task or an import failure.
 */
export function uncapturedCheckDetail(args: {
  imported: number
  duplicates?: number | null
  inputKinds?: readonly ImportInputKind[]
}): UncapturedCheckDetail {
  const kinds = new Set(args.inputKinds ?? [])
  const reasons: string[] = []
  if (kinds.has('excel')) reasons.push('Excel sheets import as transactions only, without saved bank statement lines.')
  if (kinds.has('pdf')) reasons.push('PDF files import their extracted transactions only, without saved bank statement lines.')
  if (kinds.has('bank')) reasons.push('Converted bank downloads are not saved as owner CSV statement lines.')
  if (reasons.length === 0) reasons.push('Only direct CSV uploads save bank statement lines for comparison.')
  return {
    importStatus: args.imported > 0
      ? 'Your import is complete. No statement lines were saved for the automatic bank check.'
      : zeroImportedMessage(args.duplicates),
    reason: reasons.join(' '),
    recovery: args.imported > 0
      ? 'To check the entries yourself, open Transactions. For an automatic bank check where available, upload the bank’s CSV export on its own next time.'
      : '',
  }
}

/**
 * Message for the committed (done) dialog. Preview checks describe the
 * parsed file; if nothing was actually added, say so instead of repeating
 * a preview outcome as if entries had been imported and checked.
 */
export function committedOutcomeMessage(args: {
  imported: number
  duplicates?: number | null
  evidence: ImportEvidence
}): string {
  if (args.imported <= 0) return zeroImportedMessage(args.duplicates)
  return importOutcomeMessage(args.evidence)
}
