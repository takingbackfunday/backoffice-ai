import { describe, expect, it } from 'vitest'
import {
  applyInput, fingerprint, intentIdSchema, payloadFits, previewInput, readPayload, sealPayload, VERSION, type Payload,
} from './policy'

describe('property preview and intent policy', () => {
  it('accepts only transactionId plus an explicit projectId (string or null)', () => {
    expect(previewInput.safeParse({ transactionId: ' tx-1 ', projectId: 'project-1' }).success).toBe(true)
    expect(previewInput.safeParse({ transactionId: 'tx-1', projectId: null }).success).toBe(true)
    for (const invalid of [
      { transactionId: 'tx-1' }, { transactionId: 'tx-1', projectId: 'p', userId: 'x' },
      { transactionId: 'tx-1', projectId: 'p', confirmed: true }, { transactionId: 'tx-1', projectId: 1 },
      { transactionId: ' ', projectId: 'p' },
    ]) expect(previewInput.safeParse(invalid).success).toBe(false)
  })

  it('apply takes only the preview intent ID, normalized lowercase', () => {
    const input = { intentId: '12345678-ABCD-4333-8444-1234567890AB' }
    expect(applyInput.parse(input)).toEqual({ intentId: '12345678-abcd-4333-8444-1234567890ab' })
    for (const invalid of [
      { intentId: 'not-a-uuid' }, { intentId: '12345678-abcd-4333-8444-1234567890ab', confirmed: true },
      { intentId: '12345678-abcd-4333-8444-1234567890ab', projectId: 'p' },
      { intentId: '12345678-abcd-4333-8444-1234567890ab', userId: 'x' },
      { intentId: '12345678-abcd-4333-8444-1234567890ab', transactionId: 'tx' },
    ]) expect(applyInput.safeParse(invalid).success).toBe(false)
    expect(intentIdSchema.safeParse('12345678-abcd-4333-8444-1234567890AB').success).toBe(true)
  })

  it('seals the exact before/after against the intent ID and payload, independent of JSON key order', () => {
    const payload: Payload = {
      version: VERSION, transactionId: 'tx-a', accountId: 'acct', accountName: 'Bank', currency: 'EUR',
      date: '2026-11-02T00:00:00.000Z', amount: '-20.00',
      before: { projectId: null, projectName: null }, after: { projectId: 'rockbluff', projectName: 'Rockbluff' },
      sideEffects: 'none: invoice matching is not run', closeImpact: [],
    }
    const id = '12345678-abcd-4333-8444-1234567890ab'
    const record = {
      id, transactionId: 'tx-a', payload, payloadVersion: VERSION, reviewVersion: sealPayload(id, payload),
    }
    const reordered = Object.fromEntries(Object.entries(payload).reverse())
    expect(readPayload({ ...record, payload: reordered })).toEqual(payload)
    for (const invalid of [
      { ...record, id: '12345678-abcd-4333-8444-1234567890ac' },
      { ...record, payloadVersion: 2 },
      { ...record, payload: { ...payload, after: payload.before } },
      { ...record, payload: { ...payload, before: { projectId: 'x', projectName: null } } },
      { ...record, transactionId: 'tx-b' },
      { ...record, payload: { ...payload, amount: '-20.01' } },
    ]) expect(() => readPayload(invalid)).toThrow('cannot be verified')
    expect(payloadFits({ name: '£'.repeat(128 * 1024) })).toBe(false)
  })

  it('fingerprints the CAS fields', () => {
    const row = {
      id: 'tx-a', accountId: 'acct', accountName: 'Bank', currency: 'EUR',
      date: '2026-11-02T00:00:00.000Z', amount: '-20.00',
      before: { projectId: null, projectName: null },
    }
    const updatedAt = new Date('2026-11-28T10:00:00.000Z')
    expect(fingerprint(row, updatedAt, 'rent')).toMatch(/^[a-f0-9]{64}$/)
    expect(fingerprint({ ...row, amount: '-20.01' }, updatedAt, 'rent')).not.toBe(fingerprint(row, updatedAt, 'rent'))
    expect(fingerprint(row, new Date('2026-11-28T10:00:01.000Z'), 'rent')).not.toBe(fingerprint(row, updatedAt, 'rent'))
  })
})
