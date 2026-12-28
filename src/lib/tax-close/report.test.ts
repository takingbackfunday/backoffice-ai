import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as XLSX from 'xlsx'
import { createHash } from 'node:crypto'
import { money } from '@/lib/money'

const mocks = vi.hoisted(() => ({
  close: vi.fn(), allocations: vi.fn(), movements: vi.fn(), ledger: vi.fn(), periods: vi.fn(),
  lastSnapshot: vi.fn(), createSnapshot: vi.fn(), accounts: vi.fn(), properties: vi.fn(), transaction: vi.fn(), deposits: vi.fn(),
  categories: vi.fn(), policy: vi.fn(), depreciationEntries: vi.fn(), fixedAssets: vi.fn(), mileageTrips: vi.fn(), balanceItems: vi.fn(),
  queryRaw: vi.fn(async (...args: unknown[]) => {
    const ids = args.at(-1)
    return Array.isArray(ids) ? ids.map(id => ({ id })) : [{ id: args[1] }]
  }),
}))
beforeEach(() => { mocks.deposits.mockResolvedValue([]); mocks.categories.mockResolvedValue([]); mocks.policy.mockResolvedValue(null);
  mocks.depreciationEntries.mockResolvedValue([]); mocks.fixedAssets.mockResolvedValue([]); mocks.mileageTrips.mockResolvedValue([]); mocks.balanceItems.mockResolvedValue([]) })
vi.mock('@/lib/prisma', () => {
  const db = {
  taxClose: { findFirst: mocks.close }, allocationSet: { findMany: mocks.allocations },
  movementMatch: { findMany: mocks.movements }, transaction: { findMany: mocks.ledger },
  statementPeriod: { findMany: mocks.periods },
  closeSnapshot: { findFirst: mocks.lastSnapshot, create: mocks.createSnapshot },
  account: { findMany: mocks.accounts }, project: { findMany: mocks.properties },
  securityDepositEvent: { findMany: mocks.deposits },
  category: { findMany: mocks.categories },
  overheadProrationPolicy: { findUnique: mocks.policy },
  depreciationEntry: { findMany: mocks.depreciationEntries },
  fixedAsset: { findMany: mocks.fixedAssets },
  mileageTrip: { findMany: mocks.mileageTrips },
  balanceItem: { findMany: mocks.balanceItems },
  $queryRaw: mocks.queryRaw,
  }
  mocks.transaction.mockImplementation(async run => run(db))
  return { prisma: { ...db, $transaction: mocks.transaction } }
})

import { approveFinalTaxClose, assessTaxClose, buildTaxCloseReport, buildTaxCloseWorkbook, freezeTaxClose, previewFinalTaxClose } from './report'
import { buildScheduleE } from './schedule-e'

