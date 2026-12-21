'use client'

import { useState } from 'react'
import { ApiError, parseMoneyToCents, statementsApi } from './fmt'

const KINDS = [
  { value: 'FIXED_ASSET_COST', label: 'Fixed asset cost' },
  { value: 'IMPROVEMENTS', label: 'Improvements' },
  { value: 'ACCUMULATED_DEPRECIATION', label: 'Accumulated depreciation' },
  { value: 'OTHER_ASSET', label: 'Other asset' },
  { value: 'OTHER_LIABILITY', label: 'Other liability' },
] as const

/**
 * Point-in-time balance item: carried forward until superseded. One current
 * value per property for the three property kinds; per label for other items.
 */
export function BalanceItemForm({ workspaces, onSaved, onClose }: {
  workspaces: { id: string; name: string }[]
  onSaved: () => Promise<unknown>
  onClose: () => void
}) {
  const [kind, setKind] = useState<(typeof KINDS)[number]['value']>('FIXED_ASSET_COST')
  const [label, setLabel] = useState('')
  const [workspaceId, setWorkspaceId] = useState('')
  const [date, setDate] = useState('')
  const [amount, setAmount] = useState('')
  const [evidence, setEvidence] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const propertyKind = kind === 'FIXED_ASSET_COST' || kind === 'IMPROVEMENTS' || kind === 'ACCUMULATED_DEPRECIATION'
  const sortedWorkspaces = [...workspaces].sort((a, b) => a.name.localeCompare(b.name))

  async function save() {
    setSaving(true)
    setError(null)
    try {
      await statementsApi('/api/finance/balance-items', {
        method: 'POST',
        body: {
          kind,
          label: label.trim(),
          workspaceId: workspaceId || null,
          date,
          amountCents: parseMoneyToCents(amount),
          evidence: evidence.trim() || null,
        },
      })
      await onSaved()
      onClose()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : err instanceof Error ? err.message : 'Could not save the item.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4" role="dialog" aria-modal="true" aria-label="Balance item">
      <div className="w-full max-w-md rounded-lg border bg-background p-4 space-y-3 shadow-lg">
        <h3 className="text-sm font-semibold">Balance item</h3>
        <p className="text-xs text-muted-foreground">
          The latest item at or before a date is the value carried forward. Amounts are positive magnitudes.
        </p>
        {error && <p className="text-xs text-red-600" role="alert">{error}</p>}
        <div className="grid grid-cols-2 gap-3">
          <label className="text-xs space-y-1">
            <span className="font-medium">Kind</span>
            <select value={kind} onChange={event => setKind(event.target.value as typeof kind)} className="w-full rounded-md border px-3 py-1.5 text-sm">
              {KINDS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
            </select>
          </label>
          <label className="text-xs space-y-1">
            <span className="font-medium">{propertyKind ? 'Assigned to' : 'Assigned to (optional)'}</span>
            <select value={workspaceId} onChange={event => setWorkspaceId(event.target.value)} className="w-full rounded-md border px-3 py-1.5 text-sm">
              <option value="">{propertyKind ? 'Select…' : 'None'}</option>
              {sortedWorkspaces.map(workspace => <option key={workspace.id} value={workspace.id}>{workspace.name}</option>)}
            </select>
          </label>
          <label className="text-xs space-y-1 col-span-2">
            <span className="font-medium">Label</span>
            <input value={label} onChange={event => setLabel(event.target.value)} placeholder="e.g. Purchase price / Roof replacement / Prepaid insurance" className="w-full rounded-md border px-3 py-1.5 text-sm" />
          </label>
          <label className="text-xs space-y-1">
            <span className="font-medium">Date</span>
            <input type="date" value={date} onChange={event => setDate(event.target.value)} className="w-full rounded-md border px-3 py-1.5 text-sm" />
          </label>
          <label className="text-xs space-y-1">
            <span className="font-medium">Amount</span>
            <input value={amount} onChange={event => setAmount(event.target.value)} placeholder="250000.00" className="w-full rounded-md border px-3 py-1.5 text-sm" />
          </label>
          <label className="text-xs space-y-1 col-span-2">
            <span className="font-medium">Evidence note (no account numbers)</span>
            <input value={evidence} onChange={event => setEvidence(event.target.value)} className="w-full rounded-md border px-3 py-1.5 text-sm" />
          </label>
        </div>
        <div className="flex justify-end gap-2 pt-1">
          <button type="button" onClick={onClose} className="rounded-md border px-3 py-1.5 text-xs">Cancel</button>
          <button type="button" onClick={() => void save()} disabled={saving || !label.trim() || !date || !amount || (propertyKind && !workspaceId)}
            className="rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground disabled:opacity-50">
            {saving ? 'Saving…' : 'Save item'}
          </button>
        </div>
      </div>
    </div>
  )
}
