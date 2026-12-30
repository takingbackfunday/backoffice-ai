'use client'

import { useState } from 'react'
import type { SavedAccountantHandoff } from './saved-accountant-handoffs-section'

type HandoffScope = {
  dateFrom: string
  dateTo: string
  accountIds: string[]
  businessOnly?: boolean
}

type HandoffPreview = {
  previewHash: string
  rowCount: number
  nextRevision: number
  builderVersion: string
  warnings: string[]
  nonStatementWarning?: string
  scope: HandoffScope
}

const PREVIEW_ERROR = 'Could not preview accountant handoff.'
const SAVE_ERROR = 'Could not save accountant handoff.'
const STALE_PREVIEW_ERROR = 'Books changed since preview — refresh the preview and try again.'

function errorMessage(json: { error?: unknown } | null, fallback: string): string {
  return typeof json?.error === 'string' && json.error ? json.error : fallback
}

export function SaveAccountantHandoffForm({
  taxYear,
  accounts,
  onSaved,
}: {
  taxYear: number
  accounts: Array<{ id: string; name: string }>
  onSaved: (saved: SavedAccountantHandoff) => void
}) {
  const [dateFrom, setDateFrom] = useState(`${taxYear}-01-01`)
  const [dateTo, setDateTo] = useState(`${taxYear}-12-31`)
  const [accountIds, setAccountIds] = useState<string[]>(() => accounts.map((account) => account.id))
  const [businessOnly, setBusinessOnly] = useState(false)
  const [preview, setPreview] = useState<HandoffPreview | null>(null)
  const [label, setLabel] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [savedMessage, setSavedMessage] = useState<string | null>(null)
  const [previewing, setPreviewing] = useState(false)
  const [saving, setSaving] = useState(false)

  function clearPreview() {
    setPreview(null)
    setError(null)
    setSavedMessage(null)
  }

  function toggleAccount(id: string, checked: boolean) {
    clearPreview()
    setAccountIds((current) =>
      checked ? [...current, id] : current.filter((accountId) => accountId !== id),
    )
  }

  async function handlePreview() {
    if (previewing || saving) return
    const scope: HandoffScope = {
      dateFrom,
      dateTo,
      // Preserve the displayed account order regardless of toggle order.
      accountIds: accounts.map((account) => account.id).filter((id) => accountIds.includes(id)),
      ...(businessOnly ? { businessOnly: true } : {}),
    }
    setPreviewing(true)
    setError(null)
    setSavedMessage(null)
    try {
      const res = await fetch('/api/finance/accountant-export/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(scope),
      })
      const json = (await res.json().catch(() => null)) as {
        data?: (Partial<HandoffPreview> & { previewHash?: string }) | null
        error?: unknown
      } | null
      if (res.status !== 200 || !json?.data?.previewHash) {
        setError(errorMessage(json, PREVIEW_ERROR))
        return
      }
      const data = json.data
      setPreview({
        previewHash: data.previewHash ?? '',
        rowCount: data.rowCount ?? 0,
        nextRevision: data.nextRevision ?? 0,
        builderVersion: data.builderVersion ?? '',
        warnings: Array.isArray(data.warnings) ? data.warnings : [],
        nonStatementWarning: typeof data.nonStatementWarning === 'string' ? data.nonStatementWarning : undefined,
        scope,
      })
    } catch {
      setError(PREVIEW_ERROR)
    } finally {
      setPreviewing(false)
    }
  }

  async function handleSave() {
    if (!preview || saving || previewing) return
    const currentPreview = preview
    const trimmedLabel = label.trim()
    setSaving(true)
    setError(null)
    try {
      const res = await fetch('/api/finance/accountant-export', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          scope: currentPreview.scope,
          expectedPreviewHash: currentPreview.previewHash,
          ...(trimmedLabel ? { label: trimmedLabel } : {}),
        }),
      })
      const json = (await res.json().catch(() => null)) as {
        data?: SavedAccountantHandoff | null
        error?: unknown
      } | null
      if (res.status === 409) {
        // Stale preview: never auto-retry — the owner must refresh it.
        setPreview(null)
        const serverError = errorMessage(json, STALE_PREVIEW_ERROR)
        setError(/refresh/i.test(serverError) ? serverError : STALE_PREVIEW_ERROR)
        return
      }
      if (res.status !== 201 || !json?.data) {
        setError(errorMessage(json, SAVE_ERROR))
        return
      }
      const saved = json.data
      setPreview(null)
      setLabel('')
      setSavedMessage(`Saved ${saved.autoLabel ?? `v${saved.revision}`}`)
      onSaved(saved)
    } catch {
      setError(SAVE_ERROR)
    } finally {
      setSaving(false)
    }
  }

  const extraWarnings = preview
    ? preview.warnings.filter((warning) => warning !== preview.nonStatementWarning)
    : []

  return (
    <div className="mb-3 space-y-3 rounded-lg border bg-card p-4 text-sm">
      <div className="flex flex-wrap items-end gap-3">
        <label className="block">
          <span className="mb-1 block text-muted-foreground">Date from</span>
          <input type="date" value={dateFrom} onChange={(e) => { clearPreview(); setDateFrom(e.target.value) }} />
        </label>
        <label className="block">
          <span className="mb-1 block text-muted-foreground">Date to</span>
          <input type="date" value={dateTo} onChange={(e) => { clearPreview(); setDateTo(e.target.value) }} />
        </label>
        <button type="button" className="rounded border px-3 py-1.5 disabled:opacity-50"
          disabled={previewing || saving || accounts.length === 0} onClick={() => void handlePreview()}>
          Preview handoff
        </button>
      </div>

      {accounts.length === 0 ? (
        <p className="text-sm text-muted-foreground">No accounts available for an accountant handoff.</p>
      ) : (
        <div className="space-y-1">
          {accounts.map((account) => (
            <label key={account.id} className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={accountIds.includes(account.id)}
                onChange={(event) => toggleAccount(account.id, event.target.checked)}
              />
              {account.name}
            </label>
          ))}
        </div>
      )}

      <label className="flex items-center gap-2">
        <input type="checkbox" checked={businessOnly}
          onChange={(e) => { clearPreview(); setBusinessOnly(e.target.checked) }} />
        Business only
      </label>
      {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
      {savedMessage && <p role="status" className="text-sm text-muted-foreground">{savedMessage}</p>}

      {preview && (
        <div className="space-y-2">
          <p className="flex flex-wrap items-center gap-x-3 gap-y-0.5">
            <span className="font-medium">{`v${preview.nextRevision}`}</span>
            <span className="text-muted-foreground">{`${preview.rowCount} rows`}</span>
            <span className="text-muted-foreground">{`Builder ${preview.builderVersion}`}</span>
          </p>
          {preview.nonStatementWarning && (
            <p className="text-sm text-muted-foreground">{preview.nonStatementWarning}</p>
          )}
          {extraWarnings.map((warning) => (
            <p key={warning} className="text-sm text-muted-foreground">{warning}</p>
          ))}
          <div className="flex flex-wrap items-end gap-3">
            <label className="block">
              <span className="mb-1 block text-muted-foreground">Label (optional)</span>
              <input type="text" value={label} maxLength={120} placeholder="Optional label (e.g. Sent to CPA)"
                onChange={(e) => setLabel(e.target.value)} />
            </label>
            <button type="button" className="rounded border px-3 py-1.5 disabled:opacity-50"
              disabled={saving || previewing} onClick={() => void handleSave()}>
              Save version
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
