'use client'

import { useAssignmentType } from '@/components/assignment-label'
import { isBusiness } from '@/lib/assignments'

import React, { useCallback, useEffect, useMemo, useState } from 'react'
import type { Project } from '@/generated/prisma/client'
import type { TransactionWithRelations } from '@/types'
import type { CategoryGroup } from '@/components/rules/rule-types'
import { centsToString, parseCents } from '@/lib/tax-close/types'
import { SplitLineRow, type SplitLineDraft } from './split-line-row'
import { pickProjectId } from './transaction-project'

type SplitStateSplit = {
  id: string; lineId: string; amountCents: number
  categoryId: string | null
  /** Canonical; legacy `workspaceId` mirror may also be present on GET/PUT payloads. */
  projectId: string | null; workspaceId?: string | null
  debtId: string | null
  sortOrder: number; notes: string | null
}

type SplitState = {
  transactionId: string; amountCents: number; currency: string; splitRevision: number
  splits: SplitStateSplit[]
}

function newLineDraft(state: SplitState, overrides: Partial<SplitLineDraft> = {}): SplitLineDraft {
  return {
    key: crypto.randomUUID(),
    id: null,
    amount: '',
    categoryId: null,
    projectId: null,
    debtId: null,
    notes: '',
    ...overrides,
  }
}

/** Current server state → editor drafts. An unsplit row seeds two lines. */
function draftFromState(state: SplitState): SplitLineDraft[] {
  if (state.splits.length === 0) {
    return [
      newLineDraft(state, { amount: centsToString(state.amountCents) }),
      newLineDraft(state),
    ]
  }
  return state.splits.map((split) => ({
    key: split.id,
    id: split.id,
    amount: centsToString(split.amountCents),
    categoryId: split.categoryId,
    // Canonical present (incl. null) wins; legacy mirror only fills an absent key.
    projectId: pickProjectId(split) ?? null,
    debtId: split.debtId,
    notes: split.notes ?? '',
  }))
}

/**
 * Split drawer for `/transactions` (SDD §3.9). Rendered only when
 * `LEDGER_SPLITS_ENABLED=1`; everything it saves goes through the one split
 * service, so the CAS, lock, ownership and Σ guarantees are the same as MCP.
 */
