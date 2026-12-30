import { useState } from 'react'
import { canCheckExistingEntries, isBankWorkerFile, selectedForImport } from '@/lib/import-preview'
import { useUploadStore } from '@/stores/upload-store'
import type { CsvMapping } from '@/lib/csv-processor'
import type { UploadChecks } from '@/lib/source-statements/check'
import type { FilePreviewMeta, PreviewRow, UploadFile } from '@/types'
import { ACCOUNT_ARCHIVED_MESSAGE, isAccountArchivedError } from '../account-destinations'
import { findCaptureSeparationIssue, SEPARATE_CAPTURE_CODE } from '../capture-separation'
import type { ReconciliationMeta } from '../reconciliation-notices'
import { SOURCE_STATEMENT_REASON_CODES, type SourceStatementReasonCode } from '@/lib/source-statements/policy'

export interface ReplaceSubmission {
  supersedesBatchId: string
  reasonCode: SourceStatementReasonCode
}

export function useImportSubmit({
  reviewId,
  accountId,
  files,
  previewRows,
  csvHeaders,
  mapping,
  source,
  unreadableCount,
  defaults, perFile,
  reconciliations,
  onBankChecks,
  onAccountArchived,
}: {
  accountId: string | null
  reviewId?: string
  files: UploadFile[]
  previewRows: PreviewRow[]
  csvHeaders: string[]
  mapping: Partial<CsvMapping>
  source: UploadFile['source']
  unreadableCount: number
  defaults: Record<number, string>
  perFile: FilePreviewMeta[]
  /** Declared-totals comparison shown in preview; carried into the done dialog so its outcome stays honest. */
  reconciliations?: ReconciliationMeta[]
  onBankChecks?: (checks: UploadChecks | undefined) => void
  /** Called when the commit target turned out archived (409): drop it from destinations. */
  onAccountArchived?: (accountId: string) => void
}) {
  const setLastImport = useUploadStore((s) => s.setLastImport)
  const setStep = useUploadStore((s) => s.setStep)
  const [importing, setImporting] = useState(false)
  const [importError, setImportError] = useState<string | null>(null)
  const [importErrorCode, setImportErrorCode] = useState<string | null>(null)
  const submit = async (action?: 'check_existing' | 'replace', replacement?: ReplaceSubmission) => {
    const checkExisting = action === 'check_existing'
    const replace = action === 'replace'
    if (importing || !accountId) return
    if (replace) {
      // Evidence-only branch: no ledger rows are selected or inserted, so
      // the selectedForImport / checkExisting guards do not apply. A
      // candidate and a closed-list reason are both required.
      if (!replacement?.supersedesBatchId ||
          !(SOURCE_STATEMENT_REASON_CODES as readonly string[]).includes(replacement.reasonCode)) return
    } else if (checkExisting) {
      if (!canCheckExistingEntries({ rows: previewRows, files, perFile, unreadableCount })) return
    } else if (!previewRows.some(selectedForImport)) {
      return
    }
    if (!replace && !checkExisting) {
      // Pre-commit: a partially manifested or non-CSV submission with any token
      // triggers server capture and is rejected wholesale. Explain separation
      // instead of sending a doomed all-or-nothing commit.
      const separation = findCaptureSeparationIssue({ files, perFile, source })
      if (separation) {
        setImportError(separation.message)
        setImportErrorCode(SEPARATE_CAPTURE_CODE)
        return
      }
    }
    setImporting(true)
    setImportError(null)
    setImportErrorCode(null)
    try {
      // Include skipped rows to preserve occurrence positions. Bank exports can
      // have identical filenames, so group by server-supplied file index.
      const byFile = files.map(() => [] as PreviewRow[])
      for (const row of previewRows) byFile[row.fileIndex ?? 0].push(row)
      const importFiles = files
        .map((f, index) => ({
          filename: f.filename,
          defaultProjectId: defaults[index] || null,
          source: f.source,
          ...(perFile[index]?.sourceManifest && !isBankWorkerFile(f) && {
            sourceManifest: perFile[index].sourceManifest,
          }),
          ...(perFile[index]?.statementHeader?.hasDeclaredValues && {
            statementHeader: perFile[index].statementHeader,
          }),
          rows: byFile[index].map((r) => ({
            date: r.date,
            amount: r.amount,
            description: r.description,
            notes: r.notes ?? null,
            category: r.suggestedCategory || null,
            categoryId: r.suggestedCategoryId ?? null,
            payeeId: r.payeeId ?? null,
            // Only the mapper knows whether these are still the preview's
            // suggestions. Direct callers may instead submit explicit choices.
            ...(r.suggestedPayeeId !== undefined && r.payeeId === r.suggestedPayeeId
              && { autoSuggested: true, suggestedPayeeName: r.suggestedPayeeName }),
            suggestedProjectId: r.suggestedProjectId,
            matchedRuleId: r.matchedRuleId,
            projectId: r.projectId,
            skip: !selectedForImport(r),
            existingCount: r.existingCount,
            includeOverlap: r.includeOverlap,
            duplicateHash: r.duplicateHash,
            occurrence: r.occurrence ?? 0,
            rawData: r.rawData,
          })),
        }))

      const res = await fetch('/api/transactions/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          accountId, reviewId,
          files: importFiles,
          profile: { headers: csvHeaders, mapping, source },
          // Replacement never carries sourceAction: the import route
          // rejects the two together (mutual exclusion).
          ...(replace && replacement ? { replacement } : {}),
          sourceAction: replace ? undefined : checkExisting ? 'check_existing' : importFiles.some(f => f.sourceManifest) ? 'capture' : undefined,
        }),
      })
      const json = await res.json()
      // Do not let a late response replace another account's upload.
      if (useUploadStore.getState().accountId !== accountId) return
      if (!res.ok || json.error) {
        if (isAccountArchivedError(res.status, json)) {
          // A preview opened before archive cannot commit afterwards (A4).
          // Clear the stale destination; never substitute another account.
          setImportError(ACCOUNT_ARCHIVED_MESSAGE)
          setImportErrorCode('ACCOUNT_ARCHIVED')
          useUploadStore.setState({ accountId: null })
          onAccountArchived?.(accountId)
          return
        }
        setImportError(json.error ?? 'Import failed. Please try again.')
        return
      }
      onBankChecks?.(json.data?.bankChecks)
      setLastImport({
        imported: json.data?.imported ?? 0,
        skipped: json.data?.skipped ?? 0,
        batchIds: json.data?.batchIds,
        duplicates: json.data?.duplicates,
        excluded: json.data?.excluded,
        // Keep retry tokens out of completion state.
        perFile: json.data?.perFile?.map((file: Record<string, unknown>, i: number) => {
          const rest = { ...file }
          delete rest.sourceManifest
          return { ...rest, unreadable: perFile[i]?.unreadable ?? 0 }
        }),
        unreadable: unreadableCount,
        fileCount: files.length,
        reconciliations,
        jobIds: json.data?.jobIds ?? [],
        lockedRows: json.data?.lockedRows,
      })
      setStep('done')
    } catch {
      setImportError('Network error. Please check your connection and try again.')
    } finally {
      setImporting(false)
    }
  }

  const clearImportError = () => {
    setImportError(null)
    setImportErrorCode(null)
  }

  return { importing, importError, importErrorCode, submit, clearImportError }
}
