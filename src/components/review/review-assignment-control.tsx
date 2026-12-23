'use client'

import Link from 'next/link'
import { useEffect, useState } from 'react'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { useAssignmentConfirmation } from '@/components/transactions/hooks/use-assignment-confirmation'
import { AssignmentPreviewSchema, type AssignmentPreview, type ReceiptData } from '@/lib/domain/review-schemas'
import { reviewError, reviewRequest } from '@/lib/domain/review-client'
import { getTerminology } from '@/lib/terminology'
import type { BusinessType } from '@/lib/business-type'
import { button, primary, actions } from './styles'

type Choice = AssignmentPreview['choices'][number]

function choiceLabel(choice: Choice, preview: AssignmentPreview, businessType: BusinessType) {
  if (choice.projectId === null) return businessType === 'personal' ? 'No project' : 'Unassigned'
  const project = preview.projects.find(p => p.id === choice.projectId)
  if (choice.role === 'PERSONAL') {
    return project?.name.toLowerCase() === 'personal' ? 'Mark as personal' : `Mark as personal · ${project?.name ?? choice.name}`
  }
  return choice.name
}

export function ReviewAssignmentControl({
  reviewId, row, businessType, onChanged, busy = false, label = 'Change assignment',
}: {
  reviewId: string
  row: { id: string; description: string; assignment: string; split: boolean }
  businessType: BusinessType
  onChanged: (receipt?: ReceiptData) => void | Promise<void>
  busy?: boolean
  label?: string
}) {
  const [open, setOpen] = useState(false)
  const [preview, setPreview] = useState<AssignmentPreview | null>(null)
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [choiceId, setChoiceId] = useState<string | null | undefined>(undefined)
  const [submitting, setSubmitting] = useState(false)
  const [actionError, setActionError] = useState('')
  const { confirmAssignment, assignmentDialog } = useAssignmentConfirmation({ reviewId, onChanged })

  useEffect(() => {
    if (!open) return
    let active = true
    setLoading(true)
    setLoadError('')
    setPreview(null)
    setChoiceId(undefined)
    reviewRequest(`/api/transactions/${encodeURIComponent(row.id)}?reviewId=${encodeURIComponent(reviewId)}`, AssignmentPreviewSchema)
      .then(data => { if (active) setPreview(data) })
      .catch(e => { if (active) setLoadError(reviewError(e)) })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [open, row.id, reviewId, attempt])

  if (row.split) {
    return <Link className={button} href="/transactions">Split · edit in Transactions</Link>
  }

  const terms = getTerminology(businessType)
  const projectById = new Map((preview?.projects ?? []).map(p => [p.id, p]))
  const standardChoices = (preview?.choices ?? []).filter(choice => {
    if (!choice.projectId) return false
    return projectById.get(choice.projectId)?.accountingRole === 'STANDARD'
  })
  const otherChoices = (preview?.choices ?? []).filter(choice => {
    if (!choice.projectId) return false
    return projectById.get(choice.projectId)?.accountingRole !== 'STANDARD'
  })
  const unassignedChoice = preview?.choices.find(choice => choice.projectId === null)
  const selectedChoice = choiceId === undefined ? undefined : preview?.choices.find(choice => choice.projectId === choiceId)
  const unchanged = !!preview && selectedChoice?.projectId === preview.current.projectId

  async function continueChoice() {
    if (!preview || !selectedChoice || unchanged || submitting) return
    setSubmitting(true)
    setActionError('')
    try {
      setOpen(false)
      await confirmAssignment(row.id, selectedChoice.projectId)
    } catch (e) {
      setActionError(reviewError(e))
      setOpen(true)
    } finally { setSubmitting(false) }
  }

  const radioGroup = (legend: string, choices: Choice[]) => choices.length > 0 && (
    <fieldset className="space-y-1.5">
      <legend className="text-sm font-medium">{legend}</legend>
      {choices.map(choice => (
        <label key={choice.projectId ?? 'none'} className="flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border px-3 py-2">
          <input type="radio" name={`assignment-${row.id}`} className="size-5 shrink-0"
            checked={choiceId === choice.projectId} onChange={() => setChoiceId(choice.projectId)} />
          <span className="min-w-0">{choiceLabel(choice, preview!, businessType)}</span>
        </label>
      ))}
    </fieldset>
  )

  return (
    <>
      <button type="button" className={button} disabled={busy} onClick={() => { setActionError(''); setOpen(true) }}
        aria-label={`${label} for ${row.description}`}>{label}</button>
      {!open && actionError && <p role="alert" className="mt-1 text-destructive">{actionError}</p>}
      {open && (
        <Dialog open onOpenChange={next => { if (!next && !submitting) setOpen(false) }}>
          <DialogContent className="max-h-[90dvh] w-[calc(100%-2rem)] space-y-4 overflow-auto text-sm [overflow-wrap:anywhere]">
            <DialogTitle>Change assignment</DialogTitle>
            <DialogDescription>{row.description} · Current: {row.assignment}</DialogDescription>
            {loading && <p role="status">Checking current assignment choices…</p>}
            {loadError && (
              <p role="alert" className="text-destructive">{loadError}{' '}
                <button type="button" className={button} onClick={() => setAttempt(n => n + 1)}>Retry</button>
              </p>
            )}
            {preview && (
              <>
                <p className="text-muted-foreground">
                  {preview.account} · {preview.date} · {preview.currency} {preview.amount} · {preview.category || 'No category'}
                </p>
                {preview.blocked ? (
                  <div className="space-y-2">
                    <p role="alert">{preview.blocked}</p>
                    <Link className={button} href="/transactions">Open in Transactions</Link>
                  </div>
                ) : (
                  <>
                    <p>Current: <strong>{preview.current.name}</strong></p>
                    {radioGroup(terms?.sidebarSectionLabel ?? 'Assignments', standardChoices)}
                    {radioGroup('Other assignments', otherChoices)}
                    {unassignedChoice && radioGroup('', [unassignedChoice])}
                    {terms && (
                      <p>
                        <a className="inline-flex min-h-11 items-center underline" href={terms.addHref} target="_blank" rel="noreferrer">
                          + Add {terms.entitySingular}
                        </a>
                        {' · '}
                        <button type="button" className="min-h-11 underline" onClick={() => setAttempt(n => n + 1)}>Refresh choices</button>
                      </p>
                    )}
                    {selectedChoice && (
                      <div className="rounded-lg border bg-muted/30 p-3">
                        <p className="font-medium">{choiceLabel(selectedChoice, preview, businessType)}</p>
                        <p>{selectedChoice.effect.replace(/\.$/, '')}. The amount and category stay the same. No payment or deposit will be recorded.</p>
                        {unchanged && <p className="text-muted-foreground">This is already the current assignment.</p>}
                      </div>
                    )}
                    {preview.impact.length > 0 && preview.impact.map(c => (
                      <p key={c.closeId}>Affected draft close: tax year {c.taxYear}</p>
                    ))}
                    {preview.pendingSuggestions > 0 && (
                      <p>Pending payment suggestions: {preview.pendingSuggestions}. Check them again after assigning.</p>
                    )}
                    {actionError && <p role="alert" className="text-destructive">{actionError}</p>}
                    <div className={actions}>
                      <button type="button" className={button} disabled={submitting} onClick={() => setOpen(false)}>Cancel</button>
                      <button type="button" className={primary} disabled={!selectedChoice || unchanged || submitting} onClick={continueChoice}>
                        {submitting ? 'Checking…' : 'Continue'}
                      </button>
                    </div>
                  </>
                )}
                {preview.blocked && (
                  <div className={actions}>
                    <button type="button" className={button} onClick={() => setOpen(false)}>Close</button>
                  </div>
                )}
              </>
            )}
          </DialogContent>
        </Dialog>
      )}
      {assignmentDialog}
    </>
  )
}

export { choiceLabel }
