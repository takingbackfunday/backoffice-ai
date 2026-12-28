'use client'

import { SOURCE_STATEMENT_REASON_CODES, type SourceStatementReasonCode } from '@/lib/source-statements/policy'
import type { ReplacementCandidate, SourceScopeMeta } from '@/types'

const REASON_LABELS: Record<SourceStatementReasonCode, string> = {
  WRONG_MAPPING: 'Wrong column mapping',
  CORRECTED_FILE: 'Corrected bank file',
}

const BASIS_LABELS: Record<SourceScopeMeta['basis'], string> = {
  DECLARED_PERIOD: 'Declared statement period',
  OBSERVED_SPAN: 'Observed rows',
}

function candidateLabel(candidate: ReplacementCandidate): string {
  return `${candidate.from} to ${candidate.to} · ${candidate.inputCount} rows · ${candidate.createdAt.slice(0, 10)}`
}

export function ReplaceUploadPanel({
  sourceScope,
  candidates,
  replaceMode,
  selectedBatchId,
  reasonCode,
  disabled = false,
  onToggle,
  onSelectedBatchChange,
  onReasonCodeChange,
  onSubmit,
}: {
  sourceScope?: SourceScopeMeta
  candidates: ReplacementCandidate[]
  replaceMode: boolean
  selectedBatchId: string
  reasonCode: SourceStatementReasonCode | ''
  disabled?: boolean
  onToggle: (enabled: boolean) => void
  onSelectedBatchChange: (batchId: string) => void
  onReasonCodeChange: (reasonCode: SourceStatementReasonCode | '') => void
  onSubmit: () => void
}) {
  if (!sourceScope || candidates.length === 0) return null

  const selected = candidates.find((candidate) => candidate.batchId === selectedBatchId) ?? candidates[0]
  const canSubmit = replaceMode && !!selectedBatchId && !!reasonCode && !disabled

  // Turning replacement on defaults to the newest earlier upload (candidates
  // arrive newest-first); the owner can still pick a different one below.
  const handleToggle = (enabled: boolean) => {
    onToggle(enabled)
    if (enabled && !selectedBatchId) onSelectedBatchChange(candidates[0].batchId)
  }

  return (
    <div className="space-y-3 rounded-md border px-3 py-3 text-sm" data-testid="replace-upload-panel">
      <label className="flex items-center gap-2 font-medium">
        <input
          type="checkbox"
          checked={replaceMode}
          disabled={disabled}
          onChange={(event) => handleToggle(event.target.checked)}
        />
        Replace earlier upload
      </label>

      {replaceMode && (
        <div className="space-y-3">
          {candidates.length > 1 && (
            <label className="block">
              Earlier upload to replace
              <select
                className="mt-1 min-h-11 w-full rounded border px-2"
                value={selectedBatchId}
                disabled={disabled}
                onChange={(event) => onSelectedBatchChange(event.target.value)}
              >
                {candidates.map((candidate) => (
                  <option key={candidate.batchId} value={candidate.batchId}>
                    {candidateLabel(candidate)}
                  </option>
                ))}
              </select>
            </label>
          )}

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1 rounded border px-2 py-2">
              <p className="font-medium">Earlier upload</p>
              <p>Scope: {selected.from} to {selected.to}</p>
              <p>Basis: {BASIS_LABELS[selected.basis]}</p>
              <p>Currency: {selected.currency}</p>
              <p>Rows: {selected.inputCount}</p>
            </div>
            <div className="space-y-1 rounded border px-2 py-2">
              <p className="font-medium">New file</p>
              <p>Scope: {sourceScope.from} to {sourceScope.to}</p>
              <p>Basis: {BASIS_LABELS[sourceScope.basis]}</p>
              <p>Currency: {sourceScope.currency}</p>
              <p>Rows: {sourceScope.rowCount}</p>
            </div>
          </div>

          <label className="block">
            Reason
            <select
              className="mt-1 min-h-11 w-full rounded border px-2"
              value={reasonCode}
              disabled={disabled}
              onChange={(event) =>
                onReasonCodeChange(event.target.value as SourceStatementReasonCode | '')}
            >
              <option value="">Select a reason…</option>
              {SOURCE_STATEMENT_REASON_CODES.map((code) => (
                <option key={code} value={code}>
                  {REASON_LABELS[code]}
                </option>
              ))}
            </select>
          </label>

          <p className="text-muted-foreground">
            0 ledger changes — replaces saved bank statement evidence only; existing entries stay untouched.
          </p>

          <button
            type="button"
            disabled={!canSubmit}
            onClick={onSubmit}
            className="w-full rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground disabled:opacity-50"
            data-testid="replace-upload-submit-btn"
          >
            Replace earlier upload (0 ledger changes)
          </button>
        </div>
      )}
    </div>
  )
}
