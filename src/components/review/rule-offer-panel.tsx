'use client'

import Link from 'next/link'
import { useEffect, useRef, useState } from 'react'
import { z } from 'zod'
import { reviewError, reviewRequest } from '@/lib/domain/review-client'
import { RuleOfferImpact } from './rule-offer-impact'
import {
  RuleOfferPreviewSchema,
  type RuleOfferPreviewReady,
} from '@/lib/domain/review-schemas'
import { getTerminology, type BusinessType } from '@/lib/terminology'
import { button, primary } from './styles'
import { RuleOfferEditor, type OfferDraft } from './rule-offer-editor'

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
  const [draft, setDraft] = useState<OfferDraft>({ keyword: keyword.trim(), priority })
  const [editing, setEditing] = useState<'payee' | 'edit' | null>(null)
  const [acknowledged, setAcknowledged] = useState(false)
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
    setEditing(null)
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
    setPhase({ kind: 'loading' })
    const requestedIncludeProject = includeProjectRef.current
    reviewRequest(`${base}/preview`, RuleOfferPreviewLooseSchema, {
      ...draft,
      ...(receiptProjectRef.current ? { includeProject: requestedIncludeProject } : {}),
    })
      .then(data => {
        if (!active || seq !== requestSeq.current) return
        if (data.status === 'ready') {
          if ('payeeId' in draft && (data.payee?.payeeId !== draft.payeeId || !data.impact ||
              JSON.stringify(data.payee.variants) !== JSON.stringify(draft.variants))) {
            throw new Error('The Payee preview is incomplete. Refresh and retry.')
          }
          const effectiveReceiptProject = data.receiptProjectName ?? receiptProjectRef.current
            ?? (requestedIncludeProject ? data.projectName ?? null : null)
          if (effectiveReceiptProject) {
            receiptProjectRef.current = effectiveReceiptProject
            setReceiptProjectNameState(effectiveReceiptProject)
          }
          setPreviewedIncludeProject(requestedIncludeProject)
          setPhase({ kind: 'ready', preview: data })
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [base, previewAttempt, draft])

  function rePreview() {
    resolvedRef.current = false
    setChangedNotice('')
    setLastApply(null)
    setActionError('')
    setEditing(null)
    setPhase({ kind: 'loading' })
    setPreviewAttempt(n => n + 1)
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
        rePreview()
        setChangedNotice('The preview details changed. We refreshed the preview — review it again before saving.')
      } else {
        setActionError(message)
      }
    } finally {
      setSaving(false)
    }
  }

  function saveRule() {
    if (phase.kind !== 'ready' || saving || declining || editing) return
    const preview = phase.preview
    if (preview.matchedSelectedCount < preview.selectedCount) return
    const needsAcknowledgement = preview.excludedMatches.length > 0
    if (needsAcknowledgement && !acknowledged) return
    void applyWith({
      ...(preview.payee ? { payeeId: preview.payee.payeeId, variants: preview.payee.variants } : { keyword: preview.keyword }),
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
  const saveDisabled = !ready || saving || declining || !!editing || matchedIncomplete || (excludedCount > 0 && !acknowledged)
  const equivalentResolved = phase.kind === 'equivalent' && phase.resolved

  function renderIncludeProjectCheckbox() {
    if (!receiptProjectName || hideIncludeProjectOptOut) return null
    return (
      <label className="flex min-h-11 cursor-pointer items-start gap-2 rounded-lg border bg-background p-3">
        <input type="checkbox" className="mt-1 size-5 shrink-0" checked={includeProject}
          disabled={saving || declining || !!editing} onChange={event => toggleIncludeProject(event.target.checked)} />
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
    return <RuleOfferEditor draft={draft} startWithPayee={editing === 'payee'} rulesHref={rulesHref}
      onPreview={next => { setDraft(next); rePreview() }}
      onCancel={ready ? () => setEditing(null) : undefined} />
  }

  function edit(mode: 'edit' | 'payee') {
    setLastApply(null)
    setActionError('')
    setAcknowledged(false)
    setEditing(mode)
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
              ? 'payeeId' in draft ? 'A different rule was already saved for this change.' : phase.saved.keyword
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
          {ready.payee ? (
            <>
              <p className="break-words">When description contains {ready.payee.variants.map(v => `“${v}”`).join(' or ')}</p>
              <p>Set Payee to <strong>{ready.payee.name}</strong>. Description stays unchanged.</p>
            </>
          ) : <p>When description contains “{ready.keyword}”</p>}
          <p>Set category to {ready.categoryName}</p>
          {receiptProjectName && previewedIncludeProject && ready.projectName && (
            <p className="break-words font-medium">Set {nameSingular(ready.projectName)} to {ready.projectName}</p>
          )}
          {renderIncludeProjectCheckbox()}
          <p className="text-muted-foreground">Future imports · All accounts · Priority {ready.priority}</p>
          {!editing && <RuleOfferImpact preview={ready} acknowledged={acknowledged} onAcknowledge={setAcknowledged}
            disabled={saving || declining} nameSingular={nameSingular} />}

          {editing ? renderEditForm() : (
            <p>
              {!ready.payee && <button type="button" className={`${button} mr-2`} disabled={saving || declining}
                onClick={() => edit('payee')}>Make Payee rule</button>}
              <button type="button" className="underline" disabled={saving || declining} onClick={() => edit('edit')}>Edit</button>{' '}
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
