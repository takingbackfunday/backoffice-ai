import { useEffect, useRef, useState } from 'react'
import type { CsvMapping } from '@/lib/csv-processor'
import type { FilePreviewMeta, PreviewRow, UploadFile } from '@/types'
import type { ReconciliationMeta } from '../reconciliation-notices'
import type { AssignmentProject } from '@/lib/assignments'
import type { BusinessType } from '@/lib/business-type'
import { useUploadStore } from '@/stores/upload-store'
import { isBankWorkerFile } from '@/lib/import-preview'
import { ACCOUNT_ARCHIVED_MESSAGE, isAccountArchivedError } from '../account-destinations'
import type { SourceStatementReasonCode } from '@/lib/source-statements/policy'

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
  // "Replace earlier upload" is explicit opt-in only: never enabled by
  // default, and reset below whenever the account, mapping or files change
  // (or the preview refreshes), so a stale choice can never ride along.
  const [replaceMode, setReplaceMode] = useState(false)
  const [selectedBatchId, setSelectedBatchId] = useState('')
  const [reasonCode, setReasonCode] = useState<SourceStatementReasonCode | ''>('')
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const resetReplacement = () => {
    setReplaceMode(false)
    setSelectedBatchId('')
    setReasonCode('')
  }

  useEffect(() => {
    setReplaceMode(false)
    setSelectedBatchId('')
    setReasonCode('')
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
          // Per-file source kind is sent independently of header
          // availability. Bank-worker artifacts stay in the request at
          // their own index (same preview/import flow) but carry no
          // source claim, so the server cannot treat them as eligible
          // owner-uploaded statement files. The mapping sent here is
          // the exact mapping later submitted in the import profile.
          body: JSON.stringify({
            accountId, reviewId,
            mapping,
            files: files.map((f) => isBankWorkerFile(f)
              ? { filename: f.filename, csvText: f.csvText }
              : { filename: f.filename, csvText: f.csvText, source: f.source }),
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
        // Server flags (locked/isDuplicate/...) and per-file manifest
        // tokens are kept exactly as returned, in memory only.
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
    replaceMode, setReplaceMode,
    selectedBatchId, setSelectedBatchId,
    reasonCode, setReasonCode,
    resetReplacement,
    perFile,
    parseErrors,
    reconciliations,
    previewLoading,
    previewError,
  }
}
