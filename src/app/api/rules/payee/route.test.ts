import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  previewRuleChange: vi.fn(),
  applyRuleChange: vi.fn(),
}))

vi.mock('@clerk/nextjs/server', () => ({ auth: mocks.auth }))
vi.mock('@/lib/prisma', () => ({ prisma: {} }))
vi.mock('@/lib/mcp/saved-rule-service', () => ({
  previewRuleChange: mocks.previewRuleChange,
  applyRuleChange: mocks.applyRuleChange,
}))

import { FinanceInputError } from '@/lib/mcp/finance-data'
import { POST } from './route'

const PAYEE_RULE_APPROVAL_CHANNEL = 'web_payee_offer'

const DRAFT = '12345678-abcd-4333-8444-1234567890ab'
const REQUEST = '22345678-abcd-4333-8444-1234567890ab'
const HASH = 'a'.repeat(64)
const EXPIRES = '2026-12-29T12:15:00.000Z'
const SCOPE = { accountIds: ['acc-1', 'acc-2'], dateFrom: '2026-11-01', dateTo: '2026-11-30' }

function payload(extra: Record<string, unknown> = {}) {
  return {
    action: 'preview',
    draftId: DRAFT,
    payeeId: 'pay-1',
    categoryId: 'cat-1',
    variants: [' Acme Coffee ', 'ACME CAFE'],
    priority: 40,
    scope: SCOPE,
    ...extra,
  }
}

function savePayload(extra: Record<string, unknown> = {}) {
  return payload({ action: 'save', previewHash: HASH, expiresAt: EXPIRES, requestId: REQUEST, ...extra })
}

function previewResult(overrides: Record<string, unknown> = {}) {
  return {
    operation: 'create',
    ruleId: 'mcp-proposed',
    before: null,
    after: { id: 'mcp-proposed', name: 'Payee: Acme Coffee' },
    beforeRevision: null,
    targets: {
      category: { id: 'cat-1', name: 'Coffee & Snacks' },
      payee: { id: 'pay-1', name: 'Acme Coffee Roasters' },
      project: null,
      businessType: 'freelance',
    },
    conflicts: [],
    simulation: {
      importEquivalent: {
        evaluatedCount: 30,
        target: { ruleId: 'mcp-proposed', before: null, after: { active: true, predicateMatches: 12, wins: 9, shadowedMatches: 3 } },
        actionChanges: 8,
        actionChangeByField: { categoryName: 8, categoryId: 8, payeeId: 7, projectId: 0, notes: 0, addTags: 0 },
        competingRules: [{ ruleId: 'rule-x', ruleName: 'Existing cafe rule', priority: 20, count: 3, extra: 'strip-me' }],
        competingRulesTruncated: false,
        examples: [{ description: 'must not leak' }],
      },
    },
    scope: SCOPE,
    previewHash: HASH,
    expiresAt: EXPIRES,
    historicalRowsChanged: 0,
    warning: 'Preview only',
    ...overrides,
  }
}

const post = (body: unknown) => POST(new Request('http://localhost/api/rules/payee', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: typeof body === 'string' ? body : JSON.stringify(body),
}))

beforeEach(() => {
  vi.resetAllMocks()
  mocks.auth.mockResolvedValue({ userId: 'owner-1', sessionClaims: { metadata: { role: 'owner' } } })
  mocks.previewRuleChange.mockResolvedValue(previewResult())
  mocks.applyRuleChange.mockResolvedValue({
    ruleId: 'mcp-proposed', replayed: false, historicalRowsChanged: 0,
  })
})

