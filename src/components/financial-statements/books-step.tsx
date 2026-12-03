'use client'

import { useState } from 'react'
import type { StatementAccountOption } from './statements-rail'
import type { StatementSetHandle } from './hooks/use-statement-set'
import { BlockerList } from './blocker-list'
import { AnchorForm, AnchorTable } from './anchor-form'
import { ApiError, formatCents, statementsApi } from './fmt'

/** Step 2 — Books complete: coverage, anchors, and the roll-forward tie. */
export function BooksStep({ handle, accounts }: {
  handle: StatementSetHandle
  accounts: StatementAccountOption[]
}) {
  const [showAnchorForm, setShowAnchorForm] = useState(false)
  const { preview } = handle
  const nameById = new Map(accounts.map(account => [account.id, account.name]))

  async function deleteAnchor(id: string) {
    try {
      await handle.run('anchor', () => statementsApi(`/api/finance/balance-anchors/${id}`, { method: 'DELETE' }))
    } catch (err) {
      handle.setError(err instanceof ApiError ? err.message : 'Could not delete the anchor.')
    }
  }

  return (
    <section id="books" className="space-y-5" aria-label="Books complete">
      <BlockerList handle={handle} step="books" />

      <div className="space-y-2">
        <div className="flex items-baseline justify-between gap-2">
          <h3 className="text-sm font-semibold">Anchors</h3>
          <button type="button" onClick={() => setShowAnchorForm(true)}
            className="rounded-md border px-2.5 py-1 text-xs font-medium hover:bg-muted">
            Enter balance
          </button>
        </div>
        <p className="text-xs text-muted-foreground">
          Opening anchor + ledger activity = closing anchor, to the cent. That tie is the fastest completeness test:
          a break points at missing or duplicate imports in that account. Entered tax-close statement periods count here
          automatically.
        </p>
        <AnchorTable accounts={accounts} anchors={handle.anchors} onDelete={deleteAnchor} />
      </div>

      <div className="space-y-2">
        <h3 className="text-sm font-semibold">Balances at the as-of date</h3>
        <div className="overflow-auto rounded-md border">
          <table className="w-full text-xs">
            <thead className="bg-muted/40">
              <tr>
                <th className="px-3 py-1.5 text-left font-medium">Account</th>
                <th className="px-3 py-1.5 text-right font-medium">Balance</th>
                <th className="px-3 py-1.5 text-left font-medium">Anchor</th>
                <th className="px-3 py-1.5 text-right font-medium">Days from as-of</th>
              </tr>
            </thead>
            <tbody>
              {preview.balanceSheet.accounts.map(row => (
                <tr key={row.accountId} className="border-t">
                  <td className="px-3 py-1.5">
                    {row.accountName}
                    {row.kind === 'CREDIT_CARD' && <span className="ml-1 text-muted-foreground">(card)</span>}
                  </td>
                  <td className="px-3 py-1.5 text-right tabular-nums">{formatCents(row.balanceCents)}</td>
                  <td className="px-3 py-1.5">{row.provenance.noAnchor ? 'none' : `${row.provenance.anchorDate} (${row.provenance.rowsRolled} row(s) rolled)`}</td>
                  <td className="px-3 py-1.5 text-right tabular-nums">{row.provenance.noAnchor ? '—' : row.provenance.daysFromAnchor}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="space-y-2">
        <h3 className="text-sm font-semibold">Roll-forward tie</h3>
        {preview.rollForward.length === 0
          ? <p className="text-xs text-muted-foreground">No anchor pairs inside the close window yet.</p>
          : (
            <div className="overflow-auto rounded-md border">
              <table className="w-full text-xs">
                <thead className="bg-muted/40">
                  <tr>
                    <th className="px-3 py-1.5 text-left font-medium">Account</th>
                    <th className="px-3 py-1.5 text-left font-medium">From → To</th>
                    <th className="px-3 py-1.5 text-right font-medium">Opening</th>
                    <th className="px-3 py-1.5 text-right font-medium">Activity</th>
                    <th className="px-3 py-1.5 text-right font-medium">Expected closing</th>
                    <th className="px-3 py-1.5 text-right font-medium">Closing anchor</th>
                    <th className="px-3 py-1.5 text-right font-medium">Difference</th>
                  </tr>
                </thead>
                <tbody>
                  {preview.rollForward.map(check => (
                    <tr key={`${check.accountId}:${check.from}:${check.to}`} className={`border-t ${check.ties ? '' : 'bg-red-50'}`}>
                      <td className="px-3 py-1.5">{nameById.get(check.accountId) ?? check.accountId}</td>
                      <td className="px-3 py-1.5">{check.from} → {check.to}</td>
                      <td className="px-3 py-1.5 text-right tabular-nums">{formatCents(check.openingCents)}</td>
                      <td className="px-3 py-1.5 text-right tabular-nums">{formatCents(check.activityCents)}</td>
                      <td className="px-3 py-1.5 text-right tabular-nums">{formatCents(check.expectedClosingCents)}</td>
                      <td className="px-3 py-1.5 text-right tabular-nums">{formatCents(check.actualClosingCents)}</td>
                      <td className="px-3 py-1.5 text-right tabular-nums">
                        {check.ties ? '0.00 ✓' : `${formatCents(check.differenceCents)}${check.signSuspicion ? ' (check amount sign)' : ''}`}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
      </div>

      <div className="space-y-2">
        <h3 className="text-sm font-semibold">Coverage gaps</h3>
        {preview.coverage.length === 0
          ? <p className="text-xs text-green-700">Every in-scope account has rows through the as-of date.</p>
          : (
            <ul className="space-y-1 text-xs text-muted-foreground">
              {preview.coverage.map(gap => (
                <li key={gap.subjectKey}>
                  <a className="underline underline-offset-2" href={`/upload?accountId=${encodeURIComponent(gap.accountId)}`}>
                    {gap.message}
                  </a>
                </li>
              ))}
            </ul>
          )}
      </div>

      {showAnchorForm && (
        <AnchorForm accounts={accounts} onSaved={async () => { await handle.refresh() }} onClose={() => setShowAnchorForm(false)} />
      )}
    </section>
  )
}
