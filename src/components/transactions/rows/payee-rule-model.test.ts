import { describe, expect, it } from 'vitest'
import {
  buildPreviewRequest,
  buildSaveRequest,
  defaultDateWindow,
  formatActionChangeFields,
  isPreviewExpired,
  newUuid,
  parsePreviewResponse,
  parseSaveResponse,
  validatePriority,
  validateScope,
  validateVariants,
} from './payee-rule-model'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

describe('payee-rule-model', () => {
  it('generates RFC 4122 v4 UUIDs', () => {
    expect(newUuid()).toMatch(UUID_RE)
    expect(newUuid()).not.toBe(newUuid())
  })

  it('centers the default date window around the transaction date in UTC', () => {
    expect(defaultDateWindow('2026-11-15T00:00:00.000Z')).toEqual({ dateFrom: '2026-10-16', dateTo: '2026-12-15' })
    expect(defaultDateWindow('2026-01-05')).toEqual({ dateFrom: '2025-12-06', dateTo: '2026-02-04' })
    expect(defaultDateWindow(undefined)).toHaveProperty('dateFrom')
  })

  it('validates 1-10 trimmed, non-blank, distinct case-insensitive variants up to 200 chars', () => {
    expect(validateVariants(['ACME'])).toBeNull()
    expect(validateVariants([])).not.toBeNull()
    expect(validateVariants(Array(11).fill('x'))).not.toBeNull()
    expect(validateVariants(['  '])).not.toBeNull()
    expect(validateVariants(['a'.repeat(201)])).not.toBeNull()
    expect(validateVariants(['Acme', ' acme '])).not.toBeNull()
  })

  it('validates integer priority 1..99 and scope window bounds', () => {
    expect(validatePriority('1')).toBeNull()
    expect(validatePriority('99')).toBeNull()
    expect(validatePriority('0')).not.toBeNull()
    expect(validatePriority('100')).not.toBeNull()
    expect(validatePriority('2.5')).not.toBeNull()
    expect(validatePriority('')).not.toBeNull()

    expect(validateScope({ accountIds: ['a1'], dateFrom: '2026-01-01', dateTo: '2026-12-31' })).toBeNull()
    expect(validateScope({ accountIds: [], dateFrom: '2026-01-01', dateTo: '2026-01-02' })).not.toBeNull()
    expect(validateScope({ accountIds: ['a1'], dateFrom: '2026-02-01', dateTo: '2026-01-31' })).not.toBeNull()
    expect(validateScope({ accountIds: ['a1'], dateFrom: '2026-01-01', dateTo: '2027-01-02' })).not.toBeNull()
  })

  it('builds exact preview and save payloads with trimmed variants and matching save fields', () => {
    const previewReq = buildPreviewRequest({
      draftId: 'draft-1', payeeId: 'payee-1', categoryId: 'cat-1',
      variants: ['  Acme  ', 'Acme GmbH '], priorityText: ' 42 ',
      scope: { accountIds: ['acct-1'], dateFrom: '2026-11-01', dateTo: '2026-12-01' },
    })
    expect(previewReq).toEqual({
      action: 'preview', draftId: 'draft-1', payeeId: 'payee-1', categoryId: 'cat-1',
      variants: ['Acme', 'Acme GmbH'], priority: 42,
      scope: { accountIds: ['acct-1'], dateFrom: '2026-11-01', dateTo: '2026-12-01' },
    })
    const saveReq = buildSaveRequest(previewReq, { previewHash: 'hash-1', expiresAt: '2026-12-29T10:00:00Z' }, 'req-1')
    expect(saveReq).toEqual({ ...previewReq, action: 'save', previewHash: 'hash-1', expiresAt: '2026-12-29T10:00:00Z', requestId: 'req-1' })
  })

  it('checks preview expiry and safely parses responses', () => {
    expect(isPreviewExpired('2026-12-29T09:59:59Z', Date.parse('2026-12-29T10:00:00Z'))).toBe(true)
    expect(isPreviewExpired('2026-12-29T10:00:01Z', Date.parse('2026-12-29T10:00:00Z'))).toBe(false)
    expect(parsePreviewResponse({ previewHash: 'h' })).toBeNull()
    const preview = parsePreviewResponse({
      previewHash: 'h', expiresAt: '2026-12-29T10:00:00Z', ruleName: 'R', payeeName: 'P', categoryName: null,
      impact: { evaluatedCount: 5, matches: 3, wins: 2, shadowed: 1, actionChanges: 2, actionChangeByField: { category: 1, payee: 2 }, competingRules: [{ ruleId: 'r1', ruleName: 'Earlier', priority: 10, count: 2 }], competingRulesTruncated: false },
    })
    expect(preview?.impact.wins).toBe(2)
    expect(preview && formatActionChangeFields(preview.impact.actionChangeByField)).toBe('category: 1, payee: 2')
    expect(parseSaveResponse({ ruleId: 'new-1', replayed: false, historicalRowsChanged: 0 })).toEqual({ ruleId: 'new-1', replayed: false, historicalRowsChanged: 0 })
    expect(parseSaveResponse({ error: 'bad' })).toBeNull()
  })
})
