'use client'

import { useState, useEffect, useMemo, useRef, useCallback } from 'react'
import { useUploadStore } from '@/stores/upload-store'
import type { AssignmentContext } from '@/components/assignment-upgrade'
import { AssignmentOptions } from '@/components/assignment-options'
import { canCheckExistingEntries, isBankWorkerFile, planPreview } from '@/lib/import-preview'
import { analyzeCsv } from '@/lib/csv-structure'
import { isMappingComplete, type CsvMapping } from '@/lib/csv-processor'
import { guessMapping, scoreCandidates, type MappedField } from '@/lib/guess-mapping'
import { detectDateFormat } from '@/lib/date-format'
import { ColSelect } from './col-select'
import { AccountRail } from './account-rail'
import type { Account } from './new-account-form'
import { PreviewTable, previewNewCount } from './preview-table'
import { DateAmbiguityPrompt } from './date-ambiguity-prompt'
import { AmountFields } from './amount-fields'
import { PreviewSummary } from './preview-summary'
import { PreviewTotals } from './preview-totals'
import { ConfirmDialog } from './confirm-dialog'
import { ReconciliationNotices } from './reconciliation-notices'
import { AiMappingBanner } from './ai-mapping-banner'
import { AiColumnHelpToggle } from './ai-column-help-toggle'
import { FileListPanel } from './file-list-panel'
import { ReplaceUploadPanel } from './replace-upload-panel'
import { useAiColumnHelp } from './hooks/use-ai-column-help'
import { useImportPreview } from './hooks/use-import-preview'
import { useImportSubmit } from './hooks/use-import-submit'
import type { UploadChecks } from '@/lib/source-statements/check'
import { useMappingValidation } from './hooks/use-mapping-validation'
import { ProfileHitBanner } from './profile-hit-banner'
import { activeAccountDestinations, resolveActiveAccountId, staleSelectionMessage } from './account-destinations'
import { findCaptureSeparationIssue, SEPARATE_CAPTURE_CODE } from './capture-separation'

