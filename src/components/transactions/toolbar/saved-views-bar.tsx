'use client'

import React, { useMemo, useRef, useState } from 'react'
import type { Project } from '@/generated/prisma/client'
import { assignmentName } from '@/lib/assignments'
import { useAssignmentType } from '@/components/assignment-label'
import { PortalDropdown } from '@/components/ui/portal-dropdown'
import { usePortalOutsideClick } from '@/hooks/use-portal-outside-click'
import {
  MAX_TRANSACTION_VIEWS,
  MISSING_SCOPE_LABELS,
  summarizeTransactionView,
  transactionViewFiltersEqual,
  validateTransactionViewScope,
  type TransactionView,
  type TransactionViewFilters,
  type TransactionViewScope,
  type TransactionViewSummaryLabels,
} from '@/lib/transactions/saved-views'
import type { TransactionAccountOption } from '../transaction-account'
import type { CategoryGroup } from '@/components/rules/rule-editor'

interface Props {
  views: TransactionView[]
  /** URL-backed filters captured from the live table state (what a save would store). */
  currentFilters: TransactionViewFilters
  canSaveCurrent: boolean
  error: string | null
  notice: string | null
  saving: boolean
  deletingId: string | null
  scope: TransactionViewScope
  accounts: TransactionAccountOption[]
  projects: Project[]
  categoryGroups: CategoryGroup[]
  onApply: (view: TransactionView) => boolean
  onSave: (name: string) => Promise<boolean>
  onDelete: (view: TransactionView) => Promise<boolean>
}

/**
 * Streamlined saved-views control for the transactions toolbar (R1b):
 * one "Views" button opening an inline panel — apply/delete the saved
 * conditions, or name the current URL-backed filters to save them. No modal.
 * The panel renders through `PortalDropdown` so it can never be clipped.
 */
