/**
 * /tax hub render proof (P0, code-level): the signed-in browser eyeball is an
 * owner gate, so this suite freezes what static markup can prove — year
 * switcher (+ bounds), the five progress steps, every download link, the
 * `#period-lock` / `#tax-documents` / `#vendor-tins` anchors, masked TIN
 * display, and the sidebar contract that Tax Hub shows active inside
 * Reports & tax when on /tax. Interactive edits (vendor PATCH refresh,
 * period-lock writes) are proven at the service layer on disposable
 * Postgres; see the tax-flow handover note.
 */
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { TaxHubData } from '@/lib/tax-hub/load'

const mocks = vi.hoisted(() => ({ auth: vi.fn(), load: vi.fn(), pathname: vi.fn() }))
vi.mock('@clerk/nextjs/server', () => ({ auth: mocks.auth }))
vi.mock('@clerk/nextjs', () => ({ UserButton: () => null }))
vi.mock('@/components/layout/currency-picker', () => ({ CurrencyPicker: () => null }))
// The legacy static renderer cannot resolve the nested async server wrapper.
// Supply the same initial props the old client sidebar rendered with.
vi.mock('@/components/layout/sidebar', async () => {
  const { SidebarClient } = await import('@/components/layout/sidebar-client')
  return { Sidebar: () => <SidebarClient businessType={null} reviewEnabled={false} globalIaV2={false} /> }
})
vi.mock('@/lib/tax-hub/load', () => ({ loadTaxHubData: mocks.load }))
vi.mock('next/navigation', () => ({
  usePathname: mocks.pathname,
  useRouter: () => ({ refresh: vi.fn() }),
}))

import Page from './page'

const counts = {
  READY: 1, MISSING_W9: 0, MISSING_TIN: 0, MISSING_ADDRESS: 0,
  UNKNOWN_CLASSIFICATION: 0, UNLINKED_PAYEE_REVIEW: 0, BELOW_THRESHOLD: 0, EXEMPT: 0,
}

function hubData(overrides: Partial<TaxHubData> = {}): TaxHubData {
  return {
    taxYear: 2026,
    availableYears: [2026],
    intake: { taxYear: 2026, revision: 'r1', answerCount: 3, updatedAt: '2026-12-01T00:00:00.000Z' },
    closes: [{
      id: 'close-1', taxYear: 2026, status: 'DRAFT', accountIds: ['acct-1'], createdAt: '2026-01-01T00:00:00.000Z',
      periods: [{ id: 'period-1', accountId: 'acct-1', period: '2026-01', status: 'RECONCILED', sourceEvidence: 'statement-2026-01' }],
      snapshots: [{ id: 'snap-1', revision: 1, isDraft: true, createdAt: '2026-06-01T00:00:00.000Z' }],
      reviewSummary: null, liveReview: null,
    }],
    accountsById: { 'acct-1': 'Checking' },
    isTax1099Enabled: true,
    report1099: { counts, totals: { candidateCents: 210_000, readyCents: 210_000, rowCount: 1 }, error: null },
    isStatementsEnabled: true,
    financialSets: [{
      id: 'set-1', entityName: 'Maple LLC', status: 'DRAFT', updatedAt: '2026-06-01T00:00:00.000Z',
      snapshots: [{ id: 'fsnap-1', revision: 2, isDraft: false, createdAt: '2026-06-01T00:00:00.000Z' }],
    }],
    isPeriodLocksEnabled: false,
    periodLock: null,
    importBatches: [{
      id: 'batch-1', filename: 'jan.csv', rowCount: 10, createdAt: '2026-06-01T00:00:00.000Z',
      account: { id: 'acct-1', name: 'Checking' },
    }],
    vendors: [{
      id: 'vendor-1', name: 'Acme Repairs', taxClassification: 'LLC_SINGLE_MEMBER', isAttorney: false,
      is1099Trackable: true, mailingAddress: '1 Main St', tinStatus: 'PRESENT', tinLast4: '6789', hasW9: true,
      documents: [{
        id: 'doc-1', fileType: 'W9', fileName: 'w9.pdf', fileUrl: 'https://files.example/w9.pdf',
        expiresAt: null, createdAt: '2026-06-01T00:00:00.000Z',
      }],
    }],
    bills: [{
      id: 'bill-1', billNumber: 'INV-1', amount: 250, issueDate: '2026-01-02T00:00:00.000Z',
      fileUrl: 'https://files.example/bill.pdf', fileName: 'bill.pdf',
      vendor: { id: 'vendor-1', name: 'Acme Repairs' },
    }],
    receipts: [{ id: 'receipt-1', status: 'EXTRACTED', source: 'UPLOAD', thumbnailUrl: null, createdAt: '2026-01-02T00:00:00.000Z' }],
    receiptCount: 1,
    ...overrides,
  }
}

