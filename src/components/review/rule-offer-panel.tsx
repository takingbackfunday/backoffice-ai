'use client'

import Link from 'next/link'
import { useEffect, useRef, useState } from 'react'
import { z } from 'zod'
import { reviewError, reviewRequest } from '@/lib/domain/review-client'
import { moneyText } from './format'
import {
  RuleOfferPreviewSchema,
  type RuleOfferPreviewReady,
} from '@/lib/domain/review-schemas'
import { getTerminology, type BusinessType } from '@/lib/terminology'
import { button, field, primary } from './styles'

export const RULE_OFFER_DEFAULT_PRIORITY = 40
export const RULE_SAVED_NOTE =
  'Reversing the category receipt does not disable this rule; pausing the rule does not undo prior entries.'

// The saved contract may also carry isActive / keyword / differs, and a
// deleted rule is reported with status 'deleted'. Accept those shapes in
// addition to the backend schemas so the UI can show them truthfully.
const savedLooseSchema = z.object({
  status: z.literal('saved'),
  ruleId: z.string().min(1),
  isActive: z.boolean().optional(),
  keyword: z.string().optional(),
  differs: z.boolean().optional(),
})
const deletedLooseSchema = z.object({
  status: z.literal('deleted'),
  ruleId: z.string().optional(),
})
const declinedLooseSchema = z.object({ status: z.literal('declined') })
export const RuleOfferPreviewLooseSchema = z.union([
  savedLooseSchema, deletedLooseSchema, RuleOfferPreviewSchema,
])
export const RuleOfferResultLooseSchema = z.union([
  savedLooseSchema, deletedLooseSchema, declinedLooseSchema,
])
type SavedInfo = z.infer<typeof savedLooseSchema>

type Phase =
  | { kind: 'loading' }
  | { kind: 'ready'; preview: RuleOfferPreviewReady }
  | { kind: 'equivalent'; ruleId: string; ruleName: string; isActive: boolean; resolved: boolean }
  | { kind: 'saved'; saved: SavedInfo }
  | { kind: 'deleted' }
  | { kind: 'declined' }
  | { kind: 'error'; message: string }

function changedMessage(message: string) {
  return /changed|stale|expired|out of date|re-?preview/i.test(message)
}

/** Client-side draft validation mirroring the server bounds (keyword 1–120
 * trimmed, priority a whole number 1–99). Returns an error message or null. */
export function validateRuleDraft(keyword: string, priorityDraft: string): string | null {
  const trimmed = keyword.trim()
  if (trimmed.length < 1 || trimmed.length > 120) {
    return 'Keyword must be between 1 and 120 characters.'
  }
  const priority = Number(priorityDraft)
  if (!Number.isInteger(priority) || priority < 1 || priority > 99) {
    return 'Priority must be a whole number between 1 and 99.'
  }
  return null
}

