import { useState } from 'react'
import { selectedForImport } from '@/lib/import-preview'
import { useUploadStore } from '@/stores/upload-store'
import type { CsvMapping } from '@/lib/csv-processor'
import type { FilePreviewMeta, PreviewRow, UploadFile } from '@/types'
import { ACCOUNT_ARCHIVED_MESSAGE, isAccountArchivedError } from '../account-destinations'
import type { ReconciliationMeta } from '../reconciliation-notices'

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
  /** Called when the commit target turned out archived (409): drop it from destinations. */
  onAccountArchived?: (accountId: string) => void
}) {
  const setLastImport = useUploadStore((s) => s.setLastImport)
  const setStep = useUploadStore((s) => s.setStep)
  const [importing, setImporting] = useState(false)
  const [importError, setImportError] = useState<string | null>(null)
  const [importErrorCode, setImportErrorCode] = useState<string | null>(null)
  const submit = async () => {
    if (importing || !accountId || !previewRows.some(selectedForImport)) return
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
          ...(perFile[index]?.statementHeader?.hasDeclaredValues && {
            statementHeader: perFile[index].statementHeader,
            source: f.source,
          }),
          rows: byFile[index].map((r) => ({
            date: r.date,
            amount: r.amount,
            description: r.description,
            notes: r.notes ?? null,
            category: r.suggestedCategory ?? null,
            categoryId: r.suggestedCategoryId ?? null,
            payeeId: r.payeeId ?? null,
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
        }),
      })
      const json = await res.json()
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
      setLastImport({
        imported: json.data?.imported ?? 0,
        skipped: json.data?.skipped ?? 0,
        batchIds: json.data?.batchIds,
        duplicates: json.data?.duplicates,
        excluded: json.data?.excluded,
        perFile: json.data?.perFile?.map((file: object, i: number) => ({ ...file, unreadable: perFile[i]?.unreadable ?? 0 })),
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

  return { importing, importError, importErrorCode, submit }
}
