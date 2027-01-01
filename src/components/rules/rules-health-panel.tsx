'use client'

import { useEffect, useRef, useState } from 'react'
import { Activity, AlertCircle, CheckCircle2, ChevronDown, Loader2 } from 'lucide-react'
import type { RulesHealthExamples, RulesHealthLostTo, RulesHealthMissingAutomationEntry, RulesHealthResult } from '@/lib/rules/rules-health'

export interface RulesHealthAccount { id: string; name: string; currency: string }

const MAX_ACCOUNTS = 50
const dateCls = 'mt-1 rounded-md border border-black/15 px-2 py-1.5 text-[13px] focus:outline-none focus:ring-1 focus:ring-[#534AB7]/30'
const muted = 'text-[12px] text-muted-foreground'
const noneCls = `${muted} mt-1`

function defaultDateRange(): { dateFrom: string; dateTo: string } {
  const today = new Date()
  const from = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()))
  from.setUTCDate(from.getUTCDate() - 89) // 90 UTC days ending today, inclusive
  return { dateFrom: from.toISOString().slice(0, 10), dateTo: today.toISOString().slice(0, 10) }
}

function hasFindings(r: RulesHealthResult): boolean {
  return r.overlap.distinctTransactionCount > 0 || r.redundancy.length > 0 ||
    r.ineffective.zeroMatches.length > 0 || r.ineffective.zeroWins.length > 0 ||
    r.missingAutomation.length > 0 || r.broadMatches.length > 0
}

function ExamplesBlock({ examples, label }: { examples: RulesHealthExamples; label: string }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="mt-1.5">
      <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} className="text-[12px] font-medium text-[#534AB7] underline hover:no-underline">
        {open ? 'Hide' : 'Show'} examples for {label} ({examples.total})
      </button>
      {open && (
        <div className="mt-1.5">
          <ul className="space-y-1 text-[12px] text-muted-foreground">
            {examples.items.map((item) => (
              <li key={item.transactionId} className="flex flex-wrap gap-x-2">
                <span>{item.date}</span><span className="text-foreground">{item.description}</span>
                <span>{item.amount} {item.currency}</span><span>{item.accountName}</span>
              </li>
            ))}
          </ul>
          <p className="mt-1 text-[11px] text-muted-foreground">
            Showing {examples.items.length} of {examples.total} examples.{examples.truncated ? ' List truncated at 20 examples.' : ''}
          </p>
        </div>
      )}
    </div>
  )
}

function LostToList({ lostTo, labelPrefix }: { lostTo: RulesHealthLostTo[]; labelPrefix: string }) {
  if (lostTo.length === 0) return null
  return (
    <ul className="mt-1.5 space-y-2">
      {lostTo.map((e) => (
        <li key={e.winningRuleId} className={muted}>
          <span>Lost {e.count} to {e.winningRuleName} (priority {e.winningRulePriority}){e.differingFields.length > 0 ? ` — differs in: ${e.differingFields.join(', ')}` : ' — same action fields'}</span>
          <ExamplesBlock examples={e.examples} label={`${labelPrefix} lost to ${e.winningRuleName}`} />
        </li>
      ))}
    </ul>
  )
}

function Section({ title, description, children }: { title: string; description?: string; children: React.ReactNode }) {
  return (
    <section className="border-t border-black/10 px-4 py-3">
      <h3 className="text-[13px] font-medium">{title}</h3>
      {description && <p className={`mt-0.5 ${muted}`}>{description}</p>}
      <div className="mt-2">{children}</div>
    </section>
  )
}

function MissingGroup({ heading, entries }: { heading: 'Absent' | 'Conflicting'; entries: RulesHealthMissingAutomationEntry[] }) {
  return (
    <>
      <h4 className="text-[12px] font-medium">{heading}</h4>
      {entries.length === 0 ? <p className={noneCls}>None {heading.toLowerCase()} in this scope.</p> : (
        <ul className="mt-1.5 space-y-2">
          {entries.map((e) => (
            <li key={`${e.kind}-${e.payeeId}`} className="text-[13px]">
              <span className="font-medium">{e.payeeName}</span>{' '}
              <span className={muted}>— {heading}, {e.count} entries</span>
              <ExamplesBlock examples={e.examples} label={e.payeeName} />
            </li>
          ))}
        </ul>
      )}
    </>
  )
}

