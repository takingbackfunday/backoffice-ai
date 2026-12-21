'use client'

import { useEffect, useState } from 'react'
import type { StatementAccountOption, StatementProjectOption } from './statements-rail'
import { projectIdOf } from '@/lib/project-display'
import { ApiError, formatCents, parseMoneyToCents, statementsApi } from './fmt'

type EscrowMode = 'NONE' | 'FIXED_MONTHLY' | 'PER_PAYMENT_OVERRIDE'
type Rule = {
  id: string
  matchAccountId: string | null
  matchPayeeId: string | null
  matchDescription: string | null
  scheduledPayment: string
  principalCategoryId: string
  interestCategoryId: string
  escrowMode: EscrowMode
  scheduledEscrowCents: number | null
  escrowCategoryId: string | null
  projectId?: string | null
  workspaceId?: string | null
  isActive: boolean
}
type CategoryGroupOption = { id: string; name: string; categories: { id: string; name: string }[] }
type PayeeOption = { id: string; name: string }
type MatchedPayment = { transactionId: string; date: string; amountCents: number; description: string }
type PreviewPayment = { transactionId: string; date: string; amountCents: number; principalCents: number; interestCents: number; escrowCents: number; flags: string[] }
type Preview = { mode: string; payments: PreviewPayment[]; totals: { principalCents: number; interestCents: number; escrowCents: number; paymentsCents: number } }
type Receipt = { id: string; status: string }

const rulePath = (debtId: string) => `/api/finance/debts/${debtId}/payment-rule`

function CategorySelect({ label, value, onChange, groups }: {
  label: string; value: string; onChange: (value: string) => void; groups: CategoryGroupOption[]
}) {
  return (
    <label className="text-xs space-y-1">
      <span className="font-medium">{label}</span>
      <select value={value} onChange={event => onChange(event.target.value)} className="w-full rounded-md border px-2 py-1.5 text-sm">
        <option value="">Select category…</option>
        {groups.map(group => (
          <optgroup key={group.id} label={group.name}>
            {group.categories.map(category => <option key={category.id} value={category.id}>{category.name}</option>)}
          </optgroup>
        ))}
      </select>
    </label>
  )
}

/**
 * Payment-rule panel (Checkpoint C): match a debt's payments, preview the
 * principal/interest split — anchored on dated lender balances, or from
 * owner-entered fixed amounts — then store a proposal for browser review.
 * Applying a proposal never happens here; the review page decides.
 */
