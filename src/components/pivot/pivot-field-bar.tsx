'use client'

import { useAssignmentLabel } from '@/components/assignment-label'
import { useState } from 'react'
import { FIELD_DEFINITIONS } from '@/lib/pivot/field-definitions'
import { FieldPill } from './field-pill'
import { DropZone } from './drop-zone'
import { PivotSortPanel } from './pivot-sort-panel'
import type { AggregationType, FieldDef, SortRule } from '@/lib/pivot/types'
import { cn } from '@/lib/utils'

interface PivotFieldBarProps {
  rows: string[]
  cols: string[]
  reportFilters: string[]
  filterValues: Record<string, string[]>
  onDrop: (key: string, from: string, to: string) => void
  onRemove: (key: string, from: string) => void
  onSetFilter: (key: string, values: string[]) => void
  onClearFilter: (key: string) => void
  uniqueValues: Record<string, string[]>
  sortRules: SortRule[]
  onSortRulesChange: (rules: SortRule[]) => void
  aggregation: AggregationType
  onAggregation: (v: AggregationType) => void
}

const FIELD_GROUP_ORDER = ['Time', 'Categories & Tax', 'Parties', 'Projects', 'Other']

export function PivotFieldBar({
  rows,
  cols,
  reportFilters,
  filterValues,
  onDrop,
  onRemove,
  onSetFilter,
  onClearFilter,
  uniqueValues,
  sortRules,
  onSortRulesChange,
  aggregation,
  onAggregation,
}: PivotFieldBarProps) {
  const assignment = useAssignmentLabel()
  const [fieldsOpen, setFieldsOpen] = useState(true)

  const usedKeys = new Set([...rows, ...cols, ...reportFilters])
  const fields = FIELD_DEFINITIONS.map(f => f.key === 'project' ? { ...f, label: assignment } : f)
  const availableFields = fields.filter(f => !usedKeys.has(f.key))

  const grouped: Record<string, FieldDef[]> = {}
  for (const f of availableFields) {
    if (!grouped[f.group]) grouped[f.group] = []
    grouped[f.group].push(f)
  }

  return (
    <div className="border-b bg-background">
      {/* Available Fields — collapsible accordion */}
      <div className="border-b">
        <button
          type="button"
          onClick={() => setFieldsOpen(v => !v)}
          className="w-full flex items-center justify-between px-4 py-2 hover:bg-muted/40 transition-colors"
        >
          <span className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">Fields</span>
          <svg
            className={cn('w-3.5 h-3.5 text-muted-foreground transition-transform duration-150', fieldsOpen ? 'rotate-180' : '')}
            fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2}
          >
            <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
          </svg>
        </button>

        {fieldsOpen && (
          <div className="px-4 pb-2 pt-1">
            {availableFields.length === 0 ? (
              <p className="text-xs text-muted-foreground italic">All fields in use</p>
            ) : (
              <div className="flex gap-4 overflow-x-auto">
                {FIELD_GROUP_ORDER.filter(g => grouped[g]?.length).map(groupName => (
                  <div key={groupName} className="flex flex-col gap-1 shrink-0">
                    <span className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">{groupName === 'Projects' ? 'Assignments' : groupName}</span>
                    <div className="flex flex-col gap-1">
                      {grouped[groupName].map(f => (
                        <FieldPill
                          key={f.key}
                          fieldKey={f.key}
                          label={f.label}
                          zone="available"
                          onDragStart={e => {
                            e.dataTransfer.setData('text/plain', JSON.stringify({ key: f.key, from: 'available' }))
                          }}
                        />
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Drop Zones */}
      <div className="px-3 py-2 flex gap-2 items-start">
        <div className="flex-1">
          <DropZone
            zone="rows"
            label="Rows"
            fields={rows}
            fieldDefs={fields}
            filterValues={filterValues}
            uniqueValues={uniqueValues}
            onDrop={(key, from) => onDrop(key, from, 'rows')}
            onRemove={key => onRemove(key, 'rows')}
            onFieldDragStart={() => {}}
            onFilter={onSetFilter}
            onClearFilter={onClearFilter}
          />
        </div>
        <div className="flex-1">
          <DropZone
            zone="cols"
            label="Columns"
            fields={cols}
            fieldDefs={fields}
            filterValues={filterValues}
            uniqueValues={uniqueValues}
            onDrop={(key, from) => onDrop(key, from, 'cols')}
            onRemove={key => onRemove(key, 'cols')}
            onFieldDragStart={() => {}}
            onFilter={onSetFilter}
            onClearFilter={onClearFilter}
          />
        </div>
        <div className="flex-1">
          <DropZone
            zone="reportFilters"
            label="Report Filters"
            fields={reportFilters}
            fieldDefs={fields}
            filterValues={filterValues}
            uniqueValues={uniqueValues}
            onDrop={(key, from) => onDrop(key, from, 'reportFilters')}
            onRemove={key => onRemove(key, 'reportFilters')}
            onFieldDragStart={() => {}}
            onFilter={onSetFilter}
            onClearFilter={onClearFilter}
          />
        </div>
        <div className="shrink-0 flex flex-col gap-1 pt-0">
          <span className="text-xs font-medium text-muted-foreground">Values</span>
          <select
            value={aggregation}
            onChange={e => onAggregation(e.target.value as AggregationType)}
            className="text-sm border rounded-md px-2 h-8 bg-background"
          >
            <option value="sum">Sum of Amount</option>
            <option value="count">Count</option>
            <option value="avg">Average</option>
            <option value="min">Min</option>
            <option value="max">Max</option>
          </select>
        </div>
        <div className="shrink-0 pt-5">
          <PivotSortPanel
            rows={rows}
            cols={cols}
            sortRules={sortRules}
            onSortRulesChange={onSortRulesChange}
          />
        </div>
      </div>
    </div>
  )
}
