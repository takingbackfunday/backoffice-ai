'use client'

import { useState } from 'react'
import type { StatementSetHandle } from './hooks/use-statement-set'
import type { StatementAccountOption, StatementProjectOption } from './statements-rail'
import { BlockerList } from './blocker-list'
import { DebtForm } from './debt-form'
import { DebtPaymentRulePanel } from './debt-payment-rule-panel'
import { DebtEscrowPanel } from './debt-escrow-panel'
import { BalanceItemForm } from './balance-item-form'
import { projectIdOf } from '@/lib/project-display'
import { ApiError, formatCents, parseMoneyToCents, statementsApi } from './fmt'

/** Step 4 — Assets & debts: fixed assets, debt schedule, deposits, other items. */
export function AssetsDebtsStep({ handle, accounts, projects }: {
  handle: StatementSetHandle
  accounts: StatementAccountOption[]
  projects: StatementProjectOption[]
}) {
  const { preview } = handle
  const sheet = preview.balanceSheet
  const [showDebtForm, setShowDebtForm] = useState(false)
  const [showItemForm, setShowItemForm] = useState(false)
  const [balanceDrafts, setBalanceDrafts] = useState<Record<string, { date: string; amount: string }>>({})

  const properties = projects.filter(project => project.type === 'PROPERTY')
  const itemProjects = projects.map(project => ({ id: project.id, name: project.name }))

  async function run(label: string, action: () => Promise<unknown>) {
    try {
      await handle.run(label, action)
    } catch (err) {
      handle.setError(err instanceof ApiError ? err.message : 'Could not save.')
    }
  }

  async function addBalance(debtId: string) {
    const draft = balanceDrafts[debtId]
    if (!draft?.date || !draft.amount) return
    await run('debt', () => statementsApi(`/api/finance/debts/${debtId}/balances`, {
      method: 'POST',
      body: { date: draft.date, balanceCents: parseMoneyToCents(draft.amount), evidence: null },
    }))
    setBalanceDrafts(previous => ({ ...previous, [debtId]: { date: '', amount: '' } }))
  }

  async function applyImprovements(projectId: string, amountCents: number) {
    const property = properties.find(candidate => candidate.id === projectId)
    await run('item', () => statementsApi('/api/finance/balance-items', {
      method: 'POST',
      body: {
        projectId, kind: 'IMPROVEMENTS', label: `Improvements — ${property?.name ?? 'property'}`,
        date: handle.set.asOfDate, amountCents, evidence: 'Confirmed from capital-purchase rows',
      },
    }))
  }

  return (
    <section id="assets-debts" className="space-y-6" aria-label="Assets and debts">
      <BlockerList handle={handle} step="assets_debts" projects={projects} />

      <div className="space-y-2">
        <div className="flex items-baseline justify-between gap-2">
          <h3 className="text-sm font-semibold">Fixed assets</h3>
        </div>
        {sheet.fixedAssets.length === 0
          ? <p className="text-xs text-muted-foreground">No cost basis entered yet. Confirm cost, improvements and accumulated depreciation per property.</p>
          : (
            <div className="overflow-auto rounded-md border">
              <table className="w-full text-xs">
                <thead className="bg-muted/40">
                  <tr>
                    <th className="px-3 py-1.5 text-left font-medium">Property</th>
                    <th className="px-3 py-1.5 text-right font-medium">Cost</th>
                    <th className="px-3 py-1.5 text-right font-medium">Improvements</th>
                    <th className="px-3 py-1.5 text-right font-medium">Accum. depreciation</th>
                    <th className="px-3 py-1.5 text-right font-medium">Net</th>
                  </tr>
                </thead>
                <tbody>
                  {sheet.fixedAssets.map(row => (
                    <tr key={projectIdOf(row) ?? 'unassigned'} className="border-t">
                      <td className="px-3 py-1.5">{row.label}</td>
                      <td className="px-3 py-1.5 text-right tabular-nums">{formatCents(row.costCents)}</td>
                      <td className="px-3 py-1.5 text-right tabular-nums">{formatCents(row.improvementsCents)}</td>
                      <td className="px-3 py-1.5 text-right tabular-nums">{formatCents(row.accumulatedDepreciationCents)}</td>
                      <td className="px-3 py-1.5 text-right tabular-nums">{formatCents(row.netCents)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        {handle.improvementSuggestions.length > 0 && (
          <div className="rounded-md border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900 space-y-1">
            <p className="font-medium">Suggested improvements from capital-purchase rows (confirm before saving):</p>
            {handle.improvementSuggestions.map(suggestion => {
              const suggestionProjectId = projectIdOf(suggestion) ?? ''
              return (
              <p key={suggestionProjectId}>
                {properties.find(property => property.id === suggestionProjectId)?.name ?? suggestionProjectId}
                {' — '}{formatCents(suggestion.amountCents)}
                {' '}
                <button type="button" className="underline underline-offset-2"
                  onClick={() => void applyImprovements(suggestionProjectId, suggestion.amountCents)}>
                  Add improvements item
                </button>
              </p>
              )
            })}
          </div>
        )}
      </div>

      <div className="space-y-2">
        <div className="flex items-baseline justify-between gap-2">
          <h3 className="text-sm font-semibold">Debt schedule</h3>
          <button type="button" onClick={() => setShowDebtForm(true)}
            className="rounded-md border px-2.5 py-1 text-xs font-medium hover:bg-muted">Add debt</button>
        </div>
        <p className="text-xs text-muted-foreground">
          Cards appear automatically from their account balances. A debt balance must be dated within 31 days of the
          prior year-end and of the as-of date.
        </p>
        <div className="overflow-auto rounded-md border">
          <table className="w-full text-xs">
            <thead className="bg-muted/40">
              <tr>
                <th className="px-3 py-1.5 text-left font-medium">Creditor</th>
                <th className="px-3 py-1.5 text-left font-medium">Kind</th>
                <th className="px-3 py-1.5 text-left font-medium">Collateral</th>
                <th className="px-3 py-1.5 text-right font-medium">Rate</th>
                <th className="px-3 py-1.5 text-right font-medium">Payment</th>
                <th className="px-3 py-1.5 text-right font-medium">Balance</th>
                <th className="px-3 py-1.5 text-left font-medium">Balance date</th>
                <th className="px-3 py-1.5" />
              </tr>
            </thead>
            <tbody>
              {sheet.debts.map(row => (
                <tr key={row.debtId} className="border-t">
                  <td className="px-3 py-1.5">{row.creditor}{row.toBeRefinanced ? ' (refi)' : ''}</td>
                  <td className="px-3 py-1.5">{row.kind.replace(/_/g, ' ').toLowerCase()}</td>
                  <td className="px-3 py-1.5">{row.collateral ?? '—'}</td>
                  <td className="px-3 py-1.5 text-right tabular-nums">{row.interestRatePct ?? '—'}</td>
                  <td className="px-3 py-1.5 text-right tabular-nums">{row.monthlyPaymentCents === null ? '—' : formatCents(row.monthlyPaymentCents)}</td>
                  <td className="px-3 py-1.5 text-right tabular-nums">{formatCents(row.balanceCents)}</td>
                  <td className="px-3 py-1.5">
                    {row.balanceDate ?? 'none'}
                    {row.daysFromAsOf !== null && row.daysFromAsOf > 31 ? ` (${row.daysFromAsOf}d)` : ''}
                  </td>
                  <td className="px-3 py-1.5">
                    {!row.isCard && (
                      <div className="flex items-center gap-1">
                        <input type="date" value={balanceDrafts[row.debtId]?.date ?? ''}
                          onChange={event => setBalanceDrafts(previous => ({ ...previous, [row.debtId]: { ...(previous[row.debtId] ?? { amount: '' }), date: event.target.value } }))}
                          className="rounded border px-1 py-0.5" />
                        <input placeholder="owed" value={balanceDrafts[row.debtId]?.amount ?? ''}
                          onChange={event => setBalanceDrafts(previous => ({ ...previous, [row.debtId]: { ...(previous[row.debtId] ?? { date: '' }), amount: event.target.value } }))}
                          className="w-20 rounded border px-1 py-0.5" />
                        <button type="button" className="underline underline-offset-2" onClick={() => void addBalance(row.debtId)}>Add</button>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="text-xs text-muted-foreground">Schedule total: {formatCents(sheet.scheduleTotalCents)} (debts + cards).</p>
      </div>

      <DebtPaymentRulePanel
        debts={sheet.debts.filter(row => !row.isCard).map(row => ({ debtId: row.debtId, label: row.creditor }))}
        accounts={accounts}
        projects={projects}
      />

      <DebtEscrowPanel
        debts={sheet.debts.filter(row => !row.isCard).map(row => ({ debtId: row.debtId, label: row.creditor }))}
      />

      <div className="space-y-2">
        <h3 className="text-sm font-semibold">Deposits held</h3>
        <p className="text-xs text-muted-foreground">
          {formatCents(sheet.depositsHeldCents)} from active leases. The ledger deposit activity is a cross-check; a
          mismatch does not block but is flagged.
        </p>
      </div>

      <div className="space-y-2">
        <div className="flex items-baseline justify-between gap-2">
          <h3 className="text-sm font-semibold">Other assets & liabilities</h3>
          <button type="button" onClick={() => setShowItemForm(true)}
            className="rounded-md border px-2.5 py-1 text-xs font-medium hover:bg-muted">Add item</button>
        </div>
        {handle.items.length === 0
          ? <p className="text-xs text-muted-foreground">No owner-entered items.</p>
          : (
            <ul className="text-xs space-y-1">
              {handle.items.map(item => (
                <li key={item.id}>
                  {item.kind.replace(/_/g, ' ').toLowerCase()} · {item.label} · {item.date} · {formatCents(item.amountCents)}
                  <button type="button" className="ml-2 underline underline-offset-2"
                    onClick={() => void run('item', () => statementsApi(`/api/finance/balance-items/${item.id}`, { method: 'DELETE' }))}>
                    Delete
                  </button>
                </li>
              ))}
            </ul>
          )}
      </div>

      {showDebtForm && (
        <DebtForm properties={properties} accounts={accounts} onSaved={handle.refresh} onClose={() => setShowDebtForm(false)} />
      )}
      {showItemForm && (
        <BalanceItemForm projects={itemProjects} onSaved={handle.refresh} onClose={() => setShowItemForm(false)} />
      )}
    </section>
  )
}
