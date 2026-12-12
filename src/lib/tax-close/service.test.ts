import { beforeEach, describe, expect, it, vi } from 'vitest'
import { money } from '@/lib/money'
import { allocationDelta, applyAllocation, attestationTieHolds, evaluateBalanceAttestation, periodRange, previewAllocation, TaxCloseServiceError, toIsoDate } from './service'

const mocks = vi.hoisted(() => ({
  taxCloseFindFirst: vi.fn(),
  transactionFindFirst: vi.fn(),
  setFindFirst: vi.fn(),
  setCreate: vi.fn(),
  setUpdate: vi.fn(),
  runTransaction: vi.fn(),
}))

vi.mock('@/lib/prisma', () => ({
  prisma: {
    taxClose: { findFirst: mocks.taxCloseFindFirst },
    transaction: { findFirst: mocks.transactionFindFirst },
    allocationSet: { findFirst: mocks.setFindFirst, create: mocks.setCreate, update: mocks.setUpdate },
    $transaction: mocks.runTransaction,
  },
}))

const source = { id: 'tx-2940', amount: money('2940.00'), account: { currency: 'USD' } }
const splitLines = [
  { amountCents: 260_000, treatment: 'rent_income' as const },
  { amountCents: 34_000, treatment: 'refundable_deposit' as const, depositRef: 'dep-1' },
]

beforeEach(() => {
  vi.clearAllMocks()
  mocks.taxCloseFindFirst.mockResolvedValue({ id: 'close-1', userId: 'user-1', taxYear: 2025, accountIds: ['acct-1'], workspaceId: 'prop-a', status: 'DRAFT' })
  mocks.transactionFindFirst.mockResolvedValue(source)
  mocks.setFindFirst.mockResolvedValue(null)
  mocks.setCreate.mockResolvedValue({ id: 'set-new', transactionId: 'tx-2940', version: 1, currency: 'USD' })
  mocks.setUpdate.mockResolvedValue({})
  mocks.runTransaction.mockImplementation(async (cb: (txn: unknown) => unknown) => cb({
    allocationSet: { create: mocks.setCreate, update: mocks.setUpdate },
  }))
})

describe('periodRange / toIsoDate', () => {
  it('maps a YYYY-MM period to a half-open UTC range', () => {
    const { from, to } = periodRange('2025-01')
    expect(toIsoDate(from)).toBe('2025-01-01')
    expect(toIsoDate(to)).toBe('2025-02-01')
  })

  it('rejects a malformed period', () => {
    expect(() => periodRange('2025-13')).toThrow(TaxCloseServiceError)
    expect(() => periodRange('January')).toThrow(TaxCloseServiceError)
  })
})

describe('Phase C attestation pure helpers', () => {
  it('computes expected closing and the signed difference to the cent', () => {
    expect(evaluateBalanceAttestation(100_000, 150_000, 50_000)).toEqual({ expectedClosingBalanceCents: 150_000, differenceCents: 0 })
    expect(evaluateBalanceAttestation(100_000, 149_990, 50_000)).toEqual({ expectedClosingBalanceCents: 150_000, differenceCents: -10 })
    expect(evaluateBalanceAttestation(0, 1, 0)).toEqual({ expectedClosingBalanceCents: 0, differenceCents: 1 })
  })

  it('ties zero/closed stamps only while the month stays empty', () => {
    const base = { openingBalanceCents: 500, closingBalanceCents: 500, ledgerNetCents: 0 }
    expect(attestationTieHolds({ ...base, kind: 'ZERO_ACTIVITY', ledgerRowCount: 0 })).toBe(true)
    expect(attestationTieHolds({ ...base, kind: 'ZERO_ACTIVITY', ledgerRowCount: 1, ledgerNetCents: 500 })).toBe(false)
    expect(attestationTieHolds({ ...base, kind: 'CLOSED_ACCOUNT', ledgerRowCount: 0 })).toBe(true)
    expect(attestationTieHolds({ ...base, kind: 'CLOSED_ACCOUNT', ledgerRowCount: 2 })).toBe(false)
  })

  it('ties balance stamps only when opening + ledger net equals closing', () => {
    expect(attestationTieHolds({
      kind: 'BALANCE_DECLARED', openingBalanceCents: 100_000, closingBalanceCents: 150_000, ledgerNetCents: 50_000, ledgerRowCount: 3,
    })).toBe(true)
    expect(attestationTieHolds({
      kind: 'BALANCE_DECLARED', openingBalanceCents: 100_000, closingBalanceCents: 150_001, ledgerNetCents: 50_000, ledgerRowCount: 3,
    })).toBe(false)
  })
})

