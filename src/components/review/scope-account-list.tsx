'use client'

import { useState } from 'react'
import { actions, button, field } from './styles'

export type ScopeAccount = {
  id: string
  name: string
  currency?: string
  institution?: string | null
  type?: string | null
  archived?: boolean
}

export function ScopeAccountList({ accounts, selectedIds, onChange, disabled, hints }: {
  accounts: ScopeAccount[]
  selectedIds: string[]
  onChange: (ids: string[]) => void
  disabled?: boolean
  hints?: Record<string, string>
}) {
  const [query, setQuery] = useState('')
  const needle = query.trim().toLowerCase()
  const visible = needle
    ? accounts.filter(a => [a.name, a.currency, a.institution, a.type]
      .filter(Boolean).join(' ').toLowerCase().includes(needle))
    : accounts
  return <div className="min-w-0 space-y-3">
    <label className="block min-w-0">Search accounts
      <input type="search" className={field} value={query} disabled={disabled}
        onKeyDown={e => { if (e.key === 'Enter') e.preventDefault() }}
        onChange={e => setQuery(e.target.value)} placeholder="Search accounts" />
    </label>
    <div className={actions}>
      <button type="button" className={button} disabled={disabled}
        onClick={() => onChange(accounts.map(a => a.id))}>Select all</button>
      <button type="button" className={button} disabled={disabled}
        onClick={() => onChange([])}>Clear</button>
      <span role="status" className="text-sm">{selectedIds.length} selected</span>
    </div>
    {visible.map(a => <label key={a.id} className="flex min-h-11 cursor-pointer items-start gap-2">
      <input type="checkbox" className="mt-1 size-5 shrink-0" checked={selectedIds.includes(a.id)} disabled={disabled}
        onChange={e => onChange(e.target.checked ? [...selectedIds, a.id] : selectedIds.filter(id => id !== a.id))} />
      <span className="min-w-0 space-y-0.5">
        <span className="block break-words">{a.name}</span>
        {hints?.[a.id] && <span className="block break-words text-sm text-muted-foreground">{hints[a.id]}</span>}
      </span>
    </label>)}
    {!visible.length && <p>No accounts match your search.</p>}
  </div>
}
