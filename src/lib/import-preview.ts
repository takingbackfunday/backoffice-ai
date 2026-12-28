import type { FilePreviewMeta, PreviewRow, UploadFile } from '@/types'
import { isBusiness } from '@/lib/assignments'
import type { BusinessType } from '@/lib/business-type'

export function selectedForImport(row: PreviewRow) {
  return !row.locked && !row.isDuplicate && (!row.overlapWarning || !!row.includeOverlap)
}

/** Converted downloads are not owner-uploaded CSV evidence. */
export function isBankWorkerFile(file: Pick<UploadFile, 'original'>): boolean {
  return file.original?.kind === 'bank'
}

/** Replay-only action; the server rechecks every file under the account lock. */
export function canCheckExistingEntries({
  rows,
  files,
  perFile,
  unreadableCount,
}: {
  rows: PreviewRow[]
  files: UploadFile[]
  perFile: FilePreviewMeta[]
  unreadableCount: number
}): boolean {
  return rows.length > 0 && files.length > 0 && perFile.length === files.length &&
    unreadableCount === 0 && files.every(f => f.source === 'csv' && !isBankWorkerFile(f)) &&
    perFile.every(f => f.sourceManifest && f.canCheckExisting && !f.unreadable) &&
    rows.every(row => row.isDuplicate && !row.locked)
}

/** Mirrors the import precedence: explicit row choice (including null) → rule → file default. */
export function previewAssignmentChoice(row: PreviewRow, defaults: Record<number, string>) {
  return row.projectId !== undefined ? row.projectId : row.suggestedProjectId ?? defaults[row.fileIndex ?? 0]
}

/** Selected new business rows that will import without any assignment. */
export function undecidedImportCount(rows: PreviewRow[], businessType: BusinessType | null, defaults: Record<number, string>) {
  if (!isBusiness(businessType)) return 0
  return rows.filter(row => selectedForImport(row) && !previewAssignmentChoice(row, defaults)).length
}

/** Recompute downstream files whenever a possible repeat is included/excluded.
 * The server independently replays the same decisions under the account lock. */
export function planPreview(rows: PreviewRow[]): PreviewRow[] {
  const prior = new Map<string, number>()
  const current = new Map<string, number>()
  let fileIndex: number | undefined
  return rows.map(row => {
    if (row.fileIndex !== fileIndex) {
      for (const [key, count] of current) prior.set(key, (prior.get(key) ?? 0) + count)
      current.clear()
      fileIndex = row.fileIndex
    }
    if (!row.baseHash || row.locked) return row
    const existingCount = (row.storedCount ?? 0) + (prior.get(row.baseHash) ?? 0)
    const isDuplicate = (row.occurrence ?? 0) < existingCount
    const overlapWarning = existingCount > 0 && !isDuplicate
    const includeOverlap = overlapWarning && row.existingCount === existingCount ? row.includeOverlap : undefined
    const result = { ...row, existingCount, isDuplicate, overlapWarning, includeOverlap }
    if (selectedForImport(result)) current.set(row.baseHash, (current.get(row.baseHash) ?? 0) + 1)
    return result
  })
}
