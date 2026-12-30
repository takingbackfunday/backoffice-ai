'use client'

import { useState } from 'react'
import type { IncomeStatement } from '@/lib/financial-statements/types'
import type { ExpenseDetails } from './expense-detail'
import { statementsApi } from './fmt'
import { IncomeStatementTable } from './income-statement-table'

export type SavedIncomeStatement = {
  currency: string
  statement: IncomeStatement
  expenseDetails: ExpenseDetails
}

/** One mounted reader per saved revision. It cannot fall back to the live preview. */
export function SnapshotExpenses({ setId, snapshotId, revision }: {
  setId: string
  snapshotId: string
  revision: number
}) {
  const [result, setResult] = useState<SavedIncomeStatement | 'loading' | 'failed' | null>(null)
  async function open() {
    setResult('loading')
    try {
      const path = `/api/finance/statements/${encodeURIComponent(setId)}/snapshots/${encodeURIComponent(snapshotId)}/expenses`
      setResult(await statementsApi<SavedIncomeStatement>(path))
    } catch {
      setResult('failed')
    }
  }
  const expanded = !!result && typeof result === 'object'
  return (
    <>
      <button type="button" className="ml-2 underline underline-offset-2" aria-expanded={expanded}
        disabled={result === 'loading'} onClick={() => expanded ? setResult(null) : void open()}>
        {expanded ? 'Hide' : result === 'loading' ? 'Loading' : 'Inspect'} expenses · rev {revision}
      </button>
      {result === 'failed' && <p role="alert">Could not load this revision. Its details may be unavailable.</p>}
      {expanded && (
        <div className="my-2 space-y-2 rounded-md border p-3 text-foreground">
          <p className="font-medium">{result.expenseDetails.context}</p>
          <IncomeStatementTable {...result} />
        </div>
      )}
    </>
  )
}
