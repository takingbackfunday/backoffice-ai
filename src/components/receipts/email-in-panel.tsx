'use client'

import { useEffect, useState } from 'react'
import { Mail, RefreshCw } from 'lucide-react'

interface InboundEmailRow {
  id: string
  receivedAt: string
  fromAddress: string
  subject: string | null
  senderTrust: 'OWNER_VERIFIED' | 'UNVERIFIED'
  status: string
  ignoredReason: string | null
  attachmentCount: number
  receiptCount: number
  lastError: string | null
}

function reasonLabel(row: InboundEmailRow): string | null {
  if (row.ignoredReason === 'gmail-forwarding-confirmation') return 'Gmail forwarding confirmation — confirm it in Gmail'
  if (row.ignoredReason === 'daily-limit-exceeded') return 'Daily limit (50/day) exceeded'
  if (row.ignoredReason === 'no-usable-attachment') return 'No usable attachment'
  if (row.ignoredReason === 'no-usable-content') return 'No usable content'
  return row.ignoredReason
}

/**
 * Email-in settings + inbox (Checkpoint D2). Rendered only when
 * INBOUND_RECEIPTS_ENABLED=1 (server-side gate in the receipts page).
 * Shows the forwarding address, attended rotation, and per-email processing
 * outcomes so "why didn't it show up" always has an answer.
 */
export function EmailInPanel() {
  const [address, setAddress] = useState<string | null>(null)
  const [rows, setRows] = useState<InboundEmailRow[]>([])
  const [rotating, setRotating] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function load() {
    try {
      const [aliasRes, inboxRes] = await Promise.all([
        fetch('/api/receipts/inbound-alias'),
        fetch('/api/receipts/inbound'),
      ])
      const aliasJson = await aliasRes.json().catch(() => null)
      const inboxJson = await inboxRes.json().catch(() => null)
      if (aliasJson?.data?.address) setAddress(aliasJson.data.address)
      if (Array.isArray(inboxJson?.data?.items)) setRows(inboxJson.data.items)
    } catch {
      setError('Could not load email-in settings')
    }
  }

  useEffect(() => { void load() }, [])

  async function rotate() {
    if (!window.confirm('Rotate your forwarding address? The old address keeps working for 14 days.')) return
    setRotating(true)
    setError(null)
    try {
      const res = await fetch('/api/receipts/inbound-alias/rotate', { method: 'POST' })
      const json = await res.json().catch(() => null)
      if (!res.ok) {
        setError(json?.error ?? 'Rotation failed')
        return
      }
      if (json?.data?.address) setAddress(json.data.address)
    } catch {
      setError('Rotation failed')
    } finally {
      setRotating(false)
    }
  }

  return (
    <section className="border-t p-6" aria-label="Email-in receipts">
      <div className="max-w-4xl">
        <div className="mb-1 flex items-center gap-2">
          <Mail className="h-4 w-4 text-muted-foreground" />
          <h2 className="text-sm font-semibold">Email-in receipts</h2>
        </div>
        <p className="mb-3 text-xs text-muted-foreground">
          Forward receipts to your address below. They arrive as reviewable receipts — nothing from email touches your ledger.
        </p>

        <div className="mb-4 flex flex-wrap items-center gap-2">
          <code className="rounded border bg-muted/40 px-2 py-1 text-xs">
            {address ?? 'Loading…'}
          </code>
          <button
            type="button"
            onClick={() => void rotate()}
            disabled={rotating || !address}
            className="inline-flex items-center gap-1 rounded-md border px-2 py-1 text-xs font-medium hover:bg-muted disabled:opacity-50"
          >
            <RefreshCw className="h-3 w-3" />
            {rotating ? 'Rotating…' : 'Rotate address'}
          </button>
        </div>

        {error && <p className="mb-3 text-xs text-destructive">{error}</p>}

        {rows.length === 0 ? (
          <p className="text-xs text-muted-foreground">No emails received yet.</p>
        ) : (
          <div className="overflow-hidden rounded-lg border">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b bg-muted/40 text-xs text-muted-foreground">
                  <th className="px-3 py-2 text-left font-medium">From</th>
                  <th className="px-3 py-2 text-left font-medium">Subject</th>
                  <th className="px-3 py-2 text-left font-medium">Sender</th>
                  <th className="px-3 py-2 text-left font-medium">Status</th>
                  <th className="px-3 py-2 text-right font-medium">Receipts</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {rows.map(row => (
                  <tr key={row.id}>
                    <td className="px-3 py-2">{row.fromAddress}</td>
                    <td className="px-3 py-2 text-muted-foreground">{row.subject ?? '—'}</td>
                    <td className="px-3 py-2 text-muted-foreground">
                      {row.senderTrust === 'OWNER_VERIFIED' ? 'Verified' : 'Unverified'}
                    </td>
                    <td className="px-3 py-2">
                      <span className="text-muted-foreground">{row.status}</span>
                      {reasonLabel(row) && (
                        <span className="block text-xs text-muted-foreground">{reasonLabel(row)}</span>
                      )}
                      {row.status === 'FAILED' && row.lastError && (
                        <span className="block text-xs text-destructive">{row.lastError}</span>
                      )}
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums">{row.receiptCount}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  )
}