type PanelStatus = 'idle' | 'loading' | 'error' | 'done'

export function RulesHealthPanel({ accounts }: { accounts: RulesHealthAccount[] }) {
  const [open, setOpen] = useState(true)
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set(accounts.slice(0, MAX_ACCOUNTS).map((a) => a.id)))
  const [{ dateFrom, dateTo }, setRange] = useState(defaultDateRange)
  const [status, setStatus] = useState<PanelStatus>('idle')
  const [result, setResult] = useState<RulesHealthResult | null>(null)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const controllerRef = useRef<AbortController | null>(null)
  useEffect(() => () => controllerRef.current?.abort(), [])

  function toggleAccount(id: string) {
    setSelectedIds((prev) => { const next = new Set(prev); if (!next.delete(id)) next.add(id); return next })
  }

  async function checkRules() {
    if (selectedIds.size === 0) { setResult(null); setErrorMessage('Choose at least one account.'); setStatus('error'); return }
    if (!dateFrom || !dateTo || dateFrom > dateTo) { setResult(null); setErrorMessage('dateFrom must be on or before dateTo.'); setStatus('error'); return }
    controllerRef.current?.abort()
    const controller = new AbortController()
    controllerRef.current = controller
    setStatus('loading'); setErrorMessage(null); setResult(null)
    const params = new URLSearchParams({ accountIds: [...selectedIds].join(','), dateFrom, dateTo })
    try {
      const res = await fetch(`/api/rules/health?${params.toString()}`, { signal: controller.signal })
      const json = (await res.json().catch(() => null)) as RulesHealthResult | { data?: RulesHealthResult | null; error?: string | null; message?: string } | null
      if (!res.ok) throw new Error((json && 'error' in json && json.error) || (json && 'message' in json && json.message) || `Rules health check failed (${res.status}).`)
      const data = json && 'checkedCount' in json ? (json as RulesHealthResult) : json && 'data' in json ? json.data : null
      if (!data || typeof data.checkedCount !== 'number') throw new Error('Rules health evaluation returned an unexpected response.')
      setResult(data); setStatus('done')
    } catch (err) {
      if (controller.signal.aborted || (err instanceof Error && err.name === 'AbortError')) return
      setResult(null); setErrorMessage(err instanceof Error && err.message ? err.message : 'Rules health check failed.'); setStatus('error')
    }
  }

  const found = result ? hasFindings(result) : false
  const overlappingStats = result ? result.overlap.ruleStats.filter((s) => s.losses > 0) : []
  const missingByKind = (kind: 'absent' | 'conflicting') => result ? result.missingAutomation.filter((e) => e.kind === kind) : []

  return (
    <div className="rounded-xl border border-black/10 bg-white overflow-hidden">
      <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} className="w-full flex items-center justify-between gap-3 px-4 py-3 text-left hover:bg-muted/50 transition-colors">
        <div className="flex items-center gap-2.5">
          <Activity className="w-4 h-4 text-[#534AB7] shrink-0" aria-hidden />
          <div>
            <span className="flex flex-wrap items-center gap-2 text-sm font-medium">
              Rules Health
              <span className="rounded-full border border-[#534AB7]/30 bg-[#EEEDFE] px-2 py-0.5 text-[11px] font-medium text-[#3C3489]">if imported today</span>
            </span>
            <p className="text-[11px] text-muted-foreground mt-0.5">Read-only check of active rules against entries in scope, as if imported today. This does not show which rule ran historically.</p>
          </div>
        </div>
        <ChevronDown className={`w-4 h-4 shrink-0 text-muted-foreground transition-transform ${open ? 'rotate-180' : ''}`} aria-hidden />
      </button>

      {open && (
        <div className="border-t border-black/10">
          <div className="px-4 py-3 space-y-3">
            <fieldset>
              <legend className="text-[12px] font-medium">Accounts</legend>
              {accounts.length === 0 ? <p className={`${muted} mt-1`}>No accounts available to check.</p> : (
                <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1.5">
                  {accounts.slice(0, MAX_ACCOUNTS).map((a) => (
                    <label key={a.id} className="flex items-center gap-1.5 text-[13px]">
                      <input type="checkbox" checked={selectedIds.has(a.id)} onChange={() => toggleAccount(a.id)} />{a.name} ({a.currency})
                    </label>
                  ))}
                </div>
              )}
            </fieldset>
            <div className="flex flex-wrap items-end gap-3">
              <div>
                <label htmlFor="rules-health-from" className="block text-[12px] font-medium">From</label>
                <input id="rules-health-from" type="date" value={dateFrom} onChange={(e) => setRange((r) => ({ ...r, dateFrom: e.target.value }))} className={dateCls} />
              </div>
              <div>
                <label htmlFor="rules-health-to" className="block text-[12px] font-medium">To</label>
                <input id="rules-health-to" type="date" value={dateTo} onChange={(e) => setRange((r) => ({ ...r, dateTo: e.target.value }))} className={dateCls} />
              </div>
              <button type="button" onClick={() => void checkRules()} disabled={status === 'loading' || accounts.length === 0} className="rounded-md bg-[#3C3489] px-4 py-1.5 text-sm font-medium text-[#EEEDFE] hover:bg-[#2d2770] disabled:opacity-50 transition-colors">
                {status === 'loading' ? 'Checking…' : 'Check rules'}
              </button>
            </div>
            <p className="text-[11px] text-muted-foreground">Read-only — checking never changes rules or entries.</p>
          </div>

          {status === 'idle' && <p className="border-t border-black/10 px-4 py-3 text-[13px] text-muted-foreground">Choose a scope and click Check rules.</p>}

          {status === 'loading' && (
            <p role="status" className="flex items-center gap-2 border-t border-black/10 px-4 py-3 text-[13px] text-muted-foreground">
              <Loader2 className="w-4 h-4 animate-spin" aria-hidden />Checking rules…
            </p>
          )}

          {status === 'error' && errorMessage && (
            <div role="alert" className="border-t border-red-200 bg-red-50 px-4 py-3">
              <p className="flex items-center gap-2 text-[13px] font-medium text-red-800"><AlertCircle className="w-4 h-4 shrink-0" aria-hidden />Evaluation unavailable</p>
              <p className="mt-1 text-[13px] text-red-700">{errorMessage}</p>
              <p className="mt-1 text-[12px] text-red-700">No evaluation was completed for this scope — this is not a finding-free result.</p>
            </div>
          )}

          {status === 'done' && result && !found && (
            <p className="flex items-center gap-2 border-t border-black/10 px-4 py-3 text-[13px] text-muted-foreground">
              <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600" aria-hidden />
              Checked {result.checkedCount} entries across {result.activeRuleCount} active rules — no findings in this scope.
            </p>
          )}

          {status === 'done' && result && found && (
            <div>
              <p className="border-t border-black/10 px-4 py-3 text-[13px] text-muted-foreground">Checked {result.checkedCount} entries across {result.activeRuleCount} active rules, if imported today. Counts across sections are not additive — one entry can appear in several sections.</p>

              <Section title="Overlaps" description={`${result.overlap.distinctTransactionCount} distinct entries matched more than one active rule. Counts across sections are not additive.`}>
                {overlappingStats.length === 0 ? <p className={muted}>None in this scope.</p> : (
                  <ul className="space-y-3">
                    {overlappingStats.map((s) => (
                      <li key={s.ruleId} className="text-[13px]">
                        <span className="font-medium">{s.name}</span> <span className={muted}>(priority {s.priority}) — Matched {s.matches} · won {s.wins} · lost {s.losses}</span>
                        <LostToList lostTo={s.lostTo} labelPrefix={s.name} />
                      </li>
                    ))}
                  </ul>
                )}
              </Section>

              <Section title="Possible redundancies" description="Identical match sets with completely equivalent actions.">
                {result.redundancy.length === 0 ? <p className={muted}>None in this scope.</p> : (
                  <ul className="space-y-3">
                    {result.redundancy.map((p) => (
                      <li key={`${p.earlierRuleId}-${p.laterRuleId}`} className="text-[13px]">
                        <span className="font-medium">{p.earlierRuleName} (priority {p.earlierRulePriority})</span>{' '}
                        <span className={muted}>and {p.laterRuleName} (priority {p.laterRulePriority}) — identical match set, equivalent actions, {p.matchCount} entries</span>
                        <ExamplesBlock examples={p.examples} label={`${p.earlierRuleName} and ${p.laterRuleName}`} />
                      </li>
                    ))}
                  </ul>
                )}
              </Section>

              <Section title="Ineffective in this sample" description="Active rules that matched nothing, or matched but never won.">
                <h4 className="text-[12px] font-medium">No matches</h4>
                {result.ineffective.zeroMatches.length === 0 ? <p className={noneCls}>None in this scope.</p> : (
                  <ul className="mt-1.5 space-y-2">
                    {result.ineffective.zeroMatches.map((e) => (
                      <li key={e.ruleId} className="text-[13px]">
                        <span className="font-medium">{e.name}</span> <span className={muted}>(priority {e.priority}) — 0 matches</span>
                        {e.unavailableImportFields.length > 0 && (
                          <p className={`mt-0.5 ${muted}`}>Not available on import: {e.unavailableImportFields.join(', ')}. Payee and tags aren&apos;t available on import, so a condition using them cannot match a fresh import.{e.allConditionsUnavailable ? ' All conditions in the effective group are unavailable on import.' : ''}</p>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
                <h4 className="mt-3 text-[12px] font-medium">Matched, won 0</h4>
                {result.ineffective.zeroWins.length === 0 ? <p className={noneCls}>None in this scope.</p> : (
                  <ul className="mt-1.5 space-y-3">
                    {result.ineffective.zeroWins.map((e) => (
                      <li key={e.ruleId} className="text-[13px]">
                        <span className="font-medium">{e.name}</span> <span className={muted}>(priority {e.priority}) — Matched {e.matches}, won 0 · lost {e.losses}</span>
                        <LostToList lostTo={e.lostTo} labelPrefix={e.name} />
                      </li>
                    ))}
                  </ul>
                )}
              </Section>

              <Section title="Missing automation" description="Entries with an owned Payee where the winning rule, if imported today, would not assign that Payee.">
                <MissingGroup heading="Absent" entries={missingByKind('absent')} />
                <div className="mt-3"><MissingGroup heading="Conflicting" entries={missingByKind('conflicting')} /></div>
              </Section>

              <Section title="Possibly too broad" description="One rule matching entries stored under several distinct owned Payees.">
                {result.broadMatches.length === 0 ? <p className={muted}>None in this scope.</p> : (
                  <ul className="space-y-3">
                    {result.broadMatches.map((e) => (
                      <li key={e.ruleId} className="text-[13px]">
                        <span className="font-medium">{e.name}</span>{' '}
                        <span className={muted}>(priority {e.priority}) — {e.matchCount} matched entries across {e.distinctPayees.length} distinct owned Payees</span>
                        <p className={`mt-0.5 ${muted}`}>Distinct owned Payees: {e.distinctPayees.map((p) => `${p.payeeName} (${p.count})`).join(', ')}</p>
                        <ExamplesBlock examples={e.examples} label={e.name} />
                      </li>
                    ))}
                  </ul>
                )}
              </Section>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