describe('allocationDelta', () => {
  it('reports the signed change in rent and deposits', () => {
    const delta = allocationDelta(
      { rentIncomeCents: 0, expenseCents: 0, refundableDepositCents: 294_000, excludedCents: 0, unresolvedCents: 0, propertyTotals: [], depositBalances: [] },
      { rentIncomeCents: 260_000, expenseCents: 0, refundableDepositCents: 34_000, excludedCents: 0, unresolvedCents: 0, propertyTotals: [], depositBalances: [] },
    )
    expect(delta.rentIncomeCents).toBe(260_000)
    expect(delta.refundableDepositCents).toBe(-260_000)
  })
})

describe('applyAllocation', () => {
  it('scopes both preview and apply to the close accounts and tax year', async () => {
    mocks.transactionFindFirst.mockResolvedValue(null)
    const input = { closeId: 'close-1', transactionId: 'out-of-scope', lines: splitLines }
    await expect(previewAllocation('user-1', input)).rejects.toMatchObject({ status: 404 })
    await expect(applyAllocation('user-1', { ...input, expectedRevision: 0, idempotencyKey: 'key' })).rejects.toMatchObject({ status: 404 })
    for (const [query] of mocks.transactionFindFirst.mock.calls) {
      expect(query.where).toEqual({ id: input.transactionId, account: { userId: 'user-1' }, accountId: { in: ['acct-1'] },
        date: { gte: new Date('2025-01-01'), lt: new Date('2026-01-01') } })
    }
    expect(mocks.setCreate).not.toHaveBeenCalled()
  })

  it('writes nothing and returns a conflict on a stale revision', async () => {
    mocks.setFindFirst.mockImplementation(async ({ where }: { where: Record<string, unknown> }) =>
      'idempotencyKey' in where ? null : { id: 'set-1', version: 2 })
    await expect(applyAllocation('user-1', {
      closeId: 'close-1', transactionId: 'tx-2940', lines: splitLines,
      expectedRevision: 1, idempotencyKey: 'key-1',
    })).rejects.toMatchObject({ status: 409 })
    expect(mocks.setCreate).not.toHaveBeenCalled()
  })

  it('returns the already-applied set for a repeated idempotency key', async () => {
    mocks.setFindFirst.mockImplementation(async ({ where }: { where: Record<string, unknown> }) =>
      'idempotencyKey' in where
        ? {
            id: 'set-existing', closeId: 'close-1', transactionId: 'tx-2940', version: 1, currency: 'USD',
            sourceAmount: money('2940.00'),
            lines: [{ amount: money('2940.00'), treatment: 'REFUNDABLE_DEPOSIT', workspaceId: null, filingOwner: null, tenantRef: null, depositRef: 'dep-1', evidenceRef: null }],
          }
        : null)
    const result = await applyAllocation('user-1', {
      closeId: 'close-1', transactionId: 'tx-2940', lines: splitLines,
      expectedRevision: 0, idempotencyKey: 'key-1',
    })
    expect(result.setId).toBe('set-existing')
    expect(result.lines[0]).toMatchObject({ treatment: 'refundable_deposit', depositRef: 'dep-1' })
    expect(mocks.setCreate).not.toHaveBeenCalled()
  })

  it('rejects a set that does not sum to the source row', async () => {
    await expect(applyAllocation('user-1', {
      closeId: 'close-1', transactionId: 'tx-2940',
      lines: [{ amountCents: 260_000, treatment: 'rent_income' }],
      expectedRevision: 0, idempotencyKey: 'key-2',
    })).rejects.toMatchObject({ status: 400 })
    expect(mocks.setCreate).not.toHaveBeenCalled()
  })

  it('creates a new version and supersedes the active set', async () => {
    mocks.setFindFirst.mockImplementation(async ({ where }: { where: Record<string, unknown> }) =>
      'idempotencyKey' in where ? null : { id: 'set-1', version: 1 })
    mocks.setCreate.mockResolvedValue({ id: 'set-new', transactionId: 'tx-2940', version: 2, currency: 'USD' })
    const result = await applyAllocation('user-1', {
      closeId: 'close-1', transactionId: 'tx-2940', lines: splitLines,
      expectedRevision: 1, idempotencyKey: 'key-3',
    })
    expect(result.version).toBe(2)
    expect(mocks.setCreate).toHaveBeenCalledOnce()
    expect(mocks.setUpdate).toHaveBeenCalledWith({ where: { id: 'set-1' }, data: { isActive: false, supersededById: 'set-new' } })
  })
})
