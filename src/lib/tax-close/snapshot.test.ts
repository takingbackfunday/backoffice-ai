import { describe, expect, it } from 'vitest'
import { canonicalJson, computeSnapshotHash, freezeSnapshot, SnapshotPayload, snapshotsAgree } from './snapshot'

const payload = (over: Partial<SnapshotPayload> = {}): SnapshotPayload => ({
  scope: { taxYear: 2025, workspaceId: 'prop-a', accountIds: ['acct-1'] },
  sourceVersions: { acct_1: 3 },
  allocationVersions: { tx_2940: 2 },
  taxMapVersion: '2025.1',
  totals: { rentIncomeCents: 260_000, refundableDepositCents: 34_000 },
  unresolvedItems: [{ transactionId: 'tx-unknown', amountCents: -5_000 }],
  evidenceRefs: ['receipt:abc'],
  ...over,
})

describe('canonicalJson / computeSnapshotHash — Rule 4', () => {
  it('is independent of object key order', () => {
    const a: SnapshotPayload = payload({ scope: { taxYear: 2025, workspaceId: 'prop-a' } })
    const b: SnapshotPayload = payload({ scope: { workspaceId: 'prop-a', taxYear: 2025 } })
    expect(canonicalJson(a.scope)).toBe(canonicalJson(b.scope))
    expect(computeSnapshotHash(a)).toBe(computeSnapshotHash(b))
  })

  it('changes when any content changes', () => {
    const base = computeSnapshotHash(payload())
    expect(computeSnapshotHash(payload({ taxMapVersion: '2025.2' }))).not.toBe(base)
    expect(computeSnapshotHash(payload({ totals: { rentIncomeCents: 260_001, refundableDepositCents: 34_000 } }))).not.toBe(base)
  })
})

describe('freezeSnapshot — Rule 4', () => {
  it('freezes a content-addressed, reproducible snapshot', () => {
    const frozen = freezeSnapshot(payload(), { revision: 1, createdAt: '2025-12-01T00:00:00.000Z', createdByUserId: 'user-1' })
    expect(frozen.contentHash).toBe(computeSnapshotHash(payload()))
    expect(frozen.isDraft).toBe(true)
    expect(frozen.createdAt).toBe('2025-12-01T00:00:00.000Z')
  })

  it('produces a new hash for a revised export but leaves the prior snapshot reproducible', () => {
    const first = freezeSnapshot(payload(), { revision: 1, createdAt: '2025-12-01T00:00:00.000Z' })
    const edited = freezeSnapshot(payload({ totals: { rentIncomeCents: 250_000, refundableDepositCents: 44_000 } }), { revision: 2, createdAt: '2025-12-02T00:00:00.000Z' })
    expect(snapshotsAgree(first, edited)).toBe(false)
    // re-freezing the original payload at any later time still reproduces the same hash
    const replay = freezeSnapshot(payload(), { revision: 1, createdAt: '2026-01-01T00:00:00.000Z' })
    expect(snapshotsAgree(first, replay)).toBe(true)
  })

  it('rejects a non-positive revision', () => {
    expect(() => freezeSnapshot(payload(), { revision: 0 })).toThrow(/positive integer/)
  })
})
