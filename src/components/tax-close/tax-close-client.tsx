'use client'

import { useState } from 'react'
import Link from 'next/link'
import { ApiError, CloseSummary, taxApi } from './fmt'

type AccountOption = { id: string; name: string; currency: string }
type WorkspaceOption = { id: string; name: string }

export function TaxCloseClient({
  initialCloses, accounts, workspaces,
}: {
  initialCloses: CloseSummary[]
  accounts: AccountOption[]
  workspaces: WorkspaceOption[]
}) {
  const [closes, setCloses] = useState(initialCloses)
  const [taxYear, setTaxYear] = useState(new Date().getFullYear().toString())
  const [workspaceId, setWorkspaceId] = useState('')
  const [filingOwner, setFilingOwner] = useState('')
  const [selectedAccounts, setSelectedAccounts] = useState<Set<string>>(new Set())
  const [creating, setCreating] = useState(false)
  const [error, setError] = useState<string | null>(null)

  function toggleAccount(id: string) {
    setSelectedAccounts(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  async function createClose() {
    setError(null)
    setCreating(true)
    try {
      const created = await taxApi<CloseSummary>('/api/finance/tax-close', {
        method: 'POST',
        body: {
          taxYear: Number(taxYear),
          workspaceId: workspaceId || null,
          filingOwner: filingOwner.trim() || null,
          accountIds: [...selectedAccounts],
        },
      })
      setCloses(prev => [created, ...prev])
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not create the close.')
    } finally {
      setCreating(false)
    }
  }

  const yearValid = /^\d{4}$/.test(taxYear)
  const canCreate = yearValid && selectedAccounts.size > 0 && !creating

  return (
    <div className="space-y-8 max-w-5xl">
      <section className="space-y-4">
        <h2 className="text-sm font-semibold">New close</h2>
        <p className="text-xs text-muted-foreground">
          A close covers one tax year. One unverified statement period is created per month per selected account — a
          missing statement stays unverified until you reconcile it.
        </p>
        <div className="grid gap-3 sm:grid-cols-3">
          <label className="space-y-1 text-xs">
            <span className="font-medium">Tax year</span>
            <input
              className="w-full border rounded px-2 py-1.5 text-sm"
              inputMode="numeric"
              value={taxYear}
              onChange={e => setTaxYear(e.target.value)}
            />
          </label>
          <label className="space-y-1 text-xs">
            <span className="font-medium">Assigned to (optional)</span>
            <select className="w-full border rounded px-2 py-1.5 text-sm" value={workspaceId} onChange={e => setWorkspaceId(e.target.value)}>
              <option value="">No assignment scope</option>
              {workspaces.map(w => <option key={w.id} value={w.id}>{w.name}</option>)}
            </select>
          </label>
          <label className="space-y-1 text-xs">
            <span className="font-medium">Filing owner (optional)</span>
            <input
              className="w-full border rounded px-2 py-1.5 text-sm"
              value={filingOwner}
              onChange={e => setFilingOwner(e.target.value)}
              placeholder="e.g. J. Smith"
            />
          </label>
        </div>
        <fieldset className="space-y-1">
          <legend className="text-xs font-medium">Accounts ({selectedAccounts.size} selected)</legend>
          <div className="grid gap-1 sm:grid-cols-2">
            {accounts.map(a => (
              <label key={a.id} className="flex items-center gap-2 text-xs border rounded px-2 py-1.5">
                <input type="checkbox" checked={selectedAccounts.has(a.id)} onChange={() => toggleAccount(a.id)} />
                <span className="flex-1 truncate">{a.name}</span>
                <span className="text-muted-foreground">{a.currency}</span>
              </label>
            ))}
            {accounts.length === 0 && <p className="text-xs text-muted-foreground">No accounts yet — add one under Bank Accounts first.</p>}
          </div>
        </fieldset>
        {error && <p className="text-xs text-red-600" role="alert">{error}</p>}
        <button
          type="button"
          disabled={!canCreate}
          onClick={createClose}
          className="text-xs font-medium border rounded px-3 py-1.5 disabled:opacity-50"
        >
          {creating ? 'Creating…' : 'Create close'}
        </button>
      </section>

      <section className="space-y-3">
        <h2 className="text-sm font-semibold">Closes ({closes.length})</h2>
        {closes.length === 0 ? (
          <p className="text-xs text-muted-foreground">No closes yet.</p>
        ) : (
          <table className="w-full text-xs">
            <thead>
              <tr className="text-left text-muted-foreground border-b">
                <th className="py-1.5 pr-3 font-medium">Tax year</th>
                <th className="py-1.5 pr-3 font-medium">Accounts</th>
                <th className="py-1.5 pr-3 font-medium">Status</th>
                <th className="py-1.5 font-medium" />
              </tr>
            </thead>
            <tbody>
              {closes.map(close => (
                <tr key={close.id} className="border-b last:border-0">
                  <td className="py-1.5 pr-3 font-medium">{close.taxYear}</td>
                  <td className="py-1.5 pr-3">{close.accountIds.length}</td>
                  <td className="py-1.5 pr-3">{close.status}</td>
                  <td className="py-1.5 text-right">
                    <Link href={`/tax-close/${close.id}`} className="underline">Open</Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  )
}
