import { describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/prisma', () => ({ prisma: {} }))

import {
  computePayeeMergePreviewHash, eraseOwnerPayeeMergeReceipts, PayeeMergeError, previewPayeeMerge,
} from './merge'

describe('computePayeeMergePreviewHash', () => {
  const input = {
    targetPayeeId: 'target-1',
    targetVendorId: null as string | null,
    totalTransactionCount: 7,
    sources: [
      { payeeId: 'source-b', vendorId: 'vendor-1', transactionCount: 3, ruleCount: 1, suggestionCount: 0 },
      { payeeId: 'source-a', vendorId: 'vendor-1', transactionCount: 4, ruleCount: 2, suggestionCount: 5 },
    ],
  }

  it('is deterministic and insensitive to source order', () => {
    const hash = computePayeeMergePreviewHash(input)
    expect(hash).toMatch(/^[0-9a-f]{64}$/)
    expect(computePayeeMergePreviewHash({ ...input, sources: [...input.sources].reverse() })).toBe(hash)
  })

  it('changes when counts, vendor links, or the target change', () => {
    const hash = computePayeeMergePreviewHash(input)
    expect(computePayeeMergePreviewHash({ ...input, totalTransactionCount: 8 })).not.toBe(hash)
    expect(computePayeeMergePreviewHash({ ...input, targetVendorId: 'vendor-9' })).not.toBe(hash)
    expect(computePayeeMergePreviewHash({ ...input, targetPayeeId: 'target-2' })).not.toBe(hash)
    expect(computePayeeMergePreviewHash({
      ...input,
      sources: input.sources.map((s, i) => i === 0 ? { ...s, ruleCount: s.ruleCount + 1 } : s),
    })).not.toBe(hash)
  })
})

describe('previewPayeeMerge input validation (before any DB read)', () => {
  it('rejects the target listed as a source', async () => {
    await expect(previewPayeeMerge('user-1', { targetPayeeId: 'p1', sourcePayeeIds: ['p2', 'p1'] }))
      .rejects.toBeInstanceOf(PayeeMergeError)
  })

  it('rejects more than ten distinct sources', async () => {
    await expect(previewPayeeMerge('user-1', {
      targetPayeeId: 'p0', sourcePayeeIds: Array.from({ length: 11 }, (_, i) => `p${i + 1}`),
    })).rejects.toMatchObject({ status: 400 })
  })

  it('rejects an empty source list', async () => {
    await expect(previewPayeeMerge('user-1', { targetPayeeId: 'p1', sourcePayeeIds: [] }))
      .rejects.toMatchObject({ status: 400 })
  })
})

describe('eraseOwnerPayeeMergeReceipts', () => {
  it('deletes only the given owner\'s receipts and reports the count', async () => {
    const deleteMany = vi.fn().mockResolvedValue({ count: 2 })
    const db = { payeeMergeReceipt: { deleteMany } } as never
    await expect(eraseOwnerPayeeMergeReceipts('user-1', db)).resolves.toEqual({ receipts: 2 })
    expect(deleteMany).toHaveBeenCalledWith({ where: { userId: 'user-1' } })
  })

  it('rejects an inexact owner ID', async () => {
    await expect(eraseOwnerPayeeMergeReceipts(' user-1 ', { payeeMergeReceipt: { deleteMany: vi.fn() } } as never))
      .rejects.toBeInstanceOf(PayeeMergeError)
  })
})