describe('rental report safety', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.close.mockResolvedValue({ id: 'close-1', taxYear: 2025, accountIds: ['bank', 'card'], projectId: null, status: 'DRAFT' })
    mocks.periods.mockResolvedValue([])
    mocks.ledger.mockResolvedValue([
      { id: 'pay', accountId: 'bank', account: { currency: 'USD' }, amount: money('-110.00') },
      { id: 'credit', accountId: 'card', account: { currency: 'USD' }, amount: money('100.00') },
      { id: 'purchase', accountId: 'card', account: { currency: 'USD' }, amount: money('-100.00') },
    ])
    mocks.movements.mockResolvedValue([{ kind: 'CARD_SETTLEMENT', fromTransactionId: 'pay', toTransactionId: 'credit', matchedAmount: money('100.00'), remainderAmount: money('10.00') }])
    mocks.allocations.mockResolvedValue([
      { transactionId: 'purchase', version: 1, lines: [{ treatment: 'EXPENSE', amount: money('-100.00') }] },
      { transactionId: 'out-of-scope', version: 1, lines: [{ treatment: 'RENT_INCOME', amount: money('999.00') }] },
    ])
    mocks.lastSnapshot.mockResolvedValue(null)
    mocks.createSnapshot.mockResolvedValue({ id: 'snapshot-1' })
    mocks.accounts.mockResolvedValue([{ id: 'bank', currency: 'USD' }, { id: 'card', currency: 'USD' }])
  })

  it('excludes only the matched cents on both legs and keeps the purchase deductible', async () => {
    const report = await buildTaxCloseReport('owner', 'close-1')
    expect(report.bridge.ties).toBe(true)
    expect(report.bridge.buckets.excluded).toMatchObject({ inflowCents: 10_000, outflowCents: 10_000 })
    expect(report.candidateTaxLines).toEqual({ rentIncomeCents: 0, expenseCents: 10_000 })
    expect(report.unresolvedItems).toEqual([{ transactionId: 'pay', amountCents: -1_000, reason: 'unmatched movement remainder' }])
    expect(report.allocationVersions).toEqual({ purchase: 1 })
  })

  it('skips a split+matched leg like Financial Statements (R2a-3)', async () => {
    mocks.ledger.mockResolvedValue([
      { id: 'pay', accountId: 'bank', account: { currency: 'USD' }, amount: money('-110.00'),
        splits: [{ id: 'split-pay', amount: money('-110.00'), categoryId: null, projectId: null, sortOrder: 0,
          project: { accountingRole: 'STANDARD' } }] },
      { id: 'credit', accountId: 'card', account: { currency: 'USD' }, amount: money('100.00'), splits: [] },
      { id: 'purchase', accountId: 'card', account: { currency: 'USD' }, amount: money('-100.00'), splits: [] },
    ])
    const report = await buildTaxCloseReport('owner', 'close-1')
    expect(report.bridge.ties).toBe(true)
    // The matched cents are no longer excluded: neither leg is treated as
    // matched, so both fall through as unresolved (FS parity).
    expect(report.bridge.buckets.excluded).toMatchObject({ inflowCents: 0, outflowCents: 0 })
    expect(report.candidateTaxLines).toEqual({ rentIncomeCents: 0, expenseCents: 10_000 })
    expect(report.unresolvedItems).toEqual(expect.arrayContaining([
      { transactionId: 'pay', amountCents: -11_000, reason: 'no allocation set' },
      { transactionId: 'credit', amountCents: 10_000, reason: 'no allocation set' },
    ]))
  })

  it('does not use a candidate allocation that conflicts with the movement', async () => {
    mocks.allocations.mockResolvedValue([{ transactionId: 'pay', version: 1, lines: [{ treatment: 'EXPENSE', amount: money('-110.00') }] }])
    const report = await buildTaxCloseReport('owner', 'close-1')
    expect(report.candidateTaxLines.expenseCents).toBe(0)
    expect(report.unresolvedItems).toContainEqual({ transactionId: 'pay', amountCents: -11_000, reason: 'allocation conflicts with matched movement' })
  })

  it('reports a stale derived allocation as unresolved with no flag', async () => {
    mocks.allocations.mockResolvedValue([{ transactionId: 'purchase', version: 2, derivedCategoryId: 'prior-category',
      derivedProjectId: null, lines: [{ treatment: 'EXPENSE', amount: money('-100.00') }] }])
    const report = await buildTaxCloseReport('owner', 'close-1')
    expect(report.candidateTaxLines.expenseCents).toBe(0)
    expect(report.unresolvedItems).toContainEqual({ transactionId: 'purchase', amountCents: -10_000, reason: 'allocation derived from a category/project that changed' })
    expect(report.bridge.ties).toBe(true)
  })

  it('rejects an explicit final freeze before querying or writing', async () => {
    await expect(freezeTaxClose('owner', 'close-1', { isDraft: false })).rejects.toMatchObject({ status: 409 })
    expect(mocks.close).not.toHaveBeenCalled()
    expect(mocks.createSnapshot).not.toHaveBeenCalled()
  })

  it('only creates draft snapshots even with no unresolved items', async () => {
    mocks.ledger.mockResolvedValue([])
    const result = await freezeTaxClose('owner', 'close-1')
    expect(result.isDraft).toBe(true)
    expect(mocks.createSnapshot).toHaveBeenCalledWith({ data: expect.objectContaining({ isDraft: true }) })
  })

  it('writes no snapshot when a close account is lost to the snapshot lock', async () => {
    mocks.queryRaw.mockResolvedValueOnce([{ id: 'close-1' }]).mockResolvedValueOnce([])
    await expect(freezeTaxClose('owner', 'close-1')).rejects.toMatchObject({ status: 404 })
    expect(mocks.createSnapshot).not.toHaveBeenCalled()
  })

  it('excludes a split leg from the assessTaxClose movement hint (P6)', async () => {
    // Guardrails/projected-summary paths stay off so the hint is isolated.
    vi.stubEnv('CLOSE_VELOCITY_ENABLED', '')
    try {
      const out = { id: 'out', accountId: 'bank', account: { currency: 'USD', type: 'CHECKING' },
        amount: money('-100.00'), date: new Date('2025-01-10T00:00:00Z'), splits: [] }
      const credit = { id: 'in', accountId: 'card', account: { currency: 'USD', type: 'CREDIT_CARD' },
        amount: money('100.00'), date: new Date('2025-01-12T00:00:00Z'), splits: [] }
      const creditAllocation = { transactionId: 'in', version: 1,
        lines: [{ treatment: 'RENT_INCOME', amount: money('100.00') }] }
      mocks.movements.mockResolvedValue([])
      mocks.ledger.mockResolvedValue([out, credit])
      mocks.allocations.mockResolvedValue([
        { transactionId: 'out', version: 1, lines: [{ treatment: 'EXPENSE', amount: money('-100.00') }] },
        creditAllocation,
      ])
      // Control: the same exact-opposite pair is proposed when neither leg is split.
      expect((await assessTaxClose('owner', 'close-1')).movementReview.proposedCount).toBe(1)

      mocks.ledger.mockResolvedValue([{ ...out, splits: [{ id: 'split-1', amount: money('-100.00'),
        categoryId: null, projectId: null, sortOrder: 0 }] }, credit])
      mocks.allocations.mockResolvedValue([
        { transactionId: 'out', version: 1, lines: [{ splitId: 'split-1', treatment: 'EXPENSE', amount: money('-100.00') }] },
        creditAllocation,
      ])
      expect((await assessTaxClose('owner', 'close-1')).movementReview.proposedCount).toBe(0)
    } finally {
      vi.unstubAllEnvs()
    }
  })
})