export function RuleOfferPanel({
  reviewId, receiptId, keyword, priority = RULE_OFFER_DEFAULT_PRIORITY,
  onResolved, onLater, businessType, projectName, projectChoices, hideIncludeProjectOptOut,
}: {
  reviewId: string
  receiptId: string
  businessType?: BusinessType
  /** Always include the receipt project in the saved rule; hide its opt-out. */
  hideIncludeProjectOptOut?: boolean
  /** Project recorded on the category receipt, if any. Seeds the include-project
   * checkbox so it survives a failing first preview. */
  projectName?: string | null
  /** Assignable destinations, used to tell built-ins (Personal / overhead)
   * apart from property/client projects by name. */
  projectChoices?: { projectId: string; name: string; role: string }[]
  /** Suggested keyword from the rule check / pending offer summary. */
  keyword: string
  priority?: number
  /** Called after Save / decline succeeds (saved, declined, equivalent or deleted). */
  onResolved?: (status: 'saved' | 'declined' | 'equivalent' | 'deleted') => void
  /** User closed/decided later without declining — the offer stays pending. */
  onLater?: () => void
}) {
  const base = `/api/reviews/${encodeURIComponent(reviewId)}/rule-offers/${encodeURIComponent(receiptId)}`
  const rulesHref = `/rules?returnTo=/review/${encodeURIComponent(reviewId)}`
  const [phase, setPhase] = useState<Phase>({ kind: 'loading' })
  const [keywordDraft, setKeywordDraft] = useState(keyword)
  const [priorityDraft, setPriorityDraft] = useState(String(priority))
  const [draftError, setDraftError] = useState('')
  const [editing, setEditing] = useState(false)
  const [acknowledged, setAcknowledged] = useState(false)
  const [showExcluded, setShowExcluded] = useState(false)
  const [saving, setSaving] = useState(false)
  const [declining, setDeclining] = useState(false)
  const [actionError, setActionError] = useState('')
  const [changedNotice, setChangedNotice] = useState('')
  const [previewAttempt, setPreviewAttempt] = useState(0)
  const [lastApply, setLastApply] = useState<Record<string, unknown> | null>(null)
  const [includeProject, setIncludeProjectState] = useState(true)
  const [previewedIncludeProject, setPreviewedIncludeProject] = useState(true)
  const [receiptProjectName, setReceiptProjectNameState] = useState<string | null>(projectName ?? null)
  const includeProjectRef = useRef(true)
  const receiptProjectRef = useRef<string | null>(projectName ?? null)
  const terms = getTerminology(businessType)
  const singular = terms?.entitySingular ?? 'project'
  // Assignment offers (project required, opt-out hidden) follow a saved
  // assignment change, not a category change — copy must not claim otherwise.
  const isAssignmentOffer = Boolean(hideIncludeProjectOptOut)
  const savedChangeKind = isAssignmentOffer ? 'assignment' : 'category'
  // Built-in destinations (Personal / overhead) are assignments, never a property/client.
  function isBuiltinName(name: string | null | undefined) {
    if (!name) return false
    const role = (projectChoices ?? []).find(choice => choice.name === name)?.role
    return role === 'PERSONAL' || role === 'SHARED_OVERHEAD'
  }
  function nameSingular(name: string | null | undefined) {
    return isBuiltinName(name) ? 'assignment' : singular
  }
  const requestSeq = useRef(0)
  const resolvedRef = useRef(false)
  const equivalentDeclineRef = useRef<string | null>(null)

  function notifyResolved(status: 'saved' | 'declined' | 'equivalent' | 'deleted') {
    if (resolvedRef.current) return
    resolvedRef.current = true
    onResolved?.(status)
  }

  function setIncludeProjectValue(value: boolean) {
    includeProjectRef.current = value
    setIncludeProjectState(value)
  }
  function toggleIncludeProject(checked: boolean) {
    setIncludeProjectValue(checked)
    // Re-preview so the apply body always matches the previewed includeProject.
    // Clear the previous apply attempt synchronously so "Retry save" can never
    // resend the pre-toggle body.
    setLastApply(null)
    setActionError('')
    resolvedRef.current = false
    setChangedNotice('')
    setEditing(false)
    setPreviewAttempt(n => n + 1)
  }

  // Decline an equivalent offer once so it stops being pending, while keeping
  // the equivalent-rule link visible in the panel.
  async function resolveEquivalent(seq: number) {
    const key = receiptId
    if (equivalentDeclineRef.current === key) return
    equivalentDeclineRef.current = key
    try {
      await reviewRequest(`${base}/decline`, RuleOfferResultLooseSchema, {})
      if (seq !== requestSeq.current) return
      setPhase(previous => previous.kind === 'equivalent' ? { ...previous, resolved: true } : previous)
      notifyResolved('equivalent')
    } catch (error) {
      if (seq !== requestSeq.current) return
      equivalentDeclineRef.current = null
      setActionError(reviewError(error))
    }
  }

  // Load (or reload) the preview for the current draft parameters.
  useEffect(() => {
    const seq = ++requestSeq.current
    let active = true
    setAcknowledged(false)
    setActionError('')
    const validationError = validateRuleDraft(keywordDraft, priorityDraft)
    if (validationError) {
      setPhase({ kind: 'error', message: validationError })
      setDraftError(validationError)
      setEditing(true)
      return () => { active = false }
    }
    setPhase({ kind: 'loading' })
    setDraftError('')
    const requestedIncludeProject = includeProjectRef.current
    reviewRequest(`${base}/preview`, RuleOfferPreviewLooseSchema, {
      keyword: keywordDraft.trim(),
      priority: Number(priorityDraft),
      ...(receiptProjectRef.current ? { includeProject: requestedIncludeProject } : {}),
    })
      .then(data => {
        if (!active || seq !== requestSeq.current) return
        if (data.status === 'ready') {
          const effectiveReceiptProject = data.receiptProjectName ?? receiptProjectRef.current
            ?? (requestedIncludeProject ? data.projectName ?? null : null)
          if (effectiveReceiptProject) {
            receiptProjectRef.current = effectiveReceiptProject
            setReceiptProjectNameState(effectiveReceiptProject)
          }
          setPreviewedIncludeProject(requestedIncludeProject)
          setPhase({ kind: 'ready', preview: data })
          setKeywordDraft(data.keyword)
          setPriorityDraft(String(data.priority))
        } else if (data.status === 'equivalent') {
          setPhase({ kind: 'equivalent', ruleId: data.ruleId, ruleName: data.ruleName, isActive: data.isActive, resolved: false })
          void resolveEquivalent(seq)
        } else if (data.status === 'deleted') {
          setPhase({ kind: 'deleted' })
          notifyResolved('deleted')
        } else {
          setPhase({ kind: 'saved', saved: data })
        }
      })
      .catch(error => {
        if (!active || seq !== requestSeq.current) return
        setPhase({ kind: 'error', message: reviewError(error) })
      })
    return () => { active = false }
    // keywordDraft/priorityDraft are synced from the ready preview; re-runs are
    // driven explicitly via previewAttempt and the initial mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [base, previewAttempt])

  function rePreview() {
    resolvedRef.current = false
    setChangedNotice('')
    setEditing(false)
    setPreviewAttempt(n => n + 1)
  }

  function submitEditPreview() {
    const validationError = validateRuleDraft(keywordDraft, priorityDraft)
    if (validationError) {
      setDraftError(validationError)
      return
    }
    setDraftError('')
    rePreview()
  }

  async function applyWith(body: Record<string, unknown>) {
    setSaving(true)
    setActionError('')
    setLastApply(body)
    try {
      const data = await reviewRequest(`${base}/apply`, RuleOfferResultLooseSchema, body)
      if (data.status === 'saved') {
        setPhase({ kind: 'saved', saved: data })
        notifyResolved('saved')
      } else if (data.status === 'deleted') {
        setPhase({ kind: 'deleted' })
        notifyResolved('deleted')
      }
    } catch (error) {
      const message = reviewError(error)
      if (changedMessage(message)) {
        setChangedNotice('The preview details changed. We refreshed the preview — review it again before saving.')
        rePreview()
      } else {
        setActionError(message)
      }
    } finally {
      setSaving(false)
    }
  }

  function saveRule() {
    if (phase.kind !== 'ready' || saving) return
    const preview = phase.preview
    if (preview.matchedSelectedCount < preview.selectedCount) return
    const needsAcknowledgement = preview.excludedMatches.length > 0
    if (needsAcknowledgement && !acknowledged) return
    void applyWith({
      keyword: preview.keyword,
      priority: preview.priority,
      previewVersion: preview.previewVersion,
      previewHash: preview.previewHash,
      expiresAt: preview.expiresAt,
      acknowledgeExcluded: needsAcknowledgement ? acknowledged : false,
      ...(receiptProjectRef.current ? { includeProject: previewedIncludeProject } : {}),
    })
  }

  async function keepOneTime() {
    if (declining) return
    setDeclining(true)
    setActionError('')
    try {
      await reviewRequest(`${base}/decline`, RuleOfferResultLooseSchema, {})
      if (phase.kind === 'equivalent') {
        setPhase(previous => previous.kind === 'equivalent' ? { ...previous, resolved: true } : previous)
        notifyResolved('equivalent')
      } else {
        setPhase({ kind: 'declined' })
        notifyResolved('declined')
      }
    } catch (error) {
      setActionError(reviewError(error))
    } finally {
      setDeclining(false)
    }
  }

  const ready = phase.kind === 'ready' ? phase.preview : null
  const excludedCount = ready?.excludedMatches.length ?? 0
  const matchedIncomplete = ready !== null && ready.matchedSelectedCount < ready.selectedCount
  const saveDisabled = !ready || saving || matchedIncomplete || (excludedCount > 0 && !acknowledged)
  const equivalentResolved = phase.kind === 'equivalent' && phase.resolved

  function renderIncludeProjectCheckbox() {
    if (!receiptProjectName || hideIncludeProjectOptOut) return null
    return (
      <label className="flex min-h-11 cursor-pointer items-start gap-2 rounded-lg border bg-background p-3">
        <input type="checkbox" className="mt-1 size-5 shrink-0" checked={includeProject}
          disabled={saving} onChange={event => toggleIncludeProject(event.target.checked)} />
        <span className="min-w-0">
          <span className="block font-medium">Also assign future imports to {receiptProjectName}</span>
          <span className="block break-words text-muted-foreground">
            {isBuiltinName(receiptProjectName)
              ? 'Uncheck if future imports should not get this assignment.'
              : `Uncheck if this merchant serves more than one ${singular}.`}
          </span>
        </span>
      </label>
    )
  }

  function renderEditForm() {
    return (
      <div className="space-y-2 rounded-lg border bg-background p-3">
        <div className="space-y-1">
          <label className="block font-medium" htmlFor="rule-offer-keyword">Description contains</label>
          <input id="rule-offer-keyword" className={field} value={keywordDraft}
            aria-invalid={draftError ? true : undefined}
            onChange={event => { setKeywordDraft(event.target.value); setDraftError('') }} />
        </div>
        <div className="space-y-1">
          <label className="block font-medium" htmlFor="rule-offer-priority">Priority (1–99)</label>
          <input id="rule-offer-priority" className={field} type="number" min={1} max={99} value={priorityDraft}
            aria-invalid={draftError ? true : undefined}
            onChange={event => { setPriorityDraft(event.target.value); setDraftError('') }} />
        </div>
        {draftError && <p role="alert" className="text-destructive">{draftError}</p>}
        <div className="flex flex-wrap gap-2">
          <button type="button" className={primary} disabled={saving}
            onClick={submitEditPreview}>Preview updated rule</button>
          <button type="button" className={button} onClick={() => { setEditing(false); setDraftError('') }}>Cancel edit</button>
        </div>
        <p>
          Need a more complex rule?{' '}
          <Link className="underline" href={rulesHref}>Edit in Rules</Link>
        </p>
      </div>
    )
  }

  return (
    <section aria-labelledby="rule-offer-heading" className="min-w-0 space-y-3 rounded-lg border bg-muted/30 p-3">
      <h3 id="rule-offer-heading" className="font-medium">Save this as a rule for future imports?</h3>
      <p className="text-muted-foreground">
        The {savedChangeKind} change above is already saved. Saving a rule is a separate decision for future imports only.
      </p>
      {changedNotice && <p role="status" className="text-amber-900">{changedNotice}</p>}
      {actionError && (
        <p role="alert" className="text-destructive">
          {actionError} The {savedChangeKind} change is saved and unchanged.
          {lastApply ? ' You can retry saving the rule with the same details.' : ''}
        </p>
      )}

      {phase.kind === 'loading' && (
        <div className="space-y-2">
          <p role="status">Checking the proposed rule…</p>
          {renderIncludeProjectCheckbox()}
        </div>
      )}

      {phase.kind === 'error' && (
        <div className="space-y-2">
          <div role="alert" className="space-y-2">
            <p className="text-destructive">The proposed rule preview could not be loaded. {phase.message}</p>
            <button type="button" className={button} onClick={rePreview}>Retry preview</button>
          </div>
          {renderIncludeProjectCheckbox()}
          <p className="text-muted-foreground">You can fix the keyword or priority and preview again:</p>
          {renderEditForm()}
        </div>
      )}

      {phase.kind === 'saved' && (
        <div role="status" className="space-y-2">
          <p className="font-medium">
            {phase.saved.differs
              ? phase.saved.keyword
                ? <>Rule saved with a different keyword “{phase.saved.keyword}”.</>
                : 'Rule saved with a different keyword.'
              : 'Rule saved.'}
          </p>
          {phase.saved.isActive === false && (
            <p role="status" className="text-amber-900">
              This rule is paused and will not run on future imports until it is resumed in Rules.
            </p>
          )}
          <p className="text-muted-foreground">
            {isAssignmentOffer
              ? 'Reversing the assignment receipt does not disable this rule; pausing the rule does not undo prior entries.'
              : RULE_SAVED_NOTE}
          </p>
          <p><Link className="underline" href={rulesHref}>Review the rule in Rules</Link></p>
        </div>
      )}

      {phase.kind === 'deleted' && (
        <div role="status" className="space-y-2">
          <p className="font-medium">This rule no longer exists.</p>
          <p className="text-muted-foreground">
            The rule was deleted, so no rule was saved for future imports. Only these entries changed.
          </p>
        </div>
      )}

      {phase.kind === 'declined' && (
        <div role="status" className="space-y-2">
          <p className="font-medium">Kept as a one-time change.</p>
          <p className="text-muted-foreground">No rule was saved. Only these entries changed.</p>
        </div>
      )}

      {phase.kind === 'equivalent' && (
        <div role="status" className="space-y-2">
          <p>
            An equivalent rule already exists: “{phase.ruleName}”{phase.isActive ? '' : ' (paused)'}.
            No duplicate will be created.
          </p>
          <p><Link className="underline" href={rulesHref}>Review existing rule</Link></p>
        </div>
      )}

      {ready && (
        <div className="space-y-2">
          <p>When description contains “{ready.keyword}”</p>
          <p>Set category to {ready.categoryName}</p>
          {receiptProjectName && previewedIncludeProject && ready.projectName && (
            <p className="break-words font-medium">Set {nameSingular(ready.projectName)} to {ready.projectName}</p>
          )}
          {renderIncludeProjectCheckbox()}
          <p className="text-muted-foreground">Future imports · All accounts · Priority {ready.priority}</p>
          <p>
            {ready.matchedSelectedCount} of {ready.selectedCount} selected
            {ready.selectedCount === 1 ? ' entry' : ' entries'} would match.
          </p>
          {matchedIncomplete && (
            <p role="alert" className="text-destructive">
              This rule would not match every selected entry, so it cannot be saved.
              Edit the keyword so it matches all {ready.selectedCount} selected
              {ready.selectedCount === 1 ? ' entry' : ' entries'}.
            </p>
          )}
          {excludedCount > 0 && (
            <div className="space-y-2">
              <p>
                Also matches {excludedCount} {excludedCount === 1 ? 'entry' : 'entries'} you excluded.{' '}
                <button type="button" className="underline" aria-expanded={showExcluded}
                  onClick={() => setShowExcluded(open => !open)}>
                  {showExcluded ? 'Hide' : 'Inspect'}
                </button>
              </p>
              {showExcluded && (
                <ul className="space-y-1 text-muted-foreground">
                  {ready.excludedMatches.map(match => (
                    <li key={match.id}>
                      {match.date} · {match.description} ·{' '}
                      {moneyText(match.currency, match.amount)}
                    </li>
                  ))}
                </ul>
              )}
              <label className="flex min-h-11 cursor-pointer items-start gap-2">
                <input type="checkbox" className="mt-1 size-5 shrink-0" checked={acknowledged}
                  onChange={event => setAcknowledged(event.target.checked)} />
                <span>
                  I understand this rule would also apply to the {excludedCount} excluded
                  {excludedCount === 1 ? ' entry' : ' entries'} above. Alternatively, edit the rule to narrow it.
                </span>
              </label>
            </div>
          )}
          {ready.displaced.length > 0 && (
            <div className="space-y-1">
              {ready.displaced.map(item => (
                <p key={`${item.ruleName}-${item.categoryName}`} className="text-muted-foreground">
                  Would replace “{item.ruleName}”{item.categoryName ? ` (${item.categoryName})` : ''} on {item.count}
                  {item.count === 1 ? ' example' : ' examples'}.
                  {item.changesProject && ready.projectName ? (
                    <> Its project would change from {item.projectName ?? `its current ${nameSingular(item.projectName)}`} to {ready.projectName}.</>
                  ) : item.changesProject ? (
                    <> Its project would change{item.projectName ? ` from ${item.projectName}` : ''}.</>
                  ) : item.losesProject && (
                    <> Its project assignment would no longer apply{item.projectName ? ` (${item.projectName})` : ''}.</>
                  )}
                </p>
              ))}
            </div>
          )}
          {ready.competing.length > 0 && (
            <div className="space-y-1">
              {ready.competing.map(item => (
                <p key={`${item.ruleName}-${item.priority}`} className="text-muted-foreground">
                  Competing rule “{item.ruleName}” (priority {item.priority}) matches {item.count}
                  {item.count === 1 ? ' entry' : ' entries'}.
                </p>
              ))}
            </div>
          )}
          <p className="text-muted-foreground">
            The condition is description only, so renaming the payee does not change whether it matches.
            It applies across all accounts on future imports; entries you excluded today are not made exceptions.
          </p>

          {editing ? renderEditForm() : (
            <p>
              <button type="button" className="underline" onClick={() => setEditing(true)}>Edit</button>{' '}
              <span className="text-muted-foreground">
                For complex edits, <Link className="underline" href={rulesHref}>open Rules</Link> — you can return here afterwards.
              </span>
            </p>
          )}
        </div>
      )}

      {phase.kind !== 'saved' && phase.kind !== 'declined' && phase.kind !== 'deleted' && !equivalentResolved && (
        <div className="flex flex-wrap justify-end gap-2">
          {onLater && (
            <button type="button" className={button} disabled={saving || declining} onClick={onLater}>
              Decide later
            </button>
          )}
          <button type="button" className={button} disabled={declining || saving} onClick={() => void keepOneTime()}>
            {declining ? 'Keeping…' : 'Keep one-time change'}
          </button>
          {actionError && lastApply && (
            <button type="button" className={button} disabled={saving} onClick={() => void applyWith(lastApply)}>
              Retry save
            </button>
          )}
          {ready && (
            <button type="button" className={primary} disabled={saveDisabled} onClick={saveRule}>
              {saving ? 'Saving…' : 'Save rule'}
            </button>
          )}
        </div>
      )}
      {phase.kind === 'equivalent' && !equivalentResolved && (
        <p className="text-muted-foreground">Keeping the one-time change leaves the existing rule as it is.</p>
      )}
    </section>
  )
}
