'use client'

import React, { useEffect, useState, useCallback } from 'react'
import type { Project } from '@/generated/prisma/client'
import type { TransactionWithRelations } from '@/types'
import type { CategoryGroup, Payee } from '@/components/rules/rule-editor'
import { TransactionModals } from './toolbar/transaction-modals'
import { useTransactionData, type TotalsByCurrencyEntry } from './hooks/use-transaction-data'
import { useSourceChecks } from './hooks/use-source-checks'
import { SourceCheckSummary } from './source-check-summary'
import { useInlineEdit } from './hooks/use-inline-edit'
import { useBulkSelect } from './hooks/use-bulk-select'
import { useBulkCreateInvoice } from './hooks/use-bulk-create-invoice'
import { useNlSearch } from './hooks/use-nl-search'
import { TransactionTableHead } from './headers/transaction-table-head'
import { TransactionRow } from './rows/transaction-row'
import { SplitDrawer } from './split-drawer'
import { NewRow } from './rows/new-row'
import { BulkDeleteBar } from './toolbar/bulk-delete-bar'
import { BulkDeleteDialog } from './toolbar/bulk-delete-dialog'
import { BulkDeleteStatus } from './toolbar/bulk-delete-status'
import type { BulkDeleteRowLike } from './hooks/use-bulk-select'
import { NlSearchBar } from './toolbar/nl-search-bar'
import { SavedViewsBar } from './toolbar/saved-views-bar'
import { useSavedViews } from './hooks/use-saved-views'
import type { TransactionView } from '@/lib/transactions/saved-views'
import { DateFilterHeader } from './headers/date-filter-header'
import { FilterableSortHeader } from './headers/filterable-sort-header'
import {
  accountFilterOptions, isAccountActive,
  type TransactionAccountOption,
} from './transaction-account'

interface Props {
  initialRows?: TransactionWithRelations[]
  initialTotal?: number
  initialPage?: number
  initialProjects?: Project[]
  initialCategoryGroups?: CategoryGroup[]
  initialPayees?: Payee[]
  initialAccounts?: TransactionAccountOption[]
  aiSuggestionsEnabled?: boolean
  /** Increment 2 F4: read-only bank-check return visit, server-resolved from SOURCE_STATEMENT_CHECK_ENABLED. */
  sourceChecksEnabled?: boolean
  splitsEnabled?: boolean
  initialFilters?: import('./hooks/use-transaction-data').ColumnFilters
  initialDateFrom?: string
  initialDateTo?: string
  initialTotalsByCurrency?: TotalsByCurrencyEntry[]
  /** R1b saved views seeded by the server page from `UserPreference.data.transactionViews`. */
  initialTransactionViews?: TransactionView[]
  returnTo?: string | null
}

const CURRENCY_SYMBOLS: Record<string, string> = { EUR: '€', USD: '$', GBP: '£' }

/** `"Observed net activity (2 entries): +€150.00"` — never a balance label. Line-basis totals (R1a) read `"(N matching lines)"` instead. */
function formatObservedNetActivity({ currency, netActivity, entryCount, lineCount }: TotalsByCurrencyEntry): string {
  const trimmed = netActivity.trim()
  const negative = trimmed.startsWith('-')
  const bare = negative ? trimmed.slice(1) : trimmed
  const [intPart = '', fracPart = ''] = bare.split('.')
  const grouped = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  const amount = /^\d+$/.test(intPart) ? `${grouped}.${(fracPart + '00').slice(0, 2)}` : bare
  const sign = negative ? '-' : '+'
  const code = currency.toUpperCase()
  const symbol = CURRENCY_SYMBOLS[code]
  const signed = symbol ? `${sign}${symbol}${amount}` : `${sign}${amount} ${code}`
  if (lineCount !== undefined) {
    return `Observed net activity (${lineCount} matching ${lineCount === 1 ? 'line' : 'lines'}): ${signed}`
  }
  return `Observed net activity (${entryCount} ${entryCount === 1 ? 'entry' : 'entries'}): ${signed}`
}

