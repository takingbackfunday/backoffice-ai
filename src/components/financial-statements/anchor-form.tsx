'use client'

import { useState } from 'react'
import type { StatementAccountOption } from './statements-rail'
import { ApiError, formatCents, parseMoneyToCents, statementsApi } from './fmt'

const SOURCES = [
  { value: 'STATEMENT', label: 'Statement' },
  { value: 'ONLINE_BALANCE', label: 'Online balance' },
  { value: 'OWNER_DECLARED', label: 'Owner declared' },
] as const

/**
 * Dated balance anchor — the only way a balance enters the statements. For a
 * card, the owner enters "amount owed" and it is stored as a negative balance.
 */
export function AnchorForm({ accounts, onSaved, onClose }: {
  accounts: StatementAccountOption[]
  onSaved: () => Promise<void>
  onClose: () => void
}) {
  const [accountId, setAccountId] = useState(accounts[0]?.id ?? '')
  const [date, setDate] = useState('')
  const [amount, setAmount] = useState('')
  const [source, setSource] = useState<(typeof SOURCES)[number]['value']>('STATEMENT')
  const [evidence, setEvidence] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const account = accounts.find(option => option.id === accountId)
  const isCard = account?.kind === 'CREDIT_CARD'

  async function save() {
    setSaving(true)
    setError(null)
    try {
      const entered = parseMoneyToCents(amount)
      await statementsApi('/api/finance/balance-anchors', {
        method: 'POST',
        body: {
          accountId,
          date,
          balanceCents: isCard ? -Math.abs(entered) : entered,
          source,
          evidence: evidence.trim() || null,
        },
      })
      await onSaved()
      onClose()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : err instanceof Error ? err.message : 'Could not save the anchor.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4" role="dialog" aria-modal="true" aria-label="Balance anchor">
      <div className="w-full max-w-md rounded-lg border bg-background p-4 space-y-3 shadow-lg">
        <h3 className="text-sm font-semibold">Balance anchor</h3>
        <p className="text-xs text-muted-foreground">
          A dated balance the figures can trace to. Enter it exactly as the statement or the online portal shows it.
        </p>
        {error && <p className="text-xs text-red-600" role="alert">{error}</p>}
        <div className="grid grid-cols-2 gap-3">
          <label className="text-xs space-y-1 col-span-2">
            <span className="font-medium">Account</span>
            <select value={accountId} onChange={event => setAccountId(event.target.value)} className="w-full rounded-md border px-3 py-1.5 text-sm">
              {accounts.map(option => <option key={option.id} value={option.id}>{option.name}</option>)}
            </select>
          </label>
          <label className="text-xs space-y-1">
            <span className="font-medium">Date (balance at end of day)</span>
            <input type="date" value={date} onChange={event => setDate(event.target.value)} className="w-full rounded-md border px-3 py-1.5 text-sm" />
          </label>
          <label className="text-xs space-y-1">
            <span className="font-medium">{isCard ? 'Amount owed' : 'Balance'}</span>
            <input value={amount} onChange={event => setAmount(event.target.value)} placeholder="1234.50" className="w-full rounded-md border px-3 py-1.5 text-sm" />
          </label>
          <label className="text-xs space-y-1">
            <span className="font-medium">Source</span>
            <select value={source} onChange={event => setSource(event.target.value as typeof source)} className="w-full rounded-md border px-3 py-1.5 text-sm">
              {SOURCES.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
            </select>
          </label>
          <label className="text-xs space-y-1 col-span-2">
            <span className="font-medium">Evidence note (no account numbers)</span>
            <input value={evidence} onChange={event => setEvidence(event.target.value)}
              placeholder="Chase stmt closing 2026-11-18, p.1" className="w-full rounded-md border px-3 py-1.5 text-sm" />
          </label>
        </div>
        <div className="flex justify-end gap-2 pt-1">
          <button type="button" onClick={onClose} className="rounded-md border px-3 py-1.5 text-xs">Cancel</button>
          <button type="button" onClick={() => void save()} disabled={saving || !accountId || !date || !amount}
            className="rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground disabled:opacity-50">
            {saving ? 'Saving…' : 'Save anchor'}
          </button>
        </div>
      </div>
    </div>
  )
}

export function AnchorTable({ accounts, anchors, onDelete }: {
  accounts: StatementAccountOption[]
  anchors: { id: string; accountId: string; date: string; balanceCents: number; source: string; evidence: string | null }[]
  onDelete: (id: string) => Promise<void>
}) {
  const nameById = new Map(accounts.map(account => [account.id, account]))
  if (anchors.length === 0) return <p className="text-xs text-muted-foreground">No stored anchors yet. Entered tax-close statement periods count automatically.</p>
  return (
    <div className="overflow-auto rounded-md border">
      <table className="w-full text-xs">
        <thead className="bg-muted/40">
          <tr>
            <th className="px-3 py-1.5 text-left font-medium">Account</th>
            <th className="px-3 py-1.5 text-left font-medium">Date</th>
            <th className="px-3 py-1.5 text-right font-medium">Balance</th>
            <th className="px-3 py-1.5 text-left font-medium">Source</th>
            <th className="px-3 py-1.5 text-left font-medium">Evidence</th>
            <th className="px-3 py-1.5" />
          </tr>
        </thead>
        <tbody>
          {anchors.map(anchor => (
            <tr key={anchor.id} className="border-t">
              <td className="px-3 py-1.5">{nameById.get(anchor.accountId)?.name ?? anchor.accountId}</td>
              <td className="px-3 py-1.5">{anchor.date}</td>
              <td className="px-3 py-1.5 text-right tabular-nums">{formatCents(anchor.balanceCents)}</td>
              <td className="px-3 py-1.5">{anchor.source.replace(/_/g, ' ').toLowerCase()}</td>
              <td className="px-3 py-1.5 text-muted-foreground">{anchor.evidence}</td>
              <td className="px-3 py-1.5 text-right">
                <button type="button" className="underline underline-offset-2" onClick={() => void onDelete(anchor.id)}>Delete</button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
