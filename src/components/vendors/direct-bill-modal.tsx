'use client'

import { useState } from 'react'
import { X } from 'lucide-react'

interface ProjectOption { id: string; name: string }

interface Props {
  vendorId: string
  vendorName: string
  projects: ProjectOption[]
  onClose: () => void
  onCreated: () => void
}

/**
 * Direct bill entry (Checkpoint D1): payable evidence for one vendor +
 * project, no work order. Posts to /api/bills; bills never enter the P&L.
 */
export function DirectBillModal({ vendorId, vendorName, projects, onClose, onCreated }: Props) {
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [form, setForm] = useState({
    projectId: projects[0]?.id ?? '',
    billNumber: '',
    amount: '',
    issueDate: '',
    dueDate: '',
    notes: '',
  })

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    setSaving(true)
    setError(null)
    try {
      const res = await fetch('/api/bills', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          vendorId,
          projectId: form.projectId,
          billNumber: form.billNumber.trim() || null,
          amount: form.amount,
          issueDate: form.issueDate,
          dueDate: form.dueDate || null,
          notes: form.notes.trim() || null,
        }),
      })
      const json = await res.json().catch(() => null)
      if (!res.ok) {
        setError(json?.error ?? 'Failed to create bill')
        return
      }
      onCreated()
      onClose()
    } catch {
      setError('Failed to create bill')
    } finally {
      setSaving(false)
    }
  }

  const field = 'mt-0.5 w-full rounded border px-2 py-1.5 text-sm bg-background'

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" role="dialog" aria-modal="true">
      <form onSubmit={handleSubmit} className="w-full max-w-md rounded-lg border bg-card p-5 space-y-3 shadow-lg">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold">New direct bill — {vendorName}</h3>
          <button type="button" onClick={onClose} aria-label="Close" className="text-muted-foreground hover:text-foreground">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div>
          <label className="text-xs text-muted-foreground">Project *</label>
          <select
            value={form.projectId}
            onChange={e => setForm(p => ({ ...p, projectId: e.target.value }))}
            required
            className={field}
          >
            {projects.length === 0 && <option value="">No projects available</option>}
            {projects.map(p => (
              <option key={p.id} value={p.id}>{p.name}</option>
            ))}
          </select>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="text-xs text-muted-foreground">Amount *</label>
            <input
              value={form.amount}
              onChange={e => setForm(p => ({ ...p, amount: e.target.value }))}
              required
              inputMode="decimal"
              placeholder="0.00"
              className={field}
            />
          </div>
          <div>
            <label className="text-xs text-muted-foreground">Bill number</label>
            <input
              value={form.billNumber}
              onChange={e => setForm(p => ({ ...p, billNumber: e.target.value }))}
              placeholder="Optional"
              className={field}
            />
          </div>
          <div>
            <label className="text-xs text-muted-foreground">Issue date *</label>
            <input
              type="date"
              value={form.issueDate}
              onChange={e => setForm(p => ({ ...p, issueDate: e.target.value }))}
              required
              className={field}
            />
          </div>
          <div>
            <label className="text-xs text-muted-foreground">Due date</label>
            <input
              type="date"
              value={form.dueDate}
              onChange={e => setForm(p => ({ ...p, dueDate: e.target.value }))}
              className={field}
            />
          </div>
        </div>

        <div>
          <label className="text-xs text-muted-foreground">Notes</label>
          <textarea
            value={form.notes}
            onChange={e => setForm(p => ({ ...p, notes: e.target.value }))}
            rows={2}
            className={field}
          />
        </div>

        {error && <p className="text-xs text-destructive">{error}</p>}

        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-md border px-3 py-1.5 text-xs font-medium hover:bg-muted"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={saving || !form.projectId}
            className="rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
          >
            {saving ? 'Saving…' : 'Create bill'}
          </button>
        </div>
      </form>
    </div>
  )
}
