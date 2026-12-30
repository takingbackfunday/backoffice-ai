import type { FilePreviewMeta, UploadFile } from '@/types'
import { isBankWorkerFile } from '@/lib/import-preview'

/** Client-only error code for pre-commit capture separation guidance (never sent to the server). */
export const SEPARATE_CAPTURE_CODE = 'SEPARATE_CAPTURE_INPUTS'

export interface CaptureSeparationIssue {
  kind: 'mixed_inputs' | 'stale_preview'
  /** Files holding a current signed CSV preview token. */
  readyCsvNames: string[]
  /** Non-capturable inputs (or un-tokenised CSVs) that block the signed CSV group. */
  separateNames: string[]
  message: string
}

type FileLike = Pick<UploadFile, 'filename' | 'source' | 'original'>

/** Manifest token useImportSubmit will actually echo for a file index. */
function echoedToken(file: FileLike | undefined, meta: FilePreviewMeta | undefined): string | undefined {
  if (!file || isBankWorkerFile(file)) return undefined
  return meta?.sourceManifest
}

function inputLabel(file: FileLike): string {
  if (isBankWorkerFile(file)) return 'a converted bank download'
  if (file.source === 'excel') return 'an Excel file'
  if (file.source === 'pdf') return 'a PDF file'
  return 'a CSV without a current preview token'
}

function listNames(names: readonly string[]): string {
  return names.map((name) => `"${name}"`).join(', ')
}

/**
 * Mirrors the server capture gate (api/transactions/import): any echoed manifest
 * switches the whole submission to atomic capture, which is then rejected
 * wholesale (409) unless every file is an uncaptured-free owner CSV with a
 * matching token and profile.source === 'csv'.
 *
 * Returns null for ordinary uncaptured imports — including CSV+Excel/PDF mixes
 * that carry no tokens — so mixed formats are never broadly prevented.
 */
export function findCaptureSeparationIssue(args: {
  files: readonly FileLike[]
  perFile: readonly FilePreviewMeta[]
  /** profile.source sent at commit (files[0]?.source ?? 'csv'). */
  source: UploadFile['source']
}): CaptureSeparationIssue | null {
  const { files, perFile, source } = args
  if (files.length === 0) return null

  const tokens = files.map((file, i) => echoedToken(file, perFile[i]))
  if (!tokens.some(Boolean)) return null

  const aligned = perFile.length === files.length
  const everyTokenisedCsv = aligned && source === 'csv' && files.every(
    (file, i) => file.source === 'csv' && !isBankWorkerFile(file) && !!tokens[i],
  )
  if (everyTokenisedCsv) return null

  const hasNonCsvInput = files.some((file) => file.source !== 'csv' || isBankWorkerFile(file))
  if (aligned && (hasNonCsvInput || source !== 'csv')) {
    const readyCsvNames = files
      .filter((file, i) => file.source === 'csv' && !isBankWorkerFile(file) && !!tokens[i])
      .map((file) => file.filename)
    const blockers = files.filter((file, i) => !(file.source === 'csv' && !isBankWorkerFile(file) && !!tokens[i]))
    const separateNames = blockers.map((file) => file.filename)
    const blockerLabels = [...new Set(blockers.map(inputLabel))].join(', ')
    const firstPart = readyCsvNames.length > 0
      ? `${listNames(readyCsvNames)} ${readyCsvNames.length === 1 ? 'has' : 'have'} a signed CSV preview for the automatic bank check, while ${listNames(separateNames)} (${blockerLabels}) cannot be captured in the same import.`
      : `Only some files have a signed CSV preview, and ${listNames(separateNames)} cannot be captured with them.`
    return {
      kind: 'mixed_inputs',
      readyCsvNames,
      separateNames,
      message: `${firstPart} Nothing was imported. Remove ${separateNames.length === 1 ? 'that input' : 'those inputs'} (use ✕ next to the file name in the file list) and import ${separateNames.length === 1 ? 'it' : 'them'} separately — or refresh the preview to import everything together without the automatic bank check.`,
    }
  }

  const missingNames = files
    .filter((file, i) => !tokens[i])
    .map((file) => file.filename)
  return {
    kind: 'stale_preview',
    readyCsvNames: files.filter((_, i) => !!tokens[i]).map((file) => file.filename),
    separateNames: missingNames,
    message: `The signed CSV preview no longer matches these files${missingNames.length ? ` (${listNames(missingNames)} ${missingNames.length === 1 ? 'has' : 'have'} no current preview token)` : ''}. Nothing was imported. Refresh the preview to import all ${files.length} files together (without a bank check if formats are mixed), or import them in separate batches.`,
  }
}