export function DebtPaymentRulePanel({ debts, accounts, projects }: {
  debts: { debtId: string; label: string }[]
  accounts: StatementAccountOption[]
  projects: StatementProjectOption[]
}) {
  const [debtId, setDebtId] = useState(debts[0]?.debtId ?? '')
  const [groups, setGroups] = useState<CategoryGroupOption[]>([])
  const [payees, setPayees] = useState<PayeeOption[]>([])
  const [matchAccountId, setMatchAccountId] = useState('')
  const [matchPayeeId, setMatchPayeeId] = useState('')
  const [matchDescription, setMatchDescription] = useState('')
  const [scheduledPayment, setScheduledPayment] = useState('')
  const [principalCategoryId, setPrincipalCategoryId] = useState('')
  const [interestCategoryId, setInterestCategoryId] = useState('')
  const [escrowMode, setEscrowMode] = useState<EscrowMode>('NONE')
  const [scheduledEscrow, setScheduledEscrow] = useState('')
  const [escrowCategoryId, setEscrowCategoryId] = useState('')
  const [projectId, setProjectId] = useState('')
  const [excessAsPrincipal, setExcessAsPrincipal] = useState(true)
  const [mode, setMode] = useState<'ANCHORED' | 'FIXED'>('ANCHORED')
  const [matched, setMatched] = useState<MatchedPayment[]>([])
  const [fixedPrincipal, setFixedPrincipal] = useState<Record<string, string>>({})
  const [fixedEscrow, setFixedEscrow] = useState<Record<string, string>>({})
  const [preview, setPreview] = useState<Preview | null>(null)
  const [receipt, setReceipt] = useState<Receipt | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    Promise.all([
      statementsApi<CategoryGroupOption[]>('/api/category-groups'),
      statementsApi<PayeeOption[]>('/api/payees'),
    ]).then(([categoryGroups, payeeRows]) => {
      if (cancelled) return
      setGroups(categoryGroups ?? [])
      setPayees(payeeRows ?? [])
    }).catch(() => { if (!cancelled) setError('Could not load categories or payees.') })
    return () => { cancelled = true }
  }, [])

  useEffect(() => {
    if (!debtId) return
    let cancelled = false
    setPreview(null); setReceipt(null); setMatched([]); setFixedPrincipal({}); setFixedEscrow({}); setNotice(null); setError(null)
    setEscrowMode('NONE'); setScheduledEscrow(''); setEscrowCategoryId('')
    statementsApi<{ rule: Rule | null }>(rulePath(debtId))
      .then(({ rule }) => {
        if (cancelled || !rule) return
        setMatchAccountId(rule.matchAccountId ?? '')
        setMatchPayeeId(rule.matchPayeeId ?? '')
        setMatchDescription(rule.matchDescription ?? '')
        setScheduledPayment(rule.scheduledPayment)
        setPrincipalCategoryId(rule.principalCategoryId)
        setInterestCategoryId(rule.interestCategoryId)
        setEscrowMode(rule.escrowMode ?? 'NONE')
        setScheduledEscrow(rule.scheduledEscrowCents === null ? '' : (rule.scheduledEscrowCents / 100).toFixed(2))
        setEscrowCategoryId(rule.escrowCategoryId ?? '')
        setProjectId(projectIdOf(rule) ?? '')
      })
      .catch(err => { if (!cancelled) setError(err instanceof ApiError ? err.message : 'Could not load the payment rule.') })
    return () => { cancelled = true }
  }, [debtId])

  async function run(action: () => Promise<void>) {
    setBusy(true); setError(null)
    try { await action() }
    catch (err) { setError(err instanceof ApiError ? err.message : err instanceof Error ? err.message : 'Something went wrong.') }
    finally { setBusy(false) }
  }

  async function saveRule() {
    if (!debtId) return
    if (!matchAccountId && !matchPayeeId && !matchDescription.trim()) { setError('Provide at least one matcher: account, payee, or description text.'); return }
    if (!principalCategoryId || !interestCategoryId) { setError('Choose principal and interest categories.'); return }
    const scheduledPaymentCents = parseMoneyToCents(scheduledPayment)
    if (scheduledPaymentCents <= 0) { setError('Scheduled payment must be positive.'); return }
    let scheduledEscrowCents: number | null = null
    if (escrowMode !== 'NONE') {
      if (!escrowCategoryId) { setError('Choose an escrow category, or set escrow to None.'); return }
      scheduledEscrowCents = scheduledEscrow.trim() ? parseMoneyToCents(scheduledEscrow) : 0
      if (scheduledEscrowCents < 0) { setError('Scheduled escrow must be zero or positive.'); return }
      if (escrowMode === 'FIXED_MONTHLY' && scheduledEscrowCents <= 0) { setError('Fixed monthly escrow needs a positive scheduled amount.'); return }
    }
    await run(async () => {
      await statementsApi(rulePath(debtId), {
        method: 'PUT',
        body: {
          matchAccountId: matchAccountId || null,
          matchPayeeId: matchPayeeId || null,
          matchDescription: matchDescription.trim() || null,
          scheduledPaymentCents,
          principalCategoryId,
          interestCategoryId,
          escrowMode,
          scheduledEscrowCents,
          escrowCategoryId: escrowCategoryId || null,
          projectId: projectId || null,
        },
      })
      setNotice('Payment rule saved. Preview the split, then propose it for review.')
    })
  }

  function fixedSplits() {
    return matched.map(payment => {
      const principalCents = parseMoneyToCents(fixedPrincipal[payment.transactionId] ?? '')
      const escrowCents = escrowMode === 'NONE' ? 0 : parseMoneyToCents(fixedEscrow[payment.transactionId] ?? '')
      const magnitude = -payment.amountCents
      if (principalCents < 0 || escrowCents < 0 || principalCents + escrowCents > magnitude) {
        throw new Error(`Principal + escrow for ${payment.date} must be between 0 and ${formatCents(magnitude)}.`)
      }
      return { transactionId: payment.transactionId, principalCents, interestCents: magnitude - principalCents - escrowCents, escrowCents }
    })
  }

  async function loadMatched() {
    await run(async () => {
      const result = await statementsApi<{ matched: MatchedPayment[] }>(`${rulePath(debtId)}/preview`, { method: 'POST', body: { matchedOnly: true } })
      setMatched(result.matched)
      setPreview(null); setReceipt(null)
    })
  }

  async function runPreview() {
    await run(async () => {
      const body = mode === 'FIXED' ? { excessAsPrincipal, fixedSplits: fixedSplits() } : { excessAsPrincipal }
      setPreview(await statementsApi<Preview>(`${rulePath(debtId)}/preview`, { method: 'POST', body }))
      setReceipt(null)
    })
  }

  async function propose() {
    await run(async () => {
      const body = {
        requestId: crypto.randomUUID(),
        excessAsPrincipal,
        ...(mode === 'FIXED' ? { fixedSplits: fixedSplits() } : {}),
      }
      const created = await statementsApi<Receipt>(`${rulePath(debtId)}/proposals`, { method: 'POST', body })
      setReceipt(created)
      setNotice('Proposal stored. Nothing is applied until you approve it on the review page.')
    })
  }

  if (debts.length === 0) {
    return (
      <div className="space-y-2">
        <h3 className="text-sm font-semibold">Debt payment splits</h3>
        <p className="text-xs text-muted-foreground">Add a non-card debt above, then split its payments into principal and interest here.</p>
      </div>
    )
  }

  return (
    <div className="space-y-3">
      <div className="flex items-baseline justify-between gap-2">
        <h3 className="text-sm font-semibold">Debt payment splits</h3>
        <select value={debtId} onChange={event => setDebtId(event.target.value)} className="rounded-md border px-2 py-1 text-xs" aria-label="Debt">
          {debts.map(debt => <option key={debt.debtId} value={debt.debtId}>{debt.label}</option>)}
        </select>
      </div>
      <p className="text-xs text-muted-foreground">
        Match this debt&apos;s payments and preview the principal/interest split. Anchored mode needs dated lender
        balances (add them in the schedule above); fixed mode uses amounts you enter per payment from the statement.
        Proposals are reviewed before anything is applied.
      </p>
      {error && <p className="text-xs text-red-600" role="alert">{error}</p>}
      {notice && <p className="text-xs text-green-700" role="status">{notice}</p>}

      <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
        <label className="text-xs space-y-1">
          <span className="font-medium">Match account</span>
          <select value={matchAccountId} onChange={event => setMatchAccountId(event.target.value)} className="w-full rounded-md border px-2 py-1.5 text-sm">
            <option value="">Any account</option>
            {accounts.map(account => <option key={account.id} value={account.id}>{account.name}</option>)}
          </select>
        </label>
        <label className="text-xs space-y-1">
          <span className="font-medium">Match payee</span>
          <select value={matchPayeeId} onChange={event => setMatchPayeeId(event.target.value)} className="w-full rounded-md border px-2 py-1.5 text-sm">
            <option value="">Any payee</option>
            {payees.map(payee => <option key={payee.id} value={payee.id}>{payee.name}</option>)}
          </select>
        </label>
        <label className="text-xs space-y-1">
          <span className="font-medium">Match description contains</span>
          <input value={matchDescription} onChange={event => setMatchDescription(event.target.value)} placeholder="Vehicle loan" className="w-full rounded-md border px-2 py-1.5 text-sm" />
        </label>
        <label className="text-xs space-y-1">
          <span className="font-medium">Scheduled payment ($)</span>
          <input value={scheduledPayment} onChange={event => setScheduledPayment(event.target.value)} placeholder="1000.00" className="w-full rounded-md border px-2 py-1.5 text-sm" />
        </label>
        <CategorySelect label="Principal category" value={principalCategoryId} onChange={setPrincipalCategoryId} groups={groups} />
        <CategorySelect label="Interest category" value={interestCategoryId} onChange={setInterestCategoryId} groups={groups} />
        <label className="text-xs space-y-1">
          <span className="font-medium">Escrow (PITI)</span>
          <select value={escrowMode} onChange={event => setEscrowMode(event.target.value as EscrowMode)} className="w-full rounded-md border px-2 py-1.5 text-sm">
            <option value="NONE">None — principal/interest only</option>
            <option value="FIXED_MONTHLY">Fixed monthly escrow</option>
            <option value="PER_PAYMENT_OVERRIDE">Per-payment escrow (fixed entry)</option>
          </select>
        </label>
        <label className="text-xs space-y-1">
          <span className="font-medium">Scheduled escrow ($)</span>
          <input value={scheduledEscrow} onChange={event => setScheduledEscrow(event.target.value)} placeholder="350.00" disabled={escrowMode === 'NONE'} className="w-full rounded-md border px-2 py-1.5 text-sm disabled:opacity-50" />
        </label>
        <CategorySelect label="Escrow category" value={escrowCategoryId} onChange={setEscrowCategoryId} groups={groups} />
        <label className="text-xs space-y-1">
          <span className="font-medium">Project (optional)</span>
          <select value={projectId} onChange={event => setProjectId(event.target.value)} className="w-full rounded-md border px-2 py-1.5 text-sm">
            <option value="">Unassigned</option>
            {projects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
          </select>
        </label>
        <label className="flex items-center gap-2 text-xs pt-5">
          <input type="checkbox" checked={excessAsPrincipal} onChange={event => setExcessAsPrincipal(event.target.checked)} />
          Overpayment excess counts as principal
        </label>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <button type="button" onClick={() => void saveRule()} disabled={busy || !debtId}
          className="rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground disabled:opacity-50">
          {busy ? 'Working…' : 'Save rule'}
        </button>
        <label className="text-xs space-y-1">
          <span className="sr-only">Preview mode</span>
          <select value={mode} onChange={event => { setMode(event.target.value as 'ANCHORED' | 'FIXED'); setPreview(null); setReceipt(null) }} className="rounded-md border px-2 py-1.5 text-xs">
            <option value="ANCHORED">Anchored (statement balances)</option>
            <option value="FIXED">Fixed (enter per payment)</option>
          </select>
        </label>
        {mode === 'FIXED'
          ? <button type="button" onClick={() => void loadMatched()} disabled={busy || !debtId} className="rounded-md border px-3 py-1.5 text-xs font-medium disabled:opacity-50">Load matched payments</button>
          : <button type="button" onClick={() => void runPreview()} disabled={busy || !debtId} className="rounded-md border px-3 py-1.5 text-xs font-medium disabled:opacity-50">Preview anchored split</button>}
      </div>

      {mode === 'FIXED' && matched.length > 0 && (
        <div className="space-y-2">
          <p className="text-xs text-muted-foreground">Enter the principal{escrowMode === 'NONE' ? '' : ' and escrow'} portion{escrowMode === 'NONE' ? '' : 's'} of each payment exactly as the lender statement shows it; interest is the remainder.</p>
          <div className="overflow-auto rounded-md border">
            <table className="w-full text-xs">
              <thead className="bg-muted/40"><tr>
                <th className="px-3 py-1.5 text-left font-medium">Date</th>
                <th className="px-3 py-1.5 text-left font-medium">Description</th>
                <th className="px-3 py-1.5 text-right font-medium">Payment</th>
                <th className="px-3 py-1.5 text-right font-medium">Principal ($)</th>
                {escrowMode !== 'NONE' && <th className="px-3 py-1.5 text-right font-medium">Escrow ($)</th>}
                <th className="px-3 py-1.5 text-right font-medium">Interest</th>
              </tr></thead>
              <tbody>
                {matched.map(payment => {
                  const entered = fixedPrincipal[payment.transactionId]
                  const enteredEscrow = fixedEscrow[payment.transactionId]
                  let interest = '—'
                  if (entered) {
                    try { interest = formatCents(-payment.amountCents - parseMoneyToCents(entered) - (escrowMode === 'NONE' ? 0 : parseMoneyToCents(enteredEscrow ?? ''))) } catch { interest = 'invalid' }
                  }
                  return (
                    <tr key={payment.transactionId} className="border-t">
                      <td className="px-3 py-1.5">{payment.date}</td>
                      <td className="px-3 py-1.5">{payment.description}</td>
                      <td className="px-3 py-1.5 text-right tabular-nums">{formatCents(-payment.amountCents)}</td>
                      <td className="px-3 py-1.5 text-right">
                        <input value={entered ?? ''} placeholder="0.00" aria-label={`Principal for ${payment.date}`}
                          onChange={event => setFixedPrincipal(previous => ({ ...previous, [payment.transactionId]: event.target.value }))}
                          className="w-24 rounded border px-1.5 py-0.5 text-right" />
                      </td>
                      {escrowMode !== 'NONE' && (
                        <td className="px-3 py-1.5 text-right">
                          <input value={enteredEscrow ?? ''} placeholder="0.00" aria-label={`Escrow for ${payment.date}`}
                            onChange={event => setFixedEscrow(previous => ({ ...previous, [payment.transactionId]: event.target.value }))}
                            className="w-24 rounded border px-1.5 py-0.5 text-right" />
                        </td>
                      )}
                      <td className="px-3 py-1.5 text-right tabular-nums">{interest}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
          <button type="button" onClick={() => void runPreview()} disabled={busy} className="rounded-md border px-3 py-1.5 text-xs font-medium disabled:opacity-50">Preview fixed split</button>
        </div>
      )}

      {preview && (
        <div className="space-y-2">
          <p className="text-xs text-muted-foreground">
            {preview.mode === 'FIXED' ? 'Owner-entered fixed splits' : 'Anchored on statement balances'} — principal {formatCents(preview.totals.principalCents)}, interest {formatCents(preview.totals.interestCents)}{preview.totals.escrowCents ? `, escrow ${formatCents(preview.totals.escrowCents)}` : ''}.
          </p>
          <div className="overflow-auto rounded-md border">
            <table className="w-full text-xs">
              <thead className="bg-muted/40"><tr>
                <th className="px-3 py-1.5 text-left font-medium">Date</th>
                <th className="px-3 py-1.5 text-right font-medium">Payment</th>
                <th className="px-3 py-1.5 text-right font-medium">Principal</th>
                <th className="px-3 py-1.5 text-right font-medium">Interest</th>
                {preview.totals.escrowCents !== 0 && <th className="px-3 py-1.5 text-right font-medium">Escrow</th>}
                <th className="px-3 py-1.5 text-left font-medium">Flags</th>
              </tr></thead>
              <tbody>
                {preview.payments.map(payment => (
                  <tr key={payment.transactionId} className="border-t">
                    <td className="px-3 py-1.5">{payment.date}</td>
                    <td className="px-3 py-1.5 text-right tabular-nums">{formatCents(-payment.amountCents)}</td>
                    <td className="px-3 py-1.5 text-right tabular-nums">{formatCents(payment.principalCents)}</td>
                    <td className="px-3 py-1.5 text-right tabular-nums">{formatCents(payment.interestCents)}</td>
                    {preview.totals.escrowCents !== 0 && <td className="px-3 py-1.5 text-right tabular-nums">{formatCents(payment.escrowCents)}</td>}
                    <td className="px-3 py-1.5 text-[10px] text-muted-foreground">{payment.flags.join(', ')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <button type="button" onClick={() => void propose()} disabled={busy} className="rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground disabled:opacity-50">
            Propose for review
          </button>
        </div>
      )}

      {receipt && (
        <p className="text-xs">
          Proposal {receipt.status}:{' '}
          <a className="underline underline-offset-2" href={`/transactions/debt-split-batches/${receipt.id}`}>review and approve</a>
        </p>
      )}
    </div>
  )
}