describe('POST /api/rules/payee preview', () => {
  it('builds an active OR description-contains create rule and returns scoped importEquivalent impact', async () => {
    const res = await post(payload())
    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json).toEqual({
      previewHash: HASH,
      expiresAt: EXPIRES,
      ruleName: 'Payee: Acme Coffee',
      payeeName: 'Acme Coffee Roasters',
      categoryName: 'Coffee & Snacks',
      impact: {
        evaluatedCount: 30,
        matches: 12,
        wins: 9,
        shadowed: 3,
        actionChanges: 8,
        actionChangeByField: { categoryName: 8, categoryId: 8, payeeId: 7, projectId: 0, notes: 0, addTags: 0 },
        competingRules: [{ ruleId: 'rule-x', ruleName: 'Existing cafe rule', priority: 20, count: 3 }],
        competingRulesTruncated: false,
      },
    })
    expect(mocks.previewRuleChange).toHaveBeenCalledWith('owner-1', {
      change: {
        op: 'create',
        draftId: DRAFT,
        definition: {
          name: 'Payee: Acme Coffee',
          priority: 40,
          isActive: true,
          conditions: {
            op: 'or',
            defs: [
              { field: 'description', operator: 'contains', value: 'Acme Coffee' },
              { field: 'description', operator: 'contains', value: 'ACME CAFE' },
            ],
          },
          categoryId: 'cat-1',
          payeeId: 'pay-1',
          projectId: null,
          setNotes: null,
          addTags: [],
        },
      },
      scope: SCOPE,
    })
    expect(mocks.applyRuleChange).not.toHaveBeenCalled()
  })

  it('supports categoryId null and caps the deterministic rule name at 120 characters', async () => {
    const longVariant = 'x'.repeat(200)
    mocks.previewRuleChange.mockImplementation(async (_userId, input) => {
      const change = input.change as { definition: { name: string; categoryId: string | null } }
      return previewResult({
        after: { name: change.definition.name },
        targets: { category: null, payee: { id: 'pay-1', name: 'Bound Payee Label' } },
      })
    })
    const res = await post(payload({ variants: [longVariant], categoryId: null }))
    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.ruleName).toBe(`Payee: ${longVariant}`.slice(0, 120))
    expect(json.ruleName).toHaveLength(120)
    expect(json.payeeName).toBe('Bound Payee Label')
    expect(json.categoryName).toBeNull()
  })

  it('rejects invalid variants, priority, scope, extra keys and non-canonical fields with {error} only', async () => {
    const invalid = [
      { variants: [] },
      { variants: Array.from({ length: 11 }, (_, i) => `v${i}`) },
      { variants: ['a'.repeat(201)] },
      { variants: ['   '] },
      { variants: ['Acme', ' acme '] },
      { priority: 0 },
      { priority: 100 },
      { priority: 40.5 },
      { draftId: 'not-a-uuid' },
      { scope: { ...SCOPE, projectId: 'proj-1' } },
      { scope: { ...SCOPE, accountIds: ['acc-1', 'acc-1'] } },
      { scope: { ...SCOPE, dateFrom: '2026-12-01', dateTo: '2026-11-01' } },
      { scope: { ...SCOPE, dateFrom: '2026-02-30' } },
      { previewHash: HASH },
      { unknown: true },
    ]
    for (const override of invalid) {
      mocks.previewRuleChange.mockClear()
      const res = await post(payload(override))
      expect(res.status, JSON.stringify(override)).toBe(400)
      const json = await res.json()
      expect(Object.keys(json)).toEqual(['error'])
      expect(typeof json.error).toBe('string')
      expect(mocks.previewRuleChange).not.toHaveBeenCalled()
    }
  })

  it('rejects missing or mismatched resolved payee labels safely', async () => {
    mocks.previewRuleChange.mockResolvedValue(previewResult({ targets: { payee: { id: 'pay-other', name: 'Wrong' } } }))
    const res = await post(payload())
    expect(res.status).toBe(500)
    expect(Object.keys(await res.json())).toEqual(['error'])
  })
})

