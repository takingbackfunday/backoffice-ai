import type { PreviewRow } from '@/types'
import { isBusiness } from '@/lib/assignments'
import type { BusinessType } from '@/lib/business-type'

export function selectedForImport(row: PreviewRow) {
  return !row.locked && !row.isDuplicate && (!row.overlapWarning || !!row.includeOverlap)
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
