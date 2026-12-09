/**
 * `INBOUND_RECEIPTS_ENABLED` (SDD §3.12) — bare boolean, default off.
 * When off, the webhook refuses deliveries and the alias/inbox APIs return
 * 404, so the MCP catalog and the receipts UI are unchanged. The owner
 * enables it explicitly once Resend receiving + MX are in place (H1).
 */
export const inboundReceiptsEnabled = () => process.env.INBOUND_RECEIPTS_ENABLED === '1'

export const INBOUND_DOMAIN = 'inbound.backoffice.cv'
export const INBOUND_ALIAS_PURPOSE = 'inbound-alias'
export const DAILY_EMAIL_LIMIT = 50
export const PREVIOUS_TOKEN_GRACE_DAYS = 14
export const MAX_ATTACHMENTS = 5
export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024
export const ACCEPTED_MIME_TYPES = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'] as const
export const GMAIL_FORWARDING_SENDER = 'forwarding-noreply@google.com'
export const MAX_SUBJECT_CHARS = 200
