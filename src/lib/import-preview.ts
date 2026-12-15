import type { PreviewRow } from '@/types'

export function selectedForImport(row: PreviewRow) {
  return !row.locked && !row.isDuplicate && (!row.overlapWarning || !!row.includeOverlap)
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