export function SavedViewsBar({
  views, currentFilters, canSaveCurrent, error, notice, saving, deletingId,
  scope, accounts, projects, categoryGroups, onApply, onSave, onDelete,
}: Props) {
  const wrapRef = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  const [name, setName] = useState('')
  const assignmentType = useAssignmentType()
  const unassignedLabel = assignmentType === 'personal' ? 'No project' : 'Unassigned'

  usePortalOutsideClick(wrapRef, () => setOpen(false), { enabled: open })

  const accountNames = useMemo(() => new Map(accounts.map((a) => [a.id, a.name])), [accounts])
  const projectNames = useMemo(
    () => new Map(projects.map((p) => [p.id, assignmentName(p)])),
    [projects],
  )
  const categoryNames = useMemo(() => {
    const map = new Map<string, string>()
    for (const group of categoryGroups) for (const category of group.categories) map.set(category.id, category.name)
    return map
  }, [categoryGroups])
  const groupNames = useMemo(() => new Map(categoryGroups.map((g) => [g.id, g.name])), [categoryGroups])

  function labelsFor(filters: TransactionViewFilters): TransactionViewSummaryLabels {
    return {
      account: filters.accountId ? accountNames.get(filters.accountId) : undefined,
      category: filters.categoryId ? categoryNames.get(filters.categoryId) : undefined,
      categoryGroup: filters.categoryGroupId ? groupNames.get(filters.categoryGroupId) : undefined,
      project: filters.projectId ? projectNames.get(filters.projectId) : undefined,
      unassignedLabel,
    }
  }

  const currentSummary = canSaveCurrent ? summarizeTransactionView(currentFilters, labelsFor(currentFilters)) : []
  const atCap = views.length >= MAX_TRANSACTION_VIEWS

  async function handleSave(e: React.FormEvent) {
    e.preventDefault()
    if (saving || !name.trim()) return
    if (await onSave(name)) setName('')
  }

  return (
    <div ref={wrapRef} className="relative">
      <button
        type="button"
        data-testid="saved-views-btn"
        aria-expanded={open}
        aria-label={views.length ? `Saved views (${views.length})` : 'Saved views'}
        onClick={() => setOpen((v) => !v)}
        className="rounded-lg border border-black/10 px-2.5 py-1.5 text-xs font-medium text-foreground hover:bg-muted/60 transition-colors"
      >
        Views{views.length > 0 ? ` (${views.length})` : ''}
      </button>
      <PortalDropdown anchorRef={wrapRef} open={open}>
        <div
          data-testid="saved-views-panel"
          role="region"
          aria-label="Saved views"
          className="w-80 max-w-[calc(100vw-2rem)] rounded-lg border border-black/10 bg-white p-3 shadow-lg"
        >
          <div className="flex items-baseline justify-between">
            <p className="text-xs font-semibold">Saved views</p>
            <p className="text-[10px] text-muted-foreground">{views.length}/{MAX_TRANSACTION_VIEWS}</p>
          </div>

          {views.length === 0 ? (
            <p className="mt-2 text-xs text-muted-foreground">No saved views yet.</p>
          ) : (
            <ul className="mt-2 space-y-1">
              {views.map((view) => {
                const checked = validateTransactionViewScope(view, scope)
                const missing = checked.ok ? null : checked.missing
                const isCurrent = transactionViewFiltersEqual(view.filters, currentFilters)
                const summary = summarizeTransactionView(view.filters, labelsFor(view.filters)).join(' · ')
                return (
                  <li key={view.id} className="flex items-start gap-1 rounded-md hover:bg-muted/60">
                    <button
                      type="button"
                      data-testid={`saved-view-apply-${view.id}`}
                      disabled={!!missing}
                      title={missing ? 'This view references missing scope and cannot be applied' : undefined}
                      onClick={() => { if (onApply(view)) setOpen(false) }}
                      className="min-w-0 flex-1 px-2 py-1.5 text-left disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      <span className="block truncate text-xs font-medium">
                        {view.name}
                        {isCurrent && <span className="ml-1.5 rounded-full bg-muted px-1.5 py-px text-[9px] font-normal text-muted-foreground">current</span>}
                      </span>
                      {summary && <span className="block truncate text-[10px] text-muted-foreground">{summary}</span>}
                      {missing && (
                        <span data-testid={`saved-view-missing-${view.id}`} className="block text-[10px] text-destructive">
                          Missing {missing.map((kind) => MISSING_SCOPE_LABELS[kind]).join(', ')} — cannot be applied
                        </span>
                      )}
                    </button>
                    <button
                      type="button"
                      data-testid={`saved-view-delete-${view.id}`}
                      aria-label={`Delete view ${view.name}`}
                      disabled={deletingId === view.id}
                      onClick={() => { void onDelete(view) }}
                      className="shrink-0 rounded px-1.5 py-1 text-xs text-muted-foreground hover:text-destructive disabled:opacity-40"
                    >
                      {deletingId === view.id ? '…' : 'Delete'}
                    </button>
                  </li>
                )
              })}
            </ul>
          )}

          <div className="mt-3 border-t border-black/5 pt-3">
            <p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Save current filters</p>
            {currentSummary.length > 0 ? (
              <p className="mt-1 text-[11px] text-muted-foreground">Current: {currentSummary.join(' · ')}</p>
            ) : (
              <p className="mt-1 text-[11px] text-muted-foreground">
                Apply an account, category, group, project, or date filter first — only those conditions are saved.
              </p>
            )}
            <form onSubmit={handleSave} className="mt-2 flex items-center gap-1.5">
              <input
                data-testid="saved-view-name-input"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Last month · Unassigned"
                aria-label="Name for the saved view"
                maxLength={60}
                className="min-w-0 flex-1 rounded-md border border-black/15 px-2 py-1.5 text-xs focus:outline-none focus:ring-1 focus:ring-[#534AB7]/30"
              />
              <button
                type="submit"
                data-testid="saved-view-save-btn"
                disabled={saving || atCap || !canSaveCurrent || !name.trim()}
                className="shrink-0 rounded-md bg-[#3C3489] px-2.5 py-1.5 text-xs font-medium text-[#EEEDFE] hover:bg-[#2d2770] disabled:opacity-40"
              >
                {saving ? 'Saving…' : 'Save view'}
              </button>
            </form>
            {atCap && (
              <p className="mt-1 text-[11px] text-muted-foreground">Maximum of {MAX_TRANSACTION_VIEWS} views — delete one to save another.</p>
            )}
            {error && (
              <p role="alert" data-testid="saved-views-error" className="mt-2 text-[11px] text-destructive">{error}</p>
            )}
            {!error && notice && (
              <p data-testid="saved-views-notice" className="mt-2 text-[11px] text-muted-foreground">{notice}</p>
            )}
          </div>
        </div>
      </PortalDropdown>
    </div>
  )
}