describe('preview-bound final handoff', () => {
  const updatedAt = new Date('2026-01-02T00:00:00Z')
  const ledgerRow = { id: 'rent', accountId: 'bank', account: { currency: 'USD' }, amount: money('100.00'),
    date: new Date('2025-01-10T00:00:00Z'), updatedAt }
  const allocation = { id: 'set-1', transactionId: 'rent', version: 1, lines: [
    { id: 'line-1', treatment: 'RENT_INCOME', amount: money('100.00'), projectId: 'prop', filingOwner: 'Owner', evidenceRef: 'rent-roll' },
  ] }
  const periods = Array.from({ length: 12 }, (_, i) => ({
    id: `period-${i + 1}`, accountId: 'bank', period: `2025-${String(i + 1).padStart(2, '0')}`, currency: 'USD',
    status: 'RECONCILED', sourceEvidence: `statement-${i + 1}`, updatedAt,
    openingBalance: money(i ? '100.00' : '0.00'), closingBalance: money('100.00'), timingItems: [],
    lines: i ? [] : [{ id: 'stmt-1', date: ledgerRow.date, amount: ledgerRow.amount, transactionId: ledgerRow.id }],
  }))

  beforeEach(() => {
    vi.clearAllMocks()
    mocks.close.mockResolvedValue({ id: 'close-1', taxYear: 2025, accountIds: ['bank'], projectId: null, filingOwner: null, status: 'DRAFT' })
    mocks.periods.mockResolvedValue(periods)
    mocks.ledger.mockResolvedValue([ledgerRow])
    mocks.movements.mockResolvedValue([])
    mocks.allocations.mockResolvedValue([allocation])
    mocks.accounts.mockResolvedValue([{ id: 'bank', currency: 'USD' }])
    mocks.properties.mockResolvedValue([{ id: 'prop', type: 'PROPERTY', accountingRole: 'STANDARD' }])
    mocks.lastSnapshot.mockResolvedValue(null)
    mocks.createSnapshot.mockResolvedValue({ id: 'snapshot-final' })
  })

  it('keeps a personal credit on the bank bridge while flagging conflicting rent without changing its allocation', async () => {
    mocks.ledger.mockResolvedValue([{ ...ledgerRow, project: { accountingRole: 'PERSONAL' } }])
    const { report, finalReview } = await previewFinalTaxClose('owner', 'close-1')
    expect(report.bridge.ties).toBe(true)
    expect(report.candidateTaxLines.rentIncomeCents).toBe(0)
    expect(report.propertyTotals).toEqual([])
    expect(finalReview.previewHash).toBeNull()
    expect(allocation.lines[0].treatment).toBe('RENT_INCOME')
    mocks.allocations.mockResolvedValue([])
    expect((await previewFinalTaxClose('owner', 'close-1')).report.bridge.buckets.excluded.inflowCents).toBe(10000)
  })

  it('freezes the same reviewed hash and records the signed-in approver', async () => {
    const { finalReview } = await previewFinalTaxClose('owner', 'close-1')
    expect(finalReview).toMatchObject({ blockers: [], unreadyPeriods: 0, previewHash: expect.stringMatching(/^[a-f0-9]{64}$/) })
    expect(mocks.createSnapshot).not.toHaveBeenCalled()
    const frozen = await approveFinalTaxClose('owner', 'close-1', finalReview.previewHash!)
    expect(frozen).toMatchObject({ id: 'snapshot-final', contentHash: finalReview.previewHash, isDraft: false, createdByUserId: 'owner' })
    expect(mocks.transaction).toHaveBeenLastCalledWith(expect.any(Function), expect.objectContaining({ isolationLevel: 'Serializable' }))
    expect(mocks.createSnapshot).toHaveBeenCalledWith({ data: expect.objectContaining({ contentHash: finalReview.previewHash,
      isDraft: false, createdByUserId: 'owner', evidenceRefs: expect.arrayContaining(['statement-1', 'rent-roll']) }) })
  })

  it('verifies lease-linked refundable deposits and keeps retained income outside the cash bridge', async () => {
    mocks.allocations.mockResolvedValue([{ ...allocation, lines: [{ ...allocation.lines[0], treatment: 'REFUNDABLE_DEPOSIT', depositRef: 'lease:one' }] }])
    expect((await previewFinalTaxClose('owner', 'close-1')).finalReview.blockers.join()).toContain('DEPOSIT_UNSUBSTANTIATED')
    const lease = { currency: 'USD', monthlyRent: money('150.00'), unit: { propertyProfile: { projectId: 'prop' } } }
    const held = { id: 'held', leaseId: 'one', projectId: 'prop', kind: 'HELD', amount: money('100.00'), date: ledgerRow.date,
      lease, transactionId: 'rent', pairedEventId: null, evidence: null,
      transaction: { ...ledgerRow, projectId: 'prop', description: 'Refundable deposit', account: { userId: 'owner', currency: 'USD' } } }
    mocks.deposits.mockResolvedValue([held, { ...held, id: 'retained', kind: 'RETAINED_AS_INCOME', date: new Date('2025-06-01'),
      amount: money('20.00'), transactionId: null, transaction: null }])
    const { report, finalReview } = await previewFinalTaxClose('owner', 'close-1')
    expect(finalReview.blockers).toEqual([])
    expect(report.bridge.ties).toBe(true)
    expect(report.candidateTaxLines.rentIncomeCents).toBe(0)
    expect(report.nonCashAdjustments).toMatchObject([{ workspaceId: 'prop', amountCents: 2000, currency: 'USD' }])
  })

  it('rejects stale approval even if the totals have not changed', async () => {
    const { finalReview } = await previewFinalTaxClose('owner', 'close-1')
    mocks.ledger.mockResolvedValue([{ ...ledgerRow, updatedAt: new Date('2026-01-03T00:00:00Z') }])
    await expect(approveFinalTaxClose('owner', 'close-1', finalReview.previewHash!)).rejects.toThrow('changed after preview')
    expect(mocks.createSnapshot).not.toHaveBeenCalled()
  })

  it('returns the existing snapshot when approval of the same current preview is retried', async () => {
    const { finalReview } = await previewFinalTaxClose('owner', 'close-1')
    mocks.lastSnapshot.mockResolvedValueOnce({ id: 'already-final', revision: 3, createdByUserId: 'owner', createdAt: updatedAt })
    await expect(approveFinalTaxClose('owner', 'close-1', finalReview.previewHash!))
      .resolves.toMatchObject({ id: 'already-final', revision: 3, isDraft: false })
    expect(mocks.createSnapshot).not.toHaveBeenCalled()
  })

  it('fails closed on missing periods, needs-review periods and unsupported zero-activity periods', async () => {
    mocks.periods.mockResolvedValue(periods.slice(1).map((period, i) => i === 0 ? { ...period, status: 'NEEDS_REVIEW' }
      : i === 1 ? { ...period, sourceEvidence: null } : period))
    const { finalReview } = await previewFinalTaxClose('owner', 'close-1')
    expect(finalReview).toMatchObject({ previewHash: null, unreadyPeriods: 3 })
    await expect(approveFinalTaxClose('owner', 'close-1', '0'.repeat(64))).rejects.toMatchObject({ status: 409 })
    expect(mocks.createSnapshot).not.toHaveBeenCalled()
  })

  it('counts owner-attested periods as ready with disclosure, and requires the acknowledgement (Phase C)', async () => {
    const attestedPeriods = periods.map((period, i) => ({
      ...period, status: 'OWNER_ATTESTED', sourceEvidence: null, lines: [],
      attestationKind: i === 0 ? 'BALANCE_DECLARED' : 'ZERO_ACTIVITY',
      attestationNote: i === 0 ? 'Balances from January statement' : 'No activity this month',
      attestedAt: updatedAt, attestedVia: 'MCP',
    }))
    mocks.periods.mockResolvedValue(attestedPeriods)
    mocks.accounts.mockResolvedValue([{ id: 'bank', currency: 'USD', name: 'Main bank' }])
    const { finalReview } = await previewFinalTaxClose('owner', 'close-1')
    expect(finalReview).toMatchObject({
      blockers: [], unreadyPeriods: 0, reconciledCount: 0, ownerAttestedCount: 12,
      previewHash: expect.stringMatching(/^[a-f0-9]{64}$/),
    })
    expect(finalReview.ownerAttestedPeriods).toHaveLength(12)
    expect(finalReview.ownerAttestedPeriods[0]).toMatchObject({
      accountId: 'bank', accountName: 'Main bank', period: '2025-01', kind: 'BALANCE_DECLARED', note: 'Balances from January statement',
    })
    // Without the acknowledgement the server refuses, even with a fresh hash.
    await expect(approveFinalTaxClose('owner', 'close-1', finalReview.previewHash!))
      .rejects.toMatchObject({ status: 409, code: 'OWNER_ATTESTED_ACK_REQUIRED' })
    expect(mocks.createSnapshot).not.toHaveBeenCalled()
    const frozen = await approveFinalTaxClose('owner', 'close-1', finalReview.previewHash!, { acknowledgeOwnerAttestedPeriods: true })
    expect(frozen).toMatchObject({ id: 'snapshot-final', contentHash: finalReview.previewHash, isDraft: false })
    expect(mocks.createSnapshot).toHaveBeenCalledWith({ data: expect.objectContaining({
      contentHash: finalReview.previewHash,
      sourceVersions: expect.objectContaining({ statementCoverage: { reconciledCount: 0, ownerAttestedCount: 12 } }),
    }) })
  })

  it('re-blocks an owner-attested period when a late import breaks its tie (decision 2)', async () => {
    const attestedPeriods = periods.map((period, i) => ({
      ...period, status: 'OWNER_ATTESTED', sourceEvidence: null, lines: [],
      attestationKind: i === 0 ? 'BALANCE_DECLARED' : 'ZERO_ACTIVITY',
      attestationNote: 'Owner confirmed', attestedAt: updatedAt, attestedVia: 'MCP',
    }))
    mocks.periods.mockResolvedValue(attestedPeriods)
    mocks.ledger.mockResolvedValue([...[ledgerRow], {
      id: 'late-feb', accountId: 'bank', account: { currency: 'USD' }, amount: money('5.00'),
      date: new Date('2025-02-05T00:00:00Z'), updatedAt,
    }])
    const { finalReview } = await previewFinalTaxClose('owner', 'close-1')
    expect(finalReview.unreadyPeriods).toBe(1)
    expect(finalReview.previewHash).toBeNull()
  })

  it('does not trust a stored reconciled status after an entry is deleted', async () => {
    mocks.ledger.mockResolvedValue([])
    const { finalReview } = await previewFinalTaxClose('owner', 'close-1')
    expect(finalReview).toMatchObject({ previewHash: null, unreadyPeriods: 1 })
  })

  it('blocks unresolved items even when the unresolved amount is zero', async () => {
    mocks.allocations.mockResolvedValue([{ ...allocation, lines: [...allocation.lines,
      { id: 'open', treatment: 'UNRESOLVED', amount: money('0.00') }] }])
    const { finalReview } = await previewFinalTaxClose('owner', 'close-1')
    expect(finalReview.previewHash).toBeNull()
    expect(finalReview.blockers).toContain('1 allocation item(s) remain unresolved.')
  })

  it.each(['UNATTRIBUTED', 'PERSONAL'] as const)('blocks final approval on a %s property without a feature flag', async accountingRole => {
    mocks.properties.mockResolvedValue([{ id: 'prop', type: 'PROPERTY', accountingRole }])
    const { finalReview } = await previewFinalTaxClose('owner', 'close-1')
    expect(mocks.properties).toHaveBeenCalledWith(expect.objectContaining({ where: { userId: 'owner', id: { in: ['prop'] } } }))
    expect(finalReview.previewHash).toBeNull()
    expect(finalReview.blockers).toEqual([
      ...(accountingRole === 'PERSONAL' ? ['1 allocation item(s) remain unresolved.'] : []),
      expect.stringContaining('1 candidate line(s) lack valid attribution (100.00 inflows, 0.00 outflows)'),
    ])
    await expect(approveFinalTaxClose('owner', 'close-1', '0'.repeat(64))).rejects.toMatchObject({ status: 409 })
    expect(mocks.createSnapshot).not.toHaveBeenCalled()
  })

  it('hands off shared overhead separately, without classifying it as a Schedule E property', async () => {
    mocks.allocations.mockResolvedValue([{ ...allocation, lines: [
      { ...allocation.lines[0], amount: money('75.00') },
      { ...allocation.lines[0], id: 'shared', amount: money('25.00'), treatment: 'EXPENSE', projectId: 'overhead' },
    ] }])
    mocks.properties.mockResolvedValue([
      { id: 'overhead', type: 'OTHER', accountingRole: 'SHARED_OVERHEAD' },
      { id: 'prop', type: 'PROPERTY', accountingRole: 'STANDARD' },
    ])
    const { report, finalReview } = await previewFinalTaxClose('owner', 'close-1')
    expect(finalReview.blockers).toEqual([])
    expect(report.propertyTotals.map(row => row.workspaceId)).toEqual(['prop'])
    expect(report.sharedOverheadTotals).toEqual([{ workspaceId: 'overhead', rentIncomeCents: 0, expenseCents: 2500, refundableDepositCents: 0 }])
  })

  it('builds a per-property Schedule E from transaction categories, tied to the bridge', async () => {
    mocks.ledger.mockResolvedValue([
      { ...ledgerRow, categoryId: 'cat-rent', categoryRef: { name: 'Rents received', userId: 'owner' } },
      { id: 'tax-tx', accountId: 'bank', account: { currency: 'USD' }, amount: money('-40.00'),
        date: new Date('2025-02-10T00:00:00Z'), updatedAt, categoryId: 'cat-tax', categoryRef: { name: 'Property tax', userId: 'owner' } },
      { id: 'hoa-tx', accountId: 'bank', account: { currency: 'USD' }, amount: money('-10.00'),
        date: new Date('2025-03-10T00:00:00Z'), updatedAt, categoryId: 'cat-hoa', categoryRef: { name: 'HOA dues', userId: 'owner' } },
    ])
    mocks.allocations.mockResolvedValue([
      { ...allocation, lines: [{ ...allocation.lines[0], projectId: 'prop' }] },
      { transactionId: 'tax-tx', version: 1, lines: [{ id: 'l-tax', treatment: 'EXPENSE', amount: money('-40.00'), projectId: 'prop', filingOwner: 'Owner' }] },
      { transactionId: 'hoa-tx', version: 1, lines: [{ id: 'l-hoa', treatment: 'EXPENSE', amount: money('-10.00'), projectId: 'prop', filingOwner: 'Owner' }] },
    ])
    mocks.categories.mockResolvedValue([
      { id: 'cat-rent', name: 'Rents received', scheduleELineOverride: null, group: { name: 'Rental income' } },
      { id: 'cat-tax', name: 'Property tax', scheduleELineOverride: null, group: { name: 'Taxes' } },
      { id: 'cat-hoa', name: 'HOA dues', scheduleELineOverride: null, group: { name: 'HOA & condo fees' } },
    ])
    const report = await buildTaxCloseReport('owner', 'close-1')
    expect(report.scheduleE.properties.map(property => property.workspaceId)).toEqual(['prop'])
    const schedule = report.scheduleE.properties[0]
    const line = (code: string) => schedule.lines.find(entry => entry.lineCode === code)!
    expect(line('LINE_3_RENTS')).toMatchObject({ directCashCents: 10_000, totalCents: 10_000 })
    expect(line('LINE_16_TAXES')).toMatchObject({ directCashCents: 4_000, totalCents: 4_000 })
    expect(line('LINE_19_OTHER')).toMatchObject({ directCashCents: 1_000, totalCents: 1_000 })
    expect(schedule.line19Detail).toEqual([{
      workspaceId: 'prop', description: 'HOA & condo fees: HOA dues',
      directCashCents: 1_000, directNonCashCents: 0, proratedOverheadCents: 0, totalCents: 1_000,
    }])
    expect(schedule.line20TotalExpensesCents).toBe(5_000)
    expect(schedule.line21CandidateNetCents).toBe(5_000)
    // Cash tie with the disjoint bridge candidate bucket (normal signs).
    expect(report.candidateTaxLines).toEqual({ rentIncomeCents: 10_000, expenseCents: 5_000 })
    expect(schedule.lines.filter(entry => entry.lineNumber <= 4).reduce((sum, entry) => sum + entry.directCashCents, 0))
      .toBe(report.candidateTaxLines.rentIncomeCents)
    expect(schedule.lines.filter(entry => entry.lineNumber >= 5).reduce((sum, entry) => sum + entry.directCashCents, 0))
      .toBe(report.candidateTaxLines.expenseCents)
  })

  it('applies a saved proration policy into the frozen 2026.1 snapshot', async () => {
    mocks.allocations.mockResolvedValue([{ ...allocation, lines: [
      { ...allocation.lines[0], amount: money('75.00') },
      { ...allocation.lines[0], id: 'shared', amount: money('25.00'), treatment: 'EXPENSE', projectId: 'overhead' },
    ] }])
    mocks.properties.mockResolvedValue([
      { id: 'overhead', type: 'OTHER', accountingRole: 'SHARED_OVERHEAD' },
      { id: 'prop', type: 'PROPERTY', accountingRole: 'STANDARD',
        propertyProfile: { propertyType: 'RESIDENTIAL', squareFootage: 1000, purchaseDate: new Date('2020-01-01T00:00:00Z'), units: [] } },
    ])
    mocks.policy.mockResolvedValue({
      userId: 'owner', revision: 2, method: 'EQUAL', targetProjectIds: ['prop'],
      customWeights: null, timeWeighted: false, includeLand: false,
    })
    const { report, finalReview } = await previewFinalTaxClose('owner', 'close-1')
    expect(finalReview.blockers).toEqual([])
    expect(report.prorationSchedule).toMatchObject({ revision: 2, method: 'EQUAL' })
    expect(report.scheduleE.sharedOverhead).toBeNull()
    const prop = report.scheduleE.properties.find(property => property.workspaceId === 'prop')!
    // The fixture's overhead portion is a positive $25 expense offset inside
    // the $100 receipt, so its Schedule E presentation is a −2,500 credit.
    expect(prop.line19Detail).toEqual([{
      workspaceId: 'prop', description: 'Other', directCashCents: 0, directNonCashCents: 0,
      proratedOverheadCents: -2_500, totalCents: -2_500,
    }])
    expect(prop.line20TotalExpensesCents).toBe(-2_500)

    await approveFinalTaxClose('owner', 'close-1', finalReview.previewHash!)
    expect(mocks.createSnapshot).toHaveBeenCalledWith({ data: expect.objectContaining({
      taxMapVersion: '2026.1',
      totals: expect.objectContaining({
        scheduleE: expect.objectContaining({ properties: expect.any(Array) }),
        prorationSchedule: expect.objectContaining({ revision: 2, method: 'EQUAL' }),
      }),
    }) })
  })

  it('feeds posted depreciation and mileage into Schedule E non-cash lines, outside the cash bridge', async () => {
    const asset = { id: 'fa-1', projectId: 'prop', name: 'Boiler', assetClass: 'RENTAL_PERSONAL_PROPERTY', currency: 'USD',
      placedInServiceDate: new Date('2025-01-15T00:00:00Z'), costBasis: money('1000.00'),
      priorAccumulatedDepreciation: money('0.00'), disposedDate: null, saleProceeds: null }
    mocks.fixedAssets.mockResolvedValue([asset])
    mocks.depreciationEntries.mockResolvedValue([
      { month: '2025-03', amount: money('120.00'), basis: 'RECOMMENDED', fixedAsset: asset },
    ])
    mocks.mileageTrips.mockResolvedValue([
      { id: 'trip-1', projectId: 'prop', date: new Date('2025-06-15T00:00:00Z'), createdAt: new Date('2025-06-15T12:00:00Z'),
        origin: 'Office', destination: 'Property', purpose: 'Inspection', miles: '10.00', roundTrip: false, vehicleLabel: 'Truck', recordedAs: 'CONTEMPORANEOUS' },
      { id: 'trip-2', projectId: 'prop', date: new Date('2025-06-16T00:00:00Z'), createdAt: new Date('2025-06-20T12:00:00Z'),
        origin: 'Office', destination: 'Property', purpose: 'Repair pickup', miles: '10.00', roundTrip: true, vehicleLabel: 'Truck', recordedAs: 'CONTEMPORANEOUS' },
    ])
    // Legacy accumulated items: ignored for 'prop' (register exists), and the
    // Δ feeds Line 18 for 'prop-legacy' which has no register assets.
    mocks.balanceItems.mockResolvedValue([
      { id: 'acc-prop', projectId: 'prop', date: new Date('2025-12-31T00:00:00Z'), amount: money('9999.00') },
      { id: 'acc-legacy-o', projectId: 'prop-legacy', date: new Date('2024-12-31T00:00:00Z'), amount: money('100.00') },
      { id: 'acc-legacy-d', projectId: 'prop-legacy', date: new Date('2025-12-31T00:00:00Z'), amount: money('160.00') },
    ])
    mocks.properties.mockResolvedValue([
      { id: 'prop', type: 'PROPERTY', accountingRole: 'STANDARD' },
      { id: 'prop-legacy', type: 'PROPERTY', accountingRole: 'STANDARD' },
    ])
    const report = await buildTaxCloseReport('owner', 'close-1')
    const lineOf = (workspaceId: string, code: string) =>
      report.scheduleE.properties.find(property => property.workspaceId === workspaceId)!.lines.find(entry => entry.lineCode === code)!
    // 2025 IRS rate 70.0¢: 10 mi one-way = 700¢; 10 mi round trip = 1,400¢.
    expect(lineOf('prop', 'LINE_6_AUTO_TRAVEL')).toMatchObject({ directCashCents: 0, directNonCashCents: 2_100 })
    expect(lineOf('prop', 'LINE_18_DEPRECIATION')).toMatchObject({ directCashCents: 0, directNonCashCents: 12_000 })
    expect(lineOf('prop-legacy', 'LINE_18_DEPRECIATION')).toMatchObject({ directCashCents: 0, directNonCashCents: 6_000 })
    // The cash bridge and candidate lines are untouched by non-cash feeds.
    expect(report.candidateTaxLines).toEqual({ rentIncomeCents: 10_000, expenseCents: 0 })
    expect(report.scheduleE.properties.find(property => property.workspaceId === 'prop')!.line21CandidateNetCents)
      .toBe(10_000 - 2_100 - 12_000)
    expect(report.fixedAssets4562).toEqual([expect.objectContaining({
      assetId: 'fa-1', name: 'Boiler', postedInYearCents: 12_000, costBasisCents: 100_000,
    })])
    expect(report.mileageLog?.map(row => row.deductionCents)).toEqual([700, 1_400])
  })
})

