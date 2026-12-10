'use client'

import { useState } from 'react'
import { X } from 'lucide-react'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from '@/components/ui/dialog'

export interface CreateInvoiceProjectOption {
  id: string
  name: string
  slug: string
}

interface Props {
  projects: CreateInvoiceProjectOption[]
  expenseCount: number
  error: string | null
  onClose: () => void
  onConfirm: (project: CreateInvoiceProjectOption) => void
}

export function CreateInvoiceProjectPicker({ projects, expenseCount, error, onClose, onConfirm }: Props) {
  const [selectedId, setSelectedId] = useState('')
  const [search, setSearch] = useState('')
  const q = search.trim().toLowerCase()
  const visible = q ? projects.filter(p => p.name.toLowerCase().includes(q)) : projects
  const selected = projects.find(p => p.id === selectedId) ?? null

  return (
    <Dialog open onOpenChange={open => { if (!open) onClose() }}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle className="flex items-center justify-between">
            <span>Create invoice from transactions</span>
            <button type="button" onClick={onClose} aria-label="Close" className="text-muted-foreground hover:text-foreground transition-colors">
              <X className="h-4 w-4" />
            </button>
          </DialogTitle>
          <DialogDescription>
            {expenseCount} expense{expenseCount === 1 ? '' : 's'} selected — pick the client to bill them to.
          </DialogDescription>
        </DialogHeader>

        <input
          type="text"
          value={search}
          onChange={e => setSearch(e.target.value)}
          placeholder="Search clients…"
          aria-label="Search clients"
          className="w-full rounded-lg border bg-background px-3 py-1.5 text-sm mb-2 focus:outline-none focus:ring-2 focus:ring-primary/30"
        />
        <select
          value={selectedId}
          onChange={e => setSelectedId(e.target.value)}
          aria-label="Client project"
          className="w-full rounded-lg border bg-background px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-primary/30"
        >
          <option value="">Select a client…</option>
          {visible.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
        {error && <p className="text-xs text-destructive mt-2" role="alert">{error}</p>}

        <DialogFooter className="flex items-center justify-end gap-2 sm:justify-end">
          <button type="button" onClick={onClose} className="text-xs px-3 py-1.5 rounded-lg border hover:bg-muted transition-colors">
            Cancel
          </button>
          <button
            type="button"
            onClick={() => { if (selected) onConfirm(selected) }}
            disabled={!selected || expenseCount === 0}
            className="text-xs px-3 py-1.5 rounded-lg bg-primary text-primary-foreground font-medium hover:bg-primary/90 disabled:opacity-50 transition-colors"
          >
            Create invoice
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
