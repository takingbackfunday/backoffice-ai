import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { money } from '@/lib/money'
import { allocationDelta, applyAllocation, attestationTieHolds, evaluateBalanceAttestation, getStatementPeriodDetail, periodRange, previewAllocation, TaxCloseServiceError, toIsoDate } from './service'

const mocks = vi.hoisted(() => ({
  taxCloseFindFirst: vi.fn(),
  transactionFindFirst: vi.fn(),
  transactionFindMany: vi.fn(),
  periodFindFirst: vi.fn(),
  periodUpdate: vi.fn(),
  periodCreate: vi.fn(),
  setFindFirst: vi.fn(),
  setCreate: vi.fn(),
  setUpdate: vi.fn(),
  runTransaction: vi.fn(),
  projectFindMany: vi.fn(),
  readScopedStatementChecks: vi.fn(),
}))

vi.mock('@/lib/source-statements/read-checks', () => ({
  readScopedStatementChecks: mocks.readScopedStatementChecks,
}))

vi.mock('@/lib/prisma', () => ({
  prisma: {
    taxClose: { findFirst: mocks.taxCloseFindFirst },
    transaction: { findFirst: mocks.transactionFindFirst, findMany: mocks.transactionFindMany },
    statementPeriod: { findFirst: mocks.periodFindFirst, update: mocks.periodUpdate, create: mocks.periodCreate },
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
  mocks.transactionFindMany.mockResolvedValue([])
  mocks.runTransaction.mockImplementation(async (cb: (txn: unknown) => unknown) => cb({
    movementMatch: { findFirst: vi.fn().mockResolvedValue(null) },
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

// Slice D3: pure read-only preview inside `getStatementPeriodDetail`.
describe('getStatementPeriodDetail preview (D3)', () => {
  const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`)
  const line = (id: string, date: string, amount: string) => ({
    id, date: day(date), amount: money(amount), reference: null, transactionId: null,
  })
  const ledgerRow = (id: string, date: string, amount: string) => ({
    id, date: day(date), amount: money(amount), description: `entry ${id}`,
  })
  const periodRow = (over: Record<string, unknown> = {}) => ({
    id: 'period-1', closeId: 'close-1', accountId: 'acct-1', period: '2025-01', currency: 'EUR',
    status: 'RECONCILED',
    openingBalance: money('1000.00'), closingBalance: money('1300.00'),
    // Stored activity is deliberately stale (upsert seeds 0.00 on create).
    statementActivity: money('0.00'),
    attestationKind: null, attestationNote: null, attestedAt: null, attestedVia: null,
    sourceEvidence: 'january-statement.pdf',
    lines: [line('s1', '2025-01-05', '500.00'), line('s2', '2025-01-10', '-200.00')],
    timingItems: [],
    ...over,
  })
  const load = async (period: ReturnType<typeof periodRow>, ledger: ReturnType<typeof ledgerRow>[]) => {
    mocks.periodFindFirst.mockResolvedValue(period)
    mocks.transactionFindMany.mockResolvedValue(ledger)
    return getStatementPeriodDetail('user-1', 'period-1')
  }

  it('recomputes activity live from lines, scopes by owner, and writes nothing', async () => {
    const detail = await load(periodRow(), [
      ledgerRow('l1', '2025-01-05', '500.00'), ledgerRow('l2', '2025-01-10', '-200.00'),
    ])
    expect(mocks.periodFindFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'period-1', userId: 'user-1' },
    }))
    expect(mocks.transactionFindMany.mock.calls[0][0].where).toMatchObject({
      accountId: 'acct-1', account: { userId: 'user-1' },
    })
    // Live line sum (+€300.00) wins over the stale stored 0.00 — this is the
    // §7 A2 preview half: a return visit after an overlapping import sees the
    // updated activity without any stored-status change.
    expect(detail.statementActivityCents).toBe(30_000)
    expect(detail.preview).toMatchObject({
      basis: 'bank_comparison', status: 'reconciled', storedStatus: 'reconciled',
      staleAgainstStoredStatus: false, statementProvided: true,
      statementActivityCents: 30_000, ledgerActivityCents: 30_000,
      balanceTies: true, balanceDifferenceCents: 0, unexplainedDifferenceCents: 0,
      unmatchedStatementLineIds: [], unmatchedLedgerEntryIds: [], unexplainedLedgerEntryIds: [],
      reasons: [],
    })
    expect(detail.preview.matches).toEqual([
      { statementLineId: 's1', ledgerEntryId: 'l1' },
      { statementLineId: 's2', ledgerEntryId: 'l2' },
    ])
    expect(detail.preview.asOf).toMatch(/^\d{4}-\d{2}-\d{2}T/)
    expect(mocks.periodUpdate).not.toHaveBeenCalled()
    expect(mocks.periodCreate).not.toHaveBeenCalled()
    expect(mocks.runTransaction).not.toHaveBeenCalled()
  })

  it('reports a false-zero net difference with unmatched lines, never a pass (A3)', async () => {
    // Statement +€500/−€200 vs ledger +€800/−€500: nets both +€300.00.
    const detail = await load(periodRow({ status: 'RECONCILED' }), [
      ledgerRow('l1', '2025-01-06', '800.00'), ledgerRow('l2', '2025-01-11', '-500.00'),
    ])
    expect(detail.preview).toMatchObject({
      basis: 'bank_comparison', status: 'mismatched', storedStatus: 'reconciled',
      staleAgainstStoredStatus: true, unexplainedDifferenceCents: 0,
      unmatchedStatementLineIds: ['s1', 's2'], unmatchedLedgerEntryIds: ['l1', 'l2'],
      unexplainedLedgerEntryIds: ['l1', 'l2'], matches: [],
    })
    expect(detail.preview.reasons).toContain('unmatched_statement_lines')
    expect(detail.preview.reasons).toContain('unmatched_ledger_entries')
    expect(detail.preview.reasons).not.toContain('unexplained_difference')
    expect(mocks.periodUpdate).not.toHaveBeenCalled()
  })

  it('explains a timing-documented ledger entry exactly once', async () => {
    const detail = await load(periodRow({
      closingBalance: money('1500.00'),
      lines: [line('s1', '2025-01-05', '500.00')],
      timingItems: [{
        id: 't1', amount: money('-200.00'), reason: 'outstanding check',
        state: 'OUTSTANDING', clearedTransactionId: null,
      }],
    }), [ledgerRow('l1', '2025-01-05', '500.00'), ledgerRow('l2', '2025-01-31', '-200.00')])
    expect(detail.preview).toMatchObject({
      status: 'reconciled', unexplainedDifferenceCents: 0,
      unmatchedLedgerEntryIds: ['l2'], unexplainedLedgerEntryIds: [],
    })
    expect(detail.preview.timingItems).toEqual([{
      id: 't1', amountCents: -20_000, reason: 'outstanding check',
      cleared: false, explainsLedgerEntryId: 'l2',
    }])
    expect(mocks.periodUpdate).not.toHaveBeenCalled()
  })

  it('keeps an internal balance_mismatch distinct from a ledger mismatch', async () => {
    const detail = await load(periodRow({ closingBalance: money('9999.99') }), [
      ledgerRow('l1', '2025-01-05', '500.00'), ledgerRow('l2', '2025-01-10', '-200.00'),
    ])
    expect(detail.preview).toMatchObject({
      status: 'mismatched', balanceTies: false, balanceDifferenceCents: 869_999,
      unmatchedStatementLineIds: [], unexplainedLedgerEntryIds: [],
      unexplainedDifferenceCents: 0, reasons: ['balance_mismatch'],
    })
    expect(mocks.periodUpdate).not.toHaveBeenCalled()
  })

  it('preserves the empty-statement sentinel as missing evidence, not a failure', async () => {
    const detail = await load(periodRow({
      status: 'UNVERIFIED', sourceEvidence: null, lines: [],
      openingBalance: money('0.00'), closingBalance: money('0.00'), statementActivity: money('0.00'),
    }), [ledgerRow('l1', '2025-01-05', '50.00')])
    expect(detail.preview).toMatchObject({
      basis: 'missing_statement', status: 'unverified', storedStatus: 'unverified',
      staleAgainstStoredStatus: false, statementProvided: false,
      statementActivityCents: 0, ledgerActivityCents: 5_000,
      unmatchedStatementLineIds: [], unexplainedLedgerEntryIds: ['l1'],
      reasons: ['missing_statement'],
    })
    expect(mocks.periodUpdate).not.toHaveBeenCalled()
  })

  it('never relabels owner-attested periods as reconciled and never marks them stale', async () => {
    const zero = await load(periodRow({
      status: 'OWNER_ATTESTED', attestationKind: 'ZERO_ACTIVITY',
      attestationNote: 'Confirmed empty January', sourceEvidence: null, lines: [],
      openingBalance: money('0.00'), closingBalance: money('0.00'), statementActivity: money('0.00'),
    }), [])
    expect(zero.status).toBe('owner_attested')
    expect(zero.preview).toMatchObject({
      basis: 'owner_attested', status: 'owner_attested', storedStatus: 'owner_attested',
      staleAgainstStoredStatus: false,
    })
    expect(zero.preview.status).not.toBe('reconciled')

    const balance = await load(periodRow({
      status: 'OWNER_ATTESTED', attestationKind: 'BALANCE_DECLARED',
      attestationNote: 'From January statement', lines: [],
      openingBalance: money('0.00'), closingBalance: money('100.00'), statementActivity: money('100.00'),
    }), [ledgerRow('l1', '2025-01-05', '100.00')])
    expect(balance.preview).toMatchObject({
      basis: 'owner_attested', status: 'owner_attested', staleAgainstStoredStatus: false,
      // Live statement activity is the line sum (no lines), never the stored figure.
      statementActivityCents: 0, ledgerActivityCents: 10_000,
    })
    expect(balance.statementActivityCents).toBe(0)
    expect(mocks.periodUpdate).not.toHaveBeenCalled()
  })

  it('flags stored status that no longer matches the live preview as stale', async () => {
    const detail = await load(periodRow({ status: 'NEEDS_REVIEW' }), [
      ledgerRow('l1', '2025-01-05', '500.00'), ledgerRow('l2', '2025-01-10', '-200.00'),
    ])
    expect(detail.preview).toMatchObject({
      storedStatus: 'needs_review', status: 'reconciled', staleAgainstStoredStatus: true,
    })
    // Top-level status remains the stored one; only the preview is live.
    expect(detail.status).toBe('needs_review')
    expect(mocks.periodUpdate).not.toHaveBeenCalled()
  })

  it('returns 404 for a missing or foreign period without querying the ledger', async () => {
    mocks.periodFindFirst.mockResolvedValue(null)
    await expect(getStatementPeriodDetail('user-1', 'period-foreign'))
      .rejects.toMatchObject({ status: 404, message: 'Record not found.' })
    expect(mocks.transactionFindMany).not.toHaveBeenCalled()
    expect(mocks.periodUpdate).not.toHaveBeenCalled()
  })

  // F4: optional read-only `sourceChecks` beside the formal preview.
  // The formal preview/status must be identical with the flag on or off.
  it('omits sourceChecks completely and reads nothing while the flag is off', async () => {
    const detail = await load(periodRow(), [ledgerRow('l1', '2025-01-05', '500.00')])
    expect(detail).not.toHaveProperty('sourceChecks')
    expect(mocks.readScopedStatementChecks).not.toHaveBeenCalled()
    expect(detail.status).toBe('reconciled')
    expect(detail.preview.status).toBe('mismatched')
  })

  it('attaches scoped checks for the period month when the flag is on, without touching formal status', async () => {
    vi.stubEnv('SOURCE_STATEMENT_CHECK_ENABLED', '1')
    const sourceChecks = {
      asOf: '2026-12-28T10:15:00.000Z',
      checks: [{ status: 'pass', batchId: 'b1', accountId: 'acct-1', asOf: '2026-12-28T10:15:00.000Z', deliveryCount: 3 }],
    }
    mocks.readScopedStatementChecks.mockResolvedValue(sourceChecks)
    const detail = await load(periodRow(), [ledgerRow('l1', '2025-01-05', '500.00'), ledgerRow('l2', '2025-01-10', '-200.00')])
    expect(detail.sourceChecks).toEqual(sourceChecks)
    expect(mocks.readScopedStatementChecks).toHaveBeenCalledTimes(1)
    expect(mocks.readScopedStatementChecks.mock.calls[0].slice(1)).toEqual([
      'user-1', 'acct-1', { dateFrom: '2025-01-01', dateTo: '2025-01-31' },
    ])
    // Formal preview/status computed exactly as without the attachment.
    expect(detail.status).toBe('reconciled')
    expect(detail.preview).toMatchObject({ basis: 'bank_comparison', status: 'reconciled', statementActivityCents: 30_000 })
    expect(mocks.periodUpdate).not.toHaveBeenCalled()
  })

  it('degrades to one failed entry (never throws) when the scoped loader fails', async () => {
    vi.stubEnv('SOURCE_STATEMENT_CHECK_ENABLED', '1')
    mocks.readScopedStatementChecks.mockRejectedValue(new Error('boom'))
    const detail = await load(periodRow(), [])
    expect(detail.sourceChecks?.checks).toEqual([
      expect.objectContaining({ status: 'failed', batchId: 'unavailable', deliveryCount: 1 }),
    ])
    expect(detail.status).toBe('reconciled')
    expect(mocks.periodUpdate).not.toHaveBeenCalled()
  })
})

afterEach(() => vi.unstubAllEnvs())
