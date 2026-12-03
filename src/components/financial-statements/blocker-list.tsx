'use client'

import type { StatementStep } from '@/lib/financial-statements/types'
import type { StatementSetHandle } from './hooks/use-statement-set'
import type { StatementWorkspaceOption } from './statements-rail'
import { ApiError, blockerLink, statementsApi } from './fmt'

/**
 * Live blockers and warnings for one rail step, with waive / un-waive actions
 * and deep links to the existing screens (SDD §9). Warnings never block.
 */
export function BlockerList({ handle, step, workspaces = [] }: {
  handle: StatementSetHandle
  step: StatementStep
  workspaces?: StatementWorkspaceOption[]
}) {
  const { set, preview } = handle
  const state = preview.readiness.steps[step]
  const propertySlugs = Object.fromEntries(workspaces.map(workspace => [workspace.id, workspace.slug]))
  const linkContext = { setId: set.id, fiscalYear: set.fiscalYear, asOfDate: set.asOfDate, propertySlugs }

  async function waive(code: string, subjectKey: string) {
    const explanation = window.prompt('Waiver explanation (printed in the notes):')
    if (!explanation?.trim()) return
    try {
      await handle.run('waive', () => statementsApi(`/api/finance/statements/${set.id}/waivers`, {
        method: 'PUT',
        body: { waivers: [...set.waivers.map(item => ({ code: item.code, subjectKey: item.subjectKey, explanation: item.explanation })), { code, subjectKey, explanation: explanation.trim() }] },
      }))
    } catch (err) {
      handle.setError(err instanceof ApiError ? err.message : 'Could not save the waiver.')
    }
  }

  async function removeWaiver(code: string, subjectKey: string) {
    const remaining = set.waivers.filter(item => !(item.code === code && item.subjectKey === subjectKey))
    try {
      await handle.run('waive', () => statementsApi(`/api/finance/statements/${set.id}/waivers`, {
        method: 'PUT',
        body: { waivers: remaining.map(item => ({ code: item.code, subjectKey: item.subjectKey, explanation: item.explanation })) },
      }))
    } catch (err) {
      handle.setError(err instanceof ApiError ? err.message : 'Could not remove the waiver.')
    }
  }

  if (state.blockers.length === 0 && state.warnings.length === 0) {
    return <p className="text-xs text-green-700">No blockers or warnings on this step.</p>
  }

  return (
    <div className="space-y-2">
      {state.blockers.map(blocker => {
        const link = blockerLink(blocker.code, blocker.subjectKey, linkContext)
        return (
          <div key={`${blocker.code}:${blocker.subjectKey}`}
            className={`rounded-md border px-3 py-2 text-xs ${blocker.waived ? 'border-muted bg-muted/30' : 'border-red-300 bg-red-50'}`}>
            <div className="flex items-baseline justify-between gap-2">
              <span className="font-medium">{blocker.code.replace(/_/g, ' ').toLowerCase()}</span>
              {blocker.amountCents !== null && <span className="tabular-nums">{blocker.amountCents < 0 ? '-' : ''}{Math.abs(blocker.amountCents / 100).toFixed(2)}</span>}
            </div>
            <p className="mt-0.5 text-muted-foreground">{blocker.message}</p>
            <div className="mt-1 flex items-center gap-3">
              {link && <a className="underline underline-offset-2" href={link.href}>{link.label}</a>}
              {blocker.waived ? (
                <>
                  <span className="text-muted-foreground">Waived: {blocker.waiverExplanation}</span>
                  <button type="button" className="underline underline-offset-2" onClick={() => void removeWaiver(blocker.code, blocker.subjectKey)}>Remove waiver</button>
                </>
              ) : blocker.waivable ? (
                <button type="button" className="underline underline-offset-2" onClick={() => void waive(blocker.code, blocker.subjectKey)}>Waive with explanation</button>
              ) : (
                <span className="text-muted-foreground">Must be resolved.</span>
              )}
            </div>
          </div>
        )
      })}
      {state.warnings.map(warning => (
        <p key={`${warning.code}:${warning.subjectKey}`} className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900">
          <span className="font-medium">{warning.code.replace(/_/g, ' ').toLowerCase()}</span>: {warning.message}
        </p>
      ))}
    </div>
  )
}
