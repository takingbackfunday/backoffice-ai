'use client'

import React from 'react'

/**
 * Row affordance for the split drawer (only rendered when the flag is on):
 * "Split" on unsplit rows, "Split · N" when the row already has split lines.
 */
export function SplitAffordanceRow({ splitCount, onOpen }: { splitCount: number; onOpen: () => void }) {
  const hasSplits = splitCount > 0
  return (
    <button
      type="button"
      onClick={(e) => { e.stopPropagation(); onOpen() }}
      title={hasSplits
        ? `This transaction has ${splitCount} ledger lines — open to view or edit them`
        : 'Split this transaction into ledger lines with their own categories and projects'}
      className={hasSplits
        ? 'text-[10px] px-1.5 py-0.5 rounded-full border border-indigo-300 bg-indigo-50 text-indigo-700 font-medium hover:bg-indigo-100 transition-colors whitespace-nowrap'
        : 'text-[10px] px-1.5 py-0.5 rounded border border-black/10 text-muted-foreground hover:text-foreground hover:border-black/20 transition-colors whitespace-nowrap'}
    >
      {hasSplits ? `Split · ${splitCount}` : 'Split'}
    </button>
  )
}
