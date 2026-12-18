import { describe, expect, it } from 'vitest'
import { afterValues, attributionProposalInput, normalizeAttributionRequest, normalizeRequest, normalizeRuleRequest, normalizeSavedRuleRunRequest, payloadFits, proposalInput, readPayload, RULE_VERSION, SAVED_RULE_VERSION, sealPayload, VERSION, type Payload, type Values } from './policy'

const requestId = '12345678-ABCD-4333-8444-1234567890AB'
const input = { requestId, transactionIds: [' b ', ' a '], changes: { projectId: ' project ' } }

describe('proposal and snapshot policy', () => {
  it('bounds and normalizes attribution assignments independently of v1 requests', () => {
    const assignment = (n: number) => ({ transactionId: String(n), targetWorkspaceId: 'p' })
    const args = { requestId, year: 2025, assignments: Array.from({ length: 200 }, (_, n) => assignment(n)) }
    const hash = (data: unknown) => normalizeAttributionRequest(attributionProposalInput.parse(data)).requestHash
    expect(hash(args)).toBe(hash({ ...args, assignments: [...args.assignments].reverse() }))
    expect(hash(args)).not.toBe(hash({ ...args, year: 2026 }))
    for (const assignments of [[...args.assignments, assignment(200)], [assignment(1), { ...assignment(1), targetWorkspaceId: 'q' }],
      [{ ...assignment(1), categoryId: 'cat' }]]) expect(attributionProposalInput.safeParse({ ...args, assignments }).success).toBe(false)
  })

  it('enforces v2 grouping, the before/after project-only invariant and byte limits independently of the seal', () => {
    const before: Values = { categoryId: null, legacyCategory: 'Old', workspaceId: null, categoryName: null, projectName: null }
    const project = { id: 'p', name: 'Maple' }
    const row = { id: 'a', accountId: 'account', accountName: 'Bank', currency: 'GBP', date: '2026-11-28T19:00:00.001Z',
      amount: '-12.34', before, after: afterValues(before, { project }), fingerprint: 'f'.repeat(64), confidence: 'HIGH' as const, evidence: ['Memo match.'] }
    const payload = { version: 2, selectedCount: 2, groups: [{ project, rows: [row] },
      { project: { id: 'q', name: 'Oakview' }, rows: [{ ...row, id: 'b', after: { ...row.after, workspaceId: 'q', projectName: 'Oakview' } }] }] } as const
    const testPayload: Extract<Payload, { version: 2 }> = { ...payload, groups: payload.groups.map(group => ({ ...group, rows: [...group.rows] })) }
    const record = (payload: typeof testPayload) => ({ id: requestId, payload, payloadVersion: 2,
      reviewVersion: sealPayload(requestId, payload), selectedCount: 2, changedCount: 2 })
    expect(readPayload(record(testPayload))).toEqual(testPayload)
    for (const bad of [
      { ...testPayload, groups: [...testPayload.groups].reverse() },
      { ...testPayload, groups: [{ project, rows: [row, row] }] },
      { ...testPayload, groups: [{ project, rows: [{ ...row, after: { ...row.after, legacyCategory: null } }, { ...row, id: 'b' }] }] },
      { ...testPayload, groups: [{ project, rows: [{ ...row, evidence: ['£'.repeat(128 * 1024)] }, { ...row, id: 'b' }] }] },
    ]) expect(() => readPayload(record(bad))).toThrow('cannot be verified')
  })
  it('normalizes UUID and IDs with an explicit, order-independent request hash', () => {
    const first = normalizeRequest(proposalInput.parse(input))
    expect(first).toMatchObject({ requestId: requestId.toLowerCase(), sortedIds: ['a', 'b'], changes: { projectId: 'project' } })
    const normalized = { ...input, requestId: requestId.toLowerCase(), transactionIds: ['a', 'b'], changes: { projectId: 'project' } }
    expect(normalizeRequest(proposalInput.parse(normalized))).toEqual(first)
    const cleared = { ...normalized, changes: { categoryId: null, projectId: 'project' } }
    expect(normalizeRequest(proposalInput.parse(cleared)).requestHash).not.toEqual(first.requestHash)
    expect(normalizeRequest(proposalInput.parse({ ...cleared, changes: { projectId: 'project', categoryId: null } })).requestHash)
      .toEqual(normalizeRequest(proposalInput.parse(cleared)).requestHash)
  })

  it.each([
    { requestId: 'not-a-uuid' }, { transactionIds: [] }, { transactionIds: ['a', ' a '] },
    { transactionIds: Array.from({ length: 201 }, (_, i) => String(i)) }, { transactionIds: ['  '] },
    { changes: {} }, { changes: { categoryId: 1 } }, { changes: { projectId: 'x', notes: 'not allowed' } },
    { changes: { projectId: 'x', userId: 'not allowed' } }, { confirmed: true }, { filter: { id: 'a' } },
  ])('rejects invalid or extra input: %o', changes => {
    expect(proposalInput.safeParse({ ...input, ...changes }).success).toBe(false)
  })

  it('seals the proposal ID, ordered rows, exact legacy values, and display data independent of JSON key order', () => {
    const before: Values = { categoryId: null, legacyCategory: ' ', workspaceId: null, categoryName: null, projectName: null }
    const targets = { category: { id: 'cat', name: 'Travel' } }
    const row = { id: 'a', accountId: 'account', accountName: 'Bank', currency: 'GBP', date: '2026-11-28T19:00:00.001Z',
      amount: '-12.34', before, after: afterValues(before, targets), fingerprint: 'f'.repeat(64) }
    const payload: Payload = { version: VERSION, selectedCount: 2, targets, rows: [row, { ...row, id: 'b' }] }
    const id = requestId.toLowerCase()
    const record = { id, payload, payloadVersion: VERSION, reviewVersion: sealPayload(id, payload), selectedCount: 2, changedCount: 2 }
    expect(record.reviewVersion).toBe('7c17873312e1242a07f8c42b0141e47c217c267de995ca69ba6fef91d34cdb50')
    const reordered = Object.fromEntries(Object.entries(payload).reverse())
    expect(readPayload({ ...record, payload: reordered })).toEqual(payload)
    for (const invalid of [
      { ...record, id: requestId }, { ...record, payloadVersion: 2 }, { ...record, changedCount: 1 },
      { ...record, payload: { ...payload, rows: [payload.rows[1], row] } },
      { ...record, payload: { ...payload, rows: [row, row] } },
      { ...record, payload: { ...payload, rows: [{ ...row, id: ' a' }, payload.rows[1]] } },
      { ...record, payload: { ...payload, rows: [{ ...row, before: { ...before, legacyCategory: '' } }, payload.rows[1]] } },
    ]) expect(() => readPayload(invalid)).toThrow('cannot be verified')
    expect(payloadFits({ name: '£'.repeat(128 * 1024) })).toBe(false)
  })

  it('seals and reads v3 rule payloads with the v1-shaped category-only invariant', () => {
    const before: Values = { categoryId: null, legacyCategory: 'Fuel', workspaceId: null, categoryName: null, projectName: null }
    const category = { id: 'cat', name: 'Travel' }
    const row = { id: 'a', accountId: 'account', accountName: 'Bank', currency: 'USD', date: '2025-01-15T00:00:00.000Z',
      amount: '-12.34', before, after: afterValues(before, { category }), fingerprint: 'f'.repeat(64) }
    const payload: Extract<Payload, { version: 3 }> = { version: RULE_VERSION, selectedCount: 2, targets: { category }, rows: [row, { ...row, id: 'b' }] }
    const id = requestId.toLowerCase()
    const record = { id, payload, payloadVersion: RULE_VERSION, reviewVersion: sealPayload(id, payload), selectedCount: 2, changedCount: 2 }
    expect(readPayload(record)).toEqual(payload)
    const reordered = Object.fromEntries(Object.entries(payload).reverse())
    expect(readPayload({ ...record, payload: reordered })).toEqual(payload)
    for (const invalid of [
      { ...record, payloadVersion: VERSION },
      { ...record, payload: { ...payload, rows: [payload.rows[1], row] } },
      { ...record, payload: { ...payload, rows: [{ ...row, after: { ...row.after, legacyCategory: 'Fuel' } }, payload.rows[1]] } },
      { ...record, payload: { ...payload, targets: { category: { id: 'other', name: 'Other' } } } },
    ]) expect(() => readPayload(invalid)).toThrow('cannot be verified')
  })

  it('seals and reads v4 saved-rule payloads bound to the winning rule ID', () => {
    const before: Values = { categoryId: null, legacyCategory: 'Fuel', workspaceId: null, categoryName: null, projectName: null }
    const category = { id: 'cat', name: 'Travel' }
    const row = { id: 'a', accountId: 'account', accountName: 'Bank', currency: 'USD', date: '2025-01-15T00:00:00.000Z',
      amount: '-12.34', before, after: afterValues(before, { category }), fingerprint: 'f'.repeat(64) }
    const payload: Extract<Payload, { version: 4 }> = { version: SAVED_RULE_VERSION, selectedCount: 2, targets: { category }, ruleId: 'rule-1', rows: [row, { ...row, id: 'b' }] }
    const id = requestId.toLowerCase()
    const record = { id, payload, payloadVersion: SAVED_RULE_VERSION, reviewVersion: sealPayload(id, payload), selectedCount: 2, changedCount: 2 }
    expect(readPayload(record)).toEqual(payload)
    const reordered = Object.fromEntries(Object.entries(payload).reverse())
    expect(readPayload({ ...record, payload: reordered })).toEqual(payload)
    for (const invalid of [
      { ...record, payloadVersion: RULE_VERSION },
      { ...record, payload: { ...payload, ruleId: 'rule-2' } },
      { ...record, payload: { ...payload, rows: [payload.rows[1], row] } },
      { ...record, payload: { ...payload, targets: { category: { id: 'other', name: 'Other' } } } },
    ]) expect(() => readPayload(invalid)).toThrow('cannot be verified')
  })

  it('normalizes saved-rule run requests by scope, rule and revision, independent of account order', () => {
    const base = {
      requestId: requestId.toLowerCase(), ruleId: 'rule-1', expectedRevision: 'a'.repeat(64),
      scope: { dateFrom: '2025-01-01', dateTo: '2025-12-31', accountIds: ['acct-b', 'acct-a'] },
    }
    const first = normalizeSavedRuleRunRequest(base)
    expect(normalizeSavedRuleRunRequest({ ...base, scope: { ...base.scope, accountIds: ['acct-a', 'acct-b'] } }).requestHash)
      .toBe(first.requestHash)
    expect(normalizeSavedRuleRunRequest({ ...base, ruleId: 'rule-2' }).requestHash).not.toBe(first.requestHash)
    expect(normalizeSavedRuleRunRequest({ ...base, expectedRevision: 'b'.repeat(64) }).requestHash).not.toBe(first.requestHash)
    expect(normalizeSavedRuleRunRequest({ ...base, scope: { ...base.scope, projectId: null } }).requestHash).not.toBe(first.requestHash)
    expect(normalizeSavedRuleRunRequest({ ...base, scope: { ...base.scope, dateTo: '2025-11-30' } }).requestHash).not.toBe(first.requestHash)
    // The saved-rule domain is hash-separated from the ad hoc rule request.
    expect(first.requestHash).not.toBe(normalizeRuleRequest({
      requestId: base.requestId, dateFrom: base.scope.dateFrom, dateTo: base.scope.dateTo,
      accountIds: base.scope.accountIds, conditions: { op: 'and', defs: [] }, targetCategoryId: 'cat',
    }).requestHash)
  })

  it('normalizes rule requests order-independently for accounts but not conditions or omitted-vs-null project', () => {
    const base = {
      requestId: requestId.toLowerCase(), dateFrom: '2025-01-01', dateTo: '2025-12-31',
      accountIds: ['acct-b', 'acct-a'], conditions: { op: 'and' as const, defs: [{ field: 'description', operator: 'contains', value: 'fuel' }] },
      targetCategoryId: 'cat',
    }
    const first = normalizeRuleRequest(base)
    expect(normalizeRuleRequest({ ...base, accountIds: ['acct-a', 'acct-b'] }).requestHash).toBe(first.requestHash)
    expect(normalizeRuleRequest({ ...base, targetCategoryId: 'other' }).requestHash).not.toBe(first.requestHash)
    expect(normalizeRuleRequest({ ...base, projectId: null }).requestHash).not.toBe(first.requestHash)
    expect(normalizeRuleRequest({ ...base, conditions: { op: 'or', defs: base.conditions.defs } }).requestHash).not.toBe(first.requestHash)
  })
})
