'use client'

import { Check } from 'lucide-react'
import { money, toDisplay } from '@/lib/money'
import {
  formatTxDate,
  displayAmountString,
  matchingSplit,
  workspaceBadgeLabel,
  type TxForPicker,
} from './hooks/from-transactions-helpers'

interface TxRowProps {
  tx: TxForPicker
  projectId: string
  selected: boolean
  tagging: boolean
  pendingTag: boolean
  showTagButton: boolean
  onToggle: () => void
  onTag: () => void
}

export function TxRow({ tx, projectId, selected, tagging, pendingTag, showTagButton, onToggle, onTag }: TxRowProps) {
  const split = matchingSplit(tx, projectId)
  const isTaggedToProject = !!split || tx.workspace?.id === projectId
  const isSplitUnassigned = tx.splits.length > 0 && !split && tx.workspace?.id !== projectId
  const badgeLabel = workspaceBadgeLabel(tx)
  const amount = toDisplay(money(displayAmountString(tx, projectId)).abs())
  const fmt = new Intl.NumberFormat('en-US', { style: 'currency', currency: tx.account.currency ?? 'USD' })
  const categoryName = split?.category?.name ?? tx.categoryRef?.name ?? tx.category

  return (
    <div
      className={`flex items-center gap-3 px-3 py-2.5 text-xs transition-colors hover:bg-muted/40 cursor-pointer ${selected ? 'bg-blue-50' : ''}`}
      onClick={() => onToggle()}
      role="button"
      tabIndex={0}
      aria-pressed={selected}
      aria-label={`${tx.description}, ${fmt.format(amount)}${selected ? ', selected' : ''}`}
      onKeyDown={e => {
        if (e.target !== e.currentTarget) return
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onToggle() }
      }}
    >
      <input
        type="checkbox"
        checked={selected}
        onClick={e => e.stopPropagation()}
        onChange={onToggle}
        className="shrink-0"
        aria-label={`Select ${tx.description}`}
      />
      <div className="w-20 shrink-0 text-muted-foreground whitespace-nowrap">{formatTxDate(tx.date)}</div>
      <div className="flex-1 min-w-0">
        <div className="truncate font-medium text-foreground">{tx.description}</div>
        <div className="truncate text-muted-foreground text-[11px]">
          {[tx.payee?.name, categoryName, tx.account.name, tx.receipts.length ? '🧾 receipt' : null]
            .filter(Boolean)
            .join(' · ')}
        </div>
        {tx.notes && <div className="truncate text-muted-foreground text-[11px]" title={tx.notes}>{tx.notes}</div>}
      </div>
      <div className="w-24 shrink-0 text-right tabular-nums font-medium">{fmt.format(amount)}</div>
      <div className="w-32 shrink-0 flex justify-end">
        {isTaggedToProject ? (
          <span className="inline-flex items-center gap-1 text-[10px] px-2 py-0.5 rounded-full bg-green-100 text-green-800 font-medium">
            <Check className="w-3 h-3" />
            {badgeLabel ?? (split?.workspace?.name ?? 'Project')}
          </span>
        ) : isSplitUnassigned ? (
          <span className="text-[10px] px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 font-medium" title="Split across projects — edit via the split editor">
            Split
          </span>
        ) : tx.workspace ? (
          <span className="flex items-center gap-1.5">
            <span className="text-[10px] text-muted-foreground truncate max-w-[72px]" title={tx.workspace.name}>
              {tx.workspace.name}
            </span>
            {showTagButton && (
              <button
                type="button"
                onClick={e => { e.stopPropagation(); onTag() }}
                disabled={tagging}
                className="text-[10px] px-2 py-1 rounded-lg border border-violet-200 bg-violet-50 text-violet-800 hover:bg-violet-100 disabled:opacity-50 transition-colors"
              >
                {pendingTag ? 'Will reassign' : 'Reassign'}
              </button>
            )}
          </span>
        ) : showTagButton ? (
          <button
            type="button"
            onClick={e => { e.stopPropagation(); onTag() }}
            disabled={tagging}
            className="text-[10px] px-2 py-1 rounded-lg border border-violet-200 bg-violet-50 text-violet-800 hover:bg-violet-100 disabled:opacity-50 transition-colors"
          >
            {tagging ? '…' : pendingTag ? 'Will tag ✓' : 'Tag to project'}
          </button>
        ) : null}
      </div>
    </div>
  )
}
