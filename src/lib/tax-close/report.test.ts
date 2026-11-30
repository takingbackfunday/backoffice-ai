import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as XLSX from 'xlsx'
import { money } from '@/lib/money'

const mocks = vi.hoisted(() => ({
  close: vi.fn(), allocations: vi.fn(), movements: vi.fn(), ledger: vi.fn(), periods: vi.fn(),
  lastSnapshot: vi.fn(), createSnapshot: vi.fn(), accounts: vi.fn(), properties: vi.fn(), transaction: vi.fn(),
}))
vi.mock('@/lib/prisma', () => {
  const db = {
  taxClose: { findFirst: mocks.close }, allocationSet: { findMany: mocks.allocations },
  movementMatch: { findMany: mocks.movements }, transaction: { findMany: mocks.ledger },
  statementPeriod: { findMany: mocks.periods },
  closeSnapshot: { findFirst: mocks.lastSnapshot, create: mocks.createSnapshot },
  account: { findMany: mocks.accounts }, workspace: { findMany: mocks.properties },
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
    mocks.movements.mockResolvedValue([{ kind: 'CARD_SETTLEMENT', fromTransactionId: 'pay', toTransactionId: 'credit', matchedAmount: money('100.00') }])
    mocks.allocations.mockResolvedValue([
      { transactionId: 'purchase', version: 1, lines: [{ treatment: 'EXPENSE', amount: money('-100.00') }] },
      { transactionId: 'out-of-scope', version: 1, lines: [{ treatment: 'RENT_INCOME', amount: money('999.00') }] },
    ])
    mocks.lastSnapshot.mockResolvedValue(null)
    mocks.createSnapshot.mockResolvedValue({ id: 'snapshot-1' })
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
    mocks.properties.mockResolvedValue([{ id: 'prop' }])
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
  })
})
