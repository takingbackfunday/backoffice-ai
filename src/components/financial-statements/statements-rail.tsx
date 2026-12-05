'use client'

import { useState } from 'react'
import type { StatementsPreviewData } from './hooks/use-statement-set'
import { useStatementSet } from './hooks/use-statement-set'
import { ScopeStep } from './scope-step'
import { BooksStep } from './books-step'
import { ClassifyStep } from './classify-step'
import { AssetsDebtsStep } from './assets-debts-step'
import { ReviewStep } from './review-step'

export type StatementAccountOption = { id: string; name: string; currency: string; kind: 'CASH' | 'CREDIT_CARD' }
export type StatementWorkspaceOption = { id: string; name: string; slug: string; type: string }

const STEPS = [
  { key: 'scope', label: '1. Scope' },
  { key: 'books', label: '2. Books complete' },
  { key: 'classify', label: '3. Classified' },
  { key: 'assets_debts', label: '4. Assets & debts' },
  { key: 'review', label: '5. Review & issue' },
] as const

type StepKey = (typeof STEPS)[number]['key']

/**
 * `/financial-statements/[setId]` — the five-step rail (PRD §3). Each step
 * shows its live blockers; the hook refetches the preview after every write.
 */
export function StatementsRail({ initial, accounts, workspaces, enableRoleBatch = false }: {
  initial: StatementsPreviewData
  accounts: StatementAccountOption[]
  workspaces: StatementWorkspaceOption[]
  enableRoleBatch?: boolean
}) {
  const handle = useStatementSet(initial)
  const [step, setStep] = useState<StepKey>('scope')
  const { set, preview } = handle
  const stale = preview.readiness.steps.scope.warnings.find(warning => warning.code === 'STALE_AS_OF')

  return (
    <div className="space-y-6 max-w-5xl">
      <div className="flex items-baseline justify-between gap-3 flex-wrap">
        <div>
          <h1 className="text-lg font-semibold">{set.entityName}</h1>
          <p className="text-xs text-muted-foreground">
            Cash basis · {set.fiscalYear} · as of {set.asOfDate} · {set.currency}
            {preview.readiness.ready ? ' · ready to issue' : ' · blockers open'}
          </p>
        </div>
        <span className={`rounded-full border px-2.5 py-0.5 text-xs font-medium ${set.status === 'ISSUED' ? 'border-green-600 text-green-700' : 'border-amber-500 text-amber-700'}`}>
          {set.status === 'ISSUED' ? `Issued (rev ${set.latestRevision ?? 1})` : 'Draft'}
        </span>
      </div>

      {stale && (
        <p className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900" role="status">
          {stale.message}
        </p>
      )}
      {handle.error && <p className="text-sm text-red-600" role="alert">{handle.error}</p>}

      <nav className="flex flex-wrap gap-1" aria-label="Statement steps">
        {STEPS.map(entry => {
          const blockers = preview.readiness.steps[entry.key].blockers.filter(blocker => !blocker.waived)
          const warnings = preview.readiness.steps[entry.key].warnings
          const active = step === entry.key
          return (
            <button key={entry.key} type="button" onClick={() => setStep(entry.key)}
              className={`rounded-md border px-3 py-1.5 text-xs font-medium ${active ? 'border-primary bg-primary/5' : 'hover:bg-muted'}`}>
              {entry.label}
              {blockers.length > 0 && <span className="ml-1.5 rounded-full bg-red-100 px-1.5 text-red-700">{blockers.length}</span>}
              {blockers.length === 0 && warnings.length > 0 && <span className="ml-1.5 rounded-full bg-amber-100 px-1.5 text-amber-700">{warnings.length}</span>}
              {blockers.length === 0 && warnings.length === 0 && <span className="ml-1.5 text-green-600">✓</span>}
            </button>
          )
        })}
      </nav>

      {step === 'scope' && <ScopeStep handle={handle} accounts={accounts} workspaces={workspaces} />}
      {step === 'books' && <BooksStep handle={handle} accounts={accounts} />}
      {step === 'classify' && <ClassifyStep handle={handle} workspaces={workspaces} enableRoleBatch={enableRoleBatch} />}
      {step === 'assets_debts' && <AssetsDebtsStep handle={handle} accounts={accounts} workspaces={workspaces} />}
      {step === 'review' && <ReviewStep handle={handle} />}
    </div>
  )
}
