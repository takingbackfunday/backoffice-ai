'use client'

import Link from 'next/link'
import { useState } from 'react'
import type { ReviewRow, RuleCheck, RuleWinner } from '@/lib/domain/review-schemas'
import { getTerminology, type BusinessType } from '@/lib/terminology'
import { button } from './styles'

export type RuleCheckState =
  | { status: 'loading' }
  | { status: 'failed' }
  | { status: 'ready'; data: RuleCheck; selectedIds: string[] }

export type RuleCheckSummaryModel = {
  kind: 'unanimous' | 'partial' | 'none' | 'incomplete'
  /** True only when evaluatedIds covers every selected row — required before
   * claiming unanimity or that no rule matched. */
  covered: boolean
  winner: RuleWinner | null
  unmatchedCount: number
  matchedCount: number
  categoryCounts: { categoryName: string; count: number }[]
}

export function ruleCheckCoversSelection(data: Pick<RuleCheck, 'evaluatedIds'>, selectedIds: string[]): boolean {
  const evaluated = new Set(data.evaluatedIds)
  return selectedIds.every(id => evaluated.has(id))
}

/** Pure derivation: unanimous only when one winner covers every selected row
 * and the check actually evaluated every selected row. */
export function summarizeRuleCheck(data: RuleCheck, selectedIds: string[]): RuleCheckSummaryModel {
  const covered = ruleCheckCoversSelection(data, selectedIds)
  const selected = new Set(selectedIds)
  const winners = data.winners
    .map(winner => ({ ...winner, transactionIds: winner.transactionIds.filter(id => selected.has(id)) }))
    .filter(winner => winner.transactionIds.length > 0)
  const matchedCount = winners.reduce((total, winner) => total + winner.transactionIds.length, 0)
  const unmatchedCount = Math.max(0, selectedIds.length - matchedCount)
  const categoryCounts = new Map<string, number>()
  for (const winner of winners) {
    const name = winner.categoryName ?? 'No category'
    categoryCounts.set(name, (categoryCounts.get(name) ?? 0) + winner.transactionIds.length)
  }
  const only = winners.length === 1 ? winners[0] : null
  const unanimous = covered && only !== null && only.transactionIds.length === selectedIds.length && selectedIds.length > 0
  return {
    kind: !covered ? 'incomplete' : unanimous ? 'unanimous' : winners.length > 0 ? 'partial' : 'none',
    covered,
    winner: unanimous ? only : null,
    unmatchedCount,
    matchedCount,
    categoryCounts: [...categoryCounts.entries()].map(([categoryName, count]) => ({ categoryName, count })),
  }
}

function businessFutureNote(winner: RuleWinner, singular: string): string | null {
  const actions: string[] = []
  if (winner.setsProject) {
    actions.push(winner.projectName
      ? `set ${singular} to ${winner.projectName}`
      : singular === 'assignment' ? 'set an assignment' : `set a ${singular}`)
  }
  if (winner.setsPayee) actions.push('set a payee')
  if (actions.length === 0) return null
  return `On future imports, “${winner.ruleName}” would also ${actions.join(' and ')}.`
}

function projectPayeeNote(winner: RuleWinner): string | null {
  if (!winner.setsProject && !winner.setsPayee) return null
  const actions: string[] = []
  if (winner.setsProject) {
    actions.push(winner.projectName
      ? `set project to ${winner.projectName}`
      : 'set a project')
  }
  if (winner.setsPayee) actions.push('set a payee')
  return `This applies the category only here. The rule's project and payee actions are not applied here — on future imports it would also ${actions.join(' and ')}.`
}

