import { describe, expect, it } from 'vitest'
import { afterValues, normalizeRequest, payloadFits, proposalInput, readPayload, sealPayload, VERSION, type Payload, type Values } from './policy'

const requestId = '12345678-ABCD-4333-8444-1234567890AB'
const input = { requestId, transactionIds: [' b ', ' a '], changes: { projectId: ' project ' } }

describe('proposal and snapshot policy', () => {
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
    { transactionIds: Array.from({ length: 26 }, (_, i) => String(i)) }, { transactionIds: ['  '] },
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
})