const snapshot = {
  id: 'snap-1',
  revision: 2,
  contentHash: 'abc123',
  isDraft: false,
  taxMapVersion: '2025.1',
  createdAt: new Date('2025-12-01T00:00:00Z'),
  scope: { taxYear: 2025, workspaceId: 'prop-a' },
  sourceVersions: { periods: [{ accountId: 'acct-1', period: '2025-01', currency: 'USD', status: 'reconciled' }] },
  totals: {
    rentIncomeCents: 260_000,
    expenseCents: 20_000,
    bridge: {
      candidate: { inflowCents: 50_000, outflowCents: 20_000, netCents: 30_000, count: 2 },
      excluded: { inflowCents: 54_000, outflowCents: 0, netCents: 54_000, count: 2 },
      unresolved: { inflowCents: 0, outflowCents: 5_000, netCents: -5_000, count: 1 },
    },
    propertyTotals: [{ workspaceId: 'prop-a', rentIncomeCents: 260_000, expenseCents: 0, refundableDepositCents: 34_000 }],
    depositBalances: [{ depositRef: 'dep-1', deltaCents: 34_000 }],
  },
  unresolvedItems: [{ transactionId: 'tx-unknown', amountCents: -5_000, reason: 'no allocation set' }],
}

describe('buildTaxCloseWorkbook', () => {
  it('renders a stored snapshot into labelled sheets', () => {
    const workbook = XLSX.read(buildTaxCloseWorkbook(snapshot), { type: 'buffer' })
    expect(workbook.SheetNames).toEqual(['Summary', 'Bridge', 'Property totals', 'Deposits', 'Reconciliation', 'Unresolved'])
  })

  it('reports bridge buckets in dollars from the stored snapshot', () => {
    const workbook = XLSX.read(buildTaxCloseWorkbook(snapshot), { type: 'buffer' })
    const rows = XLSX.utils.sheet_to_json<(string | number)[]>(workbook.Sheets.Bridge, { header: 1 })
    expect(rows[0]).toEqual(['Bucket', 'Inflow', 'Outflow', 'Net', 'Count'])
    expect(rows[1]).toEqual(['candidate', 500, 200, 300, 2])
    expect(rows[3]).toEqual(['unresolved', 0, 50, -50, 1])
  })

  it('is reproducible — the same snapshot renders identical bytes', () => {
    expect(buildTaxCloseWorkbook(snapshot).equals(buildTaxCloseWorkbook(snapshot))).toBe(true)
    expect(createHash('sha256').update(buildTaxCloseWorkbook(snapshot)).digest('hex')).toBe('d5da7d0a0f8530f8711179b215c5907d668368f15354db52e50fd325aa52b29e')
  })

  it('discloses owner-attested counts in the Summary only when attested periods exist (Phase C)', () => {
    const attestedSnapshot = { ...snapshot, sourceVersions: { periods: [
      { accountId: 'acct-1', period: '2025-01', currency: 'USD', status: 'owner_attested' },
      { accountId: 'acct-1', period: '2025-02', currency: 'USD', status: 'owner_attested' },
      { accountId: 'acct-1', period: '2025-03', currency: 'USD', status: 'reconciled' },
    ] } }
    const workbook = XLSX.read(buildTaxCloseWorkbook(attestedSnapshot), { type: 'buffer' })
    const rows = XLSX.utils.sheet_to_json<(string | number)[]>(workbook.Sheets.Summary, { header: 1 })
    expect(rows).toContainEqual(['Statement periods — bank-checked', 1])
    expect(rows).toContainEqual(['Statement periods — owner-attested', 2])
    const legacy = XLSX.read(buildTaxCloseWorkbook(snapshot), { type: 'buffer' })
    const legacyRows = XLSX.utils.sheet_to_json<(string | number)[]>(legacy.Sheets.Summary, { header: 1 })
    expect(legacyRows.some(row => String(row[0]).includes('owner-attested'))).toBe(false)
  })

  it('appends Schedule E and Line 19 Detail sheets only when the snapshot carries them', () => {
    const scheduleE = buildScheduleE({
      workspaceRole: () => 'STANDARD',
      cashLines: [
        { workspaceId: 'prop-a', treatment: 'rent_income', amountCents: 260_000 },
        { workspaceId: 'prop-a', treatment: 'expense', amountCents: -20_000, categoryName: 'HOA dues', groupName: 'HOA & condo fees' },
      ],
    })
    const workbook = XLSX.read(buildTaxCloseWorkbook({ ...snapshot, taxMapVersion: '2026.1',
      totals: { ...snapshot.totals, scheduleE } }), { type: 'buffer' })
    expect(workbook.SheetNames).toEqual(['Summary', 'Bridge', 'Property totals', 'Deposits', 'Schedule E', 'Line 19 Detail', 'Reconciliation', 'Unresolved'])
    const eRows = XLSX.utils.sheet_to_json<(string | number)[]>(workbook.Sheets['Schedule E'], { header: 1 })
    expect(eRows[0]).toEqual(['Candidate Schedule E workpaper — before Form 8582 / PAL limitations; preparer verifies.'])
    expect(eRows).toContainEqual(['prop-a', 3, 'Rents received', 2600, 0, 0, 2600])
    expect(eRows).toContainEqual(['prop-a', 20, 'Total expenses', 200, 0, 0, 200])
    expect(eRows).toContainEqual(['prop-a', 21, 'Candidate net rental income/(loss)', '', '', '', 2400])
    const detailRows = XLSX.utils.sheet_to_json<(string | number)[]>(workbook.Sheets['Line 19 Detail'], { header: 1 })
    expect(detailRows[1]).toEqual(['prop-a', 'HOA & condo fees: HOA dues', 200, 0, 0, 200])
  })

  it('appends Fixed Assets (4562) and Mileage Log sheets only when the snapshot carries them', () => {
    const withDetail = {
      ...snapshot,
      taxMapVersion: '2026.1',
      totals: {
        ...snapshot.totals,
        fixedAssets4562: [{ assetId: 'fa-1', workspaceId: 'prop-a', name: 'Boiler', assetClass: 'RENTAL_PERSONAL_PROPERTY',
          placedInServiceDate: '2025-01-15', costBasisCents: 100_000, priorAccumulatedDepreciationCents: 0,
          postedInYearCents: 12_000, disposedDate: null, saleProceedsCents: null, currency: 'USD' }],
        mileageLog: [{ tripId: 'trip-1', workspaceId: 'prop-a', date: '2025-06-15', createdAt: '2025-06-15T12:00:00.000Z',
          origin: 'Office', destination: 'Property', purpose: 'Inspection', miles: '10.00', roundTrip: false,
          vehicleLabel: 'Truck', recordedAs: 'CONTEMPORANEOUS', deductionCents: 700 }],
      },
    }
    const workbook = XLSX.read(buildTaxCloseWorkbook(withDetail), { type: 'buffer' })
    expect(workbook.SheetNames).toEqual(['Summary', 'Bridge', 'Property totals', 'Deposits', 'Fixed Assets (4562)', 'Mileage Log', 'Reconciliation', 'Unresolved'])
    const faRows = XLSX.utils.sheet_to_json<(string | number)[]>(workbook.Sheets['Fixed Assets (4562)'], { header: 1 })
    expect(faRows[2]).toEqual(['prop-a', 'Boiler', 'RENTAL_PERSONAL_PROPERTY', '2025-01-15', 1000, 0, 120, '', '', 'USD'])
    const tripRows = XLSX.utils.sheet_to_json<(string | number)[]>(workbook.Sheets['Mileage Log'], { header: 1 })
    expect(tripRows[2]).toEqual(['2025-06-15', '2025-06-15T12:00:00.000Z', 'prop-a', 'Office', 'Property', 'Inspection', 'Truck', '10.00', 'false', 'CONTEMPORANEOUS', 7])
  })

  it('labels shared overhead in new snapshots without changing the legacy workbook layout', () => {
    const workbook = XLSX.read(buildTaxCloseWorkbook({ ...snapshot, totals: { ...snapshot.totals,
      sharedOverheadTotals: [{ workspaceId: 'shared', expenseCents: -5000 }],
    } }), { type: 'buffer' })
    const rows = XLSX.utils.sheet_to_json<(string | number)[]>(workbook.Sheets['Shared overhead'], { header: 1 })
    expect(rows[0]).toEqual(['Shared overhead — preparer allocates'])
    expect(rows[2]).toEqual(['shared', 0, -50, 0])
  })
})
