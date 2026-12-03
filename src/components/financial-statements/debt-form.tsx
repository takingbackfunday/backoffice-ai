'use client'

import { useState } from 'react'
import type { StatementAccountOption, StatementWorkspaceOption } from './statements-rail'
import { ApiError, parseMoneyToCents, statementsApi } from './fmt'

const KINDS = [
  { value: 'MORTGAGE', label: 'Mortgage' },
  { value: 'HELOC', label: 'HELOC' },
  { value: 'TERM_LOAN', label: 'Term loan' },
  { value: 'LINE_OF_CREDIT', label: 'Line of credit' },
  { value: 'VEHICLE', label: 'Vehicle' },
  { value: 'EQUIPMENT', label: 'Equipment' },
  { value: 'OWNER_LOAN', label: 'Owner / shareholder loan' },
  { value: 'OTHER', label: 'Other (card metadata — no balances)' },
] as const

/** One debt-schedule row: the lender's columns plus a dated balance. */
export function DebtForm({ properties, onSaved, onClose }: {
  properties: StatementWorkspaceOption[]
  accounts: StatementAccountOption[]
  onSaved: () => Promise<unknown>
  onClose: () => void
}) {
  const [creditor, setCreditor] = useState('')
  const [kind, setKind] = useState<(typeof KINDS)[number]['value']>('MORTGAGE')
  const [workspaceId, setWorkspaceId] = useState('')
  const [originalAmount, setOriginalAmount] = useState('')
  const [originationDate, setOriginationDate] = useState('')
  const [interestRatePct, setInterestRatePct] = useState('')
  const [monthlyPayment, setMonthlyPayment] = useState('')
  const [maturityDate, setMaturityDate] = useState('')
  const [collateral, setCollateral] = useState('')
  const [status, setStatus] = useState<'CURRENT' | 'PAST_DUE' | 'PAID_OFF'>('CURRENT')
  const [toBeRefinanced, setToBeRefinanced] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function save() {
    setSaving(true)
    setError(null)
    try {
      await statementsApi('/api/finance/debts', {
        method: 'POST',
        body: {
          creditor: creditor.trim(),
          kind,
          workspaceId: workspaceId || null,
          originalAmountCents: originalAmount ? parseMoneyToCents(originalAmount) : null,
          originationDate: originationDate || null,
          interestRatePct: interestRatePct ? Number(interestRatePct) : null,
          monthlyPaymentCents: monthlyPayment ? parseMoneyToCents(monthlyPayment) : null,
          maturityDate: maturityDate || null,
          collateral: collateral.trim() || null,
          status,
          toBeRefinanced,
        },
      })
      await onSaved()
      onClose()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : err instanceof Error ? err.message : 'Could not save the debt.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4" role="dialog" aria-modal="true" aria-label="Debt">
      <div className="w-full max-w-lg rounded-lg border bg-background p-4 space-y-3 shadow-lg">
        <h3 className="text-sm font-semibold">Debt schedule row</h3>
        {error && <p className="text-xs text-red-600" role="alert">{error}</p>}
        <div className="grid grid-cols-2 gap-3">
          <label className="text-xs space-y-1 col-span-2">
            <span className="font-medium">Creditor</span>
            <input value={creditor} onChange={event => setCreditor(event.target.value)} className="w-full rounded-md border px-3 py-1.5 text-sm" />
          </label>
          <label className="text-xs space-y-1">
            <span className="font-medium">Kind</span>
            <select value={kind} onChange={event => setKind(event.target.value as typeof kind)} className="w-full rounded-md border px-3 py-1.5 text-sm">
              {KINDS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
            </select>
          </label>
          <label className="text-xs space-y-1">
            <span className="font-medium">Collateral property</span>
            <select value={workspaceId} onChange={event => setWorkspaceId(event.target.value)} className="w-full rounded-md border px-3 py-1.5 text-sm">
              <option value="">None</option>
              {properties.map(property => <option key={property.id} value={property.id}>{property.name}</option>)}
            </select>
          </label>
          <label className="text-xs space-y-1">
            <span className="font-medium">Original amount</span>
            <input value={originalAmount} onChange={event => setOriginalAmount(event.target.value)} placeholder="550000.00" className="w-full rounded-md border px-3 py-1.5 text-sm" />
          </label>
          <label className="text-xs space-y-1">
            <span className="font-medium">Origination date</span>
            <input type="date" value={originationDate} onChange={event => setOriginationDate(event.target.value)} className="w-full rounded-md border px-3 py-1.5 text-sm" />
          </label>
          <label className="text-xs space-y-1">
            <span className="font-medium">Interest rate %</span>
            <input value={interestRatePct} onChange={event => setInterestRatePct(event.target.value)} placeholder="6.5" className="w-full rounded-md border px-3 py-1.5 text-sm" />
          </label>
          <label className="text-xs space-y-1">
            <span className="font-medium">Monthly payment</span>
            <input value={monthlyPayment} onChange={event => setMonthlyPayment(event.target.value)} placeholder="1200.00" className="w-full rounded-md border px-3 py-1.5 text-sm" />
          </label>
          <label className="text-xs space-y-1">
            <span className="font-medium">Maturity date</span>
            <input type="date" value={maturityDate} onChange={event => setMaturityDate(event.target.value)} className="w-full rounded-md border px-3 py-1.5 text-sm" />
          </label>
          <label className="text-xs space-y-1">
            <span className="font-medium">Status</span>
            <select value={status} onChange={event => setStatus(event.target.value as typeof status)} className="w-full rounded-md border px-3 py-1.5 text-sm">
              <option value="CURRENT">Current</option>
              <option value="PAST_DUE">Past due</option>
              <option value="PAID_OFF">Paid off</option>
            </select>
          </label>
          <label className="text-xs space-y-1 col-span-2">
            <span className="font-medium">Collateral</span>
            <input value={collateral} onChange={event => setCollateral(event.target.value)} placeholder="Duplex, 123 Main St" className="w-full rounded-md border px-3 py-1.5 text-sm" />
          </label>
          <label className="flex items-center gap-2 text-xs col-span-2">
            <input type="checkbox" checked={toBeRefinanced} onChange={event => setToBeRefinanced(event.target.checked)} />
            To be refinanced (shown on the schedule)
          </label>
        </div>
        {kind === 'OTHER' && (
          <p className="text-xs text-muted-foreground">
            Kind at OTHER is card metadata: it appears on the schedule for rate and payment, and takes no balances —
            the card&apos;s balance comes from its account anchors.
          </p>
        )}
        <div className="flex justify-end gap-2 pt-1">
          <button type="button" onClick={onClose} className="rounded-md border px-3 py-1.5 text-xs">Cancel</button>
          <button type="button" onClick={() => void save()} disabled={saving || !creditor.trim()}
            className="rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground disabled:opacity-50">
            {saving ? 'Saving…' : 'Save debt'}
          </button>
        </div>
      </div>
    </div>
  )
}
