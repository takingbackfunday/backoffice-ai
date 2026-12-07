'use client'

import type { StatementSetHandle } from './hooks/use-statement-set'
import type { StatementWorkspaceOption } from './statements-rail'
import { BlockerList } from './blocker-list'
import { ApiError, blockerLink, statementsApi } from './fmt'
import { StatementRoleBatch } from './statement-role-batch'
import { ScopedTaxWarnings } from '@/components/transactions/scoped-tax-warnings'

const WARNING_LABEL: Record<string, string> = {
  INTEREST_AS_RENT: 'Interest booked as rent',
  CAPITAL_CANDIDATE: 'Possible capital improvement',
  PERSONAL_PROJECT_PL: 'P&L activity on a personal project',
  MATCHED_MOVEMENT_ON_PL: 'Movement with a P&L category',
  ALLOCATION_IGNORES_SPLITS: 'Allocation ignores split lines',
}

/** Step 3 — Classified: unclassified rows, transfer residuals, role suggestions. */
export function ClassifyStep({ handle, workspaces = [], enableRoleBatch = false }: {
  handle: StatementSetHandle
  workspaces?: StatementWorkspaceOption[]
  enableRoleBatch?: boolean
}) {
  const { set, preview } = handle
  const linkContext = { setId: set.id, fiscalYear: set.fiscalYear, asOfDate: set.asOfDate }
  const unclassified = preview.readiness.steps.classify.blockers.find(blocker => blocker.code === 'UNCLASSIFIED')
  const suggestions = handle.roleSuggestions

  async function applyRole(categoryId: string, statementRole: string) {
    try {
      await handle.run('apply', async () => {
        const path = `/api/categories/${encodeURIComponent(categoryId)}`
        try { await statementsApi(path, { method: 'PATCH', body: { statementRole } }) }
        catch (err) {
          if (!(err instanceof ApiError) || err.code !== 'CONFIRM_LOCKED_IMPACT' || err.lockedRowCount === undefined) throw err
          if (!window.confirm(`${err.message}\n\nApply this role?`)) return
          await statementsApi(path, { method: 'PATCH', body: { statementRole, expectedLockedRowCount: err.lockedRowCount } })
        }
      })
    } catch (err) {
      handle.setError(err instanceof ApiError ? err.message : 'Could not apply the role.')
    }
  }

  const lineWarnings = preview.classified.flatMap(line =>
    line.warnings.map(code => ({ code, line })))

  return (
    <section id="classify" className="space-y-5" aria-label="Classified">
      <BlockerList handle={handle} step="classify" workspaces={workspaces} />

      {unclassified && (
        <p className="text-xs text-muted-foreground">
          Unclassified rows print as a separate line when waived. Or{' '}
          {(() => {
            const link = blockerLink('UNCLASSIFIED', 'unclassified', linkContext)
            return link ? <a className="underline underline-offset-2" href={link.href}>open the transactions view</a> : null
          })()}{' '}
          to categorize them.
        </p>
      )}

      {enableRoleBatch ? <StatementRoleBatch handle={handle} /> : <div className="space-y-2">
        <h3 className="text-sm font-semibold">Suggested statement roles</h3>
        <p className="text-xs text-muted-foreground">
          Matched by seed category name. Nothing is applied until you click Apply; the role is stored on the category and
          reused by future sets.
        </p>
        {suggestions.length === 0
          ? <p className="text-xs text-muted-foreground">No matching categories need a role.</p>
          : (
            <div className="overflow-auto rounded-md border">
              <table className="w-full text-xs">
                <thead className="bg-muted/40">
                  <tr>
                    <th className="px-3 py-1.5 text-left font-medium">Category</th>
                    <th className="px-3 py-1.5 text-left font-medium">Suggested role</th>
                    <th className="px-3 py-1.5 text-right font-medium">Rows</th>
                    <th className="px-3 py-1.5 text-right font-medium">Impact</th>
                    <th className="px-3 py-1.5" />
                  </tr>
                </thead>
                <tbody>
                  {suggestions.map(suggestion => (
                    <tr key={suggestion.categoryId} className="border-t">
                      <td className="px-3 py-1.5">{suggestion.categoryName}</td>
                      <td className="px-3 py-1.5">{suggestion.suggestedRole.replace(/_/g, ' ').toLowerCase()}</td>
                      <td className="px-3 py-1.5 text-right tabular-nums">{suggestion.rowCount}</td>
                      <td className="px-3 py-1.5 text-right tabular-nums">{(suggestion.amountCents / 100).toFixed(2)}</td>
                      <td className="px-3 py-1.5 text-right">
                        <button type="button" className="underline underline-offset-2"
                          onClick={() => void applyRole(suggestion.categoryId, suggestion.suggestedRole)}>
                          Apply
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
      </div>}

      <div className="space-y-2">
        <h3 className="text-sm font-semibold">Warnings on classified rows</h3>
        {lineWarnings.length === 0
          ? <p className="text-xs text-green-700">No row-level warnings.</p>
          : (
            <ul className="space-y-1 text-xs text-muted-foreground">
              {lineWarnings.slice(0, 20).map(entry => (
                <li key={`${entry.code}:${entry.line.transactionId}`}>
                  <span className="font-medium text-amber-800">{WARNING_LABEL[entry.code] ?? entry.code}</span>
                  {' · '}{entry.line.categoryName ?? entry.line.groupName ?? entry.line.transactionId}
                  {' · '}{(entry.line.amountCents / 100).toFixed(2)}
                </li>
              ))}
              {lineWarnings.length > 20 && <li>+{lineWarnings.length - 20} more</li>}
            </ul>
          )}
      </div>

      {handle.taxWarnings && <ScopedTaxWarnings result={handle.taxWarnings} />}
      {handle.notes.length > 0 && (
        <ul className="space-y-1 text-xs text-amber-800">
          {handle.notes.map(note => <li key={note}>{note}</li>)}
        </ul>
      )}
    </section>
  )
}
