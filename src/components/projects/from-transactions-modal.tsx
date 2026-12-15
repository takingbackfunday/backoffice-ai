'use client'

import { useState, useEffect, useCallback, useMemo } from 'react'
import { Search, X } from 'lucide-react'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from '@/components/ui/dialog'
import { useFromTransactions } from './hooks/use-from-transactions'
import { uid, type LineItemInput } from './hooks/use-invoice-form'
import { money, sum, toDisplay } from '@/lib/money'
import {
  txToLineItem,
  checkCurrencies,
  displayAmountString,
} from './hooks/from-transactions-helpers'
import { TxRow } from './tx-row'

interface FromTransactionsModalProps {
  projectId: string
  projectName: string
  onClose: () => void
  /** Direct handoff (e.g. property invoices); defaults to the invoice-editor sessionStorage bridge. */
  onAddItems?: (items: LineItemInput[]) => void
  invoiceCurrency?: string
}

export function FromTransactionsModal({ projectId, projectName, onClose, onAddItems, invoiceCurrency }: FromTransactionsModalProps) {
  const [searchInput, setSearchInput] = useState('')
  const [markupPercent, setMarkupPercent] = useState('')
  const [adding, setAdding] = useState(false)
  const [addError, setAddError] = useState<string | null>(null)

  const picker = useFromTransactions({ projectId })
  const {
    tab, setTab, setSearch, amountMode, setAmountMode, dateFrom, setDateFrom, dateTo, setDateTo,
    accountId, setAccountId, categoryId, setCategoryId, accountOptions, categoryOptions,
    transactions, selectionCache, pendingTagIds, loading, loadingMore, error, setError,
    taggingIds, total, page, totalPages, loadMore, toggleSelection, selectAll, deselectAll,
    togglePendingTag, applyPendingTags, getSelectedTransactions,
  } = picker

  useEffect(() => {
    const timer = setTimeout(() => { setSearch(searchInput) }, 300)
    return () => { clearTimeout(timer) }
  }, [searchInput, setSearch])

  const selectedTransactions = useMemo(() => getSelectedTransactions(), [getSelectedTransactions])
  const selectedCount = selectionCache.size
  const visibleSelected = transactions.filter(t => selectionCache.has(t.id)).length
  const offScreenSelected = selectedCount - visibleSelected
  const currencyCheck = useMemo(
    () => checkCurrencies(selectedTransactions, invoiceCurrency),
    [selectedTransactions, invoiceCurrency],
  )
  const selectedTotalByCurrency = useMemo(() => {
    const totals = new Map<string, string[]>()
    for (const t of selectedTransactions) {
      const cur = (t.account.currency || 'USD').toUpperCase()
      totals.set(cur, [...(totals.get(cur) ?? []), displayAmountString(t, projectId)])
    }
    return [...totals.entries()].map(([cur, amounts]) => ({
      currency: cur,
      total: toDisplay(sum(amounts.map(a => money(a).abs()))),
    }))
  }, [selectedTransactions, projectId])

  const handleAddToInvoice = useCallback(async () => {
    const selected = getSelectedTransactions()
    if (selected.length === 0) {
      setAddError('No selected transactions to add — select at least one transaction first.')
      return
    }
    if (currencyCheck.blocked) {
      setAddError(currencyCheck.warning ?? 'Mixed currencies in selection.')
      return
    }
    setAdding(true)
    setAddError(null)
    try {
      const pendingForSelected = selected.filter(t => pendingTagIds.has(t.id)).map(t => t.id)
      if (pendingForSelected.length > 0) {
        const tagError = await applyPendingTags(pendingForSelected)
        if (tagError) {
          setAddError(`Could not tag all transactions (${tagError}). Nothing was added.`)
          return
        }
      }
      const fresh = getSelectedTransactions()
      const items: LineItemInput[] = fresh.map(tx => txToLineItem(tx, projectId, { markupPercent, id: uid() }))
      if (onAddItems) {
        onAddItems(items)
      } else {
        sessionStorage.setItem(
          'invoice-from-transactions',
          JSON.stringify({ projectId, ts: Date.now(), items }),
        )
        window.dispatchEvent(new CustomEvent('invoice-from-transactions-trigger'))
      }
      onClose()
    } finally {
      setAdding(false)
    }
  }, [getSelectedTransactions, currencyCheck, pendingTagIds, applyPendingTags, markupPercent, onAddItems, projectId, onClose])

  const hasActiveFilters = !!(searchInput.trim() || dateFrom || dateTo || accountId || categoryId || amountMode === 'expenses')
  const clearFilters = useCallback(() => {
    setSearchInput('')
    setSearch('')
    setDateFrom('')
    setDateTo('')
    setAccountId('')
    setCategoryId('')
    setAmountMode('all')
  }, [setSearch, setDateFrom, setDateTo, setAccountId, setCategoryId, setAmountMode])

  const displayError = addError ?? error
  const selectedSummary = selectedTotalByCurrency
    .map(({ currency, total: t }) => new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(t))
    .join(' + ')

  return (
    <Dialog open onOpenChange={open => { if (!open) onClose() }}>
      <DialogContent className="max-w-2xl max-h-[90vh] flex flex-col">
        {picker.assignmentDialog}
        <DialogHeader>
          <DialogTitle className="flex items-center justify-between">
            <span>Add from transactions</span>
            <button type="button" onClick={onClose} aria-label="Close" className="text-muted-foreground hover:text-foreground transition-colors">
              <X className="h-4 w-4" />
            </button>
          </DialogTitle>
          <DialogDescription>
            Pick transactions to convert into invoice line items{projectName ? ` for ${projectName}` : ''} — amounts are shown signed and billed as positive amounts.
            Tagging is applied when you click “Add to invoice”.
          </DialogDescription>
        </DialogHeader>

        <div className="relative mb-2">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
          <input
            type="text"
            value={searchInput}
            onChange={e => setSearchInput(e.target.value)}
            placeholder="Search transactions…"
            aria-label="Search transactions"
            className="w-full rounded-lg border bg-background pl-8 pr-3 py-1.5 text-xs focus:outline-none focus:ring-2 focus:ring-primary/30"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2 mb-3">
          <input type="date" value={dateFrom} onChange={e => setDateFrom(e.target.value)} aria-label="From date"
            className="text-xs border rounded-lg px-2 py-1.5 bg-background focus:outline-none focus:ring-2 focus:ring-primary/30" />
          <input type="date" value={dateTo} onChange={e => setDateTo(e.target.value)} aria-label="To date"
            className="text-xs border rounded-lg px-2 py-1.5 bg-background focus:outline-none focus:ring-2 focus:ring-primary/30" />
          <select value={accountId} onChange={e => setAccountId(e.target.value)} aria-label="Account"
            className="text-xs border rounded-lg px-2 py-1.5 bg-background focus:outline-none focus:ring-2 focus:ring-primary/30">
            <option value="">All accounts</option>
            {accountOptions.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
          <select value={categoryId} onChange={e => setCategoryId(e.target.value)} aria-label="Category"
            className="text-xs border rounded-lg px-2 py-1.5 bg-background focus:outline-none focus:ring-2 focus:ring-primary/30">
            <option value="">All categories</option>
            {categoryOptions.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
          <div className="flex items-center gap-1" role="group" aria-label="Amount filter">
            <button type="button" onClick={() => setAmountMode('all')}
              className={`text-xs px-2 py-1 rounded-lg border ${amountMode === 'all' ? 'bg-primary text-primary-foreground border-primary' : 'bg-muted/50 text-muted-foreground border-transparent'}`}>
              All amounts
            </button>
            <button type="button" onClick={() => setAmountMode('expenses')}
              className={`text-xs px-2 py-1 rounded-lg border ${amountMode === 'expenses' ? 'bg-primary text-primary-foreground border-primary' : 'bg-muted/50 text-muted-foreground border-transparent'}`}>
              Expenses only
            </button>
          </div>
        </div>

        <div className="flex items-center gap-2 mb-3">
          <button type="button" onClick={() => setTab('project')}
            className={`text-xs font-medium px-3 py-1.5 rounded-lg border transition-colors ${tab === 'project' ? 'bg-primary text-primary-foreground border-primary' : 'bg-muted/50 text-muted-foreground border-transparent hover:bg-muted'}`}>
            This project
          </button>
          <button type="button" onClick={() => setTab('all')}
            className={`text-xs font-medium px-3 py-1.5 rounded-lg border transition-colors ${tab === 'all' ? 'bg-primary text-primary-foreground border-primary' : 'bg-muted/50 text-muted-foreground border-transparent hover:bg-muted'}`}>
            All transactions
          </button>
          {selectedCount > 0 && (
            <span className="ml-auto text-xs text-muted-foreground">
              {selectedCount} selected{offScreenSelected > 0 ? ` (${offScreenSelected} off-screen)` : ''}
            </span>
          )}
        </div>

        {displayError && <p className="text-xs text-destructive mb-2" role="alert">{displayError}</p>}
        {currencyCheck.warning && selectedCount > 0 && (
          <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 mb-2" role="alert">
            {currencyCheck.warning}
          </p>
        )}

        <div className="flex-1 overflow-y-auto max-h-[400px] border rounded-lg bg-muted/20">
          {loading ? (
            <div className="flex items-center justify-center h-32 text-xs text-muted-foreground">Loading…</div>
          ) : transactions.length === 0 ? (
            <div className="flex flex-col items-center justify-center h-32 text-center px-4">
              {tab === 'project' && !hasActiveFilters ? (
                <>
                  <p className="text-sm font-medium text-muted-foreground">No transactions tagged to {projectName || 'this project'} yet</p>
                  <p className="text-xs text-muted-foreground mt-1">Tag transactions under “All transactions”, or pick untagged ones there — tagging happens on Add.</p>
                  <button type="button" onClick={() => setTab('all')} className="mt-3 text-xs px-3 py-1.5 rounded-lg bg-primary text-primary-foreground font-medium hover:bg-primary/90">
                    Browse all transactions
                  </button>
                </>
              ) : (
                <>
                  <p className="text-sm font-medium text-muted-foreground">No transactions found</p>
                  <p className="text-xs text-muted-foreground mt-1">Try switching tabs, changing the amount filter, or clearing the search.</p>
                  <button type="button" onClick={clearFilters} className="mt-3 text-xs px-3 py-1.5 rounded-lg border hover:bg-muted">
                    Clear search &amp; filters
                  </button>
                </>
              )}
            </div>
          ) : (
            <div className="divide-y">
              {transactions.map(tx => (
                <TxRow
                  key={tx.id}
                  tx={tx}
                  projectId={projectId}
                  selected={selectionCache.has(tx.id)}
                  tagging={taggingIds.has(tx.id)}
                  pendingTag={pendingTagIds.has(tx.id)}
                  showTagButton={tab === 'all'}
                  onToggle={() => toggleSelection(tx)}
                  onTag={() => togglePendingTag(tx.id)}
                />
              ))}
              {page < totalPages && (
                <button
                  type="button"
                  onClick={() => void loadMore()}
                  disabled={loadingMore}
                  className="w-full py-2.5 text-xs text-primary hover:underline disabled:opacity-50"
                >
                  {loadingMore ? 'Loading…' : `Load more — showing ${transactions.length} of ${total}`}
                </button>
              )}
            </div>
          )}
        </div>

        {transactions.length > 0 && !loading && (
          <div className="flex items-center justify-end gap-2 mt-2">
            <button type="button" onClick={selectAll} className="text-xs text-primary hover:underline">Select all visible</button>
            <span className="text-xs text-muted-foreground">·</span>
            <button type="button" onClick={deselectAll} className="text-xs text-primary hover:underline">Deselect all visible</button>
            {error && <button type="button" onClick={() => setError(null)} className="text-xs text-muted-foreground hover:underline">Dismiss error</button>}
          </div>
        )}

        <DialogFooter className="mt-4 flex items-center justify-between sm:justify-between">
          <div className="text-xs text-muted-foreground">
            {selectedCount} selected · {selectedSummary || '$0.00'} total
            <label className="ml-3 inline-flex items-center gap-1">
              Markup %
              <input
                type="number" min="-100" step="0.1" value={markupPercent}
                onChange={e => setMarkupPercent(e.target.value)}
                aria-label="Markup percent"
                className="w-16 rounded border px-1.5 py-1 text-xs bg-background focus:outline-none focus:ring-2 focus:ring-primary/30"
              />
            </label>
          </div>
          <div className="flex items-center gap-2">
            <button type="button" onClick={onClose} className="text-xs px-3 py-1.5 rounded-lg border hover:bg-muted transition-colors">
              Cancel
            </button>
            <button
              type="button"
              onClick={() => void handleAddToInvoice()}
              disabled={selectedCount === 0 || currencyCheck.blocked || adding}
              className="text-xs px-3 py-1.5 rounded-lg bg-primary text-primary-foreground font-medium hover:bg-primary/90 disabled:opacity-50 transition-colors"
            >
              {adding ? 'Adding…' : 'Add to invoice'}
            </button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
