import { describe, expect, it } from 'vitest'
import {
  compute1099Readiness,
  type Tax1099LineInput,
  type Tax1099VendorInput,
} from './compute'
import { tax1099ReportToCsv } from './export-csv'
import { meetsThreshold, thresholdCentsForYear } from './thresholds'

const vendor = (overrides: Partial<Tax1099VendorInput> = {}): Tax1099VendorInput => ({
  id: 'vendor-1',
  name: 'Acme Repairs LLC',
  taxClassification: 'LLC_SINGLE_MEMBER',
  isAttorney: false,
  is1099Trackable: true,
  hasMailingAddress: true,
  tinStatus: 'PRESENT',
  hasW9: true,
  ...overrides,
})

const line = (overrides: Partial<Tax1099LineInput> = {}): Tax1099LineInput => ({
  lineId: 'line-1',
  date: '2026-03-15',
  amountCents: -250_000, // $2,500.00 outflow
  categoryId: 'cat-repairs',
  categoryGroupName: 'Repairs',
  statementRole: null,
  accountType: 'CHECKING',
  description: 'ACH payment for repairs',
  payeeId: 'payee-1',
  payeeName: 'Acme Repairs',
  payeeVendorId: 'vendor-1',
  billVendorId: null,
  workspaceIsPersonal: false,
  ...overrides,
})

describe('thresholds (§3.13.6)', () => {
  it('2025 → $600, 2026 → $2,000 and 2027 → $2,100 (Rev. Proc. 2026-35 §.52), compared with ≥', () => {
    expect(thresholdCentsForYear(2025)).toBe(60_000)
    expect(thresholdCentsForYear(2026)).toBe(200_000)
    expect(thresholdCentsForYear(2027)).toBe(210_000)
    expect(meetsThreshold(59_999, 60_000)).toBe(false) // $599.99
    expect(meetsThreshold(60_000, 60_000)).toBe(true) // $600.00
    expect(meetsThreshold(199_999, 200_000)).toBe(false) // $1,999.99
    expect(meetsThreshold(200_000, 200_000)).toBe(true) // $2,000.00
    expect(meetsThreshold(209_999, 210_000)).toBe(false) // $2,099.99
    expect(meetsThreshold(210_000, 210_000)).toBe(true) // $2,100.00
  })

  it('refuses unpublished years instead of guessing', () => {
    expect(() => thresholdCentsForYear(2028)).toThrow(/not published/)
    expect(() => compute1099Readiness({ taxYear: 2028, lines: [], vendors: [] })).toThrow(/not published/)
  })
})

describe('candidate rules (§3.13.2)', () => {
  it('service-group outflow to a linked vendor is READY at/above threshold', () => {
    const report = compute1099Readiness({ taxYear: 2026, lines: [line()], vendors: [vendor()] })
    expect(report.rows).toHaveLength(1)
    expect(report.rows[0]).toMatchObject({ status: 'READY', totalCents: 250_000, tinStatus: 'PRESENT' })
    expect(report.totals.readyCents).toBe(250_000)
    expect(report.disclaimer).toMatch(/Potentially reportable/)
  })

  it('below-threshold totals are BELOW_THRESHOLD (2026: $1,999.99)', () => {
    const report = compute1099Readiness({
      taxYear: 2026,
      lines: [line({ amountCents: -199_999 })],
      vendors: [vendor()],
    })
    expect(report.rows[0].status).toBe('BELOW_THRESHOLD')
  })

  it('supplies/goods are never candidates — even when owner-tagged', () => {
    const report = compute1099Readiness({
      taxYear: 2026,
      lines: [line({ categoryGroupName: 'Supplies' })],
      vendors: [vendor()],
      ownerTaggedCategoryIds: new Set(['cat-repairs']),
    })
    expect(report.rows).toHaveLength(0)
  })

  it('excluded roles are never candidates, even in a service group', () => {
    for (const role of ['TRANSFER', 'CARD_PAYMENT', 'LOAN_PRINCIPAL', 'OWNER_DRAW', 'DEPOSIT_RETURNED', 'ESCROW']) {
      const report = compute1099Readiness({
        taxYear: 2026,
        lines: [line({ statementRole: role })],
        vendors: [vendor()],
      })
      expect(report.rows, role).toHaveLength(0)
    }
  })

  it('owner-tagged categories are candidates outside the service groups', () => {
    const report = compute1099Readiness({
      taxYear: 2026,
      lines: [line({ categoryId: 'cat-contract', categoryGroupName: 'Contract labor' })],
      vendors: [vendor()],
      ownerTaggedCategoryIds: new Set(['cat-contract']),
    })
    expect(report.rows[0].totalCents).toBe(250_000)
  })

  it('CAPITAL_PURCHASE counts only to a trackable vendor', () => {
    const capital = line({ statementRole: 'CAPITAL_PURCHASE', categoryGroupName: 'Other business expenses' })
    const tracked = compute1099Readiness({ taxYear: 2026, lines: [capital], vendors: [vendor()] })
    expect(tracked.rows[0].totalCents).toBe(250_000)

    const untracked = compute1099Readiness({
      taxYear: 2026,
      lines: [capital],
      vendors: [vendor({ is1099Trackable: false })],
    })
    expect(untracked.rows).toHaveLength(0)
  })

  it('inflows, wrong-year and PERSONAL-workspace lines are out of scope', () => {
    const report = compute1099Readiness({
      taxYear: 2026,
      lines: [
        line({ lineId: 'in', amountCents: 250_000 }),
        line({ lineId: 'old', date: '2025-03-15' }),
        line({ lineId: 'personal', workspaceIsPersonal: true }),
      ],
      vendors: [vendor()],
    })
    expect(report.rows).toHaveLength(0)
  })

  it('bill vendor wins over payee vendor', () => {
    const other = vendor({ id: 'vendor-2', name: 'Bill Vendor' })
    const report = compute1099Readiness({
      taxYear: 2026,
      lines: [line({ billVendorId: 'vendor-2' })],
      vendors: [vendor(), other],
    })
    expect(report.rows[0]).toMatchObject({ vendorId: 'vendor-2', label: 'Bill Vendor' })
  })
})