async function render(year?: string) {
  return renderToStaticMarkup(await Page({ searchParams: Promise.resolve(year ? { year } : {}) }))
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.auth.mockResolvedValue({ userId: 'owner-1' })
  mocks.pathname.mockReturnValue('/tax')
  mocks.load.mockResolvedValue(hubData())
})

describe('/tax hub (P0 render proof)', () => {
  it('renders year switcher, five steps, documents, downloads and anchors', async () => {
    const markup = await render('2026')
    expect(mocks.load).toHaveBeenCalledWith('owner-1', 2026)
    expect(markup).toContain('Tax Hub — 2026')
    expect(markup).toContain('href="/tax?year=2025"')
    expect(markup).toContain('href="/tax?year=2027"')
    for (const step of ['Tax Intake', 'Bank Statement Verification', 'Tax Close Review', '1099 Readiness', 'Financial Statements']) {
      expect(markup).toContain(step)
    }
    expect(markup).toContain('id="tax-documents"')
    expect(markup).toContain('id="vendor-tins"')
    expect(markup).toContain('id="period-lock"')
    expect(markup.indexOf('id="period-lock"')).toBe(markup.lastIndexOf('id="period-lock"'))
    // Every download link by step.
    expect(markup).toContain('href="/api/finance/tax-close-export?snapshotId=snap-1"')
    expect(markup).toContain('href="/api/finance/statements-export?snapshotId=fsnap-1&amp;format=pdf"')
    expect(markup).toContain('href="/api/finance/statements-export?snapshotId=fsnap-1&amp;format=xlsx"')
    expect(markup).toContain('href="/api/finance/tax-1099/export?year=2026"')
    // Vendor TINs: masked last-4 only, never ciphertext field names.
    expect(markup).toContain('••••6789')
    expect(markup).not.toContain('taxIdCipher')
  })

  it('shows Tax Hub active inside Reports & tax on /tax (initial markup)', async () => {
    const markup = await render('2026')
    expect(markup).toContain('Reports &amp; tax')
    expect(markup).not.toContain('More Options')
    const taxAnchors = markup.match(/<a\b[^>]*href="\/tax"[^>]*>/g) ?? []
    expect(taxAnchors.some((tag) => tag.includes('aria-current="page"'))).toBe(true)
    expect(markup.indexOf('Reports &amp; tax')).toBeLessThan(markup.indexOf('href="/tax"'))
  })

  it('bounds the year switcher to the accepted 2000–2100 range', async () => {
    mocks.load.mockResolvedValue(hubData({ taxYear: 2100 }))
    const markup = await render('2100')
    expect(markup).toContain('href="/tax?year=2099"')
    expect(markup).not.toContain('href="/tax?year=2101"')
    expect(markup).toContain('2101 →')
  })

  it('hides the 1099 CSV download when the report itself failed (e.g. unpublished year)', async () => {
    mocks.load.mockResolvedValue(hubData({
      taxYear: 2028,
      report1099: {
        counts, totals: { candidateCents: 0, readyCents: 0, rowCount: 0 },
        error: '1099 threshold not published for tax year 2028',
      },
    }))
    const markup = await render('2028')
    expect(markup).toContain('1099 threshold not published for tax year 2028')
    expect(markup).not.toContain('/api/finance/tax-1099/export?year=2028')
  })

  it('renders the reused period-lock card (single #period-lock anchor) when locks are enabled', async () => {
    mocks.load.mockResolvedValue(hubData({ isPeriodLocksEnabled: true, periodLock: { lockedThroughDate: '2026-12-31' } }))
    const markup = await render('2026')
    expect(markup).toContain('Check lock and snapshot drift')
    expect(markup.indexOf('id="period-lock"')).toBe(markup.lastIndexOf('id="period-lock"'))
    expect(markup).toContain('Period lock: locked through 2026-12-31')
  })
})
