import { describe, expect, it, vi } from 'vitest'
import * as XLSX from 'xlsx'

vi.mock('@/lib/prisma', () => ({ prisma: {} }))

import { buildTaxCloseWorkbook } from './report'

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