export function RuleCheckSummary({
  state, rows, categoryId, projectId, autoPreselectedProject, projectChoices, businessType, reviewId, offerChecked, onOfferCheckedChange, onRetry, onSelectSubset,
}: {
  state: RuleCheckState | null
  rows: ReviewRow[]
  categoryId: string
  /** Owner's current project pick (business users only). */
  projectId?: string
  /** True only when the drawer auto-preselected this project from the rule
   * (a manual pick of the same project must not be described as preselected). */
  autoPreselectedProject?: boolean
  projectChoices?: { projectId: string; name: string; role: string }[]
  businessType?: BusinessType
  reviewId: string
  offerChecked: boolean
  onOfferCheckedChange: (checked: boolean) => void
  onRetry: () => void
  onSelectSubset: (transactionIds: string[]) => void
}) {
  const [inspected, setInspected] = useState<Set<string>>(new Set())
  if (!state) return null

  if (state.status === 'loading') {
    return <p role="status" className="text-muted-foreground">Checking rules for the selected entries…</p>
  }

  if (state.status === 'failed') {
    return (
      <div role="status" className="space-y-2 rounded-lg border bg-muted/30 p-3">
        <p className="font-medium">Rule check unavailable</p>
        <p className="text-muted-foreground">
          We could not check existing rules for these entries. You can still categorize them manually below.
        </p>
        <button type="button" className={button} onClick={onRetry}>Retry rule check</button>
      </div>
    )
  }

  const { data, selectedIds } = state
  const model = summarizeRuleCheck(data, selectedIds)
  const rowById = new Map(rows.map(row => [row.id, row]))
  const rulesHref = `/rules?returnTo=/review/${encodeURIComponent(reviewId)}`
  const isBusiness = businessType ? businessType !== 'personal' : projectChoices !== undefined
  const singular = getTerminology(businessType)?.entitySingular ?? 'project'
  const termLabel = singular[0].toUpperCase() + singular.slice(1)
  // Built-in destinations (Personal / overhead) are assignments, never a property/client.
  function isBuiltinRole(role: string | null | undefined) {
    return role === 'PERSONAL' || role === 'SHARED_OVERHEAD'
  }
  function winnerIsBuiltin(winner: RuleWinner) {
    if (!winner.setsProject) return false
    const byId = winner.projectId
      ? (projectChoices ?? []).find(choice => choice.projectId === winner.projectId)
      : undefined
    const choice = byId ?? (winner.projectName
      ? (projectChoices ?? []).find(c => c.name === winner.projectName)
      : undefined)
    return isBuiltinRole(choice?.role)
  }
  function winnerSingular(winner: RuleWinner) {
    return winnerIsBuiltin(winner) ? 'assignment' : singular
  }
  function winnerLabel(winner: RuleWinner) {
    return winnerIsBuiltin(winner) ? 'Assignment' : termLabel
  }

  function groupRows(winner: RuleWinner) {
    return winner.transactionIds
      .map(id => rowById.get(id))
      .filter((row): row is ReviewRow => Boolean(row))
  }
  function toggleInspect(ruleId: string) {
    setInspected(previous => {
      const next = new Set(previous)
      if (next.has(ruleId)) next.delete(ruleId); else next.add(ruleId)
      return next
    })
  }

  if (model.kind === 'unanimous' && model.winner) {
    const winner = model.winner
    const overridden = Boolean(categoryId) && categoryId !== winner.categoryId
    const ownerProjectId = projectId ?? ''
    const ownerProjectName = ownerProjectId
      ? ((projectChoices ?? []).find(choice => choice.projectId === ownerProjectId)?.name
        ?? (winner.setsProject && winner.projectId === ownerProjectId ? winner.projectName : null))
      : null
    const projectMatchesWinner = winner.setsProject && Boolean(ownerProjectId)
      && Boolean(winner.projectId) && winner.projectId === ownerProjectId
    const preselectedProject = isBusiness && projectMatchesWinner && autoPreselectedProject === true
    const winnerSingularTerm = winnerSingular(winner)
    const winnerArticle = winnerSingularTerm === 'assignment' ? 'an assignment' : `a ${singular}`
    const ownerIsBuiltin = ownerProjectId
      ? isBuiltinRole((projectChoices ?? []).find(choice => choice.projectId === ownerProjectId)?.role)
      : false
    const projectFutureSentence = !isBusiness ? null
      : winner.setsProject && !projectMatchesWinner
        ? (ownerProjectId
          ? `This selection will go to ${ownerProjectName ?? `the picked ${ownerIsBuiltin ? 'assignment' : singular}`}, but the next import will still get ${winner.projectName ?? winnerArticle} from “${winner.ruleName}”.`
          : `The next import will still get ${winner.projectName ?? winnerArticle} from “${winner.ruleName}”.`)
        : !winner.setsProject && ownerProjectId
          ? `The next import will arrive without ${ownerIsBuiltin ? 'an assignment' : `a ${singular}`} from this rule, even though you picked ${ownerProjectName ?? 'one'} for these entries.`
          : null
    const note = isBusiness
      ? (winner.setsPayee
        ? `This applies the category only here. The rule's payee action is not applied here — on future imports it would also set a payee.`
        : null)
      : projectPayeeNote(winner)
    return (
      <div role="status" className="space-y-2 rounded-lg border bg-muted/30 p-3">
        <p className="font-medium">
          {winner.ruleName} matches {winner.transactionIds.length} of {selectedIds.length}
          {winner.categoryName ? ` → ${winner.categoryName}` : ''}
          {isBusiness && winner.setsProject && winner.projectName ? ` · ${winnerLabel(winner)}: ${winner.projectName}` : ''}
        </p>
        {preselectedProject && (
          <p className="text-muted-foreground">
            The rule&apos;s {winnerSingularTerm} was preselected{winner.projectName ? ` to ${winner.projectName}` : ''} — you can change it above.
          </p>
        )}
        {note && <p className="text-muted-foreground">{note}</p>}
        {(overridden || projectFutureSentence) && (
          <p>
            <strong>Just these entries.</strong>{' '}
            {overridden && (winner.categoryName
              ? <>The next import will still get {winner.categoryName} from “{winner.ruleName}”. </>
              : <>The next import will still be matched by “{winner.ruleName}”. </>)}
            {projectFutureSentence && <>{projectFutureSentence} </>}
            <Link className="underline" href={rulesHref}>Review existing rule</Link>
          </p>
        )}
      </div>
    )
  }

  if (model.kind === 'incomplete') {
    return (
      <div role="status" className="space-y-2 rounded-lg border bg-muted/30 p-3">
        <p className="font-medium">Rule check unavailable for this selection</p>
        <p className="text-muted-foreground">
          The check did not evaluate every selected entry, so no rule suggestion can be made for this selection.
          You can still categorize these entries manually.
        </p>
        <button type="button" className={button} onClick={onRetry}>Retry rule check</button>
      </div>
    )
  }

  if (model.kind === 'partial') {
    const notes = isBusiness
      ? data.winners.map(winner => businessFutureNote(winner, winnerSingular(winner))).filter((note): note is string => Boolean(note))
      : data.winners.map(projectPayeeNote).filter((note): note is string => Boolean(note))
    const relevantWinners = data.winners.filter(winner => winner.transactionIds.some(id => selectedIds.includes(id)))
    return (
      <div role="status" className="space-y-3 rounded-lg border bg-muted/30 p-3">
        <p className="font-medium">Existing rules match part of this selection</p>
        <p className="text-muted-foreground">
          {model.categoryCounts.map(entry => `${entry.categoryName}: ${entry.count}`).join(' · ')}
          {model.categoryCounts.length > 0 && ' · '}
          {model.unmatchedCount} unmatched
        </p>
        {notes.map((note, index) => <p key={`${note}-${index}`} className="text-muted-foreground">{note}</p>)}
        {categoryId && relevantWinners.length > 0 && (
          <p>
            <strong>Just these entries.</strong>{' '}
            On the next import,{' '}
            {relevantWinners.map((winner, index) => (
              <span key={winner.ruleId}>
                {index > 0 && ' and '}
                “{winner.ruleName}” will still match {winner.transactionIds.filter(id => selectedIds.includes(id)).length}
                {winner.categoryName ? ` → ${winner.categoryName}` : ''}
                {isBusiness && winner.setsProject ? ` · ${winnerLabel(winner)}: ${winner.projectName ?? (winnerIsBuiltin(winner) ? 'an assignment' : `a ${singular}`)}` : ''}
              </span>
            ))}
            .{' '}
            <Link className="underline" href={rulesHref}>Review existing rule</Link>
          </p>
        )}
        <div className="space-y-2">
          {data.winners.filter(winner => winner.transactionIds.some(id => selectedIds.includes(id))).map(winner => {
            const entries = groupRows(winner)
            const open = inspected.has(winner.ruleId)
            return (
              <div key={winner.ruleId} className="min-w-0 rounded-lg border bg-background p-3">
                <p className="font-medium">
                  “{winner.ruleName}” matches {entries.length} {entries.length === 1 ? 'entry' : 'entries'}
                  {winner.categoryName ? ` → ${winner.categoryName}` : ''}
                  {isBusiness && winner.setsProject ? ` · ${winnerLabel(winner)}: ${winner.projectName ?? (winnerIsBuiltin(winner) ? 'an assignment' : `a ${singular}`)}` : ''}
                </p>
                <div className="mt-2 flex flex-wrap gap-2">
                  <button type="button" className={button} aria-expanded={open} onClick={() => toggleInspect(winner.ruleId)}>
                    {open ? 'Hide entries' : 'Inspect entries'}
                  </button>
                  <button type="button" className={button} disabled={entries.length === 0}
                    onClick={() => onSelectSubset(entries.map(row => row.id))}>
                    Select just these {entries.length} {entries.length === 1 ? 'entry' : 'entries'}
                  </button>
                </div>
                {open && (
                  <ul className="mt-2 space-y-1 text-muted-foreground">
                    {entries.map(row => (
                      <li key={row.id}>{row.date} · {row.description}</li>
                    ))}
                  </ul>
                )}
              </div>
            )
          })}
        </div>
        <p className="text-muted-foreground">
          Unmatched: {model.unmatchedCount} {model.unmatchedCount === 1 ? 'entry has' : 'entries have'} no winning rule.
        </p>
      </div>
    )
  }

  // No winner on any selected row: offer a future rule only when the backend
  // suggested a concrete keyword.
  if (data.suggestedKeyword) {
    return (
      <label className="flex min-h-11 cursor-pointer items-start gap-2 rounded-lg border p-3">
        <input type="checkbox" className="mt-1 size-5 shrink-0" checked={offerChecked}
          onChange={event => onOfferCheckedChange(event.target.checked)} />
        <span>
          <span className="block font-medium">Offer to save this for future imports</span>
          <span className="block text-muted-foreground">
            After applying, you can review a proposed rule for “{data.suggestedKeyword}” before anything is saved.
          </span>
        </span>
      </label>
    )
  }

  return null
}
