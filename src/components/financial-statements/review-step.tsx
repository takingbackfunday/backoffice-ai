'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import type { StatementSetHandle } from './hooks/use-statement-set'
import { BlockerList } from './blocker-list'
import { IncomeStatementTable } from './income-statement-table'
import { projectExpenses } from './project-expenses'
import { SnapshotExpenses } from './snapshot-expenses'
import { BalanceSheetTable } from './balance-sheet-table'
import { IssuePanel } from './issue-panel'
import { ComparativePnlTable } from './comparative-pnl-table'
import { ApiError, formatCents, statementsApi } from './fmt'

type SnapshotSummary = {
  id: string
  revision: number
  contentHash: string
  isDraft: boolean
  createdAt: string
}

/** Step 5 — Review & issue: the statements, the tie, freeze and issue. */
export function ReviewStep({ handle }: { handle: StatementSetHandle }) {
  const { set, preview } = handle
  const expenseDetails = useMemo(() => projectExpenses(preview, 'Live preview'), [preview])
  const [snapshots, setSnapshots] = useState<SnapshotSummary[]>([])
  const [frozen, setFrozen] = useState<{ id: string; contentHash: string; downloadPath: string } | null>(null)

  const loadSnapshots = useCallback(async () => {
    try {
      setSnapshots(await statementsApi<SnapshotSummary[]>(`/api/finance/statements/${set.id}/snapshots`))
    } catch {
      // The rail shows the primary error; snapshots are supplementary.
    }
  }, [set.id])

  useEffect(() => {
    statementsApi<SnapshotSummary[]>(`/api/finance/statements/${set.id}/snapshots`)
      .then(setSnapshots)
      .catch(() => {})
  }, [set.id])

  async function freeze() {
    try {
      const result = await handle.run('freeze', () => statementsApi<{ id: string; contentHash: string; downloadPath: string }>(
        `/api/finance/statements/${set.id}/freeze`, { method: 'POST', body: {} },
      ))
      setFrozen(result)
      await loadSnapshots()
    } catch (err) {
      handle.setError(err instanceof ApiError ? err.message : 'Could not freeze the draft.')
    }
  }

  const attribution = preview.balanceSheet.attribution
  const components: [string, number][] = [
    ['Roll-forward (imports)', attribution.rollForwardCents],
    ['Transfers', attribution.transfersCents],
    ['Unclassified', attribution.unclassifiedCents],
    ['Debt (principal vs balances)', attribution.debtCents],
    ['Deposits', attribution.depositsCents],
    ['Fixed assets', attribution.fixedAssetsCents],
    ['Other items', attribution.otherItemsCents],
  ]

  return (
    <section id="review" className="space-y-6" aria-label="Review and issue">
      <BlockerList handle={handle} step="review" />

      <div className="space-y-1 rounded-md border p-3 text-xs text-muted-foreground">
        <h3 className="font-semibold text-foreground">Statement scope</h3>
        {Object.values(preview.scopeDisclosure).map(text => <p key={text}>{text}</p>)}
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <IncomeStatementTable statement={preview.incomeStatement} currency={set.currency} expenseDetails={expenseDetails} />
        <BalanceSheetTable sheet={preview.balanceSheet} currency={set.currency} />
      </div>

      {preview.comparatives && <ComparativePnlTable comparison={preview.comparatives} handle={handle} />}

      <div className="space-y-2">
        <h3 className="text-sm font-semibold">Difference attribution</h3>
        <p className="text-xs text-muted-foreground">
          The components sum to the unreconciled difference exactly. Each non-zero component names the accounts, debts or
          properties behind it.
        </p>
        <div className="overflow-auto rounded-md border">
          <table className="w-full text-xs">
            <tbody>
              {components.map(([label, value]) => (
                <tr key={label} className="border-t">
                  <td className="px-3 py-1.5">{label}</td>
                  <td className={`px-3 py-1.5 text-right tabular-nums ${value !== 0 ? 'font-medium' : 'text-muted-foreground'}`}>{formatCents(value)}</td>
                </tr>
              ))}
              <tr className="border-t font-medium">
                <td className="px-3 py-1.5">Total (unreconciled difference)</td>
                <td className="px-3 py-1.5 text-right tabular-nums">{formatCents(attribution.totalCents)}</td>
              </tr>
            </tbody>
          </table>
        </div>
        {(attribution.subjects.accounts.length > 0 || attribution.subjects.debts.length > 0 || attribution.subjects.properties.length > 0) && (
          <p className="text-xs text-muted-foreground">
            {attribution.subjects.accounts.length > 0 && <>Accounts: {attribution.subjects.accounts.length}. </>}
            {attribution.subjects.debts.length > 0 && <>Debts: {attribution.subjects.debts.length}. </>}
            {attribution.subjects.properties.length > 0 && <>Properties: {attribution.subjects.properties.length}.</>}
          </p>
        )}
      </div>

      <div className="space-y-2">
        <h3 className="text-sm font-semibold">Freeze a draft</h3>
        <p className="text-xs text-muted-foreground">
          A frozen snapshot is content-addressed: re-downloading it later is byte-identical, even after ledger edits.
          Drafts are watermarked until they are issued.
        </p>
        <div className="flex items-center gap-3">
          <button type="button" onClick={() => void freeze()} disabled={handle.busy !== null}
            className="rounded-md border px-3 py-1.5 text-xs font-medium hover:bg-muted disabled:opacity-50">
            {handle.busy === 'freeze' ? 'Freezing…' : 'Freeze draft'}
          </button>
          {frozen && (
            <span className="text-xs text-muted-foreground">
              Frozen: <a className="underline underline-offset-2" href={frozen.downloadPath}>download</a> ·
              hash {frozen.contentHash.slice(0, 12)}…
            </span>
          )}
        </div>
        {snapshots.length > 0 && (
          <ul className="text-xs text-muted-foreground space-y-0.5">
            {snapshots.map(snapshot => (
              <li key={snapshot.id}>
                rev {snapshot.revision} · {snapshot.isDraft ? 'draft' : 'issued'} · {snapshot.createdAt.slice(0, 10)} · {snapshot.contentHash.slice(0, 12)}…
                <a className="ml-2 underline underline-offset-2" href={`/api/finance/statements-export?snapshotId=${snapshot.id}&format=pdf`}>PDF</a>
                <a className="ml-2 underline underline-offset-2" href={`/api/finance/statements-export?snapshotId=${snapshot.id}&format=xlsx`}>XLSX</a>
                <SnapshotExpenses setId={set.id} snapshotId={snapshot.id} revision={snapshot.revision} />
              </li>
            ))}
          </ul>
        )}
      </div>

      <IssuePanel handle={handle} onIssued={loadSnapshots} />
    </section>
  )
}
