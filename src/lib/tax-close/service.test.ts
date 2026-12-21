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
  projectFindMany: vi.fn(),
}))

vi.mock('@/lib/prisma', () => ({
  prisma: {
    taxClose: { findFirst: mocks.taxCloseFindFirst },
    transaction: { findFirst: mocks.transactionFindFirst },
    allocationSet: { findFirst: mocks.setFindFirst, create: mocks.setCreate, update: mocks.setUpdate },
    project: { findMany: mocks.projectFindMany },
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
  mocks.taxCloseFindFirst.mockResolvedValue({ id: 'close-1', userId: 'user-1', taxYear: 2025, accountIds: ['acct-1'], projectId: 'prop-a', status: 'DRAFT' })
  mocks.transactionFindFirst.mockResolvedValue(source)
  mocks.setFindFirst.mockResolvedValue(null)
  mocks.setCreate.mockResolvedValue({ id: 'set-new', transactionId: 'tx-2940', version: 1, currency: 'USD' })
  mocks.setUpdate.mockResolvedValue({})
  mocks.projectFindMany.mockResolvedValue([])
  mocks.runTransaction.mockImplementation(async (cb: (txn: unknown) => unknown) => cb({
    allocationSet: { findFirst: mocks.setFindFirst, create: mocks.setCreate, update: mocks.setUpdate },
    project: { findMany: mocks.projectFindMany },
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
            lines: [{ amount: money('2940.00'), treatment: 'REFUNDABLE_DEPOSIT', projectId: null, filingOwner: null, tenantRef: null, depositRef: 'dep-1', evidenceRef: null }],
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

describe('allocation project ownership', () => {
  const base = { closeId: 'close-1', transactionId: 'tx-2940' }
  const line = (projectId?: string | null) => [{
    amountCents: 294_000,
    treatment: 'rent_income' as const,
    ...(projectId === undefined ? {} : { workspaceId: projectId }),
  }]
  const input = (projectId?: string | null) => ({ ...base, lines: line(projectId) })
  const allowProjects = (...ids: string[]) => mocks.projectFindMany.mockImplementation(
    async ({ where }: { where: { userId: string; id: { in: string[] } } }) => {
      expect(where.userId).toBe('user-1')
      return where.id.in.filter(id => ids.includes(id)).map(id => ({ id }))
    },
  )

  it.each(['foreign-prop', 'missing-prop'])('rejects %s in preview and apply without writing', async projectId => {
    allowProjects('owned-prop')
    await expect(previewAllocation('user-1', input(projectId))).rejects.toMatchObject({ status: 404, message: 'Record not found.' })
    await expect(applyAllocation('user-1', {
      ...input(projectId), expectedRevision: 0, idempotencyKey: `key-${projectId}`,
    })).rejects.toMatchObject({ status: 404, message: 'Record not found.' })
    expect(mocks.setCreate).not.toHaveBeenCalled()
  })

  it.each(['invalid-sum', 'stale-revision'] as const)('returns 404 for a foreign destination with %s', async fault => {
    allowProjects('owned-prop')
    const request = input('foreign-prop')
    if (fault === 'invalid-sum') request.lines[0].amountCents = 1
    await expect(previewAllocation('user-1', request)).rejects.toMatchObject({ status: 404, message: 'Record not found.' })
    await expect(applyAllocation('user-1', {
      ...request,
      expectedRevision: fault === 'stale-revision' ? 99 : 0,
      idempotencyKey: `key-foreign-${fault}`,
    })).rejects.toMatchObject({ status: 404, message: 'Record not found.' })
    expect(mocks.setCreate).not.toHaveBeenCalled()
  })

  it('allows an owned destination in preview and apply', async () => {
    allowProjects('owned-prop')
    const preview = await previewAllocation('user-1', input('owned-prop'))
    expect(preview.proposed.propertyTotals[0]).toMatchObject({ workspaceId: 'owned-prop' })
    const result = await applyAllocation('user-1', {
      ...input('owned-prop'), expectedRevision: 0, idempotencyKey: 'key-owned',
    })
    expect(result.lines[0]).toMatchObject({ workspaceId: 'owned-prop' })
    expect(mocks.setCreate).toHaveBeenCalledOnce()
    expect(mocks.setCreate.mock.calls[0][0].data.lines.create[0].projectId).toBe('owned-prop')
  })

  it('rechecks ownership before inserting the set', async () => {
    mocks.projectFindMany.mockResolvedValueOnce([{ id: 'owned-prop' }]).mockResolvedValueOnce([])
    await expect(applyAllocation('user-1', {
      ...input('owned-prop'), expectedRevision: 0, idempotencyKey: 'key-removed',
    })).rejects.toMatchObject({ status: 404 })
    expect(mocks.setCreate).not.toHaveBeenCalled()
  })

  it.each([null, undefined])('allows %s without a project lookup and stores null', async projectId => {
    const result = await applyAllocation('user-1', {
      ...input(projectId), expectedRevision: 0, idempotencyKey: `key-${String(projectId)}`,
    })
    expect(result.version).toBe(1)
    expect(mocks.projectFindMany).not.toHaveBeenCalled()
    expect(mocks.setCreate.mock.calls[0][0].data.lines.create[0].projectId).toBeNull()
  })

  it('rejects a mixed owned/foreign set before creating anything', async () => {
    allowProjects('owned-prop')
    await expect(applyAllocation('user-1', {
      ...base,
      lines: [
        { amountCents: 100_000, treatment: 'rent_income', workspaceId: 'owned-prop' },
        { amountCents: 194_000, treatment: 'expense', workspaceId: 'foreign-prop' },
      ],
      expectedRevision: 0,
      idempotencyKey: 'key-mixed',
    })).rejects.toMatchObject({ status: 404, message: 'Record not found.' })
    expect(mocks.setCreate).not.toHaveBeenCalled()
  })

  it('validates stored owned lines on replay while retaining stale-revision tolerance', async () => {
    allowProjects('owned-prop')
    mocks.setFindFirst.mockImplementation(async ({ where }: { where: Record<string, unknown> }) =>
      'idempotencyKey' in where ? {
        id: 'set-existing', closeId: 'close-1', transactionId: 'tx-2940', version: 1, currency: 'USD',
        sourceAmount: money('2940.00'),
        lines: [{ amount: money('2940.00'), treatment: 'RENT_INCOME', projectId: 'owned-prop', filingOwner: null, tenantRef: null, depositRef: null, evidenceRef: null }],
      } : null)
    const result = await applyAllocation('user-1', {
      ...input('owned-prop'), expectedRevision: 0, idempotencyKey: 'key-replay-owned',
    })
    expect(result.setId).toBe('set-existing')
    expect(result.lines[0]).toMatchObject({ workspaceId: 'owned-prop' })
    expect(mocks.setCreate).not.toHaveBeenCalled()
  })

  it('does not echo a foreign stored line on replay or through an active preview', async () => {
    allowProjects('owned-prop')
    mocks.setFindFirst.mockImplementation(async ({ where }: { where: Record<string, unknown> }) =>
      'idempotencyKey' in where ? {
        id: 'set-existing', closeId: 'close-1', transactionId: 'tx-2940', version: 1, currency: 'USD',
        sourceAmount: money('2940.00'),
        lines: [{ amount: money('2940.00'), treatment: 'RENT_INCOME', projectId: 'foreign-prop', filingOwner: null, tenantRef: null, depositRef: null, evidenceRef: null }],
      } : { id: 'set-active', version: 1, lines: [{ projectId: 'foreign-prop' }] })
    await expect(applyAllocation('user-1', {
      ...input(null), expectedRevision: 0, idempotencyKey: 'key-replay-foreign',
    })).rejects.toMatchObject({ status: 404, message: 'Record not found.' })
    await expect(previewAllocation('user-1', input(null))).rejects.toMatchObject({ status: 404, message: 'Record not found.' })
    expect(mocks.setCreate).not.toHaveBeenCalled()
  })
})
