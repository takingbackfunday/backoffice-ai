'use client'

import { useState } from 'react'
import { Button } from '@/components/ui/button'
import type { roleBatches } from '@/lib/financial-statements/role-batch-server'
import { statementsApi } from './fmt'
import type { StatementSetHandle } from './hooks/use-statement-set'

type Review = Awaited<ReturnType<typeof roleBatches.preview>>
const label = (value: string) => value.replaceAll('_', ' ').toLowerCase()

export function StatementRoleBatch({ handle }: { handle: StatementSetHandle }) {
  const [review, setReview] = useState<Review | null>(null)
  const [selected, setSelected] = useState<string[]>([])
  const [status, setStatus] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const busy = loading || Boolean(handle.busy)
  const rows = review?.suggestions.filter(item => selected.includes(item.categoryId)) ?? []
  const locked = rows.reduce((sum, row) => sum + row.lockedRowCount, 0)

  async function preview() {
    setLoading(true)
    setStatus(null)
    setSelected([])
    setReview(null)
    setConfirm(false)
    try {
      setReview(await statementsApi<Review>('/api/categories/statement-roles/preview', { method: 'POST', body: { setId: handle.set.id } }))
    } catch (error) {
      handle.setError(error instanceof Error ? error.message : 'Could not preview statement roles.')
    } finally { setLoading(false) }
  }

  async function apply() {
    try {
      await handle.run('apply roles', () => statementsApi('/api/categories/statement-roles/apply', { method: 'POST',
        body: rows.map(row => ({ categoryId: row.categoryId, statementRole: row.suggestedRole,
          expectedUpdatedAt: row.expectedUpdatedAt, expectedLockedRowCount: row.lockedRowCount })),
      }))
      setReview(null)
      setSelected([])
      setStatus(`Applied ${rows.length} statement ${rows.length === 1 ? 'role' : 'roles'}.`)
    } catch {
      // The shared mutation helper already reports the error.
    } finally { setConfirm(false) }
  }

  return <div className="space-y-3" aria-label="Review statement role changes">
    <h3 className="text-sm font-semibold">Suggested statement roles</h3>
    <p className="text-xs text-muted-foreground">Roles apply to all rows in the category, not just this statement period. The figures below estimate the effect of applying each role on its own.</p>
    <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void preview()}>{loading ? 'Calculating…' : 'Preview role impacts'}</Button>
    {status && <p role="status" className="text-sm">{status}</p>}
    {review && (review.suggestions.length === 0 ? <p className="text-xs text-muted-foreground">No matching categories need a role.</p> : <>
      <ul className="space-y-2">{review.suggestions.map(row => <li key={row.categoryId} className="space-y-1 rounded border p-3 text-xs">
        <label className="flex gap-2 font-semibold">
          <input type="checkbox" disabled={busy || confirm} checked={selected.includes(row.categoryId)} onChange={event => {
            setSelected(event.target.checked ? [...selected, row.categoryId] : selected.filter(id => id !== row.categoryId))
          }} />
          {row.categoryName} → {label(row.suggestedRole)}
        </label>
        <p>{row.rowCount} rows in this set · signed activity {review.currency} {row.amount} · projected net income change {review.currency} {row.projectedNetIncomeChange}</p>
        {row.lockedRowCount > 0 && <p className="font-semibold">Affects {row.lockedRowCount} rows in locked periods through {review.lockedThroughDate}.</p>}
        {row.leaseRowCount > 0 && <p>{row.leaseRowCount} rows ({review.currency} {row.leaseAmount}) mention a lease. Check whether these are lease payments, not debt principal.</p>}
        {row.projectedDebtDifference !== null && <p>Projected unexplained debt difference: {review.currency} {row.projectedDebtDifference}.{row.noDebtBalances && ' No dated debt balance is available for this period.'}</p>}
        {row.projectedTransferResidual !== null && <p>Projected transfer residual: {review.currency} {row.projectedTransferResidual}.</p>}
        {row.projectedDepositMismatch !== null && <p>{row.projectedDepositMismatch ? 'Projected deposit activity does not tie to the deposit liability.' : 'No projected deposit mismatch.'}</p>}
        {row.depositWarnings.map(warning => <p key={warning.code}>{label(warning.code)}: {warning.transactionCount} rows · {review.currency} {warning.amount}.</p>)}
      </li>)}</ul>
      {confirm ? <div className="space-y-2 rounded border p-3 text-sm">
        <p>Apply {rows.length} roles to their categories?{locked > 0 && ` This affects ${locked} rows in locked periods.`}</p>
        <div className="flex gap-2"><Button size="sm" disabled={busy} onClick={() => void apply()}>Confirm role changes</Button>
          <Button size="sm" disabled={busy} variant="outline" onClick={() => setConfirm(false)}>Cancel</Button></div>
      </div> : <Button type="button" size="sm" disabled={busy || !rows.length} onClick={() => setConfirm(true)}>Apply selected ({rows.length})</Button>}
    </>)}
  </div>
}