describe('POST /api/rules/payee save', () => {
  it('applies the exact scoped change with a distinct web approval channel and never re-previews', async () => {
    const res = await post(savePayload())
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ruleId: 'mcp-proposed', replayed: false, historicalRowsChanged: 0 })
    expect(mocks.previewRuleChange).not.toHaveBeenCalled()
    expect(mocks.applyRuleChange).toHaveBeenCalledTimes(1)
    const [userId, input, channel] = mocks.applyRuleChange.mock.calls[0]
    expect(userId).toBe('owner-1')
    expect(channel).toBe(PAYEE_RULE_APPROVAL_CHANNEL)
    expect(channel).not.toBe('mcp_direct')
    expect(channel).not.toBe('review')
    expect(input).toEqual({
      change: expect.objectContaining({
        op: 'create',
        draftId: DRAFT,
        definition: expect.objectContaining({
          name: 'Payee: Acme Coffee',
          isActive: true,
          payeeId: 'pay-1',
          categoryId: 'cat-1',
          priority: 40,
          conditions: {
            op: 'or',
            defs: [
              { field: 'description', operator: 'contains', value: 'Acme Coffee' },
              { field: 'description', operator: 'contains', value: 'ACME CAFE' },
            ],
          },
        }),
      }),
      scope: SCOPE,
      previewHash: HASH,
      expiresAt: EXPIRES,
      requestId: REQUEST,
    })
  })

  it('passes replay results through with stable change/hash/request semantics', async () => {
    mocks.applyRuleChange
      .mockResolvedValueOnce({ ruleId: 'mcp-proposed', replayed: false, historicalRowsChanged: 0 })
      .mockResolvedValueOnce({ ruleId: 'mcp-proposed', replayed: true, historicalRowsChanged: 0 })
    const first = await post(savePayload())
    // Replay after preview expiry is delegated to applyRuleChange unchanged.
    const second = await post(savePayload({ expiresAt: '2026-12-29T11:00:00.000Z' }))
    expect(await first.json()).toEqual({ ruleId: 'mcp-proposed', replayed: false, historicalRowsChanged: 0 })
    expect(await second.json()).toEqual({ ruleId: 'mcp-proposed', replayed: true, historicalRowsChanged: 0 })
    expect(mocks.applyRuleChange.mock.calls[0][1].change).toEqual(mocks.applyRuleChange.mock.calls[1][1].change)
    expect(mocks.applyRuleChange.mock.calls[0][1].scope).toEqual(mocks.applyRuleChange.mock.calls[1][1].scope)
    expect(mocks.applyRuleChange.mock.calls[1][1].requestId).toBe(REQUEST)
    expect(mocks.previewRuleChange).not.toHaveBeenCalled()
  })

  it('requires save-only preview fields and UUID requestId before calling applyRuleChange', async () => {
    for (const body of [
      payload({ action: 'save' }),
      savePayload({ previewHash: 'bad' }),
      savePayload({ requestId: 'nope' }),
      savePayload({ expiresAt: 'not-a-date' }),
    ]) {
      mocks.applyRuleChange.mockClear()
      const res = await post(body)
      expect(res.status).toBe(400)
      expect(Object.keys(await res.json())).toEqual(['error'])
      expect(mocks.applyRuleChange).not.toHaveBeenCalled()
    }
  })

  it.each([
    ['stale_preview: The rules or resolved targets changed.', 'The preview is no longer current. Preview the rule again before saving.'],
    ['preview_expired: This preview has expired.', 'This preview has expired. Preview the rule again before saving.'],
    ['request_conflict: reused requestId', 'This request ID was already used for a different rule change.'],
  ])('maps FinanceInputError %s to a safe 409', async (message, expected) => {
    mocks.applyRuleChange.mockRejectedValue(new FinanceInputError(message))
    const res = await post(savePayload())
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ error: expected, ...(message.startsWith('request_conflict:') && { checkRules: true }) })
  })

  it('keeps unexpected error details out of the response', async () => {
    mocks.applyRuleChange.mockRejectedValue(new Error('secret connection string postgresql://user:pw@host'))
    const res = await post(savePayload())
    expect(res.status).toBe(500)
    const text = JSON.stringify(await res.json())
    expect(text).not.toContain('postgresql')
    expect(text).not.toContain('secret')
    expect(Object.keys(JSON.parse(text))).toEqual(['error'])
  })
})

describe('POST /api/rules/payee auth and transport failures', () => {
  it('requires an authenticated non-tenant owner via authedRoute', async () => {
    mocks.auth.mockResolvedValueOnce({ userId: null, sessionClaims: null })
    expect((await post(payload())).status).toBe(401)

    mocks.auth.mockResolvedValueOnce({ userId: 'tenant-1', sessionClaims: { metadata: { role: 'tenant' } } })
    expect((await post(payload())).status).toBe(403)

    expect(mocks.previewRuleChange).not.toHaveBeenCalled()
    expect(mocks.applyRuleChange).not.toHaveBeenCalled()
  })

  it('returns {error} for malformed JSON', async () => {
    const res = await post('{broken')
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: 'Invalid JSON body.' })
  })
})
