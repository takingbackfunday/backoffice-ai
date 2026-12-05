'use client'

import { useState } from 'react'
import type { StatementSetHandle } from './hooks/use-statement-set'
import type { StatementAccountOption, StatementWorkspaceOption } from './statements-rail'
import { BlockerList } from './blocker-list'
import { ApiError, statementsApi } from './fmt'

/** Step 1 — Scope: entity, accounts, personal projects, comparatives. */
export function ScopeStep({ handle, accounts, workspaces }: {
  handle: StatementSetHandle
  accounts: StatementAccountOption[]
  workspaces: StatementWorkspaceOption[]
}) {
  const { set } = handle
  const [entityName, setEntityName] = useState(set.entityName)
  const [fiscalYear, setFiscalYear] = useState(set.fiscalYear)
  const [asOfDate, setAsOfDate] = useState(set.asOfDate)
  const [accountIds, setAccountIds] = useState(set.accountIds)
  const [personalWorkspaceIds, setPersonalWorkspaceIds] = useState(set.personalWorkspaceIds)
  const [comparatives, setComparatives] = useState<string[]>(set.comparatives)
  const [includeDepreciation, setIncludeDepreciation] = useState(set.includeDepreciation)

  const toggle = (list: string[], value: string, setList: (next: string[]) => void) =>
    setList(list.includes(value) ? list.filter(item => item !== value) : [...list, value])

  async function save() {
    try {
      await handle.run('scope', () => statementsApi(`/api/finance/statements/${set.id}`, {
        method: 'PATCH',
        body: {
          entityName: entityName.trim(),
          fiscalYear,
          asOfDate,
          accountIds,
          personalWorkspaceIds,
          comparatives,
          includeDepreciation,
        },
      }))
    } catch (err) {
      handle.setError(err instanceof ApiError ? err.message : 'Could not save the scope.')
    }
  }

  return (
    <section id="scope" className="space-y-4" aria-label="Scope">
      <BlockerList handle={handle} step="scope" />
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="text-xs space-y-1">
          <span className="font-medium">Entity name (as shown on the loan application)</span>
          <input value={entityName} onChange={event => setEntityName(event.target.value)}
            className="w-full rounded-md border px-3 py-1.5 text-sm" />
        </label>
        <div className="grid grid-cols-2 gap-3">
          <label className="text-xs space-y-1">
            <span className="font-medium">Fiscal year</span>
            <input type="number" min={2000} max={2100} value={fiscalYear}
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
        <legend className="text-xs font-medium">Accounts for ledger activity and bank/card balances</legend>
        <div className="grid gap-1 sm:grid-cols-2">
          {accounts.map(account => (
            <label key={account.id} className="flex items-center gap-2 text-xs">
              <input type="checkbox" checked={accountIds.includes(account.id)}
                onChange={() => toggle(accountIds, account.id, setAccountIds)} />
              {account.name} <span className="text-muted-foreground">({account.currency}{account.kind === 'CREDIT_CARD' ? ', card' : ''})</span>
            </label>
          ))}
        </div>
      </fieldset>

      <fieldset className="space-y-2">
        <legend className="text-xs font-medium">Projects treated as personal / owner</legend>
        <div className="grid gap-1 sm:grid-cols-2">
          {workspaces.map(workspace => (
            <label key={workspace.id} className="flex items-center gap-2 text-xs">
              <input type="checkbox" checked={personalWorkspaceIds.includes(workspace.id)}
                onChange={() => toggle(personalWorkspaceIds, workspace.id, setPersonalWorkspaceIds)} />
              {workspace.name} <span className="text-muted-foreground">({workspace.type.toLowerCase()})</span>
            </label>
          ))}
        </div>
        <p className="text-xs text-muted-foreground">Deposit income and liabilities exclude these projects. Unselecting a bank account alone does not exclude a rental&apos;s deposits.</p>
      </fieldset>

      <fieldset className="flex flex-wrap gap-4">
        <legend className="sr-only">Options</legend>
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
      </fieldset>

      <button type="button" onClick={() => void save()} disabled={handle.busy !== null || !entityName.trim()}
        className="rounded-md bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground disabled:opacity-50">
        {handle.busy === 'scope' ? 'Saving…' : 'Save scope'}
      </button>
      <p className="text-xs text-muted-foreground">
        Cash basis only in v1. The as-of date must be a month-end inside the fiscal year.
      </p>
    </section>
  )
}
