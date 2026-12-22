'use client'

import { useAssignmentLabel } from '@/components/assignment-label'
import { projectIdOf } from '@/lib/project-display'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { Project } from '@/generated/prisma/client'
import { detectRuleConflicts, type UserRuleLike } from '@/lib/rules/rule-conflicts'
import { ConditionRow } from './condition-row'
import { OutputRow } from './output-row'
import { LivePreview } from './live-preview'
import { RuleConflictBanner } from './rule-conflict-banner'
import {
  AMOUNT_FIELDS, OUTPUT_TYPE_LABELS, defaultCondition, updatedAtIso, userRuleToLike,
  type CategoryGroup, type ConditionDef, type ConditionOp, type OutputAction,
  type OutputActionType, type Payee, type UserRule,
} from './rule-types'

// Re-export the shared types/constants so existing importers of './rule-editor'
// keep working (cells, tables, manager, agent, modals).
export * from './rule-types'

// ── Toast ──────────────────────────────────────────────────────────────────────

export function Toast({ message, type = 'success' }: { message: string; type?: 'success' | 'error' }) {
  return (
    <div className={`fixed bottom-6 right-6 z-50 flex items-center gap-2 rounded-lg shadow-lg px-4 py-2.5 text-sm font-medium animate-in slide-in-from-bottom-4 fade-in duration-200 ${
      type === 'success' ? 'bg-zinc-900 text-white' : 'bg-red-600 text-white'
    }`}>
      {type === 'success' ? (
        <svg className="w-4 h-4 text-emerald-400 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M5 13l4 4L19 7" />
        </svg>
      ) : (
        <svg className="w-4 h-4 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
        </svg>
      )}
      {message}
    </div>
  )
}

// ── RuleEditor ─────────────────────────────────────────────────────────────────

export interface RuleEditorFormData {
  /** Canonical assignment field sent to the API. */
  projectId: string | null
  conditions: object
  categoryId: string | null
  categoryName: string
  payeeId: string | null
  payeeName: string | null
}

