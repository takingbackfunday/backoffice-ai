import { useState } from 'react'
import { useUploadStore } from '@/stores/upload-store'
import type { CsvMapping } from '@/lib/csv-processor'
import type { PreviewRow, UploadFile } from '@/types'

export function useImportSubmit({
  accountId,
  files,
  previewRows,
  csvHeaders,
  mapping,
  source,
  unreadableCount,
}: {
  accountId: string | null
  files: UploadFile[]
  previewRows: PreviewRow[]
  csvHeaders: string[]
  mapping: Partial<CsvMapping>
  source: UploadFile['source']
  unreadableCount: number
}) {
  const setLastImport = useUploadStore((s) => s.setLastImport)
  const setStep = useUploadStore((s) => s.setStep)
  const [importing, setImporting] = useState(false)
  const [importError, setImportError] = useState<string | null>(null)
  const submit = async () => {
    if (!accountId || !previewRows.some(r => !r.isDuplicate && (!r.overlapWarning || r.includeOverlap))) return
    setImporting(true)
    setImportError(null)
    try {
      // Include skipped rows to preserve occurrence positions. Bank exports can
      // have identical filenames, so group by server-supplied file index.
      const byFile = files.map(() => [] as PreviewRow[])
      for (const row of previewRows) byFile[row.fileIndex ?? 0].push(row)
      const importFiles = files
        .map((f, index) => ({
          filename: f.filename,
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
            skip: r.isDuplicate || (r.overlapWarning && !r.includeOverlap),
            includeOverlap: r.includeOverlap,
            duplicateHash: r.duplicateHash,
            occurrence: r.occurrence ?? 0,
            rawData: r.rawData,
          })),
        }))
        .filter((f) => f.rows.length > 0)

      const res = await fetch('/api/transactions/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          accountId,
          files: importFiles,
          profile: { headers: csvHeaders, mapping, source },
        }),
      })
      const json = await res.json()
      if (!res.ok || json.error) {
        setImportError(json.error ?? 'Import failed. Please try again.')
        return
      }
      setLastImport({
        imported: json.data?.imported ?? 0,
        skipped: json.data?.skipped ?? 0,
        unreadable: unreadableCount,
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

  return { importing, importError, submit }
}