describe('payment method (§3.13.3)', () => {
  it('card accounts and network memos are excluded into excludedNetworkCents', () => {
    const report = compute1099Readiness({
      taxYear: 2026,
      lines: [
        line({ lineId: 'zelle', amountCents: -100_000, description: 'Zelle payment' }),
        line({ lineId: 'card', amountCents: -100_000, accountType: 'CREDIT_CARD' }),
        line({ lineId: 'paypal', amountCents: -100_000, description: 'PayPal payment to Acme' }),
      ],
      vendors: [vendor()],
    })
    expect(report.rows[0]).toMatchObject({
      totalCents: 100_000,
      excludedNetworkCents: 200_000,
      excludedNetworkLineCount: 2,
    })
  })

  it('per-payee overrides win over account type and memos', () => {
    const report = compute1099Readiness({
      taxYear: 2026,
      lines: [
        line({ lineId: 'card', accountType: 'DEBIT_CARD' }),
        line({ lineId: 'ach', description: 'ACH payment' }),
      ],
      vendors: [vendor()],
      networkOverridesByPayeeId: { 'payee-1': 'REPORTABLE' },
    })
    expect(report.rows[0].totalCents).toBe(500_000)
  })
})

describe('statuses (§3.13.4–5)', () => {
  it('corporations are EXEMPT, attorneys always listed', () => {
    const corp = compute1099Readiness({
      taxYear: 2026,
      lines: [line()],
      vendors: [vendor({ taxClassification: 'C_CORP' })],
    })
    expect(corp.rows[0].status).toBe('EXEMPT')

    const attorney = compute1099Readiness({
      taxYear: 2026,
      lines: [line()],
      vendors: [vendor({ taxClassification: 'C_CORP', isAttorney: true })],
    })
    expect(attorney.rows[0].status).toBe('READY')
  })

  it('readiness gaps surface in pinned order at/above threshold', () => {
    const unknown = compute1099Readiness({
      taxYear: 2026,
      lines: [line()],
      vendors: [vendor({ taxClassification: 'UNKNOWN', hasW9: false })],
    })
    expect(unknown.rows[0].status).toBe('UNKNOWN_CLASSIFICATION')

    const noW9 = compute1099Readiness({
      taxYear: 2026,
      lines: [line()],
      vendors: [vendor({ hasW9: false, tinStatus: 'MISSING' })],
    })
    expect(noW9.rows[0].status).toBe('MISSING_W9')

    const noTin = compute1099Readiness({
      taxYear: 2026,
      lines: [line()],
      vendors: [vendor({ tinStatus: 'MISSING', hasMailingAddress: false })],
    })
    expect(noTin.rows[0].status).toBe('MISSING_TIN')

    const noAddress = compute1099Readiness({
      taxYear: 2026,
      lines: [line()],
      vendors: [vendor({ hasMailingAddress: false })],
    })
    expect(noAddress.rows[0].status).toBe('MISSING_ADDRESS')
  })

  it('unlinked payees at/above threshold need UNLINKED_PAYEE_REVIEW', () => {
    const report = compute1099Readiness({
      taxYear: 2026,
      lines: [line({ payeeVendorId: null })],
      vendors: [vendor()],
    })
    expect(report.rows[0]).toMatchObject({
      vendorId: null,
      status: 'UNLINKED_PAYEE_REVIEW',
      tinStatus: null,
      label: 'Acme Repairs',
    })
  })
})

describe('CSV export (§3.13.8)', () => {
  it('renders header + escaped rows with decimal amounts, no TIN digits', () => {
    const tricky = vendor({ name: 'Acme, "Best" Repairs' })
    const report = compute1099Readiness({ taxYear: 2026, lines: [line()], vendors: [tricky] })
    const csv = tax1099ReportToCsv(report)
    const [header, ...rows] = csv.trimEnd().split('\n')
    expect(header).toBe('Vendor,Payee ID,Status,Total (USD),Excluded network (USD),TIN status,Candidate lines,Excluded network lines')
    expect(rows[0]).toContain('"Acme, ""Best"" Repairs"')
    expect(rows[0]).toContain('READY')
    expect(rows[0]).toContain('2500.00')
    expect(rows[0]).toContain('PRESENT')
  })
})
