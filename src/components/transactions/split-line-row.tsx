'use client'

import { useAssignmentLabel, useAssignmentType } from '@/components/assignment-label'
import { AssignmentOptions } from '@/components/assignment-options'
import React from 'react'
import type { Workspace } from '@/generated/prisma/client'
import type { CategoryGroup } from '@/components/rules/rule-types'

export interface SplitLineDraft {
  key: string
  /** Server split id when the line already exists; null for new lines. */
  id: string | null
  /** Signed decimal string exactly as typed; parsed to cents on save. */
  amount: string
  categoryId: string | null
  workspaceId: string | null
  debtId: string | null
  notes: string
  error?: string | null
}

const inputClass = 'rounded border border-black/10 bg-white px-1.5 py-1 text-xs outline-none focus:ring-1 focus:ring-indigo-400'

/**
 * One editable split line. Picks show owner-facing names; the raw stored id is
 * the option value and appears only as a `title` attribute (display convention).
 */
export function SplitLineRow({
  line,
  index,
  groups,
  projects,
  debts,
  onChange,
  onRemove,
  canRemove,
}: {
  line: SplitLineDraft
  index: number
  groups: CategoryGroup[]
  projects: Workspace[]
  debts: { id: string; label: string }[]
  onChange: (patch: Partial<SplitLineDraft>) => void
  onRemove: () => void
  canRemove: boolean
}) {
  const assignment = useAssignmentLabel()
  const businessType = useAssignmentType()
  return (
    <div className="space-y-1.5 rounded-lg border border-black/10 p-2" data-testid={`split-line-${index}`}>
      <div className="flex items-center gap-2">
        <input
          type="text"
          inputMode="decimal"
          value={line.amount}
          onChange={(e) => onChange({ amount: e.target.value, error: null })}
          placeholder="0.00"
          aria-label={`Split line ${index + 1} amount`}
          autoComplete="off"
          className={`${inputClass} w-28 shrink-0 text-right font-mono ${line.error ? 'border-red-400' : ''}`}
        />
        <select
          value={line.categoryId ?? ''}
          onChange={(e) => onChange({ categoryId: e.target.value || null })}
          aria-label={`Split line ${index + 1} category`}
          title={line.categoryId ?? undefined}
          className={`${inputClass} min-w-0 flex-1`}
        >
          <option value="">— No category —</option>
          {groups.map((group) => (
            <optgroup key={group.id} label={group.name}>
              {group.categories.map((category) => (
                <option key={category.id} value={category.id}>{category.name}</option>
              ))}
            </optgroup>
          ))}
        </select>
        <select
          value={line.workspaceId ?? ''}
          onChange={(e) => onChange({ workspaceId: e.target.value || null })}
          aria-label={`Split line ${index + 1}: ${assignment}`}
          title={line.workspaceId ?? undefined}
          className={`${inputClass} min-w-0 flex-1`}
        >
          <AssignmentOptions businessType={businessType} projects={projects} value={line.workspaceId} />
        </select>
        <button
          type="button"
          onClick={onRemove}
          disabled={!canRemove}
          aria-label={`Remove line ${index + 1}`}
          title={canRemove ? 'Remove this line' : 'At least one line is required'}
          className="shrink-0 rounded px-1.5 py-0.5 text-xs text-muted-foreground hover:text-destructive disabled:opacity-30"
        >
          ✕
        </button>
      </div>
      <div className="flex items-center gap-2">
        <select
          value={line.debtId ?? ''}
          onChange={(e) => onChange({ debtId: e.target.value || null })}
          aria-label={`Split line ${index + 1} debt`}
          title={line.debtId ?? undefined}
          className={`${inputClass} w-44 shrink-0`}
        >
          <option value="">— No debt —</option>
          {debts.map((debt) => (
            <option key={debt.id} value={debt.id}>{debt.label}</option>
          ))}
        </select>
        <input
          type="text"
          value={line.notes}
          onChange={(e) => onChange({ notes: e.target.value })}
          placeholder="Notes (optional)"
          aria-label={`Split line ${index + 1} notes`}
          className={`${inputClass} min-w-0 flex-1`}
        />
      </div>
      {line.error && <p className="text-[11px] text-destructive">{line.error}</p>}
    </div>
  )
}