export function ColumnMapper({
  reviewId,
  assignments,
  accounts: initialAccounts = [],
  loadingAccounts = false,
  onAccountCreated,
  onAccountArchived,
  onBankChecks,
  staleDeepLink = false,
  onStartOver,
}: { reviewId?: string; assignments?: AssignmentContext; accounts?: Account[]; loadingAccounts?: boolean; onAccountCreated?: (account: Account) => void; onAccountArchived?: (accountId: string) => void; staleDeepLink?: boolean; onStartOver: () => void | Promise<void>
  onBankChecks?: (checks: UploadChecks | undefined) => void
}) {
  const { files, accountId, profileHit, profileStatus, setAccountId, clearProfileHit } = useUploadStore()
  const csvHeaders = files[0]?.headers ?? []
  const source = files[0]?.source ?? 'csv'
  const displayFilename = files.length === 1 ? files[0].filename : `${files.length} files`
  const firstCsvText = files[0]?.csvText
  const samples = useMemo(() => {
    if (!firstCsvText) return {}
    const { headers, rows } = analyzeCsv(firstCsvText)
    const out: Record<string, string> = {}
    headers.forEach((header, index) => {
      if (!header || header in out) return
      const value = rows.slice(0, 50).map((row) => row[index]?.trim()).find(Boolean)
      if (value) out[header] = value.length > 24 ? `${value.slice(0, 23)}…` : value
    })
    return out
  }, [firstCsvText])

  const [accounts, setAccounts] = useState<Account[]>(initialAccounts)
  useEffect(() => { setAccounts(initialAccounts) }, [initialAccounts])

  // Active accounts only are upload destinations (also inside a review, whose
  // scope may contain accounts archived since the review was created).
  const destinationAccounts = useMemo(() => activeAccountDestinations(accounts), [accounts])
  const [clearedSelection, setClearedSelection] = useState(false)

  // Clear a stale selection — deep-link, saved-profile default, or an account
  // archived in another tab — once the destination list is known. Never pick
  // a replacement; the owner chooses again and the preview reloads for it.
  useEffect(() => {
    if (loadingAccounts || !accountId) return
    if (resolveActiveAccountId(accountId, destinationAccounts)) return
    setAccountId('')
    setClearedSelection(true)
  }, [loadingAccounts, accountId, destinationAccounts, setAccountId])

  const handleAccountArchived = useCallback((id: string) => {
    setAccounts((prev) => prev.filter((a) => a.id !== id))
    setClearedSelection(true)
    onAccountArchived?.(id)
  }, [onAccountArchived])

  const handleAccountIdChange = (id: string) => {
    if (id) setClearedSelection(false)
    setAccountId(id)
  }

  const profileAccountStale = !loadingAccounts && !!profileHit?.accountId &&
    !destinationAccounts.some((a) => a.id === profileHit.accountId)
  const staleAccountMessage = staleSelectionMessage({
    accountId,
    profileAccountStale,
    deepLinkStale: staleDeepLink,
    clearedSelection,
  })

  const [mapping, setMapping] = useState<Partial<CsvMapping>>(() => guessMapping([]))
  const [candidates, setCandidates] = useState<Record<MappedField, { col: string; score: number }[]>>({
    dateCol: [], amountCol: [], descCol: [], notesCol: [], debitCol: [], creditCol: [],
  })
  const [detectedSplit, setDetectedSplit] = useState(false)

  // Date format auto-detection: ambiguity ask + unrecognised-column hint
  const [dateAmbiguity, setDateAmbiguity] = useState<{ chosen: string; alternatives: string[]; exampleRaw: string } | null>(null)
  const [dateUnrecognised, setDateUnrecognised] = useState(false)
  const [startOverOpen, setStartOverOpen] = useState(false)
  const [discarding, setDiscarding] = useState(false)
  const [discardError, setDiscardError] = useState<string | null>(null)
  const [partialImportOpen, setPartialImportOpen] = useState(false)
  const [cancelledNotice, setCancelledNotice] = useState<string | null>(null)

  const touchedRef = useRef<Set<string>>(new Set())
  const aiColumnHelp = useAiColumnHelp()

  const isValid = isMappingComplete(mapping)
  const {
    previewRows,
    defaults, setDefaults, refreshPreview,
    projects: previewProjects,
    businessType: previewType,
    setPreviewRows,
    totalRows,
    skippedCount,
    skippedAssignmentRuleCount,
    duplicateCount,
    perFile,
    parseErrors,
    reconciliations,
    previewLoading,
    previewError,
    outside,
    replaceMode, setReplaceMode,
    selectedBatchId, setSelectedBatchId,
    reasonCode, setReasonCode,
  } = useImportPreview({ mapping, isValid, accountId, files, reviewId, onAccountArchived: handleAccountArchived })
  const { projects, businessType } = assignments ?? { projects: previewProjects, businessType: previewType }

  const { importing, importError, importErrorCode, submit: handleImport, clearImportError } = useImportSubmit({
    reviewId,
    accountId,
    files,
    previewRows,
    csvHeaders,
    mapping,
    source,
    unreadableCount: skippedCount,
    defaults, perFile,
    reconciliations,
    onBankChecks,
    onAccountArchived: handleAccountArchived,
  })
  const {
    validation,
    validating,
    aiPendingFields,
    aiChanges,
    keepAiChanges,
    undoAiChanges,
    clearAiField,
  } = useMappingValidation({
    csvHeaders,
    files,
    source,
    profileHit,
    profileStatus,
    aiHelpEnabled: aiColumnHelp.loaded ? aiColumnHelp.enabled : null,
    mapping,
    setMapping,
    touchedRef,
  })
  const set = (field: keyof CsvMapping) => (v: string | undefined) => {
    touchedRef.current.add(field)
    clearAiField(field)
    setMapping((m) => ({ ...m, [field]: v }))
  }

  // ── Initialize mapping: profile hit → pre-fill; else deterministic guess ──
  useEffect(() => {
    if (csvHeaders.length === 0) return
    if (profileHit) {
      setMapping(profileHit.mapping as Partial<CsvMapping>)
      setDetectedSplit(false)
    } else {
      const guessed = guessMapping(csvHeaders)
      setMapping(guessed)
      setDetectedSplit(guessed.amountMode === 'split')
    }
    setCandidates({
      dateCol: scoreCandidates(csvHeaders, 'dateCol'),
      amountCol: scoreCandidates(csvHeaders, 'amountCol'),
      descCol: scoreCandidates(csvHeaders, 'descCol'),
      notesCol: scoreCandidates(csvHeaders, 'notesCol'),
      debitCol: scoreCandidates(csvHeaders, 'debitCol'),
      creditCol: scoreCandidates(csvHeaders, 'creditCol'),
    })
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [csvHeaders.join(','), profileHit])

  // ── Date format auto-detection: scans the actual values in the mapped date
  // column. Unambiguous → applied silently. Ambiguous (MM/DD vs DD/MM) → applied
  // with a regional prior + an inline confirmation prompt. Nothing recognised →
  // hint shown; the preview's per-row errors guide the user from there. ──
  useEffect(() => {
    setDateAmbiguity(null)
    setDateUnrecognised(false)
    if (!mapping.dateCol || files.length === 0) return
    // A saved profile carries an explicit format — respect it, no detection.
    if ((profileHit?.mapping as Partial<CsvMapping> | undefined)?.dateFormat) return

    const samples: string[] = []
    for (const f of files) {
      const structure = analyzeCsv(f.csvText)
      const colIdx = structure.headers.indexOf(mapping.dateCol)
      if (colIdx === -1) continue
      for (const row of structure.rows.slice(0, 250)) {
        const v = row[colIdx]?.trim()
        if (v) samples.push(v)
      }
    }
    const det = detectDateFormat(samples)
    if (det.format) {
      setMapping((m) => ({ ...m, dateFormat: det.format! }))
      if (det.ambiguous) {
        setDateAmbiguity({ chosen: det.format, alternatives: det.alternatives, exampleRaw: det.exampleRaw ?? '' })
      }
    } else {
      setMapping((m) => {
        if (!m.dateFormat) return m
        const next = { ...m }
        delete next.dateFormat
        return next
      })
      setDateUnrecognised(samples.length > 0)
    }
  }, [mapping.dateCol, files, profileHit])

  const newCount = previewNewCount(previewRows)
  const canCheckExisting = canCheckExistingEntries({
    rows: previewRows, files, perFile, unreadableCount: skippedCount,
  })
  const hasMismatch = reconciliations.some((item) => !item.matched)

  const requestImport = () => {
    // Replacement is a separate evidence-only action in the preview panel;
    // the normal import button is replaced while it is on (see below).
    if (discarding || startOverOpen || replaceMode) return
    setCancelledNotice(null)
    keepAiChanges()
    if (canCheckExisting) void handleImport('check_existing')
    else if (skippedCount > 0 || hasMismatch) setPartialImportOpen(true)
    else void handleImport()
  }

  const handleReplaceSubmit = () => {
    if (discarding || startOverOpen || !selectedBatchId || !reasonCode) return
    setCancelledNotice(null)
    keepAiChanges()
    void handleImport('replace', { supersedesBatchId: selectedBatchId, reasonCode })
  }

  const singlePreviewFile = perFile.length === 1 ? perFile[0] : undefined
  const separation = previewRows.length && !previewLoading
    ? findCaptureSeparationIssue({ files, perFile, source }) : null
  // Normal mixed previews are unsigned as a whole. Explain the trade-off
  // before commit, but keep importing possible for these valid batches.
  const mixedWithoutCheck = files.some(f => f.source === 'csv' && !isBankWorkerFile(f))
    && files.some(f => f.source !== 'csv' || isBankWorkerFile(f))
  const replacementCandidates = singlePreviewFile?.replacementCandidates ?? []
  const replacementScope = singlePreviewFile?.sourceScope

  const discard = async () => {
    if (discarding || importing) return
    setDiscarding(true)
    setDiscardError(null)
    try {
      await onStartOver()
      setStartOverOpen(false)
    } catch {
      setDiscardError('Could not discard this import. Your preview has been kept. Please try again.')
    } finally {
      setDiscarding(false)
    }
  }

  return (
    <div className="flex min-w-0 flex-col gap-6 lg:flex-row" data-testid="column-mapper-form">
      {/* Left: account selector + mapping controls */}
      <div className="w-full flex-shrink-0 flex flex-col gap-4 lg:w-72">
        <AccountRail
          accounts={destinationAccounts}
          loadingAccounts={loadingAccounts}
          accountId={accountId}
          preselectedFromProfile={!!profileHit?.accountId && accountId === profileHit.accountId}
          staleAccountMessage={staleAccountMessage}
          onAccountIdChange={handleAccountIdChange}
          onAccountCreated={(a) => { setAccounts((prev) => [...prev, a]); onAccountCreated?.(a) }}
          reviewId={reviewId}
        />

        {profileHit && <ProfileHitBanner profileHit={profileHit} onRedetect={clearProfileHit} />}

        <div className="border-t pt-4">
          <p className="text-xs font-semibold text-foreground">Map columns</p>
          <p className="text-xs text-muted-foreground mt-0.5 break-all">{displayFilename}</p>
        </div>

        {source !== 'pdf' && !profileHit && (
          <AiColumnHelpToggle
            enabled={aiColumnHelp.enabled}
            loaded={aiColumnHelp.loaded}
            saving={aiColumnHelp.saving}
            error={aiColumnHelp.error}
            onToggle={(next) => { void aiColumnHelp.setEnabled(next) }}
          />
        )}

        {aiChanges.length > 0 && (
          <AiMappingBanner changes={aiChanges} onUndo={undoAiChanges} onKeep={keepAiChanges} />
        )}

        <FileListPanel importing={importing || discarding} onRemoveLastFile={() => setStartOverOpen(true)} />
        {separation ? (
          <div className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-950" role="alert">
            <p>{separation.message}</p>
            <button type="button" className="mt-1 underline" onClick={() => { clearImportError(); refreshPreview() }}>
              Refresh preview and reset choices
            </button>
          </div>
        ) : mixedWithoutCheck && (
          <p className="text-sm text-amber-800" role="status">
            These files can be imported together, but the automatic bank check won’t run.
            For a bank check where available, import the original CSV files separately from other files.
          </p>
        )}
        {!!outside && <p className="text-sm text-amber-800" role="status">{outside} rows outside the review dates.
          New entries will go into Transactions. The review period stays the same.</p>}
        {previewRows.length > 0 && perFile.map((file, i) => (
          <label key={i} className="text-sm break-all">
            File default (optional) · {i + 1}. {file.filename}
            <select className="w-full min-h-11 rounded border" value={defaults[i] ?? ''} disabled={importing}
              onChange={e => setDefaults({ ...defaults, [i]: e.target.value })}>
              <AssignmentOptions businessType={businessType} projects={projects} emptyLabel="None" />
            </select>
          </label>
        ))}

        {validating && <p className="text-xs text-muted-foreground">Checking with AI…</p>}

        <ColSelect id="select-dateCol" label="Date column *" value={mapping.dateCol} headers={csvHeaders}
          onChange={set('dateCol')} onUserChange={() => clearAiField('dateCol')} validation={validation?.dateCol}
          candidates={candidates.dateCol} samples={samples} aiChanged={aiPendingFields.has('dateCol')} required />

        {/* Date format is auto-detected — only surfaces when genuinely ambiguous (MM/DD vs DD/MM) */}
        {dateAmbiguity && (
          <DateAmbiguityPrompt ambiguity={dateAmbiguity} onChoose={(fmt) => {
            setMapping((m) => ({ ...m, dateFormat: fmt }))
            setDateAmbiguity((a) => (a ? { ...a, chosen: fmt } : a))
          }} />
        )}
        {dateUnrecognised && mapping.dateCol && (
          <p className="text-xs text-amber-700" data-testid="date-unrecognised-hint">
            We can&apos;t recognise the dates in &quot;{mapping.dateCol}&quot; — double-check the date column selection.
          </p>
        )}

        <AmountFields
          mapping={mapping}
          setMapping={setMapping}
          touchedRef={touchedRef}
          headers={csvHeaders}
          validation={validation}
          candidates={candidates}
          detectedSplit={detectedSplit}
          samples={samples}
          aiPendingFields={aiPendingFields}
          clearAiField={clearAiField}
        />

        <ColSelect id="select-descCol" label="Description column *" value={mapping.descCol} headers={csvHeaders}
          onChange={set('descCol')} onUserChange={() => clearAiField('descCol')} validation={validation?.descCol}
          candidates={candidates.descCol} samples={samples} aiChanged={aiPendingFields.has('descCol')} required />
        <ColSelect id="select-notesCol" label="Notes (optional)" value={mapping.notesCol} headers={csvHeaders}
          onChange={set('notesCol')} onUserChange={() => clearAiField('notesCol')} validation={validation?.notesCol}
          candidates={candidates.notesCol} samples={samples} aiChanged={aiPendingFields.has('notesCol')} />

        {/* Import button */}
        <div className="sticky bottom-0 -mx-1 mt-auto bg-background px-1 pt-3 pb-1 border-t space-y-2">
          {replaceMode ? (
            <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-950" role="status">
              Replacement mode: normal import is unavailable. Use &quot;Replace earlier upload (0 ledger changes)&quot; in the preview panel.
            </p>
          ) : (
          <button onClick={requestImport}
            disabled={!!separation || importing || discarding || startOverOpen || (!canCheckExisting && newCount === 0) || previewLoading || !accountId}
             className="w-full rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground disabled:opacity-50"
             data-testid={canCheckExisting ? 'check-existing-btn' : 'confirm-import-btn'}
             aria-label={canCheckExisting ? undefined : importing ? 'Importing…' : `Import ${newCount} new transactions`}>
            {canCheckExisting ? (importing ? 'Checking…' : 'Check existing entries')
              : importing ? 'Importing…' : `Import ${newCount} transaction${newCount !== 1 ? 's' : ''}`}
          </button>
          )}
          <button onClick={() => setStartOverOpen(true)}
            disabled={importing || discarding}
            className="w-full rounded-md px-4 py-2 text-xs text-muted-foreground hover:underline disabled:opacity-50"
            data-testid="cancel-import-btn">
            Start over
          </button>
          {cancelledNotice && <p className="text-sm text-muted-foreground" role="status">{cancelledNotice}</p>}
          {importError && importErrorCode !== SEPARATE_CAPTURE_CODE && (
            <p className="text-sm text-red-600" role="alert">{importError}
              {importErrorCode === 'ACCOUNT_ARCHIVED'
                ? <> {' '}<a className="underline" href="/bank-accounts">Bank Accounts</a></>
                : <>{' '}<button type="button" className="underline" onClick={refreshPreview}>Refresh preview and reset choices</button></>}
            </p>
          )}
        </div>
      </div>

      {/* Right: live preview */}
      <div className="flex-1 min-w-0 flex flex-col gap-3">
        <PreviewSummary
          previewLoading={previewLoading}
          isValid={isValid}
          accountId={accountId}
          totalRows={totalRows}
          newCount={newCount}
          duplicateCount={duplicateCount}
          skippedCount={skippedCount}
          skippedAssignmentRuleCount={skippedAssignmentRuleCount}
          previewError={previewError}
          reconciliations={reconciliations}
          perFile={perFile}
          parseErrors={parseErrors}
        />

        {replacementScope && replacementCandidates.length > 0 && (
          <ReplaceUploadPanel
            sourceScope={replacementScope}
            candidates={replacementCandidates}
            replaceMode={replaceMode}
            selectedBatchId={selectedBatchId}
            reasonCode={reasonCode}
            disabled={importing || discarding}
            onToggle={setReplaceMode}
            onSelectedBatchChange={setSelectedBatchId}
            onReasonCodeChange={setReasonCode}
            onSubmit={handleReplaceSubmit}
          />
        )}

        <PreviewTotals rows={previewRows} loading={previewLoading} />

        <PreviewTable rows={previewRows} loading={previewLoading} projects={projects} businessType={businessType} defaults={defaults}
          disabled={importing} onEdit={(index, patch) => setPreviewRows(rows =>
            planPreview(rows.map((row, i) => i === index ? { ...row, ...patch } : row)))} />
      </div>
      <ConfirmDialog
        open={startOverOpen}
        title="Discard this import?"
        body="Your files and column choices will be cleared. Any bank download in this review will be discarded. No transactions will be imported or deleted."
        confirmLabel={discarding ? 'Discarding...' : 'Discard'}
        cancelLabel="Keep editing"
        destructive
        pending={discarding}
        onCancel={() => { setStartOverOpen(false); setDiscardError(null); setCancelledNotice('Action cancelled — no changes saved. Your preview is unchanged.') }}
        onConfirm={() => { void discard() }}
      >
        {discardError && <p className="text-sm text-destructive" role="alert">{discardError}</p>}
      </ConfirmDialog>
      <ConfirmDialog
        open={partialImportOpen}
        title="Some rows won't be imported"
        confirmLabel={`Import ${newCount} transactions anyway`}
        cancelLabel="Go back and fix"
        onCancel={() => { setPartialImportOpen(false); setCancelledNotice('Import cancelled — no changes saved. Your preview is unchanged.') }}
        onConfirm={() => { setPartialImportOpen(false); setCancelledNotice(null); void handleImport() }}
      >
        <div className="space-y-3 text-sm">
          {skippedCount > 0 && (
            <div className="space-y-1">
              <p>{skippedCount} rows couldn&apos;t be read and won&apos;t be imported.</p>
              <ul className="list-disc space-y-1 pl-5 text-xs text-amber-800">
                {parseErrors.slice(0, 5).map((error, index) => <li key={index}>{error}</li>)}
              </ul>
            </div>
          )}
          {hasMismatch && (
            <div className="space-y-1 text-xs">
              <p>Parsed totals differ from the statement summary.</p>
              <ReconciliationNotices items={reconciliations.filter((item) => !item.matched)} />
            </div>
          )}
        </div>
      </ConfirmDialog>
    </div>
  )
}
