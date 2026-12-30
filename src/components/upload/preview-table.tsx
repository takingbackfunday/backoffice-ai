'use client'

import type { PreviewRow } from '@/types'
import { useState } from 'react'
import { isBusiness, type AssignmentProject } from '@/lib/assignments'
import type { BusinessType } from '@/lib/business-type'
import { AssignmentOptions } from '@/components/assignment-options'
import { assignmentLabel } from '@/lib/terminology'
import { previewAssignmentChoice, selectedForImport, undecidedImportCount } from '@/lib/import-preview'

export function PreviewTable({
  rows,
  loading,
  projects, businessType, onEdit, disabled, defaults = {},
}: {
  rows: PreviewRow[]
  loading: boolean
  projects: AssignmentProject[]
  businessType: BusinessType | null
  onEdit: (index: number, patch: Partial<PreviewRow>) => void
  disabled: boolean
  defaults?: Record<number, string>
}) {
  const [limit, setLimit] = useState(100)
  const label = assignmentLabel(businessType, projects)
  const overlaps = rows.filter(r => r.overlapWarning).length
  const undecidedCount = undecidedImportCount(rows, businessType, defaults)
  return (
    <div className="overflow-x-auto rounded-lg border">
      {overlaps > 0 && <p className="bg-amber-50 p-3 text-sm text-amber-950" role="status">
        Possible repeats: {overlaps}. These match other rows on date, amount and description.
        They’re skipped unless you select Include.
      </p>}
      {undecidedCount > 0 && <p className="bg-amber-50 p-3 text-sm text-amber-950" role="status">
        {undecidedCount} {undecidedCount === 1 ? 'row has' : 'rows have'} no assignment yet. Business rows without a destination
        stay undecided and are excluded from business measures until you assign them in Review or Transactions.
      </p>}
      <table className="w-full text-xs" aria-label="Transaction preview" data-testid="preview-table">
        <thead className="bg-muted text-xs uppercase tracking-wide">
          <tr>
            <th className="px-3 py-2 text-left font-medium whitespace-nowrap">Date</th>
            <th className="px-3 py-2 text-left font-medium">Description</th>
            <th className="px-3 py-2 text-left font-medium">Notes</th>
            <th className="px-3 py-2 text-right font-medium whitespace-nowrap">Amount</th>
            <th className="px-3 py-2 text-left font-medium">Payee</th>
            <th className="px-3 py-2 text-left font-medium">Category</th>
            <th className="px-3 py-2 text-left font-medium">{label}</th>
            <th className="px-3 py-2 text-left font-medium">Status</th>
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 && !loading ? (
            <tr>
              <td colSpan={8} className="px-3 py-8 text-center text-muted-foreground">
                Preview will appear here.
              </td>
            </tr>
          ) : (
            rows.slice(0, limit).map((row, i) => {
              const fallback = defaults[row.fileIndex ?? 0]
              const choice = previewAssignmentChoice(row, defaults)
              return (
              <tr
                key={`${i}-${row.duplicateHash}`}
                className={`border-t ${row.isDuplicate ? 'opacity-40' : ''}`}
                data-testid={`preview-row-${row.isDuplicate ? 'duplicate' : 'new'}`}
              >
                <td className="px-3 py-1.5 whitespace-nowrap text-muted-foreground">
                  {new Date(row.date).toLocaleDateString(undefined, { timeZone: 'UTC' })}
                </td>
                <td className="px-3 py-1.5 max-w-[180px]">
                  <span className="block truncate">{row.description}</span>
                  {row.fileIndex !== undefined && <span>File {row.fileIndex + 1}</span>}
                </td>
                <td className="px-3 py-1.5 max-w-[120px] text-muted-foreground">
                  <span className="block truncate">{row.notes ?? '—'}</span>
                </td>
                <td className={`px-3 py-1.5 text-right font-mono ${row.amount >= 0 ? 'text-green-600' : 'text-red-600'}`}>
                  {row.amount >= 0 ? '+' : ''}{row.amount.toFixed(2)}
                </td>
                <td className="px-3 py-1.5 text-muted-foreground">
                  {row.payeeId
                    ? <span className="text-green-700">{row.suggestedPayeeName ?? 'Matched Payee'}</span>
                    : <span>—</span>}
                </td>
                <td className="px-3 py-1.5">
                  {row.suggestedCategory ? (
                    <span
                      className={`rounded-full px-2 py-0.5 ${
                        row.suggestionConfidence === 'high'
                          ? 'bg-blue-100 text-blue-700'
                          : 'bg-amber-100 text-amber-700'
                      }`}
                      title={row.suggestionConfidence === 'medium' ? 'Review suggested' : undefined}
                    >
                      {row.suggestedCategory}
                    </span>
                  ) : (
                    <span className="text-muted-foreground">—</span>
                  )}
                </td>
                <td className="px-3 py-1.5">
                  {row.isDuplicate || row.locked ? '—' : <><select aria-label={`${label}, row ${i + 1}`}
                    className="max-w-44 min-h-11 text-sm rounded border p-1" disabled={disabled}
                    value={choice ?? ''}
                    onChange={e => onEdit(i, { projectId: e.target.value || null })}>
                    <AssignmentOptions businessType={businessType} projects={projects}
                      value={choice} />
                  </select>
                  <span className="block text-muted-foreground">{row.projectId !== undefined
                    ? <>Your choice · <button type="button" className="underline" disabled={disabled}
                        onClick={() => onEdit(i, { projectId: undefined })}>Reset</button></>
                    : row.suggestedProjectId ? 'From rule' : fallback ? 'File default'
                      : isBusiness(businessType) ? 'No assignment — undecided' : 'No default'}</span></>}
                </td>
                <td className="px-3 py-1.5">
                  {row.locked ? 'Locked — skipped' : row.overlapWarning ? <label className="flex items-center gap-1">
                    <input type="checkbox" checked={!!row.includeOverlap} disabled={disabled}
                      aria-label={`Include possible repeat, row ${i + 1}`}
                      onChange={e => onEdit(i, { includeOverlap: e.target.checked })} />
                    Include
                  </label> :
                  row.isDuplicate
                    ? <span className="text-muted-foreground">duplicate</span>
                    : <span className="text-green-600">new</span>}
                </td>
              </tr>
            )})
          )}
        </tbody>
      </table>
      {rows.length > limit && (
        <p className="px-3 py-2 text-xs text-muted-foreground" data-testid="preview-truncated">
          Showing first {limit} of {rows.length} rows.{' '}
          <button type="button" className="underline" onClick={() => setLimit(n => n + 100)}>Show more</button>
        </p>
      )}
    </div>
  )
}

export function previewNewCount(rows: PreviewRow[]): number {
  return rows.filter(selectedForImport).length
}
