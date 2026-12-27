'use client'

import { useState } from 'react'
import { Button } from '@/components/ui/button'
import type { ComparativePnl } from '@/lib/financial-statements/comparative-pnl'
import type { VarianceNote } from '@/lib/financial-statements/variance-notes'
import type { StatementSetHandle } from './hooks/use-statement-set'
import { formatCents, statementsApi } from './fmt'

const columns = { CURRENT: 'Current YTD', PRIOR_YTD: 'Prior YTD', PRIOR_FY: 'Prior full year', VARIANCE: 'YTD variance' }
const cell = (value: number | null) => value === null ? '—' : formatCents(value)

export function ComparativePnlTable({ comparison, handle }: { comparison: ComparativePnl; handle: StatementSetHandle }) {
  const hasYtd = comparison.columns.some(column => column.id === 'PRIOR_YTD')
  const hasFy = comparison.columns.some(column => column.id === 'PRIOR_FY')
  return <section className="space-y-3" aria-label="Comparative profit and loss">
    <h3 className="text-sm font-semibold">Comparative profit and loss</h3>
    <p className="text-xs text-muted-foreground">Amounts in {handle.set.currency}. Expense increases are positive. Coverage refers to selected-account ledger activity, not non-cash items.</p>
    <ul className="flex flex-wrap gap-3 text-xs">{comparison.columns.map(column => <li key={column.id} className="space-y-1 rounded border p-2">
      <p className="font-medium">{columns[column.id]} · {column.coverageStatus}</p>
      <p>{column.incomeStatement.from} to {column.incomeStatement.to} · Unclassified net {cell(column.unclassifiedCents)}</p>
      {column.unclassifiedCount !== undefined && column.unclassifiedCount > 0 && column.unclassifiedAbsCents !== undefined &&
        <p>Unclassified gross {cell(column.unclassifiedAbsCents)} across {column.unclassifiedCount} entries</p>}
      {column.coverageGaps.length > 0 && <details><summary>{column.coverageGaps.length} coverage gap(s)</summary>
        <ul>{column.coverageGaps.slice(0, 10).map(gap => <li key={gap.subjectKey}>{gap.message}</li>)}</ul>
      </details>}
    </li>)}</ul>
    <div className="overflow-x-auto rounded border" tabIndex={0} role="region" aria-label="Aligned comparative income statement">
      <table className="w-full text-xs tabular-nums">
        <thead><tr className="text-right [&>th]:p-2"><th scope="col" className="text-left">Line</th><th scope="col">Current YTD</th>
          {hasYtd && <><th scope="col">Prior YTD</th><th scope="col">Variance</th><th scope="col">Variance %</th></>}
          {hasFy && <th scope="col">Prior full year</th>}</tr></thead>
        <tbody>{comparison.lines.map(line => <tr className="border-t text-right [&>td]:p-2" key={line.key}>
          <th scope="row" className={`p-2 text-left ${line.kind === 'category' ? 'pl-6 font-normal' : 'font-semibold'}`}>{line.label}</th>
          <td>{cell(line.currentCents)}</td>
          {hasYtd && <><td>{cell(line.priorYtdCents)}</td><td>{cell(line.varianceCents)}</td><td>{line.variancePctBps === null ? '—' : `${(line.variancePctBps / 100).toFixed(2)}%`}</td></>}
          {hasFy && <td>{cell(line.priorFyCents)}</td>}
        </tr>)}</tbody>
      </table>
    </div>
    {comparison.issuedPrior && <p className="text-xs">Fresh prior full-year net income differs from issued revision {comparison.issuedPrior.revision} by {cell(comparison.issuedPrior.differenceCents)}.{comparison.issuedPrior.scopeDiffers && ' The issued scope or depreciation setting differs.'}</p>}
    <VarianceNoteEditor key={handle.set.updatedAt} handle={handle} comparison={comparison} />
  </section>
}

type Note = Pick<VarianceNote, 'lineKey' | 'column' | 'text'>
function VarianceNoteEditor({ handle, comparison }: { handle: StatementSetHandle; comparison: ComparativePnl }) {
  const [notes, setNotes] = useState<Note[]>(() => (handle.varianceNotes ?? []).map(({ lineKey, column, text }) => ({ lineKey, column, text })))
  const [lineKey, setLineKey] = useState('total:net-income')
  const [column, setColumn] = useState<Note['column']>('CURRENT')
  const [text, setText] = useState('')
  const [dirty, setDirty] = useState(false)
  const available = [...comparison.columns.map(item => item.id), ...(comparison.columns.some(item => item.id === 'PRIOR_YTD') ? ['VARIANCE' as const] : [])]

  function stage() {
    if (!text.trim()) return
    setNotes([...notes.filter(note => note.lineKey !== lineKey || note.column !== column), { lineKey, column, text: text.trim() }])
    setText(''); setDirty(true)
  }

  async function save() {
    try {
      await handle.run('save variance notes', () => statementsApi(`/api/finance/statements/${encodeURIComponent(handle.set.id)}/variance-notes`, {
        method: 'PUT', body: { expectedUpdatedAt: handle.set.updatedAt, notes },
      }))
      setDirty(false)
    } catch { /* The shared mutation helper displays the error. */ }
  }

  return <details className="space-y-2 text-xs"><summary className="cursor-pointer font-medium">Variance notes ({notes.length})</summary>
    <p className="text-muted-foreground">Saved notes print with the next snapshot. Earlier snapshots are unchanged.</p>
    <ul className="space-y-1">{notes.map(note => <li key={JSON.stringify([note.lineKey, note.column])}>
      {comparison.lines.find(line => line.key === note.lineKey)?.label ?? note.lineKey} · {columns[note.column]}: {note.text}{' '}
      <button type="button" className="underline" onClick={() => { setNotes(notes.filter(item => item !== note)); setDirty(true) }}>Remove</button>
    </li>)}</ul>
    <div className="flex flex-wrap gap-2">
      <label>Line <select className="rounded border bg-background p-1" value={lineKey} onChange={event => setLineKey(event.target.value)}>
        {comparison.lines.map(line => <option key={line.key} value={line.key}>{line.section} · {line.label}</option>)}
      </select></label>
      <label>Column <select className="rounded border bg-background p-1" value={column} onChange={event => setColumn(event.target.value as Note['column'])}>
        {available.map(id => <option key={id} value={id}>{columns[id]}</option>)}
      </select></label>
    </div>
    <label className="block">Note <textarea value={text} maxLength={500} onChange={event => setText(event.target.value)} className="block w-full rounded border p-2" /></label>
    <Button size="sm" type="button" variant="outline" disabled={!text.trim() || notes.length >= 100} onClick={stage}>Add or replace note</Button>{' '}
    <Button size="sm" type="button" disabled={!dirty || Boolean(handle.busy)} onClick={() => void save()}>Save variance notes</Button>
  </details>
}
