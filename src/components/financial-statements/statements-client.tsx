'use client'

import { useRouter } from 'next/navigation'
import { useState } from 'react'
import type { StatementSetSummary } from '@/lib/financial-statements/service'
import { isPersonal, type AccountingRole } from '@/lib/workspaces/accounting-role'
import { ApiError, statementsApi } from './fmt'

type AccountOption = { id: string; name: string; currency: string }
type WorkspaceOption = { id: string; name: string; type: string; accountingRole: AccountingRole }

/**
 * `/financial-statements` — list sets and create one. Defaults to the current
 * year, the last month-end, and every account pre-ticked for review.
 */
export function StatementsClient({ initialSets, accounts, workspaces }: {
  initialSets: StatementSetSummary[]
  accounts: AccountOption[]
  workspaces: WorkspaceOption[]
}) {
  const router = useRouter()
  const [creating, setCreating] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const now = new Date()
  const lastMonthEnd = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 0))
  const defaultAsOf = lastMonthEnd.toISOString().slice(0, 10)
  const [entityName, setEntityName] = useState('')
  const [fiscalYear, setFiscalYear] = useState(Number(defaultAsOf.slice(0, 4)))
  const [asOfDate, setAsOfDate] = useState(defaultAsOf)
  const [accountIds, setAccountIds] = useState<string[]>(accounts.map(account => account.id))
  const [personalWorkspaceIds, setPersonalWorkspaceIds] = useState<string[]>(
    workspaces.filter(isPersonal).map(workspace => workspace.id),
  )
  const [comparatives, setComparatives] = useState<string[]>(['PRIOR_FY', 'PRIOR_YTD'])
  const [includeDepreciation, setIncludeDepreciation] = useState(false)

  function toggle(list: string[], value: string, set: (next: string[]) => void) {
    set(list.includes(value) ? list.filter(item => item !== value) : [...list, value])
  }

  async function create() {
    setSaving(true)
    setError(null)
    try {
      const created = await statementsApi<StatementSetSummary>('/api/finance/statements', {
        method: 'POST',
        body: {
          entityName: entityName.trim(),
          fiscalYear,
          asOfDate,
          accountIds,
          personalWorkspaceIds,
          comparatives,
          includeDepreciation,
        },
      })
      router.push(`/financial-statements/${created.id}`)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not create the set.')
      setSaving(false)
    }
  }

  return (
    <div className="space-y-8 max-w-5xl">
      <div className="flex items-baseline justify-between gap-3 flex-wrap">
        <p className="text-sm text-muted-foreground max-w-2xl">
          A lender package: year-to-date income statement, balance sheet at the same date, debt schedule and notes.
          Figures trace to the ledger or to dated balances with evidence.
        </p>
        <button
          type="button"
          onClick={() => setCreating(value => !value)}
          className="rounded-md border bg-background px-3 py-1.5 text-sm font-medium hover:bg-muted"
        >
          {creating ? 'Cancel' : 'New statement set'}
        </button>
      </div>

      {error && <p className="text-sm text-red-600" role="alert">{error}</p>}

      {creating && (
        <section className="rounded-lg border p-4 space-y-4" aria-label="New statement set">
          <h2 className="text-sm font-semibold">New statement set</h2>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="text-xs space-y-1">
              <span className="font-medium">Entity name (as on the loan application)</span>
              <input value={entityName} onChange={event => setEntityName(event.target.value)}
                className="w-full rounded-md border px-3 py-1.5 text-sm" placeholder="e.g. GMAS Properties" />
            </label>
            <div className="grid grid-cols-2 gap-3">
              <label className="text-xs space-y-1">
                <span className="font-medium">Fiscal year</span>
                <input type="number" value={fiscalYear} min={2000} max={2100}
                  onChange={event => setFiscalYear(Number(event.target.value))}
                  className="w-full rounded-md border px-3 py-1.5 text-sm" />
              </label>
              <label className="text-xs space-y-1">
                <span className="font-medium">As-of date (month-end)</span>
                <input type="date" value={asOfDate} onChange={event => setAsOfDate(event.target.value)}
                  className="w-full rounded-md border px-3 py-1.5 text-sm" />
              </label>
            </div>
          </div>

          <fieldset className="space-y-2">
            <legend className="text-xs font-medium">In-scope accounts</legend>
            <div className="grid gap-1 sm:grid-cols-2">
              {accounts.map(account => (
                <label key={account.id} className="flex items-center gap-2 text-xs">
                  <input type="checkbox" checked={accountIds.includes(account.id)}
                    onChange={() => toggle(accountIds, account.id, setAccountIds)} />
                  {account.name} <span className="text-muted-foreground">({account.currency})</span>
                </label>
              ))}
            </div>
          </fieldset>

          <fieldset className="space-y-2">
            <legend className="text-xs font-medium">Projects treated as personal / owner (rows go to equity, not the P&amp;L)</legend>
            <div className="grid gap-1 sm:grid-cols-2">
              {workspaces.map(workspace => (
                <label key={workspace.id} className="flex items-center gap-2 text-xs">
                  <input type="checkbox" checked={personalWorkspaceIds.includes(workspace.id)}
                    onChange={() => toggle(personalWorkspaceIds, workspace.id, setPersonalWorkspaceIds)} />
                  {workspace.name} <span className="text-muted-foreground">({workspace.type.toLowerCase()})</span>
                </label>
              ))}
            </div>
          </fieldset>

          <fieldset className="space-y-2">
            <legend className="text-xs font-medium">Comparative columns</legend>
            <div className="flex gap-4">
              <label className="flex items-center gap-2 text-xs">
                <input type="checkbox" checked={comparatives.includes('PRIOR_YTD')}
                  onChange={() => toggle(comparatives, 'PRIOR_YTD', setComparatives)} /> Same period prior year
              </label>
              <label className="flex items-center gap-2 text-xs">
                <input type="checkbox" checked={comparatives.includes('PRIOR_FY')}
                  onChange={() => toggle(comparatives, 'PRIOR_FY', setComparatives)} /> Prior full year
              </label>
              <label className="flex items-center gap-2 text-xs">
                <input type="checkbox" checked={includeDepreciation}
                  onChange={event => setIncludeDepreciation(event.target.checked)} /> Include depreciation estimate
              </label>
            </div>
          </fieldset>

          <p className="text-xs text-muted-foreground">
            Cash basis from January 1 to the as-of date. Every figure must trace to the ledger or a dated balance; the
            balance sheet shows any unreconciled difference as its own line, never hidden in equity.
          </p>
          <button type="button" disabled={saving || !entityName.trim() || accountIds.length === 0}
            onClick={() => void create()}
            className="rounded-md bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground disabled:opacity-50">
            {saving ? 'Creating…' : 'Create set'}
          </button>
        </section>
      )}

      <section className="space-y-3" aria-label="Statement sets">
        <h2 className="text-sm font-semibold">Sets</h2>
        {initialSets.length === 0 && (
          <p className="text-sm text-muted-foreground">No statement sets yet. Create one to start the lender package.</p>
        )}
        {initialSets.length > 0 && (
          <div className="rounded-lg border divide-y">
            {initialSets.map(set => (
              <button key={set.id} type="button" onClick={() => router.push(`/financial-statements/${set.id}`)}
                className="flex w-full items-baseline justify-between gap-3 p-3 text-left hover:bg-muted/50">
                <span>
                  <span className="text-sm font-medium">{set.entityName}</span>
                  <span className="ml-2 text-xs text-muted-foreground">{set.fiscalYear} · as of {set.asOfDate}</span>
                </span>
                <span className="text-xs text-muted-foreground">
                  {set.status === 'ISSUED' ? 'Issued' : 'Draft'}
                  {set.latestRevision !== null ? ` · rev ${set.latestRevision}` : ''}
                </span>
              </button>
            ))}
          </div>
        )}
      </section>
    </div>
  )
}
