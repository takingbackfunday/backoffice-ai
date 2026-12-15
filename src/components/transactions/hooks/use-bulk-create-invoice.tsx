'use client'

import { useCallback, useMemo, useState } from 'react'
import { normalizeTx, txToLineItem, checkCurrencies } from '@/components/projects/hooks/from-transactions-helpers'
import { CreateInvoiceProjectPicker, type CreateInvoiceProjectOption } from '../toolbar/create-invoice-picker'

interface BulkCreateOptions {
  localRows: Array<Record<string, unknown> & { id: string }>
  selectedIds: Set<string>
  projects: Array<{ id: string; name: string; slug: string; type?: string; isActive?: boolean; accountingRole?: string }>
  onExitSelectMode?: () => void
}

export function useBulkCreateInvoice({ localRows, selectedIds, projects, onExitSelectMode }: BulkCreateOptions) {
  const [showPicker, setShowPicker] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const pickerProjects = useMemo<CreateInvoiceProjectOption[]>(
    () => projects
      .filter(p => p.type === 'CLIENT' && p.isActive !== false && p.accountingRole === 'STANDARD')
      .map(p => ({ id: p.id, name: p.name, slug: p.slug })),
    [projects],
  )

  const selectedExpenses = useMemo(
    () => localRows
      .filter(r => selectedIds.has(r.id))
      .map(normalizeTx)
      .filter(tx => Number(tx.amount) < 0),
    [localRows, selectedIds],
  )

  const openPicker = useCallback(() => {
    if (selectedExpenses.length === 0) {
      setError('Select at least one expense transaction to create an invoice.')
    } else {
      const check = checkCurrencies(selectedExpenses)
      setError(check.blocked ? (check.warning ?? 'Mixed currencies in selection.') : null)
    }
    setShowPicker(true)
  }, [selectedExpenses])

  const confirm = useCallback((project: CreateInvoiceProjectOption) => {
    if (selectedExpenses.length === 0 || checkCurrencies(selectedExpenses).blocked) return
    const items = selectedExpenses.map(tx => txToLineItem(tx, project.id))
    sessionStorage.setItem(
      'invoice-from-transactions',
      JSON.stringify({ projectId: project.id, ts: Date.now(), items }),
    )
    setShowPicker(false)
    onExitSelectMode?.()
    window.location.assign(`/projects/${project.slug}/invoices/new`)
  }, [selectedExpenses, onExitSelectMode])

  const picker = showPicker ? (
    <CreateInvoiceProjectPicker
      projects={pickerProjects}
      expenseCount={selectedExpenses.length}
      error={error}
      onClose={() => setShowPicker(false)}
      onConfirm={confirm}
    />
  ) : null

  return { openPicker, picker, error, clearError: () => setError(null) }
}
