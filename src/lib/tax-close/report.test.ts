import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as XLSX from 'xlsx'
import { createHash } from 'node:crypto'
import { money } from '@/lib/money'

const mocks = vi.hoisted(() => ({
  close: vi.fn(), allocations: vi.fn(), movements: vi.fn(), ledger: vi.fn(), periods: vi.fn(),
  lastSnapshot: vi.fn(), createSnapshot: vi.fn(), accounts: vi.fn(), properties: vi.fn(), transaction: vi.fn(), deposits: vi.fn(),
}))
beforeEach(() => mocks.deposits.mockResolvedValue([]))
vi.mock('@/lib/prisma', () => {
  const db = {
  taxClose: { findFirst: mocks.close }, allocationSet: { findMany: mocks.allocations },
  movementMatch: { findMany: mocks.movements }, transaction: { findMany: mocks.ledger },
  statementPeriod: { findMany: mocks.periods },
  closeSnapshot: { findFirst: mocks.lastSnapshot, create: mocks.createSnapshot },
  account: { findMany: mocks.accounts }, workspace: { findMany: mocks.properties },
  securityDepositEvent: { findMany: mocks.deposits },
  }
  mocks.transaction.mockImplementation(async run => run(db))
  return { prisma: { ...db, $transaction: mocks.transaction } }
})

import { approveFinalTaxClose, buildTaxCloseReport, buildTaxCloseWorkbook, freezeTaxClose, previewFinalTaxClose } from './report'

describe('rental report safety', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.close.mockResolvedValue({ id: 'close-1', taxYear: 2025, accountIds: ['bank', 'card'], workspaceId: null, status: 'DRAFT' })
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

  it('does not use a candidate allocation that conflicts with the movement', async () => {
    mocks.allocations.mockResolvedValue([{ transactionId: 'pay', version: 1, lines: [{ treatment: 'EXPENSE', amount: money('-110.00') }] }])
    const report = await buildTaxCloseReport('owner', 'close-1')
    expect(report.candidateTaxLines.expenseCents).toBe(0)
    expect(report.unresolvedItems).toContainEqual({ transactionId: 'pay', amountCents: -11_000, reason: 'allocation conflicts with matched movement' })
  })

  it('reports a stale derived allocation as unresolved with no flag', async () => {
    mocks.allocations.mockResolvedValue([{ transactionId: 'purchase', version: 2, derivedCategoryId: 'prior-category',
      derivedWorkspaceId: null, lines: [{ treatment: 'EXPENSE', amount: money('-100.00') }] }])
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
})

describe('preview-bound final handoff', () => {
  const updatedAt = new Date('2026-01-02T00:00:00Z')
  const ledgerRow = { id: 'rent', accountId: 'bank', account: { currency: 'USD' }, amount: money('100.00'),
    date: new Date('2025-01-10T00:00:00Z'), updatedAt }
  const allocation = { id: 'set-1', transactionId: 'rent', version: 1, lines: [
    { id: 'line-1', treatment: 'RENT_INCOME', amount: money('100.00'), workspaceId: 'prop', filingOwner: 'Owner', evidenceRef: 'rent-roll' },
  ] }
  const periods = Array.from({ length: 12 }, (_, i) => ({
    id: `period-${i + 1}`, accountId: 'bank', period: `2025-${String(i + 1).padStart(2, '0')}`, currency: 'USD',
    status: 'RECONCILED', sourceEvidence: `statement-${i + 1}`, updatedAt,
    openingBalance: money(i ? '100.00' : '0.00'), closingBalance: money('100.00'), timingItems: [],
    lines: i ? [] : [{ id: 'stmt-1', date: ledgerRow.date, amount: ledgerRow.amount, transactionId: ledgerRow.id }],
  }))

  beforeEach(() => {
    vi.clearAllMocks()
    mocks.close.mockResolvedValue({ id: 'close-1', taxYear: 2025, accountIds: ['bank'], workspaceId: null, filingOwner: null, status: 'DRAFT' })
    mocks.periods.mockResolvedValue(periods)
    mocks.ledger.mockResolvedValue([ledgerRow])
    mocks.movements.mockResolvedValue([])
    mocks.allocations.mockResolvedValue([allocation])
    mocks.accounts.mockResolvedValue([{ id: 'bank', currency: 'USD' }])
    mocks.properties.mockResolvedValue([{ id: 'prop', type: 'PROPERTY', accountingRole: 'STANDARD' }])
    mocks.lastSnapshot.mockResolvedValue(null)
    mocks.createSnapshot.mockResolvedValue({ id: 'snapshot-final' })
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
    const lease = { currency: 'USD', monthlyRent: money('150.00'), unit: { propertyProfile: { workspaceId: 'prop' } } }
    const held = { id: 'held', leaseId: 'one', workspaceId: 'prop', kind: 'HELD', amount: money('100.00'), date: ledgerRow.date,
      lease, transactionId: 'rent', pairedEventId: null, evidence: null,
      transaction: { ...ledgerRow, workspaceId: 'prop', description: 'Refundable deposit', account: { userId: 'owner', currency: 'USD' } } }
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
    expect(finalReview.blockers).toEqual([expect.stringContaining('1 candidate line(s) lack valid attribution (100.00 inflows, 0.00 outflows)')])
    await expect(approveFinalTaxClose('owner', 'close-1', '0'.repeat(64))).rejects.toMatchObject({ status: 409 })
    expect(mocks.createSnapshot).not.toHaveBeenCalled()
  })

  it('hands off shared overhead separately, without classifying it as a Schedule E property', async () => {
    mocks.allocations.mockResolvedValue([{ ...allocation, lines: [
      { ...allocation.lines[0], amount: money('75.00') },
      { ...allocation.lines[0], id: 'shared', amount: money('25.00'), treatment: 'EXPENSE', workspaceId: 'overhead' },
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

  it('labels shared overhead in new snapshots without changing the legacy workbook layout', () => {
    const workbook = XLSX.read(buildTaxCloseWorkbook({ ...snapshot, totals: { ...snapshot.totals,
      sharedOverheadTotals: [{ workspaceId: 'shared', expenseCents: -5000 }],
    } }), { type: 'buffer' })
    const rows = XLSX.utils.sheet_to_json<(string | number)[]>(workbook.Sheets['Shared overhead'], { header: 1 })
    expect(rows[0]).toEqual(['Shared overhead — preparer allocates'])
    expect(rows[2]).toEqual(['shared', 0, -50, 0])
  })
})
