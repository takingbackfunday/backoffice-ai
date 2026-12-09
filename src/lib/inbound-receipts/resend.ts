/**
 * Resend *receiving* API access for email-in receipts (SDD §3.12 step 5).
 * Attachment download URLs are short-lived: they are fetched fresh on every
 * processing attempt and never persisted or logged.
 */

export interface FetchedAttachmentMeta {
  id: string
  filename: string | null
  contentType: string | null
  downloadUrl: string | null
}

export interface FetchedReceivedEmail {
  text: string | null
  html: string | null
  attachments: FetchedAttachmentMeta[]
}

function resendApiKey(): string {
  const key = process.env.RESEND_API_KEY
  if (!key) throw new Error('RESEND_API_KEY is required for inbound email processing')
  return key
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : null
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

export async function fetchReceivedEmail(emailId: string): Promise<FetchedReceivedEmail> {
  const res = await fetch(`https://api.resend.com/emails/receiving/${encodeURIComponent(emailId)}`, {
    headers: { Authorization: `Bearer ${resendApiKey()}` },
  })
  if (!res.ok) throw new Error(`Resend receiving fetch failed (${res.status})`)
  const body = asRecord(await res.json())
  const data = asRecord(body?.data) ?? body ?? {}

  const rawAttachments = Array.isArray(data.attachments) ? data.attachments : []
  const attachments = rawAttachments.flatMap(att => {
    const a = asRecord(att)
    const id = a ? asString(a.id) : null
    if (!a || !id) return []
    return [{
      id,
      filename: asString(a.filename),
      contentType: asString(a.content_type) ?? asString(a.contentType),
      downloadUrl: asString(a.download_url) ?? asString(a.downloadUrl),
    }]
  })

  return {
    text: asString(data.text),
    html: asString(data.html),
    attachments,
  }
}

/** Resolve a fresh download URL for one attachment, then download its bytes. */
export async function downloadReceivedAttachment(
  emailId: string,
  attachment: FetchedAttachmentMeta,
): Promise<Buffer> {
  let downloadUrl = attachment.downloadUrl
  if (!downloadUrl) {
    const res = await fetch(
      `https://api.resend.com/emails/receiving/${encodeURIComponent(emailId)}/attachments/${encodeURIComponent(attachment.id)}`,
      { headers: { Authorization: `Bearer ${resendApiKey()}` } },
    )
    if (!res.ok) throw new Error(`Resend attachment lookup failed (${res.status})`)
    const body = asRecord(await res.json())
    const data = asRecord(body?.data) ?? body ?? {}
    downloadUrl = asString(data.download_url) ?? asString(data.downloadUrl)
  }
  if (!downloadUrl) throw new Error('Resend attachment has no download URL')

  const file = await fetch(downloadUrl)
  if (!file.ok) throw new Error(`Attachment download failed (${file.status})`)
  return Buffer.from(await file.arrayBuffer())
}