export function TransactionTable({ initialRows, initialTotal, initialPage, initialProjects, initialCategoryGroups, initialPayees, initialAccounts, aiSuggestionsEnabled = false, sourceChecksEnabled = false, splitsEnabled = false, initialFilters, initialDateFrom, initialDateTo, initialTotalsByCurrency, initialTransactionViews, returnTo }: Props) {
  const data = useTransactionData({ initialRows, initialTotal, initialPage, initialFilters, initialDateFrom, initialDateTo, initialTotalsByCurrency, returnTo })
  const sourceChecks = useSourceChecks({
    enabled: sourceChecksEnabled,
    accountId: data.debouncedFilters.accountId,
    dateFrom: data.dateFrom || undefined,
    dateTo: data.dateTo || undefined,
    refreshKey: data.refreshKey,
  })

  const [accounts, setAccounts] = useState<TransactionAccountOption[]>(initialAccounts ?? [])
  const [loadedProjects, setProjects] = useState<Project[]>([])
  const projects = initialProjects ?? loadedProjects
  const [categoryGroups, setCategoryGroups] = useState<CategoryGroup[]>(initialCategoryGroups ?? [])
  const [payees, setPayees] = useState<Payee[]>(initialPayees ?? [])

  // New row state
  const [addingRow, setAddingRow] = useState(false)
  const [newRow, setNewRow] = useState({ accountId: '', date: data.todayISO, amount: '', description: '', categoryId: '', payeeId: '', projectId: '', notes: '' })
  const [savingNew, setSavingNew] = useState(false)
  const [newRowError, setNewRowError] = useState<string | null>(null)

  // Bulk select
  const bulk = useBulkSelect({
    localRows: data.localRows,
    setLocalRows: data.setLocalRows as React.Dispatch<React.SetStateAction<BulkDeleteRowLike[]>>,
    setTotal: data.setTotal,
    onRefresh: data.refetch,
  })

  // A server-confirmed bulk delete updates rows locally inside the bulk hook
  // but leaves the currency totals behind; refetch so totals (and the list)
  // re-read from the server instead of showing stale figures. The hook only
  // sets `deleteStatus` after a successful response, and clears it when the
  // next confirmation opens, so this fires exactly once per deletion.
  const refetchTransactions = data.refetch
  useEffect(() => {
    if (bulk.deleteStatus) refetchTransactions()
  }, [bulk.deleteStatus, refetchTransactions])

  const bulkCreate = useBulkCreateInvoice({
    localRows: data.localRows as unknown as Array<Record<string, unknown> & { id: string }>,
    selectedIds: bulk.selectedIds, projects, onExitSelectMode: bulk.exitSelectMode,
  })

  // Inline edit
  const edit = useInlineEdit({
    onRowsChanged: data.refetch,
    localRows: data.localRows,
    setLocalRows: data.setLocalRows,
    setError: data.setError,
    projects,
    categoryGroups,
    payees,
    setPayees,
    selectMode: bulk.selectMode,
    deletingIds: bulk.deletingIds,
    setDeletingIds: bulk.setDeletingIds,
    aiSuggestionsEnabled,
  })

  // NL search
  const ai = useNlSearch({
    setFilters: data.setFilters,
    setDebouncedFilters: data.setDebouncedFilters,
    setSearch: data.setSearch,
    setDebouncedSearch: data.setDebouncedSearch,
    setDateFrom: data.setDateFrom,
    setDateTo: data.setDateTo,
    setSortBy: data.setSortBy,
    setSortDir: data.setSortDir,
    setPage: data.setPage,
    setError: data.setError,
    clearAllFilters: () => {
      data.clearAllFilters()
      bulk.exitSelectMode()
    },
  })

  // Toolbar modals
  const [showNewRuleModal, setShowNewRuleModal] = useState(false)
  const [showAgentModal, setShowAgentModal] = useState(false)

  // Split drawer (only reachable when LEDGER_SPLITS_ENABLED is on)
  const [splitDrawerRow, setSplitDrawerRow] = useState<TransactionWithRelations | null>(null)

  // Account filter options come from the full owned account list (keyed by
  // ID, archived accounts included and labelled) — not from the names that
  // happen to be on the current page. Until that list loads, fall back to
  // the distinct accounts present in the visible rows.
  const accountOptions = accountFilterOptions(
    accounts.length > 0
      ? accounts
      : [...new Map(data.localRows.map((r) => [r.account.id, r.account])).values()],
  )

  // Saved views (R1b): capture/apply only URL-backed filters, fail-closed on
  // scope that no longer belongs to the owner. Account scope comes from the
  // filter options (full owned list incl. archived, or visible rows while
  // the list loads); archived accounts/projects stay valid history scope.
  const savedViewScope = {
    accountIds: new Set(accountOptions.map((o) => o.value)),
    projectIds: new Set(projects.map((p) => p.id)),
    categoryIds: new Set(categoryGroups.flatMap((g) => g.categories.map((c) => c.id))),
    categoryGroupIds: new Set(categoryGroups.map((g) => g.id)),
  }
  const savedViews = useSavedViews({
    initialViews: initialTransactionViews,
    current: {
      accountId: data.filters.accountId,
      categoryId: data.filters.categoryId,
      categoryGroupId: data.filters.categoryGroupId,
      projectId: data.filters.projectId,
      datePreset: data.datePreset,
      dateFrom: data.dateFrom,
      dateTo: data.dateTo,
    },
    scope: savedViewScope,
    onApply: data.applyTransactionView,
  })

  // Load lookups (skip if passed from server)
  useEffect(() => {
    if (initialProjects && initialCategoryGroups && initialPayees) return
    if (!initialProjects) fetch('/api/projects').then((r) => r.json()).then((j) => { if (!j.error) setProjects(j.data ?? []) }).catch(() => {})
    if (!initialCategoryGroups) fetch('/api/category-groups').then((r) => r.json()).then((j) => { if (!j.error) setCategoryGroups(j.data ?? []) }).catch(() => {})
    if (!initialPayees) fetch('/api/payees').then((r) => r.json()).then((j) => { if (!j.error) setPayees(j.data ?? []) }).catch(() => {})
  }, [initialProjects, initialCategoryGroups, initialPayees])

  async function refreshAccounts() {
    const response = await fetch('/api/accounts', { cache: 'no-store' })
    const result = await response.json()
    if (response.ok && Array.isArray(result.data)) setAccounts(result.data)
  }

  useEffect(() => {
    if (!initialAccounts) void refreshAccounts().catch(() => {})
  }, [initialAccounts])

  // Arriving via an account deep link pre-selects that account for a manual
  // entry — only while it is still an active destination, never substituting
  // a different account for an archived one.
  function startEntry() {
    const filterAccountId = data.filters.accountId
    const target = accounts.find(a => a.id === filterAccountId && isAccountActive(a))
    setNewRow(r => ({ ...r, accountId: target?.id ?? '' }))
    setAddingRow(true)
  }

  function handleApplyComplete() {
    data.refetch()
  }

  // New row handlers
  function resetNewRow() {
    setNewRow({ accountId: '', date: data.todayISO, amount: '', description: '', categoryId: '', payeeId: '', projectId: '', notes: '' })
    setNewRowError(null)
  }

  async function handleSaveNewRow() {
    if (!newRow.accountId || !newRow.date || newRow.amount === '' || !newRow.description) {
      setNewRowError('Account, date, amount and description are required.')
      return
    }
    setSavingNew(true)
    setNewRowError(null)
    try {
      const res = await fetch('/api/transactions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          accountId: newRow.accountId,
          date: newRow.date,
          amount: newRow.amount,
          description: newRow.description,
          ...(newRow.categoryId ? { categoryId: newRow.categoryId } : {}),
          ...(newRow.payeeId ? { payeeId: newRow.payeeId } : {}),
          ...(newRow.projectId ? { projectId: newRow.projectId } : {}),
          ...(newRow.notes ? { notes: newRow.notes } : {}),
        }),
      })
      const json = await res.json()
      if (json.error) {
        if (json.code === 'ACCOUNT_ARCHIVED' || json.code === 'NOT_FOUND') {
          setNewRow(r => ({ ...r, accountId: '' }))
          setAccounts(prev => prev.filter(a => a.id !== newRow.accountId))
          await refreshAccounts().catch(() => {})
        }
        setNewRowError(json.error)
        setSavingNew(false)
        return
      }
      // The current filters, sort and page determine whether this row belongs
      // in the view. Re-read instead of optimistically showing a non-match.
      data.refetch()
      setAddingRow(false)
      resetNewRow()
    } catch {
      setNewRowError('Failed to save transaction.')
    } finally {
      setSavingNew(false)
    }
  }

  function handleCancelNewRow() {
    setAddingRow(false)
    resetNewRow()
  }

  return (
    <div className="space-y-3" data-testid="transaction-table">
      {edit.assignmentDialog}
      {/* Toolbar */}
      <style>{`
        @keyframes bulkDeletePulse {
          0%, 100% { background-color: #dc2626; }
          50% { background-color: #991b1b; }
        }
      `}</style>
      <div className="flex items-center gap-3 flex-wrap">
        <NlSearchBar
          aiMode={ai.aiMode}
          setAiMode={ai.setAiMode}
          aiQuery={ai.aiQuery}
          setAiQuery={ai.setAiQuery}
          aiLoading={ai.aiLoading}
          search={data.search}
          setSearch={data.setSearch}
          onHandleAiSearch={ai.handleAiSearch}
          onClearAiSearch={ai.clearAiSearch}
          loading={data.loading}
        />

        <SavedViewsBar
          views={savedViews.views}
          currentFilters={savedViews.currentFilters}
          canSaveCurrent={savedViews.canSaveCurrent}
          error={savedViews.error}
          notice={savedViews.notice}
          saving={savedViews.saving}
          deletingId={savedViews.deletingId}
          scope={savedViewScope}
          accounts={accounts}
          projects={projects}
          categoryGroups={categoryGroups}
          onApply={savedViews.applyView}
          onSave={savedViews.saveView}
          onDelete={savedViews.deleteView}
        />

        <div className="flex-1" />

        <BulkDeleteBar
          selectMode={bulk.selectMode}
          selectedIds={bulk.selectedIds}
          bulkDeleting={bulk.bulkDeleting}
          bulkDeletedCount={bulk.bulkDeletedCount}
          deletingIds={bulk.deletingIds}
          onRequestBulkDelete={bulk.openBulkDeleteConfirm}
          onExitSelectMode={bulk.exitSelectMode}
          onSetSelectMode={bulk.setSelectMode}
          onSetAddingRow={startEntry}
          addingRow={addingRow}
          onCreateInvoice={bulkCreate.openPicker}
          deleteUnknown={bulk.deleteUnknown}
        />

        {/* Rules group */}
        <div className="flex items-center gap-px rounded-lg border border-[#534AB7]/20 bg-[#EEEDFE]/40 p-0.5">
          <button
            type="button"
            onClick={() => setShowNewRuleModal(true)}
            className="rounded-md px-2.5 py-1.5 text-xs font-medium text-[#3C3489] hover:bg-[#EEEDFE] hover:shadow-sm transition-all"
          >
            + Create rule
          </button>
          <button
            type="button"
            onClick={() => setShowAgentModal(true)}
            className="rounded-md px-2.5 py-1.5 text-xs font-medium text-[#3C3489] hover:bg-[#EEEDFE] hover:shadow-sm transition-all"
          >
            Run rules agent
          </button>
        </div>

        {/* Active filters */}
        {data.hasActiveFilters && (
          <div className="flex items-center gap-2">
            <span className="text-xs text-[#3C3489] bg-[#EEEDFE] border border-[#534AB7]/20 rounded-full px-2.5 py-1">
              {data.activeFilterCount} filter{data.activeFilterCount !== 1 ? 's' : ''} active
            </span>
            <button
              onClick={() => { data.clearAllFilters(); bulk.exitSelectMode() }}
              className="text-xs text-muted-foreground hover:text-foreground border border-black/10 rounded-lg px-2.5 py-1.5 transition-colors"
            >
              Clear filters
            </button>
          </div>
        )}

        <p className="text-xs text-muted-foreground">
          {data.loading && data.total === 0 ? 'Loading…' : `${data.total} transaction${data.total !== 1 ? 's' : ''}`}
        </p>
      </div>

      {returnTo && (
        <p>
          <a href={returnTo} className="text-sm text-primary underline hover:no-underline">← Back</a>
        </p>
      )}

      {data.totalsByCurrency && data.totalsByCurrency.length > 0 ? (
        <div data-testid="observed-net-activity" className="flex flex-wrap gap-x-4 gap-y-1">
          {data.totalsByCurrency.map((t) => (
            <p key={t.currency} className="text-xs text-muted-foreground">{formatObservedNetActivity(t)}</p>
          ))}
        </div>
      ) : null}

      {data.error && (
        <div className="flex items-center gap-3 rounded-md border border-destructive/50 bg-destructive/10 px-3 py-2 text-sm text-destructive" role="alert">
          <span>{data.error}</span>
          <button
            type="button"
            onClick={data.refetch}
            className="ml-auto text-xs font-medium text-destructive hover:underline underline-offset-2"
          >
            Retry
          </button>
        </div>
      )}

      <BulkDeleteStatus
        status={bulk.deleteStatus}
        blockedEntries={bulk.blockedEntries}
        blockedCount={bulk.blockedCount}
        unknown={bulk.deleteUnknown}
        error={bulk.deleteError}
        onDeselectBlocked={bulk.deselectBlocked}
        onDismissBlocked={bulk.clearDeleteBlockers}
        onRefresh={bulk.refreshAfterUnknown}
        onDismissStatus={bulk.dismissDeleteStatus}
        onDismissError={bulk.dismissDeleteError}
      />

      {ai.aiExplanation && (
        <div className="flex items-center gap-2 rounded-md border border-purple-200 bg-purple-50/50 px-3 py-2 text-xs text-purple-800">
          <svg className="w-3.5 h-3.5 shrink-0" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
            <path d="M8 1v2M8 13v2M1 8h2M13 8h2M3.5 3.5l1.4 1.4M11.1 11.1l1.4 1.4M3.5 12.5l1.4-1.4M11.1 4.9l1.4-1.4" strokeLinecap="round"/>
          </svg>
          <span>{ai.aiExplanation}</span>
          <button onClick={ai.clearAiSearch} className="ml-auto text-purple-500 hover:text-purple-700">✕</button>
        </div>
      )}

      <SourceCheckSummary
        enabled={sourceChecksEnabled}
        accountId={data.debouncedFilters.accountId}
        dateFrom={data.dateFrom || undefined}
        dateTo={data.dateTo || undefined}
        checks={sourceChecks.checks}
        loading={sourceChecks.loading}
        error={sourceChecks.error}
        onOpenFullPeriod={(_accountId, from, to) => { data.setDateFrom(from); data.setDateTo(to) }}
      />

      {/* Table */}
      <div className="overflow-auto rounded-lg border">
        <table className="w-full text-[11px]" aria-label="Transactions">
          <TransactionTableHead
            sortBy={data.sortBy} sortDir={data.sortDir} onSort={data.handleSort}
            filters={data.filters} setFilters={data.setFilters}
            openFilterCol={data.openFilterCol} setOpenFilterCol={data.setOpenFilterCol}
            dateFrom={data.dateFrom} dateTo={data.dateTo}
            customFrom={data.customFrom} customTo={data.customTo}
            setCustomFrom={data.setCustomFrom} setCustomTo={data.setCustomTo}
            applyPreset={data.applyPreset} applyCustomDates={data.applyCustomDates}
            clearDateFilter={data.clearDateFilter}
            accountOptions={accountOptions} categoryGroups={categoryGroups} projects={projects}
            selectMode={bulk.selectMode} allChecked={bulk.allChecked}
            someChecked={bulk.someChecked} toggleAll={bulk.toggleAll}
          />
          <tbody>
            {addingRow && (
              <NewRow
                newRow={newRow}
                setNewRow={setNewRow}
                savingNew={savingNew}
                newRowError={newRowError}
                accounts={accounts}
                payees={payees}
                setPayees={setPayees}
                categoryGroups={categoryGroups}
                projects={projects}
                todayISO={data.todayISO}
                onSave={handleSaveNewRow}
                onCancel={handleCancelNewRow}
              />
            )}

            {data.loading && data.localRows.length === 0 ? (
              <tr>
                <td colSpan={13} className="px-4 py-8 text-center text-muted-foreground" aria-live="polite">
                  <span className="inline-flex items-center gap-2">
                    <span className="inline-block w-3 h-3 rounded-full border-2 border-current border-t-transparent animate-spin" />
                    Loading from database…
                  </span>
                </td>
              </tr>
            ) : !data.loading && data.localRows.length === 0 ? (
              <tr>
                <td colSpan={13} className="px-4 py-8 text-center text-muted-foreground">No transactions found.</td>
              </tr>
            ) : (
              data.localRows.map((row) => (
                <TransactionRow
                  key={row.id}
                  row={row}
                  editingRowId={edit.editingRowId}
                  editingRowInitialField={edit.editingRowInitialField}
                  savingIds={edit.savingIds}
                  errorIds={edit.errorIds}
                  deletingIds={edit.deletingIds}
                  selectedIds={bulk.selectedIds}
                  selectMode={bulk.selectMode}
                  makeRuleSnap={edit.makeRuleSnap}
                  showMakeRuleEditor={edit.showMakeRuleEditor}
                  lastEditedRowId={edit.lastEditedRowId}
                  projects={projects}
                  categoryGroups={categoryGroups}
                  payees={payees}
                  accounts={accounts}
                  startEdit={edit.startEdit}
                  exitRowEdit={edit.exitRowEdit}
                  commitEdit={edit.commitEdit}
                  setPayees={setPayees}
                  toggleRow={bulk.toggleRow}
                  setMakeRuleSnap={edit.setMakeRuleSnap}
                  setShowMakeRuleEditor={edit.setShowMakeRuleEditor}
                  setLastEditedRowId={edit.setLastEditedRowId}
                  handleApplyComplete={handleApplyComplete}
                  payeeExitGuardRef={edit.payeeExitGuardRef}
                  dateDraftRef={edit.dateDraftRef}
                  splitsEnabled={splitsEnabled}
                  onOpenSplits={setSplitDrawerRow}
                />
              ))
            )}
          </tbody>
        </table>
      </div>

      {/* Pagination */}
      {data.total > 200 && (
        <div className="flex items-center gap-3 justify-end text-sm" aria-label="Pagination">
          <button
            onClick={() => data.setPage((p) => Math.max(1, p - 1))}
            disabled={data.page === 1}
            className="rounded border px-3 py-1 disabled:opacity-40"
            aria-label="Previous page"
            data-testid="prev-page-btn"
          >
            ← Prev
          </button>
          <span>Page {data.page} of {Math.ceil(data.total / 200)}</span>
          <button
            onClick={() => data.setPage((p) => p + 1)}
            disabled={data.page >= Math.ceil(data.total / 200)}
            className="rounded border px-3 py-1 disabled:opacity-40"
            aria-label="Next page"
            data-testid="next-page-btn"
          >
            Next →
          </button>
        </div>
      )}

      {bulkCreate.picker}

      <BulkDeleteDialog
        pending={bulk.deleteConfirm}
        deleting={bulk.bulkDeleting}
        onConfirm={bulk.confirmBulkDelete}
        onClose={bulk.closeBulkDeleteConfirm}
      />

      {/* Modals */}
      <TransactionModals showNewRuleModal={showNewRuleModal} setShowNewRuleModal={setShowNewRuleModal}
        showAgentModal={showAgentModal} setShowAgentModal={setShowAgentModal} projects={projects}
        payees={payees} accounts={accounts} categoryGroups={categoryGroups} onApplyComplete={handleApplyComplete} />

      {/* Split drawer — only rendered when the flag is on and a row is chosen */}
      {splitsEnabled && splitDrawerRow && (
        <SplitDrawer row={splitDrawerRow} projects={projects} categoryGroups={categoryGroups}
          onClose={() => setSplitDrawerRow(null)} onSaved={data.refetch} />
      )}
    </div>
  )
}
