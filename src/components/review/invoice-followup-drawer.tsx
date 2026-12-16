'use client'

import { useEffect, useState } from 'react'
import { InvoiceFollowupListSchema, InvoiceFollowupPreviewSchema, ReminderDraftSchema,
  type InvoiceFollowupPreview, type OpenInvoice, type ReminderDraft } from '@/lib/domain/review-schemas'
import { reviewError, reviewRequest } from '@/lib/domain/review-client'
import { ReviewSheet } from './review-sheet'
import { moneyText } from './format'
import { button, primary, field } from './styles'

/**
 * Stage C C3 (HA-C1): freelancer invoice follow-up. Draft only — no email
 * is sent from here; the owner copies or downloads the text to send it
 * themselves. Candidate credits never assign or record a payment; ambiguous
 * Unassigned rows are asked about once, per row.
 */
export function InvoiceFollowupDrawer({ reviewId, onClose }: {
  reviewId: string
  onClose: () => void
}) {
  const [invoices, setInvoices] = useState<OpenInvoice[]>([])
  const [invoiceId, setInvoiceId] = useState('')
  const [preview, setPreview] = useState<InvoiceFollowupPreview | null>(null)
  const [draft, setDraft] = useState<ReminderDraft | null>(null)
  const [subject, setSubject] = useState('')
  const [body, setBody] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [copied, setCopied] = useState(false)
  const [confirmedAmbiguous, setConfirmedAmbiguous] = useState<Set<string>>(new Set())

  useEffect(() => {
    let active = true
    reviewRequest(`/api/reviews/${encodeURIComponent(reviewId)}/invoice-followup/invoices`, InvoiceFollowupListSchema)
      .then(data => { if (active) setInvoices(data.invoices) })
      .catch(e => { if (active) setError(reviewError(e)) })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [reviewId])

  async function chooseInvoice(id: string) {
    setInvoiceId(id)
    setPreview(null)
    setDraft(null)
    setSubject('')
    setBody('')
    setCopied(false)
    setConfirmedAmbiguous(new Set())
    setError('')
    if (!id) return
    setLoading(true)
    try {
      const data = await reviewRequest(
        `/api/reviews/${encodeURIComponent(reviewId)}/invoice-followup/preview`,
        InvoiceFollowupPreviewSchema, { invoiceId: id })
      setPreview(data)
      if (data.invoice.canDraft) {
        const next = await reviewRequest(
          `/api/reviews/${encodeURIComponent(reviewId)}/invoice-followup/draft`,
          ReminderDraftSchema, { invoiceId: id })
        setDraft(next)
        setSubject(next.subject)
        setBody(next.body)
      }
    } catch (e) {
      setPreview(null)
      setDraft(null)
      setError(reviewError(e))
    } finally { setLoading(false) }
  }

  async function copyDraft() {
    const text = `Subject: ${subject}\n\n${body}`
    try {
      await navigator.clipboard.writeText(text)
      setCopied(true)
    } catch {
      setError('Copy did not work in this browser. Select the text and copy it manually.')
    }
  }

  function downloadDraft() {
    if (!preview) return
    const text = `To: ${draft?.recipientEmail ?? ''}\nSubject: ${subject}\n\n${body}\n`
    const blob = new Blob([text], { type: 'text/plain' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `reminder-${preview.invoice.invoiceNumber}.txt`
    link.click()
    URL.revokeObjectURL(url)
  }

  const ambiguous = preview?.candidates.filter(c => c.assignment === 'AMBIGUOUS_UNASSIGNED') ?? []
  const assigned = preview?.candidates.filter(c => c.assignment === 'ASSIGNED_TO_CLIENT') ?? []

  return (
    <ReviewSheet title="Invoice follow-up draft" description="Prepare a reminder for an issued invoice. Draft only — nothing is emailed from here." onClose={onClose}
      footer={<>
        <button type="button" className={button} onClick={onClose}>Close</button>
        <button type="button" className={button} disabled={!draft} onClick={downloadDraft}>Save draft (.txt)</button>
        <button type="button" className={primary} disabled={!draft} onClick={copyDraft}>
          {copied ? 'Copied' : 'Copy draft'}
        </button>
      </>}>
      <p role="status" className="rounded-lg border bg-muted/30 p-3">
        Draft — not sent. No email is sent from this screen. Review the candidate credits below
        before you copy or save, then send the text yourself if you choose.
      </p>
      {loading && !invoices.length && !preview && <p role="status">Loading open invoices…</p>}
      {error && <p role="alert" className="text-destructive">{error}</p>}
      <div className="space-y-2">
        <label className="block font-medium" htmlFor="followup-invoice">Issued invoice</label>
        <select id="followup-invoice" className={field} value={invoiceId}
          onChange={event => void chooseInvoice(event.target.value)}>
          <option value="">Choose an invoice…</option>
          {invoices.map(invoice => (
            <option key={invoice.id} value={invoice.id}>
              {invoice.invoiceNumber} · {invoice.clientName} · {moneyText(invoice.currency, invoice.balance)} due {invoice.dueDate}
            </option>
          ))}
        </select>
        {invoices.length === 0 && !loading && !error && (
          <p className="text-muted-foreground">No open issued invoices. Draft, void and paid invoices cannot be drafted.</p>
        )}
      </div>

      {preview && (
        <section aria-labelledby="followup-summary-heading" className="space-y-2">
          <h3 id="followup-summary-heading" className="font-medium">Invoice {preview.invoice.invoiceNumber}</h3>
          <p className="text-muted-foreground">
            {preview.invoice.clientName} · {preview.invoice.status} · Total {moneyText(preview.invoice.currency, preview.invoice.total)} · Paid {moneyText(preview.invoice.currency, preview.invoice.paid)} · Outstanding {moneyText(preview.invoice.currency, preview.invoice.balance)}
            {preview.invoice.recipientEmail ? ` · To: ${preview.invoice.recipientEmail}` : ''}
          </p>
          {!preview.invoice.canDraft && (
            <p role="status" className="rounded border p-2">{preview.invoice.reason ?? 'This invoice cannot be drafted.'}</p>
          )}
          <p className="text-muted-foreground">
            Checking bank credits in the selected accounts and dates ({preview.scope.periodStart} – {preview.scope.periodEnd}).
          </p>
        </section>
      )}

      {preview && assigned.length > 0 && (
        <section aria-labelledby="followup-assigned-heading" className="space-y-2">
          <h3 id="followup-assigned-heading" className="font-medium">Possible payments — assigned to this client</h3>
          <ul className="space-y-2">
            {assigned.map(credit => (
              <li key={credit.id} className="rounded-lg border p-3">
                <p className="font-medium">{credit.description}</p>
                <p className="text-muted-foreground">
                  {credit.date} · {credit.account} · {moneyText(credit.currency, credit.amount)}
                  {credit.exactBalanceMatch ? ' · Exactly matches the outstanding balance' : ''}
                  {credit.referencesInvoice ? ` · Mentions ${preview.invoice.invoiceNumber}` : ''}
                  {credit.possibleDuplicate ? ' · Possible repeat bank entry — check before sending' : ''}
                </p>
              </li>
            ))}
          </ul>
          <p className="text-muted-foreground">These credits are already assigned to this client. If one is this payment, record it in Transactions before sending.</p>
        </section>
      )}

      {preview && ambiguous.map(credit => {
        const confirmed = confirmedAmbiguous.has(credit.id)
        return (
          <section key={credit.id} aria-labelledby={`followup-ambiguous-${credit.id}`} className="space-y-2 rounded-lg border border-amber-500/60 p-3">
            <h3 id={`followup-ambiguous-${credit.id}`} className="font-medium">Unassigned credit — could this be the payment?</h3>
            <p className="font-medium">{credit.description}</p>
            <p className="text-muted-foreground">
              {credit.date} · {credit.account} · {moneyText(credit.currency, credit.amount)}
              {credit.exactBalanceMatch ? ' · Exactly matches the outstanding balance' : ''}
              {credit.referencesInvoice ? ` · Mentions ${preview.invoice.invoiceNumber}` : ''}
            </p>
            <p>This entry is Unassigned and Backoffice cannot tell who paid it. If it is this client’s payment, assign it to this client in Review first; otherwise ignore it when you send.</p>
            <label className="flex min-h-11 cursor-pointer items-center gap-2">
              <input type="checkbox" className="size-5 shrink-0" checked={confirmed}
                onChange={event => setConfirmedAmbiguous(previous => {
                  const next = new Set(previous)
                  if (event.target.checked) next.add(credit.id); else next.delete(credit.id)
                  return next
                })} />
              <span>I checked this entry — it {confirmed ? 'is' : 'may be'} not this invoice’s payment</span>
            </label>
          </section>
        )
      })}

      {preview && preview.invoice.canDraft && assigned.length === 0 && ambiguous.length === 0 && (
        <p role="status" className="rounded-lg border bg-muted/30 p-3">No candidate bank credits found. The balance still shows as outstanding.</p>
      )}

      {draft && (
        <section aria-labelledby="followup-draft-heading" className="space-y-2">
          <h3 id="followup-draft-heading" className="font-medium">Editable draft</h3>
          <label className="block font-medium" htmlFor="followup-subject">Subject</label>
          <input id="followup-subject" className={field} value={subject} onChange={event => { setSubject(event.target.value); setCopied(false) }} />
          <label className="block font-medium" htmlFor="followup-body">Message</label>
          <textarea id="followup-body" className={`${field} mt-1 min-h-40 py-2`} rows={10} value={body}
            onChange={event => { setBody(event.target.value); setCopied(false) }} />
          <p className="text-muted-foreground">Copy or save this draft to use it yourself. Backoffice will not send it, and the bank records are unchanged.</p>
        </section>
      )}
    </ReviewSheet>
  )
}
