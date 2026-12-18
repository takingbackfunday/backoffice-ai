'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { Loader2, MoreHorizontal } from 'lucide-react'
import { PortalDropdown } from '@/components/ui/portal-dropdown'
import { useOutsideClick } from '@/hooks/use-outside-click'

type MonitorType = 'RENT_CHECK' | 'SAVED_QUESTION' | 'REVIEW_CADENCE'
type MonitorStatus = 'ACTIVE' | 'PAUSED' | 'SNOOZED' | 'DISMISSED'

interface MonitorFinding {
  id: string
  monitorId: string
  dedupKey: string
  summary: string
  evidence: unknown
  dismissedAt: string | null
  createdAt: string
}

interface Monitor {
  id: string
  type: MonitorType
  status: MonitorStatus
  config: Record<string, unknown>
  snoozedUntil: string | null
  lastEvaluatedAt: string | null
  lastFindingHash: string | null
  createdAt: string
  findings: MonitorFinding[]
}

const TYPE_LABEL: Record<MonitorType, string> = {
  RENT_CHECK: 'Rent check',
  SAVED_QUESTION: 'Saved question',
  REVIEW_CADENCE: 'Review reminder',
}

function configSummary(m: Monitor): string {
  const c = m.config ?? {}
  if (m.type === 'SAVED_QUESTION') return String(c.questionText ?? 'No question text')
  if (m.type === 'RENT_CHECK') {
    const parts: string[] = []
    if (c.leaseId) parts.push(`Lease ${String(c.leaseId).slice(0, 8)}…`)
    if (c.periodMonth) parts.push(String(c.periodMonth))
    if (Array.isArray(c.accountIds)) parts.push(`${c.accountIds.length} account${c.accountIds.length === 1 ? '' : 's'}`)
    return parts.join(' · ') || 'Imported account'
  }
  return String(c.cadence ?? 'MONTHLY')
}

/**
 * Settings → AI & Automation · Proactive monitors (HA-P1–P6, HA-D4).
 * Deterministic checks only — no LLM calls, no financial writes, no messages.
 * Findings surface in Settings and Activity; this panel manages monitors and findings.
 */