export function RuleEditor({
  projects, payees, accounts, categoryGroups, editingRule, onSave, onCancel, saveLabel, cancelLabel, showSaveAndApply, onApplyComplete,
  cardHeader, onSaveOverride, allRules, onPayeeCreated, onRuleReloaded,
}: {
  projects: Project[]
  payees: Payee[]
  accounts?: { id: string; name: string }[]
  categoryGroups: CategoryGroup[]
  editingRule?: UserRule
  onSave: (rule: UserRule) => void
  onCancel: () => void
  saveLabel?: string
  cancelLabel?: string
  showSaveAndApply?: boolean
  onApplyComplete?: (result: { updated: number; total: number } | null) => void
  cardHeader?: React.ReactNode
  /** If provided, replaces the API save — called with current form state so the caller can persist with user edits */
  onSaveOverride?: (shouldApply: boolean, formData: RuleEditorFormData) => Promise<void>
  /** Existing rules — enables the live conflict warning banner. */
  allRules?: UserRule[]
  /** Called when the user explicitly creates a payee inside the editor. */
  onPayeeCreated?: (p: Payee) => void
  /** Called after the user reloads the latest version of the edited rule (e.g. after a stale conflict). */
  onRuleReloaded?: (rule: UserRule) => void
}) {
  const assignment = useAssignmentLabel()
  const conditionsForRule = (rule: UserRule | undefined): ConditionDef[] => {
    if (!rule) return [defaultCondition()]
    const defs = rule.conditions.all ?? rule.conditions.any ?? []
    return defs.map((c) => ({
      field: c.field as ConditionDef['field'],
      operator: c.operator as ConditionDef['operator'],
      value: Array.isArray(c.value) ? (c.value as string[]).join(', ') : String(c.value),
    }))
  }

  const outputsForRule = (rule: UserRule | undefined): OutputAction[] => {
    const base: OutputAction[] = [{
      type: 'category',
      value: rule?.categoryId ?? rule?.categoryName ?? '',
    }]
    if (rule?.payee) {
      // Payee outputs carry the payee *id*; `label` keeps an unmatched
      // (e.g. agent-suggested) name visible for the explicit-create flow.
      const hasId = !!rule.payee.id && payees.some((p) => p.id === rule.payee!.id)
      base.push({ type: 'payee', value: hasId ? rule.payee.id : '', label: hasId ? undefined : rule.payee.name })
    }
    // Canonical projectId preferred; legacy workspaceId is the fallback.
    const projectId = projectIdOf(rule)
    if (projectId) base.push({ type: 'project', value: projectId })
    if (rule?.setNotes) base.push({ type: 'notes', value: rule.setNotes })
    return base
  }

  const [conditions, setConditions] = useState<ConditionDef[]>(() => conditionsForRule(editingRule))
  const [op, setOp] = useState<ConditionOp>(editingRule?.conditions.any ? 'or' : 'and')
  const [outputs, setOutputs] = useState<OutputAction[]>(() => outputsForRule(editingRule))
  const [priority, setPriority] = useState(editingRule?.priority ?? 50)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [addOutputOpen, setAddOutputOpen] = useState(false)
  const [confirmingConflict, setConfirmingConflict] = useState(false)
  const [confirmingApply, setConfirmingApply] = useState(false)
  const applyAfterSaveRef = useRef(false)
  const formRef = useRef<HTMLFormElement>(null)
  /** Set once the user has explicitly acknowledged a conflict and chosen to save anyway. */
  const confirmedConflictRef = useRef(false)
  /** Set once the user confirms this save also applies active rules to existing rows. */
  const confirmedApplyRef = useRef(false)
  /** Preserves the "apply after save" intent across the confirmation step. */
  const pendingApplyRef = useRef(false)
  // Revision this editor opened at — submitted as expectedUpdatedAt on save so
  // a stale edit can't overwrite a newer version saved elsewhere (e.g. MCP).
  const [baseUpdatedAt, setBaseUpdatedAt] = useState(() => updatedAtIso(editingRule?.updatedAt))
  const [staleConflict, setStaleConflict] = useState(false)
  const [staleDeleted, setStaleDeleted] = useState(false)
  const [reloadingRule, setReloadingRule] = useState(false)

  const usedTypes = new Set(outputs.map((o) => o.type))
  const availableToAdd = (['category', 'payee', 'project', 'notes'] as OutputActionType[])
    .filter((t) => !usedTypes.has(t))
  const hasProjectOutput = !!outputs.find((o) => o.type === 'project')?.value.trim()
  const hasOtherOutput = outputs.some((o) => o.type !== 'project' && (o.value.trim() || o.label?.trim()))

  function updateCondition(i: number, c: ConditionDef) {
    setConditions((prev) => prev.map((x, idx) => (idx === i ? c : x)))
  }

  function updateOutput(i: number, a: OutputAction) {
    setOutputs((prev) => prev.map((x, idx) => (idx === i ? a : x)))
  }

  // Resolve the current payee output to id + display name.
  function resolvePayee(): { payeeId: string | null; payeeName: string | null } {
    const payeeOutput = outputs.find((o) => o.type === 'payee')
    if (!payeeOutput) return { payeeId: null, payeeName: null }
    if (payeeOutput.value) {
      return { payeeId: payeeOutput.value, payeeName: payees.find((p) => p.id === payeeOutput.value)?.name ?? null }
    }
    const label = payeeOutput.label?.trim()
    return { payeeId: null, payeeName: label || null }
  }

  // Live conflict detection: run the candidate rule against the user's other rules.
  const liveConflicts = useMemo(() => {
    if (!allRules) return []
    const validDefs = conditions.filter((c) => c.value.trim() !== '')
    if (validDefs.length === 0) return []
    const defs = validDefs.map((c) => ({
      field: c.field,
      operator: c.operator,
      value: c.operator === 'oneOf' || c.operator === 'includes' || c.operator === 'excludes'
        ? c.value.split(',').map((s) => s.trim()).filter(Boolean)
        : AMOUNT_FIELDS.has(c.field) ? Number(c.value) : c.value,
    }))
    const categoryOutput = outputs.find((o) => o.type === 'category')?.value.trim() ?? ''
    const allCats = categoryGroups.flatMap((g) => g.categories)
    const matchedCat = allCats.find((c) => c.id === categoryOutput)
    const { payeeId } = resolvePayee()
    const candidate: UserRuleLike = {
      id: editingRule?.id ?? '(new)',
      name: '(this rule)',
      priority,
      isActive: true,
      conditions: op === 'or' ? { any: defs } : { all: defs },
      categoryId: matchedCat?.id ?? null,
      categoryName: matchedCat?.name ?? categoryOutput ?? null,
      payeeId,
      workspaceId: outputs.find((o) => o.type === 'project')?.value || null,
      setNotes: outputs.find((o) => o.type === 'notes')?.value.trim() || null,
    }
    const others = allRules.filter((r) => r.id !== editingRule?.id).map(userRuleToLike)
    return detectRuleConflicts([...others, candidate]).filter((c) => c.ruleId === candidate.id)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conditions, op, outputs, priority, allRules, categoryGroups, editingRule?.id])

  // If the user edits away the conflict while the confirmation panel is open,
  // dismiss it so we don't show a stale "conflicts with 0 rules" prompt.
  useEffect(() => {
    if (liveConflicts.length === 0) {
      setConfirmingConflict(false)
      confirmedConflictRef.current = false
    }
  }, [liveConflicts])

  // The manager refreshes `allRules` on focus/navigation; when the copy of
  // this rule there has a newer revision than the one this editor opened,
  // warn immediately (the open edits stay untouched until the user reloads).
  const latestKnownRule = editingRule?.id && allRules ? allRules.find((r) => r.id === editingRule.id) : undefined
  const latestKnownUpdatedAt = updatedAtIso(latestKnownRule?.updatedAt)
  const changedElsewhere = !!editingRule?.id && !!baseUpdatedAt && !!latestKnownUpdatedAt && latestKnownUpdatedAt !== baseUpdatedAt
  const showStaleWarning = staleConflict || changedElsewhere || staleDeleted

  async function reloadLatestRule() {
    if (!editingRule?.id || reloadingRule) return
    setReloadingRule(true)
    try {
      let latest = allRules?.find((r) => r.id === editingRule.id)
      if (!latest || updatedAtIso(latest.updatedAt) === baseUpdatedAt) {
        const res = await fetch('/api/rules')
        const json = await res.json().catch(() => null)
        if (!res.ok || !Array.isArray(json?.data)) throw new Error('Rule reload failed')
        latest = (json.data as UserRule[]).find((r) => r.id === editingRule.id)
      }
      if (!latest) {
        setStaleDeleted(true)
        setStaleConflict(false)
        return
      }
      // Explicit reload: discard the preserved edits and continue from the
      // latest stored version (and its revision for the next save).
      setConditions(conditionsForRule(latest))
      setOp(latest.conditions.any ? 'or' : 'and')
      setOutputs(outputsForRule(latest))
      setPriority(latest.priority ?? 50)
      setBaseUpdatedAt(updatedAtIso(latest.updatedAt))
      setStaleConflict(false)
      setStaleDeleted(false)
      setError(null)
      onRuleReloaded?.(latest)
    } catch {
      setError('Failed to reload the latest rule. Your edits are still here — try again.')
    } finally {
      setReloadingRule(false)
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    const validDefs = conditions.filter((c) => c.value.trim() !== '')
    const categoryOutput = outputs.find((o) => o.type === 'category')?.value.trim() ?? ''
    const payeeOutput = outputs.find((o) => o.type === 'payee')
    const payeeHasValue = !!(payeeOutput?.value || payeeOutput?.label?.trim())
    if (validDefs.length === 0) { setError('Add at least one condition.'); return }
    if (!categoryOutput && !payeeHasValue && !outputs.find((o) => o.type === 'project')?.value.trim()) {
      setError('Add at least one output action.'); return
    }

    // Conflict gate: when live conflicts are detected, require explicit
    // confirmation before saving. The first matching rule wins, so a
    // conflicting rule may silently never fire — the user must acknowledge.
    if (liveConflicts.length > 0 && !confirmedConflictRef.current) {
      pendingApplyRef.current = applyAfterSaveRef.current
      setConfirmingConflict(true)
      return
    }
    // Saving and applying also runs all active rules retroactively on
    // existing transactions (global, no per-row receipt). Require an explicit
    // confirmation; category-only rules leave business rows undecided.
    const shouldApplyNow = !!editingRule?.id || applyAfterSaveRef.current
    if (shouldApplyNow && !confirmedApplyRef.current) {
      setConfirmingConflict(false)
      setConfirmingApply(true)
      return
    }
    confirmedConflictRef.current = false
    confirmedApplyRef.current = false
    setConfirmingConflict(false)
    setConfirmingApply(false)

    setSaving(true)
    setError(null)

    const { payeeId, payeeName } = resolvePayee()
    const projectId = outputs.find((o) => o.type === 'project')?.value || null
    const setNotes  = outputs.find((o) => o.type === 'notes')?.value.trim() || null

    const allCats = categoryGroups.flatMap((g) => g.categories)
    const matchedCat = allCats.find((c) => c.id === categoryOutput)
    const categoryId = matchedCat?.id ?? null
    const categoryName = matchedCat?.name ?? categoryOutput

    const defs = validDefs.map((c) => ({
      field: c.field,
      operator: c.operator,
      value: c.operator === 'oneOf' || c.operator === 'includes' || c.operator === 'excludes'
        ? c.value.split(',').map((s) => s.trim()).filter(Boolean)
        : AMOUNT_FIELDS.has(c.field) ? Number(c.value) : c.value,
    }))

    const conditionsGroup = op === 'or' ? { any: defs } : { all: defs }
    const firstName = validDefs[0]
    const label = firstName.operator === 'oneOf' ? firstName.value.split(',')[0].trim() : firstName.value

    try {
      const isEdit = !!editingRule?.id
      const shouldApply = isEdit || applyAfterSaveRef.current

      if (onSaveOverride) {
        await onSaveOverride(shouldApply, { conditions: conditionsGroup, categoryId, categoryName, payeeId, payeeName, projectId })
        return
      }

      const url = isEdit ? `/api/rules/${editingRule!.id}` : '/api/rules'
      const method = isEdit ? 'PATCH' : 'POST'

      const ruleName = categoryName
        ? `${label} → ${categoryName}`
        : payeeName
          ? `${label} → ${payeeName}`
          : label

      const res = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          // Canonical projectId only — the server dual-accepts the legacy
          // workspaceId alias for older clients.
          name: ruleName, priority, conditions: conditionsGroup, categoryName, categoryId, payeeId, payeeName, projectId, setNotes,
          // Edits submit the revision the editor opened at; creates (and
          // revision-less rule shapes) omit it and save unconditionally.
          ...(isEdit && baseUpdatedAt ? { expectedUpdatedAt: baseUpdatedAt } : {}),
        }),
      })
      const json = await res.json().catch(() => null)
      if (res.status === 409 && json?.meta?.code === 'STALE_RULE') {
        // Preserve the open edits: don't call onSave/close — show the reload
        // affordance so the user can continue from the newer version.
        setStaleConflict(true)
        setError(null)
        return
      }
      if (isEdit && res.status === 404) {
        setStaleDeleted(true)
        setError(null)
        return
      }
      if (!res.ok || json?.error) { setError(json?.error ?? 'Failed to save rule'); return }
      onSave(json.data)
      if (shouldApply) {
        fetch('/api/rules/apply', { method: 'POST' })
          .then((r) => r.json().then((applyJson) => ({ ok: r.ok, applyJson })))
          .then(({ ok: applyOk, applyJson }) => {
            if (onApplyComplete) onApplyComplete(applyOk ? (applyJson.data ?? null) : null)
          })
          .catch(() => { if (onApplyComplete) onApplyComplete(null) })
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Network error')
    } finally {
      setSaving(false)
      applyAfterSaveRef.current = false
    }
  }

  return (
    <form ref={formRef} onSubmit={handleSubmit} className="rounded-lg border border-black/[0.1] bg-white overflow-hidden" data-testid="rule-editor">
      {/* Optional card header (e.g. suggestion metadata) */}
      {cardHeader}

      {/* When → Then */}
      <div className="flex gap-2 px-3 py-2 items-start">
        {/* WHEN */}
        <div className="flex-1 min-w-0">
          <p className="text-[10px] font-semibold uppercase tracking-[0.05em] text-[#0C447C] mb-1">When</p>
          <div className="space-y-1">
            {conditions.map((cond, i) => (
              <ConditionRow key={i} cond={cond} index={i} op={op} isOnly={conditions.length === 1}
                onChange={(c) => updateCondition(i, c)}
                onRemove={() => setConditions((prev) => prev.filter((_, idx) => idx !== i))}
                onToggleOp={() => setOp((prev) => prev === 'and' ? 'or' : 'and')}
                accounts={accounts} />
            ))}
          </div>
          <button type="button" onClick={() => setConditions((prev) => [...prev, defaultCondition()])}
            className="text-[11px] text-[#999] hover:text-[#555] mt-1 block">
            + add condition
          </button>
        </div>

        {/* Arrow */}
        <div className="flex items-center pt-[22px] shrink-0">
          <svg width="16" height="12" viewBox="0 0 20 14" fill="none">
            <path d="M12 1L18 7M18 7L12 13M18 7H2" stroke="#bbb" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
          </svg>
        </div>

        {/* THEN */}
        <div className="flex-1 min-w-0">
          <p className="text-[10px] font-semibold uppercase tracking-[0.05em] text-[#666] mb-1">Then</p>
          <div className="space-y-1">
            {outputs.map((action, i) => (
              <OutputRow key={action.type} action={action} projects={projects} payees={payees}
                categoryGroups={categoryGroups} onChange={(a) => updateOutput(i, a)}
                onRemove={() => setOutputs((prev) => prev.filter((_, idx) => idx !== i))}
                canRemove={outputs.length > 1}
                onPayeeCreated={onPayeeCreated} />
            ))}
          </div>
          {availableToAdd.length > 0 && (
            <div className="relative inline-block mt-1">
              <button type="button" onClick={() => setAddOutputOpen((v) => !v)}
                className="text-[11px] text-[#999] hover:text-[#555]">
                + add output
              </button>
              {addOutputOpen && (
                <div className="absolute left-0 top-5 z-10 rounded-lg border border-black/10 bg-white shadow-md min-w-[160px]">
                  {availableToAdd.map((t) => (
                    <button key={t} type="button"
                      onClick={() => { setOutputs((prev) => [...prev, { type: t, value: '' }]); setAddOutputOpen(false) }}
                      className="block w-full text-left px-3 py-1 text-[12px] hover:bg-muted">
                      {t === 'project' && assignment !== 'Assigned to' ? `Assign ${assignment.toLowerCase()}` : OUTPUT_TYPE_LABELS[t]}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Live preview */}
      <div className="px-3 pb-2">
        <LivePreview conditions={conditions} op={op} outputs={outputs} categoryGroups={categoryGroups} projects={projects} payees={payees} />
      </div>

      {!hasProjectOutput && hasOtherOutput && (
        <p className="mx-3 mb-2 rounded border border-amber-400 bg-amber-50 px-3 py-2 text-[11px] text-amber-900" role="status" data-testid="rule-assignment-warning">
          This rule does not set an assignment. It updates categories, payees or notes only; business rows with no destination stay
          undecided and excluded from business measures until assigned or given a file default.
        </p>
      )}

      {confirmingConflict ? (
        <div className="mx-3 mb-2 rounded-md border border-amber-400 bg-amber-50 px-3 py-2" role="alert" data-testid="rule-conflict-confirm">
          <p className="text-[11px] font-semibold text-amber-800 mb-0.5">
            ⚠ {liveConflicts.length === 1 ? 'This rule conflicts with an existing rule' : `This rule conflicts with ${liveConflicts.length} existing rules`}
          </p>
          <ul className="space-y-0.5 mb-1.5">
            {liveConflicts.slice(0, 3).map((c) => (
              <li key={`${c.kind}-${c.otherRuleId}`} className="text-[11px] text-amber-800/90 leading-snug">
                {c.explanation}
              </li>
            ))}
            {liveConflicts.length > 3 && (
              <li className="text-[11px] text-amber-800/70">…and {liveConflicts.length - 3} more</li>
            )}
          </ul>
          <p className="text-[11px] text-amber-800 mb-2">
            The first matching rule wins, so this rule may never fire. Save it anyway?
          </p>
          <div className="flex items-center gap-2">
            <button type="button"
              onClick={() => { applyAfterSaveRef.current = pendingApplyRef.current; confirmedConflictRef.current = true; formRef.current?.requestSubmit() }}
              className="rounded bg-amber-600 text-white px-3 py-1 text-[12px] font-medium hover:bg-amber-700">
              Save anyway
            </button>
            <button type="button"
              onClick={() => { setConfirmingConflict(false); confirmedConflictRef.current = false }}
              className="rounded border border-black/20 px-3 py-1 text-[12px] hover:bg-muted">
              Keep editing
            </button>
          </div>
        </div>
      ) : (
        <RuleConflictBanner conflicts={liveConflicts} />
      )}

      {confirmingApply && (
        <div className="mx-3 mb-2 rounded-md border border-amber-400 bg-amber-50 px-3 py-2" role="alert" data-testid="rule-apply-confirm">
          <p className="text-[11px] font-semibold text-amber-800 mb-0.5">Apply this rule and re-run all active rules?</p>
          <p className="text-[11px] text-amber-900 mb-2">
            Saving here also applies all active rules to existing transactions. That changes categories, payees or assignments
            on matching existing rows without per-row receipts. Category-only rules do not assign a project: business rows
            without a destination remain undecided and excluded from business measures.
          </p>
          <div className="flex items-center gap-2">
            <button type="button"
              onClick={() => { confirmedApplyRef.current = true; formRef.current?.requestSubmit() }}
              className="rounded bg-amber-700 px-3 py-1 text-[12px] font-medium text-white hover:bg-amber-800">
              Apply to existing transactions
            </button>
            <button type="button"
              onClick={() => { setConfirmingApply(false); confirmedApplyRef.current = false; confirmedConflictRef.current = false; applyAfterSaveRef.current = false }}
              className="rounded border border-black/20 px-3 py-1 text-[12px] hover:bg-muted">
              Cancel
            </button>
          </div>
        </div>
      )}

      {showStaleWarning && (
        <div className="mx-3 mb-2 rounded-md border border-amber-400 bg-amber-50 px-3 py-2" role="alert" data-testid="rule-stale-warning">
          <p className="text-[11px] font-semibold text-amber-800 mb-0.5">⚠ This rule changed elsewhere</p>
          <p className="text-[11px] text-amber-900 mb-2">
            {staleDeleted
              ? 'This rule was deleted. Your edits are still visible but can no longer be saved to this rule.'
              : 'Your edits are still here. Reloading will discard them and open the latest saved version.'}
          </p>
          <div className="flex items-center gap-2">
            {staleDeleted ? (
              <button type="button" onClick={onCancel}
                className="rounded border border-black/20 px-3 py-1 text-[12px] hover:bg-muted">
                Close editor
              </button>
            ) : (
              <>
                <button type="button" onClick={() => void reloadLatestRule()} disabled={reloadingRule}
                  className="rounded bg-amber-700 px-3 py-1 text-[12px] font-medium text-white hover:bg-amber-800 disabled:opacity-50">
                  {reloadingRule ? 'Reloading…' : 'Reload latest version'}
                </button>
                <button type="button" onClick={onCancel}
                  className="rounded border border-black/20 px-3 py-1 text-[12px] hover:bg-muted">
                  Discard edits &amp; close
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {error && <p className="text-xs text-red-600 px-3 pb-1.5" role="alert">{error}</p>}

      {/* Action bar */}
      <div className="flex items-center justify-between gap-2 px-3 py-1.5 border-t border-black/[0.07]">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="sr-only">Saving and applying also runs all active rules on existing transactions.</span>
          {(!editingRule || showSaveAndApply) && (
            <button type="submit" disabled={saving || confirmingConflict || confirmingApply}
              onClick={() => { applyAfterSaveRef.current = true }}
              className="rounded bg-[#085041] text-[#E1F5EE] px-3 py-1 text-[12px] font-medium disabled:opacity-50 hover:opacity-90">
              {saving ? 'Saving…' : (saveLabel ? `${saveLabel} & apply` : (editingRule?.id ? 'Update & apply' : 'Save & apply'))}
            </button>
          )}
          <button type="submit" disabled={saving || confirmingConflict || confirmingApply}
            onClick={() => { applyAfterSaveRef.current = false }}
            className="rounded border border-black/20 text-[#555] px-3 py-1 text-[12px] disabled:opacity-50 hover:bg-muted">
            {saving ? 'Saving…' : (saveLabel ?? (editingRule?.id ? 'Update & apply' : 'Save rule'))}
          </button>
          <button type="button" onClick={onCancel}
            className="text-[#999] px-2 py-1 text-[12px] hover:text-[#555]">
            {cancelLabel ?? 'Cancel'}
          </button>
        </div>
        <label className="flex items-center gap-1 text-[10px] text-[#999]">
          Priority
          <input type="number" min={1} max={99} value={priority}
            onChange={(e) => setPriority(Number(e.target.value))}
            className="w-9 text-center text-[11px] text-[#333] rounded border border-black/15 px-1 py-0.5" />
        </label>
      </div>
    </form>
  )
}
