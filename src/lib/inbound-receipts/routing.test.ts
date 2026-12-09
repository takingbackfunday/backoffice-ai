import { describe, expect, it } from 'vitest'
import {
  classifySender, hashToken, htmlToText, isGmailForwardingConfirmation,
  matchAliasToken, parseAddress, parseResendWebhook, recipientTokenCandidates,
} from './routing'

describe('recipientTokenCandidates', () => {
  it('prioritizes received_for, then to, then cc, with plus and bare local parts', () => {
    const candidates = recipientTokenCandidates({
      receivedFor: ['receipts+tok-a@inbound.backoffice.cv'],
      to: ['Receipts <receipts+tok-b@inbound.backoffice.cv>', 'other@inbound.backoffice.cv'],
      cc: ['receipts+tok-c@inbound.backoffice.cv'],
    })
    expect(candidates).toEqual(['tok-a', 'receipts+tok-a', 'tok-b', 'receipts+tok-b', 'other', 'tok-c', 'receipts+tok-c'])
  })

  it('ignores empty and non-string values', () => {
    expect(recipientTokenCandidates({ to: [42, null], cc: 'a@b.c' })).toEqual(['a'])
  })
})

describe('matchAliasToken', () => {
  const alias = {
    tokenHash: hashToken('current-token'),
    previousTokenHash: hashToken('old-token'),
    previousValidUntil: new Date('2026-12-20T00:00:00Z'),
    enabled: true,
  }

  it('matches current and in-grace previous tokens', () => {
    const now = new Date('2026-12-10T00:00:00Z')
    expect(matchAliasToken(['current-token'], alias, now)).toBe('current')
    expect(matchAliasToken(['old-token'], alias, now)).toBe('previous')
  })

  it('rejects expired previous tokens, unknown tokens and disabled aliases', () => {
    expect(matchAliasToken(['old-token'], alias, new Date('2026-12-20T00:00:00Z'))).toBeNull()
    expect(matchAliasToken(['nope'], alias, new Date('2026-12-10T00:00:00Z'))).toBeNull()
    expect(matchAliasToken(['current-token'], { ...alias, enabled: false })).toBeNull()
  })
})

describe('sender classification', () => {
  it('marks only listed verified addresses as OWNER_VERIFIED', () => {
    const verified = new Set(['owner@example.com'])
    expect(classifySender('Owner@Example.com', verified)).toBe('OWNER_VERIFIED')
    expect(classifySender('stranger@example.com', verified)).toBe('UNVERIFIED')
  })

  it('recognizes Gmail forwarding confirmations', () => {
    expect(isGmailForwardingConfirmation('forwarding-noreply@google.com')).toBe(true)
    expect(isGmailForwardingConfirmation('owner@example.com')).toBe(false)
  })
})

describe('parseResendWebhook', () => {
  it('normalizes the nested Resend shape and truncates the subject', () => {
    const parsed = parseResendWebhook({
      type: 'email.received',
      data: {
        email_id: 'em_1',
        from: 'Shop <shop@example.com>',
        to: ['receipts+tok@inbound.backoffice.cv'],
        received_for: 'receipts+tok@inbound.backoffice.cv',
        subject: 'x'.repeat(250),
        attachments: [{ id: 'att_1', filename: 'r.pdf', content_type: 'application/pdf', size: 1200 }],
      },
    })
    expect(parsed?.providerEmailId).toBe('em_1')
    expect(parsed?.fromAddress).toBe('shop@example.com')
    expect(parsed?.subject).toHaveLength(200)
    expect(parsed?.attachmentMeta).toEqual([{ id: 'att_1', filename: 'r.pdf', contentType: 'application/pdf', size: 1200 }])
  })

  it('returns null without an email id or sender', () => {
    expect(parseResendWebhook({ data: { from: 'a@b.c' } })).toBeNull()
    expect(parseResendWebhook(null)).toBeNull()
    expect(parseResendWebhook('nope')).toBeNull()
  })
})

describe('parseAddress / htmlToText', () => {
  it('extracts bare addresses from display headers, preserving local-part case', () => {
    expect(parseAddress('Jane Doe <JANE@Example.com>')).toBe('JANE@example.com')
    expect(parseAddress('  jane@example.com ')).toBe('jane@example.com')
    expect(parseAddress('receipts+AbC123@Inbound.Backoffice.CV')).toBe('receipts+AbC123@inbound.backoffice.cv')
  })

  it('strips scripts, styles and tags from HTML bodies', () => {
    const text = htmlToText('<style>.x{}</style><p>Total&nbsp;<b>12.50</b></p><script>alert(1)</script>')
    expect(text).toBe('Total 12.50')
  })
})