export function MonitorsPanel() {
  const [monitors, setMonitors] = useState<Monitor[]>([])
  const [loading, setLoading] = useState(true)
  const [disabled, setDisabled] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [acting, setActing] = useState<string | null>(null)
  const [openMenu, setOpenMenu] = useState<string | null>(null)
  const anchorRefs = useRef<Record<string, HTMLButtonElement | null>>({})
  useOutsideClick(
    { current: null } as React.RefObject<HTMLElement | null>,
    () => setOpenMenu(null),
    { enabled: openMenu !== null, ignoreSelector: '[data-portal-dropdown]' },
  )

  const [type, setType] = useState<MonitorType>('REVIEW_CADENCE')
  const [questionText, setQuestionText] = useState('')
  const [periodMonth, setPeriodMonth] = useState('')
  const [leaseId, setLeaseId] = useState('')
  const [accountIds, setAccountIds] = useState('')
  const [cadence, setCadence] = useState<'MONTHLY' | 'QUARTERLY'>('MONTHLY')
  const [creating, setCreating] = useState(false)

  const refetch = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const res = await fetch('/api/monitors')
      if (res.status === 404) { setDisabled(true); setMonitors([]); return }
      if (!res.ok) { setError('Failed to load monitors'); return }
      const json = await res.json()
      setMonitors(json.data ?? [])
    } catch {
      setError('Failed to load monitors')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { void refetch() }, [refetch])

  async function create() {
    setCreating(true)
    setError(null)
    const accounts = accountIds.split(',').map(s => s.trim()).filter(Boolean)
    const base: Record<string, unknown> =
      type === 'SAVED_QUESTION'
        ? { questionText, ...(accounts.length ? { accountIds: accounts } : {}) }
        : type === 'RENT_CHECK'
          ? { ...(leaseId.trim() ? { leaseId: leaseId.trim() } : {}), ...(periodMonth ? { periodMonth } : {}), ...(accounts.length ? { accountIds: accounts } : {}) }
          : { cadence, ...(accounts.length ? { accountIds: accounts } : {}) }
    try {
      const res = await fetch('/api/monitors', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type, config: base }),
      })
      if (!res.ok) {
        const json = await res.json().catch(() => ({}))
        setError(json.error ?? 'Failed to create monitor')
        return
      }
      setQuestionText(''); setPeriodMonth(''); setLeaseId(''); setAccountIds('')
      await refetch()
    } catch {
      setError('Failed to create monitor')
    } finally {
      setCreating(false)
    }
  }

  async function patch(id: string, body: Record<string, unknown>) {
    setActing(id)
    setError(null)
    try {
      const res = await fetch(`/api/monitors/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      if (!res.ok) {
        const json = await res.json().catch(() => ({}))
        setError(json.error ?? 'Failed to update monitor')
        return
      }
      setOpenMenu(null)
      await refetch()
    } catch {
      setError('Failed to update monitor')
    } finally {
      setActing(null)
    }
  }

  async function remove(id: string) {
    if (!window.confirm('Delete this monitor and its findings?')) return
    setActing(id)
    try {
      const res = await fetch(`/api/monitors/${id}`, { method: 'DELETE' })
      if (!res.ok) { setError('Failed to delete monitor'); return }
      setOpenMenu(null)
      await refetch()
    } catch {
      setError('Failed to delete monitor')
    } finally {
      setActing(null)
    }
  }

  if (disabled) {
    return (
      <section id="monitors" aria-label="Proactive monitors" className="rounded-lg border bg-white mt-4">
        <div className="px-4 py-2.5 border-b bg-muted/30 rounded-t-lg">
          <p className="text-sm font-semibold uppercase tracking-wide text-gray-800">Proactive monitors</p>
        </div>
        <div className="px-4 py-3">
          <p className="text-sm text-muted-foreground">Proactive monitors are not enabled for this deployment.</p>
        </div>
      </section>
    )
  }

  const allFindings = monitors.flatMap(m => m.findings.map(f => ({ monitor: m, finding: f })))

  return (
    <section id="monitors" aria-label="Proactive monitors" className="rounded-lg border bg-white mt-4">
      <div className="px-4 py-2.5 border-b bg-muted/30 rounded-t-lg">
        <p className="text-sm font-semibold uppercase tracking-wide text-gray-800">Proactive monitors</p>
        <p className="text-sm text-muted-foreground mt-0.5">
          Opt-in checks that run on the next upload. Findings appear here in Settings and in Activity. No ledger entries are changed and no messages are sent.
        </p>
      </div>
      <div className="px-4 py-3 space-y-4">
        {error && <p className="text-sm text-red-600" role="alert">{error}</p>}

        <form
          onSubmit={e => { e.preventDefault(); void create() }}
          className="rounded-md border p-3 space-y-3"
          aria-label="Create monitor"
        >
          <p className="text-sm font-medium">New monitor</p>
          <div>
            <label htmlFor="mon-type" className="block text-sm font-medium mb-1">Type</label>
            <select
              id="mon-type"
              value={type}
              onChange={e => setType(e.target.value as MonitorType)}
              className="w-full rounded-md border px-3 py-2 text-sm min-h-[44px]"
            >
              <option value="REVIEW_CADENCE">Review reminder</option>
              <option value="RENT_CHECK">Rent check</option>
              <option value="SAVED_QUESTION">Saved question</option>
            </select>
          </div>
          <div>
            <label htmlFor="mon-accounts" className="block text-sm font-medium mb-1">Accounts (comma-separated IDs, optional)</label>
            <input
              id="mon-accounts"
              value={accountIds}
              onChange={e => setAccountIds(e.target.value)}
              placeholder="Leave blank for the imported account"
              className="w-full rounded-md border px-3 py-2 text-sm min-h-[44px]"
            />
          </div>
          {type === 'SAVED_QUESTION' && (
            <div>
              <label htmlFor="mon-question" className="block text-sm font-medium mb-1">Question</label>
              <input
                id="mon-question"
                value={questionText}
                onChange={e => setQuestionText(e.target.value)}
                placeholder="e.g. Did last month’s rent arrive?"
                required
                className="w-full rounded-md border px-3 py-2 text-sm min-h-[44px]"
              />
            </div>
          )}
          {type === 'RENT_CHECK' && (
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor="mon-lease" className="block text-sm font-medium mb-1">Lease ID (optional)</label>
                <input
                  id="mon-lease"
                  value={leaseId}
                  onChange={e => setLeaseId(e.target.value)}
                  className="w-full rounded-md border px-3 py-2 text-sm min-h-[44px]"
                />
              </div>
              <div>
                <label htmlFor="mon-month" className="block text-sm font-medium mb-1">Period (YYYY-MM, optional)</label>
                <input
                  id="mon-month"
                  value={periodMonth}
                  onChange={e => setPeriodMonth(e.target.value)}
                  placeholder="YYYY-MM"
                  pattern="\d{4}-(0[1-9]|1[0-2])"
                  className="w-full rounded-md border px-3 py-2 text-sm min-h-[44px]"
                />
              </div>
            </div>
          )}
          {type === 'REVIEW_CADENCE' && (
            <div>
              <label htmlFor="mon-cadence" className="block text-sm font-medium mb-1">Cadence</label>
              <select
                id="mon-cadence"
                value={cadence}
                onChange={e => setCadence(e.target.value as 'MONTHLY' | 'QUARTERLY')}
                className="w-full rounded-md border px-3 py-2 text-sm min-h-[44px]"
              >
                <option value="MONTHLY">Monthly</option>
                <option value="QUARTERLY">Quarterly</option>
              </select>
            </div>
          )}
          <button
            type="submit"
            disabled={creating}
            className="w-full rounded-md bg-primary text-primary-foreground text-sm font-medium min-h-[44px] disabled:opacity-50"
          >
            {creating ? 'Creating…' : 'Create monitor'}
          </button>
        </form>

        {loading ? (
          <div className="flex items-center justify-center py-6" aria-live="polite">
            <Loader2 className="w-4 h-4 animate-spin text-muted-foreground" aria-hidden />
          </div>
        ) : monitors.length === 0 ? (
          <p className="text-sm text-muted-foreground">No monitors yet. Create one above. Findings appear here in Settings and in Activity.</p>
        ) : (
          <ul className="space-y-2" aria-label="Monitors">
            {monitors.map(m => (
              <li key={m.id} className="rounded-md border px-3 py-2">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-sm font-medium">{TYPE_LABEL[m.type]}</p>
                    <p className="text-sm text-muted-foreground truncate">{configSummary(m)}</p>
                    <p className="text-sm text-muted-foreground">
                      Status: {m.status}
                      {m.status === 'SNOOZED' && m.snoozedUntil ? ` until ${m.snoozedUntil.slice(0, 10)}` : ''}
                    </p>
                  </div>
                  <div className="relative shrink-0">
                    <button
                      type="button"
                      aria-haspopup="menu"
                      aria-expanded={openMenu === m.id}
                      aria-label={`Actions for ${TYPE_LABEL[m.type]}`}
                      className="rounded-md border px-2 min-h-[44px] min-w-[44px] text-sm"
                      ref={el => { anchorRefs.current[m.id] = el }}
                      onClick={() => setOpenMenu(openMenu === m.id ? null : m.id)}
                      disabled={acting === m.id}
                    >
                      <MoreHorizontal className="w-4 h-4" aria-hidden />
                    </button>
                    <PortalDropdown
                      anchorRef={{ current: anchorRefs.current[m.id] ?? null }}
                      open={openMenu === m.id}
                      align="right"
                      className="min-w-44 rounded-md border bg-white shadow-lg p-1"
                    >
                      <div role="menu" aria-label="Monitor actions" className="flex flex-col">
                        {m.status === 'ACTIVE' && (
                          <>
                            <button type="button" role="menuitem" className="text-left text-sm px-3 py-2 min-h-[44px] rounded hover:bg-muted/50" onClick={() => void patch(m.id, { status: 'PAUSED' })}>Pause</button>
                            <button type="button" role="menuitem" className="text-left text-sm px-3 py-2 min-h-[44px] rounded hover:bg-muted/50" onClick={() => void patch(m.id, { status: 'SNOOZED', snoozedUntil: new Date(Date.now() + 7 * 86_400_000).toISOString() })}>Snooze 7 days</button>
                          </>
                        )}
                        {(m.status === 'PAUSED' || m.status === 'SNOOZED' || m.status === 'DISMISSED') && (
                          <button type="button" role="menuitem" className="text-left text-sm px-3 py-2 min-h-[44px] rounded hover:bg-muted/50" onClick={() => void patch(m.id, { status: 'ACTIVE', snoozedUntil: null })}>Resume</button>
                        )}
                        {m.status !== 'DISMISSED' && (
                          <button type="button" role="menuitem" className="text-left text-sm px-3 py-2 min-h-[44px] rounded hover:bg-muted/50" onClick={() => void patch(m.id, { status: 'DISMISSED' })}>Dismiss</button>
                        )}
                        <button type="button" role="menuitem" className="text-left text-sm px-3 py-2 min-h-[44px] rounded hover:bg-muted/50 text-red-600" onClick={() => void remove(m.id)}>Delete</button>
                      </div>
                    </PortalDropdown>
                  </div>
                </div>
                <p className="text-sm text-muted-foreground mt-1">
                  {m.findings.length} finding{m.findings.length === 1 ? '' : 's'}
                  {m.lastEvaluatedAt ? ` · last checked ${m.lastEvaluatedAt.slice(0, 10)}` : ''}
                </p>
              </li>
            ))}
          </ul>
        )}

        {allFindings.length > 0 && (
          <div aria-live="polite">
            <p className="text-sm font-medium mb-2">Recent findings</p>
            <ul className="space-y-2" aria-label="Findings">
              {allFindings.slice(0, 20).map(({ monitor, finding }) => (
                <li key={finding.id} className="rounded-md border px-3 py-2 flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-sm">{finding.summary}</p>
                    <p className="text-sm text-muted-foreground">{TYPE_LABEL[monitor.type]} · {finding.createdAt.slice(0, 10)}</p>
                  </div>
                  {finding.dismissedAt ? (
                    <span className="text-sm text-muted-foreground shrink-0">Dismissed</span>
                  ) : (
                    <button
                      type="button"
                      className="shrink-0 rounded-md border px-3 min-h-[44px] text-sm"
                      onClick={() => void patch(monitor.id, { findingId: finding.id, dismiss: true })}
                      disabled={acting === monitor.id}
                    >
                      Dismiss
                    </button>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </section>
  )
}
