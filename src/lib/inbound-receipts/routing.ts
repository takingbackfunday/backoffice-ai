import { createHash } from 'crypto'
import { GMAIL_FORWARDING_SENDER, MAX_SUBJECT_CHARS } from './config'

/**
 * Pure routing helpers for email-in receipts (SDD §3.12): token extraction,
 * alias matching, sender trust and Resend webhook payload normalization.
 * No DB or network access happens here — the service layer applies them.
 */

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}

/**
 * Extract an email address from a header value like `Name <a@b.c>` or bare
 * `a@b.c`. Only the domain is lowercased: the local part carries the
 * case-sensitive routing token (`receipts+<token>@…`).
 */
export function parseAddress(value: string): string {
  const match = value.match(/<([^>]+)>/)
  const address = (match ? match[1] : value).trim()
  const at = address.lastIndexOf('@')
  if (at < 0) return address.toLowerCase()
  return `${address.slice(0, at)}@${address.slice(at + 1).toLowerCase()}`
}

function addressesFrom(value: unknown): string[] {
  if (typeof value === 'string') return value.split(',').map(v => v.trim()).filter(Boolean).map(parseAddress)
  if (Array.isArray(value)) return value.flatMap(v => (typeof v === 'string' ? addressesFrom(v) : []))
  return []
}

/**
 * Candidate routing tokens from recipient addresses, in priority order:
 * `received_for` first (auto-forwards keep the original To), then To, then Cc.
 * The address form is `receipts+<token>@inbound.backoffice.cv`; any local part
 * reaches the webhook, so both the part after `+` and the whole local part
 * (before `@`) are candidates — only a hash match against an alias routes.
 */
export function recipientTokenCandidates(input: {
  receivedFor?: unknown
  to?: unknown
  cc?: unknown
}): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const address of [...addressesFrom(input.receivedFor), ...addressesFrom(input.to), ...addressesFrom(input.cc)]) {
    const local = address.split('@')[0] ?? ''
    const plusIndex = local.indexOf('+')
    const candidates = plusIndex >= 0 ? [local.slice(plusIndex + 1), local] : [local]
    for (const candidate of candidates) {
      if (candidate && !seen.has(candidate)) {
        seen.add(candidate)
        out.push(candidate)
      }
    }
  }
  return out
}

export interface AliasTokenLike {
  tokenHash: string
  previousTokenHash: string | null
  previousValidUntil: Date | null
  enabled: boolean
}

/** Returns which alias token matched, or null. Previous tokens expire at previousValidUntil. */
export function matchAliasToken(
  candidates: string[],
  alias: AliasTokenLike,
  now: Date = new Date(),
): 'current' | 'previous' | null {
  if (!alias.enabled) return null
  const hashes = candidates.map(hashToken)
  if (hashes.includes(alias.tokenHash)) return 'current'
  if (
    alias.previousTokenHash
    && alias.previousValidUntil
    && alias.previousValidUntil.getTime() > now.getTime()
    && hashes.includes(alias.previousTokenHash)
  ) return 'previous'
  return null
}

export function classifySender(fromAddress: string, verifiedEmails: ReadonlySet<string>): 'OWNER_VERIFIED' | 'UNVERIFIED' {
  return verifiedEmails.has(fromAddress.toLowerCase()) ? 'OWNER_VERIFIED' : 'UNVERIFIED'
}

export function isGmailForwardingConfirmation(fromAddress: string): boolean {
  return fromAddress.toLowerCase() === GMAIL_FORWARDING_SENDER
}

export interface NormalizedInboundWebhook {
  providerEmailId: string
  fromAddress: string
  to: string[]
  cc: string[]
  receivedFor: string[]
  subject: string | null
  attachmentMeta: { id: string; filename: string | null; contentType: string | null; size: number | null }[]
}

function str(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

/**
 * Normalize a Resend receiving webhook payload. Resend wraps the event as
 * `{ type: 'email.received', data: { email_id, from, to, received_for, subject, attachments } }`;
 * a flat shape is also accepted so fixtures and future payload tweaks stay
 * parseable. Returns null when there is no usable email id and sender.
 */
export function parseResendWebhook(payload: unknown): NormalizedInboundWebhook | null {
  if (!payload || typeof payload !== 'object') return null
  const root = payload as Record<string, unknown>
  const data = (root.data && typeof root.data === 'object' ? root.data : root) as Record<string, unknown>

  const providerEmailId = str(data.email_id) ?? str(data.emailId) ?? str(data.id)
  const fromRaw = str(data.from)
  if (!providerEmailId || !fromRaw) return null

  const attachments = Array.isArray(data.attachments) ? data.attachments : []
  const attachmentMeta = attachments.flatMap(att => {
    if (!att || typeof att !== 'object') return []
    const a = att as Record<string, unknown>
    const id = str(a.id)
    if (!id) return []
    const size = typeof a.size === 'number' && Number.isFinite(a.size) ? a.size : null
    return [{
      id,
      filename: str(a.filename),
      contentType: str(a.content_type) ?? str(a.contentType),
      size,
    }]
  })

  const subject = str(data.subject)

  return {
    providerEmailId,
    fromAddress: parseAddress(fromRaw),
    to: addressesFrom(data.to),
    cc: addressesFrom(data.cc),
    receivedFor: addressesFrom(data.received_for ?? data.receivedFor),
    subject: subject ? subject.slice(0, MAX_SUBJECT_CHARS) : null,
    attachmentMeta,
  }
}

/** Strip tags/scripts from an HTML email body before text extraction. */
export function htmlToText(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim()
}
