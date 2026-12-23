import { useEffect, useRef, useState } from 'react'
import type { CsvMapping } from '@/lib/csv-processor'
import type { FilePreviewMeta, PreviewRow, UploadFile } from '@/types'
import type { ReconciliationMeta } from '../reconciliation-notices'
import type { AssignmentProject } from '@/lib/assignments'
import type { BusinessType } from '@/lib/business-type'
import { useUploadStore } from '@/stores/upload-store'
import { ACCOUNT_ARCHIVED_MESSAGE, isAccountArchivedError } from '../account-destinations'

export function useImportPreview({
  reviewId,
  mapping,
  isValid,
  accountId,
  files,
  onAccountArchived,
}: {
  mapping: Partial<CsvMapping>
  isValid: boolean
  accountId: string | null
  reviewId?: string
  files: UploadFile[]
  /** Called when the preview target turned out archived (409): drop it from destinations. */
  onAccountArchived?: (accountId: string) => void
}) {
  const [previewRows, setPreviewRows] = useState<PreviewRow[]>([])
  const [projects, setProjects] = useState<AssignmentProject[]>([])
  const [businessType, setBusinessType] = useState<BusinessType | null>(null)
  const [totalRows, setTotalRows] = useState(0)
  const [skippedCount, setSkippedCount] = useState(0)
  const [outside, setOutside] = useState(0)
  const [defaults, setDefaults] = useState<Record<number, string>>({})
  const [revision, refresh] = useState(0)
  const [perFile, setPerFile] = useState<FilePreviewMeta[]>([])
  const [parseErrors, setParseErrors] = useState<string[]>([])
  const [skippedAssignmentRuleCount, setSkippedAssignmentRuleCount] = useState(0)
  const [reconciliations, setReconciliations] = useState<ReconciliationMeta[]>([])
  const [previewLoading, setPreviewLoading] = useState(false)
  const [previewError, setPreviewError] = useState<string | null>(null)
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    setDefaults({})
    setPerFile([])
    setTotalRows(0)
    setSkippedCount(0)
    setOutside(0)
    setSkippedAssignmentRuleCount(0)
    setReconciliations([])
    if (!isValid || !accountId || files.length === 0) {
      setPreviewRows([])
      setPreviewLoading(false)
      return
    }
    const controller = new AbortController()
    setPreviewRows([])
    if (debounceRef.current) clearTimeout(debounceRef.current)
    debounceRef.current = setTimeout(async () => {
      setPreviewLoading(true)
      setPreviewError(null)
      setParseErrors([])
      try {
        const res = await fetch('/api/upload', {
          signal: controller.signal,
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            accountId, reviewId,
            mapping,
            files: files.map((f) => ({ filename: f.filename, csvText: f.csvText })),
          }),
        })
        const json = await res.json()
        if (controller.signal.aborted) return
        if (!res.ok || json.error) {
          if (isAccountArchivedError(res.status, json)) {
            // Preview opened before the account was archived: clear the stale
            // selection and drop the destination. Never pick a replacement.
            setPreviewError(ACCOUNT_ARCHIVED_MESSAGE)
            setPreviewRows([])
            useUploadStore.setState({ accountId: null })
            onAccountArchived?.(accountId)
            return
          }
          setPreviewError(json.error ?? 'Failed to preview. Check your column mapping.')
          setPreviewRows([])
          return
        }
        setPreviewRows(json.data ?? [])
        setProjects(json.meta?.projects ?? [])
        setBusinessType(json.meta?.businessType ?? null)
        setTotalRows(json.meta?.totalRows ?? 0)
        setSkippedCount(json.meta?.skippedCount ?? 0)
        setOutside(json.meta?.outOfPeriodCount ?? 0)
        setSkippedAssignmentRuleCount(json.meta?.skippedAssignmentRuleCount ?? 0)
        setPerFile(json.meta?.perFile ?? [])
        setParseErrors(json.meta?.errors ?? [])
        setReconciliations(json.meta?.reconciliations ?? [])
      } catch {
        if (!controller.signal.aborted) setPreviewError('Network error while loading preview.')
      } finally {
        if (!controller.signal.aborted) setPreviewLoading(false)
      }
    }, 400)
    return () => {
      controller.abort()
      if (debounceRef.current) clearTimeout(debounceRef.current)
    }
  }, [mapping, isValid, accountId, files, revision, reviewId, onAccountArchived])

  return {
    previewRows,
    setPreviewRows,
    projects,
    businessType,
    totalRows,
    skippedCount,
    skippedAssignmentRuleCount,
    outside,
    duplicateCount: previewRows.filter(r => r.isDuplicate).length,
    defaults, setDefaults, refreshPreview: () => refresh(n => n + 1),
    perFile,
    parseErrors,
    reconciliations,
    previewLoading,
    previewError,
  }
}