export function SplitDrawer({
  row,
  projects,
  categoryGroups,
  onClose,
  onSaved,
}: {
  row: TransactionWithRelations
  projects: Project[]
  categoryGroups: CategoryGroup[]
  onClose: () => void
  onSaved: () => void
}) {
  const [state, setState] = useState<SplitState | null>(null)
  const [lines, setLines] = useState<SplitLineDraft[]>([])
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [removing, setRemoving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [conflict, setConflict] = useState(false)
  const [survivorId, setSurvivorId] = useState<string | null>(null)
  const [debts, setDebts] = useState<{ id: string; label: string }[]>([])

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    setConflict(false)
    try {
      const response = await fetch(`/api/transactions/${row.id}/splits`)
      const json = await response.json()
      if (json.error) {
        setError(json.error)
        return
      }
      const data = json.data as SplitState
      setState(data)
      setLines(draftFromState(data))
      setSurvivorId(data.splits.length === 1 ? data.splits[0].id : null)
    } catch {
      setError('Failed to load split lines.')
    } finally {
      setLoading(false)
    }
  }, [row.id])

  useEffect(() => { void load() }, [load])

  useEffect(() => {
    let cancelled = false
    fetch('/api/finance/debts').then((r) => r.json())
      .then((j) => {
        if (!cancelled && !j.error && Array.isArray(j.data)) {
          setDebts(j.data.map((debt: { id: string; creditor: string }) => ({ id: debt.id, label: debt.creditor })))
        }
      })
      .catch(() => {})
    return () => { cancelled = true }
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose])

  const parsedCents = useMemo(() => lines.map((line) => {
    const trimmed = line.amount.trim()
    if (trimmed === '') return null
    try { return parseCents(trimmed) } catch { return null }
  }), [lines])
  const totalCents = parsedCents.every((value) => value !== null)
    ? (parsedCents as number[]).reduce((sum, value) => sum + value, 0)
    : null
  const differenceCents = state && totalCents !== null ? state.amountCents - totalCents : null
  const business = isBusiness(useAssignmentType())
  const portions = { business: 0, personal: 0, unassigned: 0, unavailable: 0 }
  if (business) lines.forEach((line, i) => {
    const role = projects.find(p => p.id === line.projectId)?.accountingRole
    const key = line.projectId && !role ? 'unavailable' :
      role === 'PERSONAL' ? 'personal' : !role || role === 'UNATTRIBUTED' ? 'unassigned' : 'business'
    portions[key] += parsedCents[i] ?? 0
  })

  function patchLine(key: string, patch: Partial<SplitLineDraft>) {
    setLines((prev) => prev.map((line) => (line.key === key ? { ...line, ...patch } : line)))
  }

  function addLine() {
    if (!state || lines.length >= 50) return
    setLines((prev) => [...prev, newLineDraft(state)])
  }

  function removeLine(key: string) {
    setLines((prev) => (prev.length <= 1 ? prev : prev.filter((line) => line.key !== key)))
  }

  /** Map a server refusal to the right banner: conflict needs a reload prompt. */
  function handleRefusal(json: { error?: string | null; meta?: { code?: string } }) {
    if (json.meta?.code === 'SPLIT_REVISION_CONFLICT') setConflict(true)
    setError(json.error ?? 'The write was refused.')
  }

  async function saveSplit() {
    if (!state || saving) return
    const cents: number[] = []
    const validated = lines.map((line) => {
      const trimmed = line.amount.trim()
      if (trimmed === '') return { ...line, error: 'Enter an amount.' }
      try {
        const value = parseCents(trimmed)
        if (value === 0) return { ...line, error: 'Each line must be non-zero.' }
        cents.push(value)
        return { ...line, error: null }
      } catch {
        return { ...line, error: 'Use a signed decimal like -200.00.' }
      }
    })
    if (validated.some((line) => line.error)) {
      setLines(validated)
      setError('Fix the highlighted lines first.')
      return
    }
    if (validated.length < 1 || validated.length > 50) {
      setError('A split has between 1 and 50 lines.')
      return
    }
    if (validated.length === 1 && state.splits.length === 0) {
      setError('Add a second line to create a split; a single line only removes an existing split.')
      return
    }
    const total = cents.reduce((sum, value) => sum + value, 0)
    if (total !== state.amountCents) {
      setError(`The lines must sum to ${centsToString(state.amountCents)} ${state.currency} exactly (currently off by ${centsToString(state.amountCents - total)}).`)
      return
    }
    setSaving(true)
    setError(null)
    setNotice(null)
    try {
      const response = await fetch(`/api/transactions/${row.id}/splits`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          expectedSplitRevision: state.splitRevision,
          idempotencyKey: crypto.randomUUID(),
          lines: validated.map((line, index) => ({
            amountCents: cents[index],
            categoryId: line.categoryId,
            projectId: line.projectId,
            debtId: line.debtId,
            notes: line.notes.trim() === '' ? null : line.notes.trim(),
          })),
        }),
      })
      const json = await response.json()
      if (json.error) { handleRefusal(json); return }
      const data = json.data as SplitState
      setState(data)
      setLines(draftFromState(data))
      setSurvivorId(data.splits.length === 1 ? data.splits[0].id : null)
      setConflict(false)
      setNotice(data.splits.length === 0 ? 'Split removed — the line now carries the transaction’s category and assignment.' : 'Split saved.')
      onSaved()
    } catch {
      setError('Failed to save split lines.')
    } finally {
      setSaving(false)
    }
  }

  async function removeSplit() {
    if (!state || removing || state.splits.length === 0) return
    const survivor = survivorId ? state.splits.find((split) => split.id === survivorId) : state.splits.length === 1 ? state.splits[0] : undefined
    if (!survivor) {
      setError('Choose the line to keep; it must equal the transaction amount.')
      return
    }
    if (survivor.amountCents !== state.amountCents) {
      setError(`The surviving line must equal the transaction amount (${centsToString(state.amountCents)} ${state.currency}); this line is ${centsToString(survivor.amountCents)}. Reduce to a single line equal to the amount and save to remove the split.`)
      return
    }
    setRemoving(true)
    setError(null)
    setNotice(null)
    try {
      const params = new URLSearchParams({ expectedSplitRevision: String(state.splitRevision) })
      if (state.splits.length > 1) params.set('keepLineId', survivor.id)
      const response = await fetch(`/api/transactions/${row.id}/splits?${params}`, { method: 'DELETE' })
      const json = await response.json()
      if (json.error) { handleRefusal(json); return }
      const data = json.data as SplitState
      setState(data)
      setLines(draftFromState(data))
      setSurvivorId(null)
      setConflict(false)
      setNotice('Split removed — the kept line now carries the transaction\u2019s category and assignment.')
      onSaved()
    } catch {
      setError('Failed to remove the split.')
    } finally {
      setRemoving(false)
    }
  }

  const survivor = state && survivorId ? state.splits.find((split) => split.id === survivorId) : null

  return (
    <div className="fixed inset-0 z-50 flex justify-end" role="dialog" aria-modal="true" aria-label="Transaction split editor" data-testid="split-drawer">
      <button type="button" aria-label="Close split editor" onClick={onClose} className="absolute inset-0 bg-black/40" />
      <div className="relative flex h-full w-full max-w-2xl flex-col border-l border-black/10 bg-background shadow-2xl">
        <div className="flex items-start gap-3 border-b border-black/10 px-4 py-3">
          <div className="min-w-0 flex-1">
            <h2 className="text-sm font-semibold">Split transaction</h2>
            <p className="truncate text-xs text-muted-foreground" title={row.id}>
              {row.description} · {row.account.name} · {new Date(row.date).toLocaleDateString(undefined, { timeZone: 'UTC' })}
            </p>
          </div>
          <div className="text-right">
            <p className="font-mono text-sm">{state ? `${centsToString(state.amountCents)} ${state.currency}` : '—'}</p>
            {state && <p className="text-[10px] text-muted-foreground">revision {state.splitRevision}</p>}
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded px-1 text-muted-foreground hover:text-foreground">✕</button>
        </div>

        <div className="flex-1 space-y-3 overflow-y-auto px-4 py-3">
          {loading && <p className="text-sm text-muted-foreground" aria-live="polite">Loading split lines…</p>}

          {!loading && !state && error && (
            <div className="space-y-2">
              <p className="text-sm text-destructive">{error}</p>
              <button type="button" onClick={() => void load()} className="rounded border border-black/15 px-2.5 py-1 text-xs hover:bg-muted/40">Retry</button>
            </div>
          )}

          {!loading && state && (
            <>
              {conflict && (
                <div className="flex items-center gap-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-800" role="alert">
                  <span>The split changed elsewhere, so this save was refused. Reload to see the current lines.</span>
                  <button type="button" onClick={() => void load()} className="ml-auto rounded border border-amber-300 px-2 py-0.5 font-medium hover:bg-amber-100">Reload</button>
                </div>
              )}
              {notice && <p className="rounded-md border border-green-200 bg-green-50 px-3 py-2 text-xs text-green-800">{notice}</p>}
              {error && <p className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive" role="alert">{error}</p>}

              <div className="space-y-2">
                {lines.map((line, index) => (
                  <SplitLineRow
                    key={line.key}
                    line={line}
                    index={index}
                    groups={categoryGroups}
                    projects={projects}
                    debts={debts}
                    onChange={(patch) => patchLine(line.key, patch)}
                    onRemove={() => removeLine(line.key)}
                    canRemove={lines.length > 1}
                  />
                ))}
              </div>

              <button type="button" onClick={addLine} disabled={lines.length >= 50} className="rounded border border-black/15 px-2.5 py-1 text-xs hover:bg-muted/40 disabled:opacity-40">
                + Add line
              </button>

              {business && totalCents !== null && <p className="text-sm">
                Business {centsToString(portions.business)} · Personal {centsToString(portions.personal)} · Unassigned {centsToString(portions.unassigned)}
                {portions.unavailable !== 0 && ` · Unavailable assignment ${centsToString(portions.unavailable)}`} {state.currency}
              </p>}
              <div className="flex items-center justify-between rounded-md border border-black/10 bg-muted/20 px-3 py-2 text-sm">
                <span>Lines total: {totalCents !== null ? `${centsToString(totalCents)} ${state.currency}` : '—'}</span>
                <span className={differenceCents === 0 ? 'text-green-700' : 'text-muted-foreground'}>
                  {differenceCents === 0
                    ? 'Sums to the transaction amount exactly'
                    : differenceCents !== null
                      ? `Off by ${centsToString(differenceCents)}`
                      : 'Fill every line amount'}
                </span>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void saveSplit()}
                  disabled={saving || differenceCents !== 0}
                  className="rounded bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-700 disabled:opacity-40"
                >
                  {saving ? 'Saving…' : 'Save split'}
                </button>
                <button
                  type="button"
                  onClick={() => { setLines(draftFromState(state)); setError(null); setNotice(null) }}
                  disabled={saving}
                  className="rounded border border-black/15 px-3 py-1.5 text-xs hover:bg-muted/40 disabled:opacity-40"
                >
                  Reset
                </button>
                <p className="ml-auto text-[10px] text-muted-foreground">2–50 non-zero lines, mixed signs allowed — or a single line equal to the amount to remove the split. Saving a split clears the transaction&apos;s own category and assignment.</p>
              </div>

              {state.splits.length > 0 && (
                <div className="space-y-2 border-t border-black/10 pt-3">
                  <h3 className="text-xs font-semibold">Remove split</h3>
                  <p className="text-[11px] text-muted-foreground">
                    The line you keep is promoted to the transaction and must equal its amount ({centsToString(state.amountCents)} {state.currency}).
                  </p>
                  {state.splits.length > 1 && (
                    <select
                      value={survivorId ?? ''}
                      onChange={(e) => setSurvivorId(e.target.value || null)}
                      aria-label="Line to keep when removing the split"
                      title={survivorId ?? undefined}
                      className="w-full rounded border border-black/10 bg-white px-2 py-1 text-xs outline-none focus:ring-1 focus:ring-indigo-400"
                    >
                      <option value="">— Choose the line to keep —</option>
                      {state.splits.map((split, index) => (
                        <option key={split.id} value={split.id}>
                          Line {index + 1}: {centsToString(split.amountCents)} — {categoryLabel(split.categoryId, categoryGroups)}
                        </option>
                      ))}
                    </select>
                  )}
                  {survivor && survivor.amountCents !== state.amountCents && (
                    <p className="text-[11px] text-amber-700">This line is {centsToString(survivor.amountCents)}; it must equal {centsToString(state.amountCents)} to be promoted. Reduce to a single line equal to the amount and save to remove the split.</p>
                  )}
                  <button
                    type="button"
                    onClick={() => void removeSplit()}
                    disabled={removing}
                    className="rounded border border-destructive/40 px-3 py-1.5 text-xs font-medium text-destructive hover:bg-destructive/10 disabled:opacity-40"
                  >
                    {removing ? 'Removing…' : 'Remove split'}
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  )
}

function categoryLabel(categoryId: string | null, groups: CategoryGroup[]) {
  if (!categoryId) return 'No category'
  for (const group of groups) {
    const match = group.categories.find((category) => category.id === categoryId)
    if (match) return match.name
  }
  return categoryId
}
