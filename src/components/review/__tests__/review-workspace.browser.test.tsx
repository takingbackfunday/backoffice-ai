import { build, type Plugin } from 'esbuild'
import { chromium } from 'playwright-core'
import { describe, expect, it } from 'vitest'
import { generatedPeriodLabel } from '@/lib/domain/period-label'

const navStub: Plugin = {
  name: 'nav-stub',
  setup(b) {
    b.onResolve({ filter: /^next\/navigation$/ }, () => ({ path: 'nav', namespace: 'stub' }))
    b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
      contents: 'export const useRouter = () => ({ push() {}, refresh() {} })',
      loader: 'js',
    }))
  },
}

const confirmationCardStub: Plugin = {
  name: 'review-confirmation-card-stub',
  setup(b) {
    b.onResolve({ filter: /review-confirmation-card$/ }, () => ({ path: 'confirmation-card', namespace: 'stub-confirmation' }))
    b.onLoad({ filter: /.*/, namespace: 'stub-confirmation' }, () => ({
      contents: `
        export function ReviewConfirmationCard({ reviewId, confirmationId, onClose }) {
          return <div>
            <p>Confirmation {confirmationId} for review {reviewId}</p>
            <button type="button" onClick={onClose}>Dismiss confirmation</button>
          </div>
        }
      `,
      loader: 'jsx',
      resolveDir: process.cwd(),
    }))
  },
}

const detail = {
  id: 'r1', status: 'IN_PROGRESS', periodStart: '2026-12-01', periodEnd: '2026-12-31', periodLabel: 'December 2026',
  accountIds: ['a1'], businessType: 'personal', preparedVersion: 'pv-ready', canComplete: true, gapCount: 0,
  dismissed: 0, lastReviewedAt: null, changedSinceReview: false,
  openItems: 0, deferred: 0, categories: [{ id: 'cat-1', name: 'General' }], receipts: [], importBatchIds: [],
  features: { broadBatch: false },
  queue: {
    groups: [], exceptions: [], personal: [], undecided: [], total: 1, truncated: false, warning: null,
    alreadyCategorized: [{
      id: 'tx-1', date: '2026-12-01', description: 'Coffee', amount: '-45.00', account: 'Checking', currency: 'USD',
      personalLines: 0, assignment: 'Project A', projectId: 'proj-1', category: 'General', legacy: false, split: false,
      linked: false, locked: false, version: { updatedAt: '2026-12-01T00:00:00.000Z', splitRevision: 0 },
    }],
  },
  coverage: [{
    accountId: 'a1', accountName: 'Checking', currency: 'USD', rowCountInPeriod: 1,
    earliestTxDateInPeriod: '2026-12-01', latestTxDateInPeriod: '2026-12-01', latestTxDateOverall: '2026-12-01',
    lastImportAt: '2026-12-15T00:00:00.000Z', hasZeroRowsInPeriod: false, hasTrailingGap: false,
    evidence: 'full',
    reconciliationNote: 'Observed from bank records. Statement reconciliation is separate in Tax Close.',
  }],
  totals: [{
    currency: 'USD', transactionCount: 1, truncated: false, inflow: '0.00', outflow: '45.00', net: '-45.00',
    assignedInflow: '0.00', assignedOutflow: '45.00', personalNet: '0.00', overheadNet: '0.00', undecidedLines: 0,
    undecidedInflow: '0.00', undecidedOutflow: '0.00',
  }],
}

async function bundle(itemKey?: string, confirmationId?: string, stubConfirmationCard = false) {
  const itemKeyProp = itemKey ? ' itemKey=' + JSON.stringify(itemKey) : ''
  const confirmationIdProp = confirmationId ? ' confirmationId=' + JSON.stringify(confirmationId) : ''
  const built = await build({ write: false, bundle: true, jsx: 'automatic', platform: 'browser', plugins: stubConfirmationCard ? [confirmationCardStub, navStub] : [navStub],
    define: { 'process.env.NODE_ENV': '"production"' },
    banner: { js: 'var process = { env: { NODE_ENV: "production" } };' },
    stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
      import { createRoot } from 'react-dom/client'
      import { ReviewWorkspace } from '@/components/review/review-workspace'
      createRoot(document.getElementById('root')).render(<ReviewWorkspace id="r1"${itemKeyProp}${confirmationIdProp} />)
    ` } })
  return built.outputFiles[0].text
}

describe('review workspace in Chrome', () => {
  it('saves completion with preparedVersion and reloads the finished state', { timeout: 30_000 }, async () => {
    const js = await bundle()
    const browser = await chromium.launch({ channel: 'chrome' })
    try {
      const page = await browser.newPage({ viewport: { width: 375, height: 812 } })
      page.setDefaultTimeout(8000)
      const errors: Error[] = []
      page.on('pageerror', error => errors.push(error))
      const patches: Array<Record<string, unknown>> = []
      let completed = false
      await page.route('**/*', async route => {
        const request = route.request()
        const path = new URL(request.url()).pathname
        if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<body><div id="root"></div></body>' })
        if (path === '/api/reviews/r1' && request.method() === 'GET') {
          return route.fulfill({ json: { data: { ...detail, status: completed ? 'COMPLETED' : 'IN_PROGRESS' } } })
        }
        if (path === '/api/reviews/r1' && request.method() === 'PATCH') {
          const body = request.postDataJSON() as Record<string, unknown>
          patches.push(body)
          if (body.status === 'COMPLETED') completed = true
          return route.fulfill({ json: { data: { id: 'r1' } } })
        }
        return route.fulfill({ json: { data: null } })
      })
      await page.goto('http://localhost/')
      await page.addStyleTag({ content: '[role="dialog"]{position:fixed!important;z-index:40!important;inset:0;margin:auto;width:min(32rem,calc(100% - 2rem));max-height:90vh;overflow:auto;background:white;padding:1rem}' })
      await page.addScriptTag({ content: js })
      await page.getByRole('heading', { name: 'December 2026' }).waitFor()
      await page.getByText('Already categorized (1)').click()
      await page.getByText('Coffee').waitFor()
      await page.getByText('Transactions: Imported entries handled').waitFor()
      await page.getByText('Statements: 1 of 1 account covered').waitFor()
      await page.getByRole('heading', { name: 'Statements' }).waitFor()
      await page.locator('#coverage summary').click()
      await page.locator('#coverage').getByText('Covered', { exact: true }).waitFor()
      await page.getByRole('button', { name: 'Finish review' }).first().click()
      await page.getByRole('heading', { name: 'Finish review?' }).waitFor()
      await page.getByRole('dialog').getByRole('button', { name: 'Finish review' }).click()
      await page.getByText('Finished', { exact: false }).first().waitFor()
      expect(patches).toContainEqual({ status: 'COMPLETED', preparedVersion: 'pv-ready' })
      await page.getByRole('button', { name: 'Reopen review' }).waitFor()
      expect(errors).toEqual([])
    } finally { await browser.close() }
  })

  it('surfaces statement mismatches together with trailing gaps and open-item finishing', { timeout: 30_000 }, async () => {
    const mismatchedDetail = {
      ...detail,
      canComplete: false,
      gapCount: 0,
      openItems: 1,
      coverage: [{
        ...detail.coverage[0],
        hasTrailingGap: true,
        evidence: 'mismatched',
        statementIntervalTier: 'mismatched',
        statementInterval: {
          tier: 'mismatched', periodStart: '2026-12-01', periodEnd: '2026-12-31', source: 'statement-period',
        },
      }],
    }
    const js = await bundle()
    const browser = await chromium.launch({ channel: 'chrome' })
    try {
      const page = await browser.newPage({ viewport: { width: 375, height: 812 } })
      page.setDefaultTimeout(8000)
      const errors: Error[] = []
      page.on('pageerror', error => errors.push(error))
      await page.route('**/*', async route => {
        const request = route.request()
        const path = new URL(request.url()).pathname
        if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<body><div id="root"></div></body>' })
        if (path === '/api/reviews/r1' && request.method() === 'GET') {
          return route.fulfill({ json: { data: mismatchedDetail } })
        }
        return route.fulfill({ json: { data: null } })
      })
      await page.goto('http://localhost/')
      await page.addStyleTag({ content: '[role="dialog"]{position:fixed!important;z-index:40!important;inset:0;margin:auto;width:min(32rem,calc(100% - 2rem));max-height:90vh;overflow:auto;background:white;padding:1rem}' })
      await page.addScriptTag({ content: js })
      await page.getByRole('heading', { name: 'December 2026' }).waitFor()
      const coverage = page.locator('#coverage')
      await coverage.locator('summary').click()
      await coverage.getByRole('alert').filter({ hasText: 'Tax Close reports a mismatch' }).waitFor()
      await coverage.getByText('Statement mismatch', { exact: true }).waitFor()
      const coverageTaxCloseLink = coverage.getByRole('link', { name: 'Resolve in Tax Close' })
      await coverageTaxCloseLink.waitFor()
      expect(await coverageTaxCloseLink.getAttribute('href')).toBe('/tax-close')
      const taxCloseLink = page.getByRole('link', { name: 'Resolve statement mismatch in Tax Close' })
      await taxCloseLink.waitFor()
      expect(await taxCloseLink.getAttribute('href')).toBe('/tax-close')
      await page.getByRole('button', { name: 'Finish review' }).first().click()
      const dialog = page.getByRole('dialog')
      await dialog.getByText(/Statements: 0 of 1 account covered · 1 mismatched/).waitFor()
      await dialog.getByText('1 statement mismatch', { exact: true }).waitFor()
      await dialog.getByRole('alert').filter({ hasText: 'Tax Close reports a statement mismatch' }).waitFor()
      const finishWithOpenItems = dialog.getByRole('button', { name: 'Finish with open items' })
      await finishWithOpenItems.waitFor()
      expect(await finishWithOpenItems.isEnabled()).toBe(true)
      expect(errors).toEqual([])
    } finally { await browser.close() }
  })

  it('shows per-account statement evidence and separate transaction/statement summary lines', { timeout: 30_000 }, async () => {
    const quiet = (over: Record<string, unknown>) => ({
      accountId: 'x', accountName: 'X', currency: 'USD', rowCountInPeriod: 0,
      earliestTxDateInPeriod: null, latestTxDateInPeriod: null, latestTxDateOverall: null,
      lastImportAt: null, hasZeroRowsInPeriod: true, hasTrailingGap: false,
      reconciliationNote: '', ...over,
    })
    const richDetail = {
      ...detail,
      periodStart: '2026-11-01', periodEnd: '2026-11-30', periodLabel: 'November 2026',
      accountIds: ['a1', 'a2', 'a3', 'a4', 'a5'],
      canComplete: false, gapCount: 2, statementMismatchCount: 1,
      openItems: 3, deferred: 1, dismissed: 2,
      lastReviewedAt: '2026-12-10T09:30:00.000Z', changedSinceReview: true,
      coverage: [
        quiet({ accountId: 'a1', accountName: 'Quiet Full', evidence: 'full', statementIntervalTier: 'source-declared', statementInterval: { tier: 'source-declared', periodStart: '2026-11-01', periodEnd: '2026-11-30', source: 'header' } }),
        quiet({
          accountId: 'a2', accountName: 'Sparse', evidence: 'unverified', rowCountInPeriod: 1,
          earliestTxDateInPeriod: '2026-11-30', latestTxDateInPeriod: '2026-11-30', latestTxDateOverall: '2026-11-30',
          hasZeroRowsInPeriod: false,
        }),
        quiet({ accountId: 'a3', accountName: 'Silent Unverified', evidence: 'unverified' }),
        quiet({
          accountId: 'a4', accountName: 'Bad Match', evidence: 'mismatched', rowCountInPeriod: 2,
          earliestTxDateInPeriod: '2026-11-01', latestTxDateInPeriod: '2026-11-15', latestTxDateOverall: '2026-11-15',
          hasZeroRowsInPeriod: false, statementIntervalTier: 'mismatched',
          statementInterval: { tier: 'mismatched', periodStart: '2026-11-01', periodEnd: '2026-11-30', source: 'statement-period' },
        }),
        quiet({
          accountId: 'a5', accountName: 'Declared', evidence: 'full', rowCountInPeriod: 4,
          earliestTxDateInPeriod: '2026-11-02', latestTxDateInPeriod: '2026-11-28', latestTxDateOverall: '2026-11-28',
          hasZeroRowsInPeriod: false, statementIntervalTier: 'source-declared',
          statementInterval: { tier: 'source-declared', periodStart: '2026-11-01', periodEnd: '2026-11-30', source: 'header' },
        }),
      ],
    }
    const js = await bundle()
    const browser = await chromium.launch({ channel: 'chrome' })
    try {
      const page = await browser.newPage({ viewport: { width: 375, height: 812 } })
      page.setDefaultTimeout(8000)
      const errors: Error[] = []
      page.on('pageerror', error => errors.push(error))
      await page.route('**/*', async route => {
        const request = route.request()
        const path = new URL(request.url()).pathname
        if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<body><div id="root"></div></body>' })
        if (path === '/api/reviews/r1' && request.method() === 'GET') return route.fulfill({ json: { data: richDetail } })
        return route.fulfill({ json: { data: null } })
      })
      await page.goto('http://localhost/')
      await page.addStyleTag({ content: '[role="dialog"]{position:fixed!important;z-index:40!important;inset:0;margin:auto;width:min(32rem,calc(100% - 2rem));max-height:90vh;overflow:auto;background:white;padding:1rem}' })
      await page.addScriptTag({ content: js })
      await page.getByRole('heading', { name: 'November 2026' }).waitFor()
      const coverage = page.locator('#coverage')
      await coverage.getByRole('heading', { name: 'Statements' }).waitFor()
      await coverage.locator('summary').click()
      await coverage.getByText('No bank records in this period; statement evidence covers it.').waitFor()
      expect(await coverage.getByText('Check that this account was imported').count()).toBe(0)
      await coverage.getByText('Observed in period: 2026-11-30 – 2026-11-30.').waitFor()
      await coverage.getByText('No bank records observed').waitFor()
      await coverage.getByText('Statement mismatch', { exact: true }).waitFor()
      await coverage.getByText('Statement interval declared by the source (2026-11-01 – 2026-11-30); observed records sit inside it. Not yet reconciled in Tax Close.').first().waitFor()
      const coverageText = await coverage.textContent()
      expect(coverageText).not.toContain('tax-ready')
      const uploadLinks = coverage.getByRole('link', { name: 'Upload a statement' })
      expect(await uploadLinks.count()).toBe(2)
      // Slice D2: per-account uploads pin the account as well as the review.
      expect(await uploadLinks.first().getAttribute('href')).toBe('/upload?reviewId=r1&accountId=a2')
      expect(await uploadLinks.nth(1).getAttribute('href')).toBe('/upload?reviewId=r1&accountId=a3')
      await page.getByText('Transactions: 2 left · 1 later · 2 dismissed').waitFor()
      await page.getByText('Statements: 2 of 5 accounts covered · 2 coverage unverified · 1 mismatched').first().waitFor()
      await page.getByText('Changes since review').waitFor()
      await page.getByText('Last reviewed 2026-12-10').first().waitFor()
      expect(await page.content()).not.toContain('Date ' + 'gaps')
      await page.getByRole('button', { name: 'Finish review' }).first().click()
      const dialog = page.getByRole('dialog')
      await dialog.getByText('Transactions: 2 left · 1 later · 2 dismissed').waitFor()
      await dialog.getByText('Statements: 2 of 5 accounts covered · 2 coverage unverified · 1 mismatched').waitFor()
      await dialog.getByText('Changes since review').waitFor()
      await dialog.getByText('Last reviewed 2026-12-10').waitFor()
      await dialog.getByText('2 left', { exact: true }).waitFor()
      await dialog.getByText('1 later', { exact: true }).waitFor()
      await dialog.getByText('2 coverage unverified', { exact: true }).waitFor()
      await dialog.getByText('1 statement mismatch', { exact: true }).waitFor()
      await dialog.getByRole('button', { name: 'Finish with open items' }).waitFor()
      expect(errors).toEqual([])
    } finally { await browser.close() }
  })

  it('shows canonical evidence basis, overlapping-close choice, archived and flag-off honesty (Slice D1/D2)', { timeout: 30_000 }, async () => {
    const quiet = (over: Record<string, unknown>) => ({
      accountId: 'x', accountName: 'X', currency: 'USD', rowCountInPeriod: 1,
      earliestTxDateInPeriod: '2026-12-05', latestTxDateInPeriod: '2026-12-05', latestTxDateOverall: '2026-12-05',
      lastImportAt: null, hasZeroRowsInPeriod: false, hasTrailingGap: false,
      reconciliationNote: 'Observed from bank records. Statement reconciliation is separate in Tax Close.', ...over,
    })
    const evidenceDetail = {
      ...detail,
      canComplete: false, gapCount: 3, statementMismatchCount: 2,
      coverage: [
        quiet({ accountId: 'a1', accountName: 'BasisOff', evidence: 'unverified', evidenceBasisUnavailable: true }),
        quiet({ accountId: 'a2', accountName: 'ArchivedOne', evidence: 'unverified', archivedAt: '2026-11-30T00:00:00.000Z' }),
        quiet({ accountId: 'a3', accountName: 'ActiveSparse', evidence: 'unverified' }),
        quiet({ accountId: 'a4', accountName: 'AttestedOnly', evidence: 'full', statementIntervalTier: 'reconciled',
          statementEvidence: { months: 1, bankReconciled: 0, ownerAttested: 1, mismatched: 0, unresolved: 0 } }),
        quiet({ accountId: 'a5', accountName: 'BankOnly', evidence: 'full', statementIntervalTier: 'reconciled',
          statementEvidence: { months: 1, bankReconciled: 1, ownerAttested: 0, mismatched: 0, unresolved: 0 } }),
        quiet({ accountId: 'a6', accountName: 'Overlapped', evidence: 'mismatched', statementIntervalTier: 'mismatched',
          statementInterval: { tier: 'mismatched', periodStart: '2026-12-01', periodEnd: '2026-12-31', source: 'statement-period' },
          overlappingCloses: [
            { closeId: 'aaaaaaaaaaaa', periodId: 'sp-a', period: '2026-12', status: 'MISMATCHED' },
            { closeId: 'bbbbbbbbbbbb', periodId: 'sp-b', period: '2026-12', status: 'RECONCILED' },
          ] }),
        quiet({ accountId: 'a7', accountName: 'SingleMismatch', evidence: 'mismatched', statementIntervalTier: 'mismatched',
          statementInterval: { tier: 'mismatched', periodStart: '2026-12-01', periodEnd: '2026-12-31', source: 'statement-period' },
          mismatchedClose: { closeId: 'close-x', periodId: 'sp-x', period: '2026-12', status: 'MISMATCHED' } }),
      ],
    }
    const js = await bundle()
    const browser = await chromium.launch({ channel: 'chrome' })
    try {
      const page = await browser.newPage({ viewport: { width: 375, height: 812 } })
      page.setDefaultTimeout(8000)
      const errors: Error[] = []
      page.on('pageerror', error => errors.push(error))
      await page.route('**/*', async route => {
        const request = route.request()
        const path = new URL(request.url()).pathname
        if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<body><div id="root"></div></body>' })
        if (path === '/api/reviews/r1' && request.method() === 'GET') return route.fulfill({ json: { data: evidenceDetail } })
        return route.fulfill({ json: { data: null } })
      })
      await page.goto('http://localhost/')
      await page.addStyleTag({ content: '[role="dialog"]{position:fixed!important;z-index:40!important;inset:0;margin:auto;width:min(32rem,calc(100% - 2rem));max-height:90vh;overflow:auto;background:white;padding:1rem}' })
      await page.addScriptTag({ content: js })
      await page.getByRole('heading', { name: 'December 2026' }).waitFor()
      const coverage = page.locator('#coverage')
      await coverage.locator('summary').click()

      // Flag-off honesty: basis unavailable, environment explanation, no upload prompt for that account.
      await coverage.getByText('Basis unavailable', { exact: true }).waitFor()
      await coverage.getByText('Statement coverage evidence is disabled in this environment.').waitFor()
      // Archived account explains the restore path and offers no upload.
      await coverage.getByText('Archived account — restore in Bank Accounts before importing.').waitFor()
      const uploadLinks = coverage.getByRole('link', { name: 'Upload a statement' })
      expect(await uploadLinks.count()).toBe(1)
      expect(await uploadLinks.first().getAttribute('href')).toBe('/upload?reviewId=r1&accountId=a3')

      // Attested-only keeps the legacy Covered label + honest basis note, never "Bank-reconciled".
      await coverage.getByText('Covered', { exact: true }).waitFor()
      await coverage.getByText('1 of 1 month owner-attested; none bank-reconciled.').waitFor()
      // Fully bank-reconciled scope is the only one earning that label.
      await coverage.getByText('Bank-reconciled', { exact: true }).waitFor()
      await coverage.getByText('Bank-reconciled for all 1 month.').waitFor()
      expect((await coverage.textContent()) ?? '').not.toContain('exact basis is unavailable')

      // Overlapping closes: choose a close, each linked individually, no generic resolve link for that account.
      await coverage.getByText('Multiple Tax Closes cover 2026-12 — choose a close before viewing close-specific figures.').waitFor()
      const closeA = coverage.getByRole('link', { name: /Tax Close aaaaaa for 2026-12 \(mismatched\)/ })
      await closeA.waitFor()
      expect(await closeA.getAttribute('href')).toBe('/tax-close/aaaaaaaaaaaa?periodId=sp-a&returnTo=%2Freview%2Fr1')
      const closeB = coverage.getByRole('link', { name: /Tax Close bbbbbb for 2026-12 \(bank-reconciled\)/ })
      await closeB.waitFor()
      expect(await closeB.getAttribute('href')).toBe('/tax-close/bbbbbbbbbbbb?periodId=sp-b&returnTo=%2Freview%2Fr1')

      // Single-close mismatch links straight to that close + period, back to this review.
      const single = coverage.getByRole('link', { name: 'Resolve in Tax Close' })
      await single.waitFor()
      expect(await single.getAttribute('href')).toBe('/tax-close/close-x?periodId=sp-x&returnTo=%2Freview%2Fr1')

      // Account headings link to the scoped transactions view with returnTo.
      const accountLink = coverage.getByRole('link', { name: 'AttestedOnly' })
      await accountLink.waitFor()
      expect(await accountLink.getAttribute('href'))
        .toBe('/transactions?accountId=a4&dateFrom=2026-12-01&dateTo=2026-12-31&returnTo=%2Freview%2Fr1')
      expect(errors).toEqual([])
    } finally { await browser.close() }
  })

  it('locks dates and accounts when editing a review that has receipts', { timeout: 30_000 }, async () => {
    const receiptDetail = {
      ...detail,
      periodStart: '2026-11-01', periodEnd: '2026-11-30', periodLabel: 'November 2026',
      receipts: [{
        id: 'receipt-1', actionType: 'CATEGORY_BATCH_APPLY', summary: 'Categorized 1 entry',
        createdAt: '2026-11-05T10:00:00.000Z', idempotencyKey: '11111111-1111-4111-8111-111111111111',
        targetIds: ['tx-1'], reversesReceiptId: null, beforeState: {}, afterState: {},
      }],
    }
    const js = await bundle()
    const browser = await chromium.launch({ channel: 'chrome' })
    try {
      const page = await browser.newPage({ viewport: { width: 375, height: 812 } })
      page.setDefaultTimeout(8000)
      const errors: Error[] = []
      page.on('pageerror', error => errors.push(error))
      const patches: Array<Record<string, unknown>> = []
      await page.route('**/*', async route => {
        const request = route.request()
        const path = new URL(request.url()).pathname
        if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<body><div id="root"></div></body>' })
        if (path === '/api/reviews/r1' && request.method() === 'GET') return route.fulfill({ json: { data: receiptDetail } })
        if (path === '/api/reviews' && request.method() === 'GET') {
          return route.fulfill({ json: { data: {
            accounts: [{ id: 'a1', name: 'Checking', currency: 'USD', institution: 'Bank', type: 'CURRENT', archived: false }],
            reviews: [],
            suggested: { periodStart: '2026-11-01', periodEnd: '2026-11-30', periodLabel: generatedPeriodLabel('2026-11-01', '2026-11-30') },
          } } })
        }
        if (path === '/api/reviews/r1' && request.method() === 'PATCH') {
          patches.push(request.postDataJSON() as Record<string, unknown>)
          return route.fulfill({ json: { data: { id: 'r1' } } })
        }
        return route.fulfill({ json: { data: null } })
      })
      await page.goto('http://localhost/')
      await page.addStyleTag({ content: '[role="dialog"]{position:fixed!important;z-index:40!important;inset:0;margin:auto;width:min(32rem,calc(100%-2rem));max-height:90vh;overflow:auto;background:white;padding:1rem}' })
      await page.addScriptTag({ content: js })
      await page.getByRole('heading', { name: 'November 2026' }).waitFor()
      await page.getByRole('button', { name: 'Edit dates and accounts' }).click()
      await page.getByText('Start a separate review to change dates or accounts.').waitFor()
      const separate = page.getByRole('link', { name: 'Start a separate review' })
      await separate.waitFor()
      expect(await separate.getAttribute('href')).toBe('/review')
      expect(await page.getByLabel(/Start date/).isDisabled()).toBe(true)
      expect(await page.getByLabel(/End date/).isDisabled()).toBe(true)
      expect(await page.getByRole('checkbox').first().isDisabled()).toBe(true)
      await page.getByLabel(/Period name/).fill('Renamed November')
      await page.getByRole('button', { name: 'Save name' }).click()
      await expect.poll(() => patches).toContainEqual({
        periodStart: '2026-11-01', periodEnd: '2026-11-30', periodLabel: 'Renamed November', accountIds: ['a1'],
      })
      expect(errors).toEqual([])
    } finally { await browser.close() }
  })

  it('guides one ordered queue with counts, a statement warning and focus restore', { timeout: 30_000 }, async () => {
    const row = (id: string, description: string, date: string) => ({
      id, date, description, amount: '-60.00', account: 'Checking', currency: 'USD',
      personalLines: 0, assignment: 'Unassigned', projectId: null, category: null, legacy: false,
      split: false, linked: false, locked: false,
      version: { updatedAt: '2026-12-01T00:00:00.000Z', splitRevision: 0 },
    })
    const queueItem = (over: Record<string, unknown>) => ({
      disposition: 'OPEN', version: 'v1', note: null, rowCount: 1, totalAmount: '-60.00', currency: 'USD',
      reason: 'Needs a decision.', ...over,
    })
    const guidedDetail = {
      ...detail,
      canComplete: false,
      openItems: 6, deferred: 1, dismissed: 1, gapCount: 1,
      queue: {
        groups: [queueItem({
          itemKey: 'group:1', itemType: 'CATEGORY_GROUP', rowCount: 3, totalAmount: '-180.00',
          rows: [row('g1', 'Bright Cleaning', '2026-11-03'), row('g2', 'Bright Cleaning', '2026-11-10'), row('g3', 'Bright Cleaning', '2026-11-17')],
        })],
        exceptions: [
          queueItem({ itemKey: 'tx:1', itemType: 'OUTLIER_TX', rows: [row('o1', 'Coffee Solo', '2026-11-02')] }),
          queueItem({ itemKey: 'overlap:1', itemType: 'OVERLAP_AMBIGUOUS', reason: 'Possible repeated bank entry.', rows: [row('d1', 'Rent', '2026-11-28')] }),
          queueItem({ itemKey: 'rent:1', itemType: 'RENT_CREDIT_EXCEPTION', rows: [row('r1', 'Rent November', '2026-11-01')] }),
          queueItem({ itemKey: 'tx:2', itemType: 'OUTLIER_TX', disposition: 'DEFERRED', rows: [row('o2', 'Later Coffee', '2026-11-04')] }),
          queueItem({ itemKey: 'tx:3', itemType: 'OUTLIER_TX', disposition: 'DISMISSED', rows: [row('o3', 'Dismissed Coffee', '2026-11-05')] }),
        ],
        undecided: [queueItem({ itemKey: 'undecided:1', itemType: 'UNDECIDED_ASSIGNMENT', rows: [row('u1', 'Supplies', '2026-11-06')] })],
        personal: [], alreadyCategorized: [], total: 8, truncated: false, warning: null,
      },
      coverage: [{ ...detail.coverage[0], evidence: 'unverified' }],
    }
    const js = await bundle()
    const browser = await chromium.launch({ channel: 'chrome' })
    try {
      const page = await browser.newPage({ viewport: { width: 375, height: 812 } })
      page.setDefaultTimeout(8000)
      const errors: Error[] = []
      page.on('pageerror', error => errors.push(error))
      await page.route('**/*', async route => {
        const request = route.request()
        const path = new URL(request.url()).pathname
        if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<body><div id="root"></div></body>' })
        if (path === '/api/reviews/r1' && request.method() === 'GET') return route.fulfill({ json: { data: guidedDetail } })
        return route.fulfill({ json: { data: null } })
      })
      await page.goto('http://localhost/')
      await page.addStyleTag({ content: '[role="dialog"]{position:fixed!important;z-index:40!important;inset:0;margin:auto;width:min(32rem,calc(100% - 2rem));max-height:90vh;overflow:auto;background:white;padding:1rem}' })
      await page.addScriptTag({ content: js })
      await page.getByRole('heading', { name: 'December 2026' }).waitFor()
      // Header counts come first: OPEN only as decisions left, Later and dismissed separate.
      await page.getByText(/5 decisions left · 1 Later · 1 dismissed/).first().waitFor()
      await page.getByText(/1 account · 2026-12-01 – 2026-12-31/).waitFor()
      const nextAction = page.getByRole('button', { name: /Review next: possible duplicate/ })
      await nextAction.waitFor()
      // The queue stays browsable: any item can be handled first, ahead of the guided order.
      await page.getByRole('button', { name: 'Choose category' }).first().click()
      await page.getByRole('heading', { name: 'Choose one category for this group' }).waitFor()
      await page.getByRole('button', { name: 'Cancel' }).click()
      await page.getByRole('heading', { name: 'Choose one category for this group' }).waitFor({ state: 'hidden' })
      // Closing returns focus to the queue card button that opened the drawer.
      await expect.poll(async () => page.evaluate(() => document.activeElement?.textContent)).toBe('Choose category')
      // The guided next item opens its drawer; Back closes it without a decision.
      await nextAction.click()
      await page.getByRole('heading', { name: 'Review bank entry' }).waitFor()
      await page.getByRole('button', { name: 'Back' }).click()
      await page.getByRole('heading', { name: 'Review bank entry' }).waitFor({ state: 'hidden' })
      await expect.poll(async () => page.evaluate(() => document.activeElement?.id)).toBe('review-next-action')
      // Statement evidence is a warning beside the work, never a gate on it.
      await page.getByText(/Statements: 1 account needs checking/).waitFor()
      await page.getByRole('button', { name: 'View', exact: true }).click()
      await page.locator('#coverage [role="status"]').filter({ hasText: 'Coverage unverified' }).waitFor()
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
      expect(errors).toEqual([])
    } finally { await browser.close() }
  })

  it('advances to the item after the handled one and keeps reopened items open', { timeout: 30_000 }, async () => {
    const row = (id: string, description: string, date: string) => ({
      id, date, description, amount: '-60.00', account: 'Checking', currency: 'USD',
      personalLines: 0, assignment: 'Unassigned', projectId: null, category: null, legacy: false,
      split: false, linked: false, locked: false,
      version: { updatedAt: '2026-12-01T00:00:00.000Z', splitRevision: 0 },
    })
    type LooseItem = { itemKey: string; itemType: string; disposition: string; [key: string]: unknown }
    const queueItem = (over: Record<string, unknown>): LooseItem => ({
      disposition: 'OPEN', version: 'v1', note: null, rowCount: 1, totalAmount: '-60.00', currency: 'USD',
      reason: 'Needs a decision.', ...over,
    } as unknown as LooseItem)
    const patches: Array<Record<string, unknown>> = []
    const items: LooseItem[] = [
      queueItem({ itemKey: 'overlap:1', itemType: 'OVERLAP_AMBIGUOUS', reason: 'Possible repeated bank entry.', rows: [row('d1', 'Dup Charge', '2026-11-28')] }),
      queueItem({ itemKey: 'rent:1', itemType: 'RENT_CREDIT_EXCEPTION', reason: 'Compare rent and refundable deposit.', rows: [row('r1', 'Rent November', '2026-11-01')] }),
      queueItem({ itemKey: 'group:1', itemType: 'CATEGORY_GROUP', rowCount: 2, totalAmount: '-120.00', rows: [row('g1', 'Bright Cleaning', '2026-11-03'), row('g2', 'Bright Cleaning', '2026-11-10')] }),
      queueItem({ itemKey: 'overlap:2', itemType: 'OVERLAP_AMBIGUOUS', disposition: 'DEFERRED', reason: 'Possible repeated bank entry.', rows: [row('d2', 'Later Dup', '2026-11-29')] }),
    ]
    const detailFor = () => {
      const open = items.filter(i => i.disposition === 'OPEN').length
      const deferred = items.filter(i => i.disposition === 'DEFERRED').length
      return {
        ...detail,
        canComplete: false,
        openItems: open + deferred, deferred, dismissed: 0,
        queue: {
          groups: items.filter(i => i.itemType === 'CATEGORY_GROUP'),
          exceptions: items.filter(i => i.itemType !== 'CATEGORY_GROUP'),
          undecided: [], personal: [], alreadyCategorized: [], total: 5, truncated: false, warning: null,
        },
      }
    }
    const js = await bundle()
    const browser = await chromium.launch({ channel: 'chrome' })
    try {
      const page = await browser.newPage({ viewport: { width: 375, height: 812 } })
      page.setDefaultTimeout(8000)
      const errors: Error[] = []
      page.on('pageerror', error => errors.push(error))
      await page.route('**/*', async route => {
        const request = route.request()
        const path = new URL(request.url()).pathname
        if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<body><div id="root"></div></body>' })
        if (path === '/api/reviews/r1' && request.method() === 'GET') return route.fulfill({ json: { data: detailFor() } })
        if (path === '/api/reviews/r1/items' && request.method() === 'PATCH') {
          const body = request.postDataJSON() as Record<string, unknown>
          patches.push(body)
          const target = items.find(i => i.itemKey === body.itemKey)
          if (target) target.disposition = String(body.disposition)
          return route.fulfill({ json: { data: { id: 'r1' } } })
        }
        return route.fulfill({ json: { data: null } })
      })
      await page.goto('http://localhost/')
      await page.addStyleTag({ content: '[role="dialog"]{position:fixed!important;z-index:40!important;inset:0;margin:auto;width:min(32rem,calc(100% - 2rem));max-height:90vh;overflow:auto;background:white;padding:1rem}' })
      await page.addScriptTag({ content: js })
      await page.getByRole('heading', { name: 'December 2026' }).waitFor()

      // Handle the middle rent item first: skipping it must advance to the
      // category group after it, not back to the first OPEN item.
      await page.locator('article', { hasText: 'rent or deposit' }).getByRole('button', { name: 'Compare rent' }).click()
      await page.getByRole('heading', { name: 'Rent or refundable deposit?' }).waitFor()
      await page.getByRole('button', { name: 'Skip for now' }).click()
      await page.getByRole('heading', { name: 'Choose one category for this group' }).waitFor()
      expect(patches).toContainEqual(expect.objectContaining({ itemKey: 'rent:1', disposition: 'DEFERRED' }))
      await page.getByRole('button', { name: 'Cancel' }).click()
      await page.getByRole('heading', { name: 'Choose one category for this group' }).waitFor({ state: 'hidden' })

      // Reopening a deferred item stays on that item instead of advancing.
      await page.locator('article', { hasText: 'Later Dup' }).getByRole('button', { name: 'Review entry' }).click()
      await page.getByRole('heading', { name: 'Review bank entry' }).waitFor()
      await page.getByText('Status: Deferred').waitFor()
      await page.getByRole('button', { name: 'Reopen item' }).click()
      await page.getByText('Status: Open').waitFor()
      expect(await page.getByRole('heading', { name: 'Review bank entry' }).isVisible()).toBe(true)
      expect(patches).toContainEqual(expect.objectContaining({ itemKey: 'overlap:2', disposition: 'OPEN' }))
      await page.getByRole('button', { name: 'Back' }).click()
      expect(errors).toEqual([])
    } finally { await browser.close() }
  })

  it('lists pending rule offers below the primary action and opens the same panel', { timeout: 30_000 }, async () => {
    const offerDetail = {
      ...detail,
      features: { broadBatch: false, freelancer: false, spendingFx: false, rules: true },
      ruleOffers: [{ receiptId: 'rcpt-9', keyword: 'Bright Cleaning', summary: 'Bright Cleaning → Cleaning' }],
    }
    const js = await bundle()
    const browser = await chromium.launch({ channel: 'chrome' })
    try {
      const page = await browser.newPage({ viewport: { width: 375, height: 812 } })
      page.setDefaultTimeout(8000)
      const errors: Error[] = []
      page.on('pageerror', error => errors.push(error))
      let declineCalls = 0
      await page.route('**/*', async route => {
        const request = route.request()
        const path = new URL(request.url()).pathname
        if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<body><div id="root"></div></body>' })
        if (path === '/api/reviews/r1' && request.method() === 'GET') return route.fulfill({ json: { data: offerDetail } })
        if (path === '/api/reviews/r1/rule-offers/rcpt-9/preview') {
          return route.fulfill({ json: { data: {
            status: 'ready', keyword: 'Bright Cleaning', priority: 40, categoryName: 'Cleaning',
            selectedCount: 3, matchedSelectedCount: 3, excludedMatches: [], displaced: [], competing: [],
            previewVersion: 'opv-9', previewHash: 'hash-9',
            expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
          } } })
        }
        if (path === '/api/reviews/r1/rule-offers/rcpt-9/decline') {
          declineCalls++
          return route.fulfill({ json: { data: { status: 'declined' } } })
        }
        return route.fulfill({ json: { data: null } })
      })
      await page.goto('http://localhost/')
      await page.addStyleTag({ content: '[role="dialog"]{position:fixed!important;z-index:40!important;inset:0;margin:auto;width:min(32rem,calc(100% - 2rem));max-height:90vh;overflow:auto;background:white;padding:1rem}' })
      await page.addScriptTag({ content: js })
      await page.getByRole('heading', { name: 'December 2026' }).waitFor()
      await page.getByRole('heading', { name: 'Save for future imports?' }).waitFor()
      await page.getByRole('button', { name: 'Review offer: Bright Cleaning' }).click()
      await page.getByText('When description contains “Bright Cleaning”').waitFor()
      await page.getByRole('button', { name: 'Keep one-time change' }).click()
      await expect.poll(() => declineCalls).toBe(1)
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
      expect(errors).toEqual([])
    } finally { await browser.close() }
  })

  it('pending offer shows the receipt property, and its panel checkbox survives a failing first preview', { timeout: 30_000 }, async () => {
    const offerDetail = {
      ...detail,
      businessType: 'property',
      features: { broadBatch: false, freelancer: false, spendingFx: false, rules: true },
      ruleOffers: [{ receiptId: 'rcpt-9', keyword: 'Bright Cleaning', summary: 'Bright Cleaning → Cleaning', projectName: '12 Oak St', requiresProject: false }],
    }
    const js = await bundle()
    const browser = await chromium.launch({ channel: 'chrome' })
    try {
      const page = await browser.newPage({ viewport: { width: 375, height: 812 } })
      page.setDefaultTimeout(8000)
      const errors: Error[] = []
      page.on('pageerror', error => errors.push(error))
      const previewBodies: Array<Record<string, unknown>> = []
      const applyBodies: Array<Record<string, unknown>> = []
      await page.route('**/*', async route => {
        const request = route.request()
        const path = new URL(request.url()).pathname
        if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<body><div id="root"></div></body>' })
        if (path === '/api/reviews/r1' && request.method() === 'GET') return route.fulfill({ json: { data: offerDetail } })
        if (path === '/api/reviews/r1/rule-offers/rcpt-9/preview') {
          const body = request.postDataJSON() as Record<string, unknown>
          previewBodies.push(body)
          if (body.includeProject !== false) {
            return route.fulfill({ status: 409, json: { error: 'Receipt project no longer available.' } })
          }
          return route.fulfill({ json: { data: {
            status: 'ready', keyword: 'Bright Cleaning', priority: 40, categoryName: 'Cleaning',
            selectedCount: 3, matchedSelectedCount: 3, excludedMatches: [], displaced: [], competing: [],
            previewVersion: 'opv-no-project', previewHash: 'hash-9', projectName: null,
            receiptProjectName: '12 Oak St',
            expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
          } } })
        }
        if (path === '/api/reviews/r1/rule-offers/rcpt-9/apply') {
          applyBodies.push(request.postDataJSON() as Record<string, unknown>)
          return route.fulfill({ json: { data: { status: 'saved', ruleId: 'rule-new' } } })
        }
        return route.fulfill({ json: { data: null } })
      })
      await page.goto('http://localhost/')
      await page.addStyleTag({ content: '[role="dialog"]{position:fixed!important;z-index:40!important;inset:0;margin:auto;width:min(32rem,calc(100% - 2rem));max-height:90vh;overflow:auto;background:white;padding:1rem}' })
      await page.addScriptTag({ content: js })
      await page.getByRole('heading', { name: 'December 2026' }).waitFor()
      await page.getByRole('heading', { name: 'Save for future imports?' }).waitFor()
      await page.getByText('Bright Cleaning → Cleaning').waitFor()
      await page.getByText('Property on this change: 12 Oak St').waitFor()

      await page.getByRole('button', { name: 'Review offer: Bright Cleaning' }).click()
      await page.getByText(/could not be loaded\. Receipt project no longer available/).waitFor()
      expect(previewBodies[0]).toMatchObject({ includeProject: true })
      const includeBox = page.getByLabel(/Also assign future imports to 12 Oak St/)
      await includeBox.waitFor()
      expect(await includeBox.isChecked()).toBe(true)

      await includeBox.uncheck()
      await page.getByText('Set category to Cleaning').waitFor()
      expect(previewBodies.at(-1)).toMatchObject({ includeProject: false })
      expect(await page.getByText('Set property to 12 Oak St').count()).toBe(0)

      await page.getByRole('button', { name: 'Save rule' }).click()
      // The workspace closes the panel as soon as the save resolves.
      await expect.poll(() => applyBodies.length).toBe(1)
      expect(applyBodies[0]).toMatchObject({ includeProject: false, previewVersion: 'opv-no-project' })
      expect(errors).toEqual([])
    } finally { await browser.close() }
  })

  it('pending assignment offer requires the project: no opt-out checkbox and save always includes it', { timeout: 30_000 }, async () => {
    const offerDetail = {
      ...detail,
      businessType: 'property',
      features: { broadBatch: false, freelancer: false, spendingFx: false, rules: true },
      ruleOffers: [{ receiptId: 'rcpt-9', keyword: 'Bright Cleaning', summary: 'Bright Cleaning → Cleaning', projectName: '12 Oak St', requiresProject: true }],
    }
    const js = await bundle()
    const browser = await chromium.launch({ channel: 'chrome' })
    try {
      const page = await browser.newPage({ viewport: { width: 375, height: 812 } })
      page.setDefaultTimeout(8000)
      const errors: Error[] = []
      page.on('pageerror', error => errors.push(error))
      const previewBodies: Array<Record<string, unknown>> = []
      const applyBodies: Array<Record<string, unknown>> = []
      await page.route('**/*', async route => {
        const request = route.request()
        const path = new URL(request.url()).pathname
        if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<body><div id="root"></div></body>' })
        if (path === '/api/reviews/r1' && request.method() === 'GET') return route.fulfill({ json: { data: offerDetail } })
        if (path === '/api/reviews/r1/rule-offers/rcpt-9/preview') {
          const body = request.postDataJSON() as Record<string, unknown>
          previewBodies.push(body)
          if (body.includeProject === false) {
            return route.fulfill({ status: 400, json: { error: 'A rule saved from an assignment must also set the project.' } })
          }
          return route.fulfill({ json: { data: {
            status: 'ready', keyword: 'Bright Cleaning', priority: 40, categoryName: 'Cleaning',
            selectedCount: 3, matchedSelectedCount: 3, excludedMatches: [], displaced: [], competing: [],
            previewVersion: 'opv-assignment', previewHash: 'hash-9', projectName: '12 Oak St',
            receiptProjectName: '12 Oak St',
            expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
          } } })
        }
        if (path === '/api/reviews/r1/rule-offers/rcpt-9/apply') {
          applyBodies.push(request.postDataJSON() as Record<string, unknown>)
          return route.fulfill({ json: { data: { status: 'saved', ruleId: 'rule-new' } } })
        }
        return route.fulfill({ json: { data: null } })
      })
      await page.goto('http://localhost/')
      await page.addStyleTag({ content: '[role="dialog"]{position:fixed!important;z-index:40!important;inset:0;margin:auto;width:min(32rem,calc(100% - 2rem));max-height:90vh;overflow:auto;background:white;padding:1rem}' })
      await page.addScriptTag({ content: js })
      await page.getByRole('heading', { name: 'December 2026' }).waitFor()
      await page.getByText('Property on this change: 12 Oak St').waitFor()

      await page.getByRole('button', { name: 'Review offer: Bright Cleaning' }).click()
      await page.getByText('Set property to 12 Oak St').waitFor()
      expect(await page.getByLabel(/Also assign future imports to 12 Oak St/).count()).toBe(0)
      expect(await page.getByText(/Uncheck if this merchant serves more than one/).count()).toBe(0)
      expect(previewBodies.length).toBeGreaterThan(0)
      expect(previewBodies.every(body => body.includeProject !== false)).toBe(true)

      await page.getByRole('button', { name: 'Save rule' }).click()
      await expect.poll(() => applyBodies.length).toBe(1)
      expect(applyBodies[0]).toMatchObject({ includeProject: true, previewVersion: 'opv-assignment' })
      expect(errors).toEqual([])
    } finally { await browser.close() }
  })

  it('deep-linked grouped drawer keeps its receipt when the item shrinks to a singleton on refresh', { timeout: 30_000 }, async () => {
    const row = (n: number) => ({
      id: `tx-${n}`, date: `2026-12-0${n}`, description: `Bright Cleaning ${n}`, amount: '-60.00',
      account: 'Checking', currency: 'USD', personalLines: 0, assignment: 'Unassigned', projectId: null,
      category: 'Cleaning', legacy: false, split: false, linked: false, locked: false,
      version: { updatedAt: '2026-12-01T00:00:00.000Z', splitRevision: 0 },
    })
    const grouped = (rows: ReturnType<typeof row>[]) => ({
      itemKey: 'undecided_group:USD:bright-cleaning', itemType: 'UNDECIDED_ASSIGNMENT', disposition: 'OPEN', version: 'v1', note: null,
      reason: 'Category set — assignment still undecided.', rowCount: rows.length,
      totalAmount: (-60 * rows.length).toFixed(2), currency: 'USD', rows,
    })
    const receipt = {
      id: 'rcpt-1', actionType: 'ASSIGNMENT_BATCH_APPLY', summary: '2 entries assigned',
      createdAt: '2026-12-15T10:00:00.000Z', idempotencyKey: '11111111-2222-4333-8444-555555555555', targetIds: ['tx-1', 'tx-2'],
      reversesReceiptId: null, reversedByReceipt: null, beforeState: {}, afterState: {},
    }
    const makeDetail = (item: ReturnType<typeof grouped>, committed: boolean) => ({
      ...detail,
      businessType: 'property',
      categories: [{ id: 'cat-1', name: 'Cleaning' }],
      features: { broadBatch: false, freelancer: false, spendingFx: false, rules: false },
      projectChoices: [{ projectId: 'oak', name: 'Oak', role: 'STANDARD' }],
      receipts: committed ? [receipt] : [],
      queue: { groups: [], exceptions: [], personal: [], alreadyCategorized: [], undecided: [item], total: item.rows.length, truncated: false, warning: null },
      coverage: [{ ...detail.coverage[0], rowCountInPeriod: item.rows.length }],
      totals: [{ ...detail.totals[0], transactionCount: item.rows.length, outflow: (60 * item.rows.length).toFixed(2), net: (-60 * item.rows.length).toFixed(2), undecidedLines: item.rows.length, undecidedOutflow: (60 * item.rows.length).toFixed(2) }],
    })
    const js = await bundle('undecided_group:USD:bright-cleaning')
    const browser = await chromium.launch({ channel: 'chrome' })
    try {
      const page = await browser.newPage({ viewport: { width: 375, height: 812 } })
      page.setDefaultTimeout(8000)
      const errors: Error[] = []
      page.on('pageerror', error => errors.push(error))
      let committed = false
      let detailLoads = 0
      await page.route('**/*', async route => {
        const request = route.request()
        const path = new URL(request.url()).pathname
        if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<body><div id="root"></div></body>' })
        if (path === '/api/reviews/r1' && request.method() === 'GET') {
          detailLoads++
          // After the commit the refresh reload serves the group shrunk to the
          // one remaining (unchecked) row.
          return route.fulfill({ json: { data: committed ? makeDetail(grouped([row(3)]), true) : makeDetail(grouped([row(1), row(2), row(3)]), false) } })
        }
        if (path === '/api/reviews/r1/assignment-batch/preview' && request.method() === 'GET') {
          return route.fulfill({ json: { data: { reviewId: 'r1', businessType: 'property', choices: [
            { projectId: 'oak', name: 'Oak', role: 'STANDARD', effect: 'Include in this activity.' },
            { projectId: null, name: 'Unassigned', role: null, effect: 'Leave undecided.' },
          ] } } })
        }
        if (path === '/api/reviews/r1/assignment-batch/preview' && request.method() === 'POST') {
          const body = request.postDataJSON() as { transactionIds: string[]; projectId: string | null }
          return route.fulfill({ json: { data: {
            reviewId: 'r1', previewVersion: `pv-${body.transactionIds.length}`, targetProjectId: body.projectId,
            targetName: 'Oak', targetRole: 'STANDARD', businessType: 'property',
            totalSelected: body.transactionIds.length, eligibleCount: body.transactionIds.length,
            blockedRows: [], currencyTotals: [{ currency: 'USD', count: body.transactionIds.length, totalAmount: (-60 * body.transactionIds.length).toFixed(2) }],
            pendingSuggestionCount: 0, impact: [],
            expectedVersions: Object.fromEntries(body.transactionIds.map(id => [id, { updatedAt: '2026-12-01T00:00:00.000Z', splitRevision: 0 }])),
          } } })
        }
        if (path === '/api/reviews/r1/assignment-batch/commit' && request.method() === 'POST') {
          const body = request.postDataJSON() as { transactionIds: string[]; idempotencyKey: string }
          committed = true
          return route.fulfill({ json: { data: { ...receipt, idempotencyKey: body.idempotencyKey, targetIds: body.transactionIds } } })
        }
        return route.fulfill({ json: { data: null } })
      })
      await page.goto('http://localhost/')
      await page.addStyleTag({ content: '[role="dialog"]{position:fixed!important;z-index:40!important;inset:0;margin:auto;width:min(32rem,calc(100% - 2rem));max-height:90vh;overflow:auto;background:white;padding:1rem}' })
      await page.addScriptTag({ content: js })

      // The deep link opens the grouped drawer without a click.
      await page.getByRole('heading', { name: 'Choose one assignment for this group' }).waitFor()
      await page.getByLabel('Include Bright Cleaning 3 on 2026-12-03').uncheck()
      await page.getByLabel('Oak').check()
      await page.getByText('2 of 2 entries → Oak').waitFor()
      await page.getByRole('button', { name: 'Apply to 2 entries' }).click()

      const receiptRegion = page.getByLabel('Assignment receipt')
      await page.getByRole('heading', { name: 'Assignment receipt' }).waitFor()
      await receiptRegion.getByText('2 entries assigned').waitFor()
      // The commit triggered a reload that shrank the item to a singleton;
      // the receipt (and its Next button) must survive that refresh.
      await expect.poll(() => detailLoads).toBeGreaterThan(1)
      await page.getByRole('heading', { name: 'Assignment receipt' }).waitFor()
      expect(await receiptRegion.getByText('2 entries assigned').isVisible()).toBe(true)
      expect(await page.getByRole('heading', { name: 'Choose one assignment for this group' }).count()).toBe(0)
      expect(await page.getByRole('heading', { name: 'Review bank entry' }).count()).toBe(0)

      await page.getByRole('button', { name: 'Next' }).click()
      await page.getByRole('heading', { name: 'Assignment receipt' }).waitFor({ state: 'hidden' })
      expect(errors).toEqual([])
    } finally { await browser.close() }
  })

  it('pending offer with a built-in receipt project is labelled an assignment', { timeout: 30_000 }, async () => {
    const offerDetail = {
      ...detail,
      businessType: 'property',
      features: { broadBatch: false, freelancer: false, spendingFx: false, rules: true },
      projectChoices: [
        { projectId: 'prop-1', name: '12 Oak St', role: 'STANDARD' },
        { projectId: 'personal-1', name: 'Personal', role: 'PERSONAL' },
      ],
      ruleOffers: [{ receiptId: 'rcpt-9', keyword: 'Bright Cleaning', summary: 'Bright Cleaning → Cleaning', projectName: 'Personal' }],
    }
    const js = await bundle()
    const browser = await chromium.launch({ channel: 'chrome' })
    try {
      const page = await browser.newPage({ viewport: { width: 375, height: 812 } })
      page.setDefaultTimeout(8000)
      const errors: Error[] = []
      page.on('pageerror', error => errors.push(error))
      await page.route('**/*', async route => {
        const request = route.request()
        const path = new URL(request.url()).pathname
        if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<body><div id="root"></div></body>' })
        if (path === '/api/reviews/r1' && request.method() === 'GET') return route.fulfill({ json: { data: offerDetail } })
        if (path === '/api/reviews/r1/rule-offers/rcpt-9/preview') {
          return route.fulfill({ json: { data: {
            status: 'ready', keyword: 'Bright Cleaning', priority: 40, categoryName: 'Cleaning',
            selectedCount: 3, matchedSelectedCount: 3, excludedMatches: [], displaced: [], competing: [],
            previewVersion: 'opv-9', previewHash: 'hash-9', projectName: 'Personal', receiptProjectName: 'Personal',
            expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
          } } })
        }
        return route.fulfill({ json: { data: null } })
      })
      await page.goto('http://localhost/')
      await page.addStyleTag({ content: '[role="dialog"]{position:fixed!important;z-index:40!important;inset:0;margin:auto;width:min(32rem,calc(100% - 2rem));max-height:90vh;overflow:auto;background:white;padding:1rem}' })
      await page.addScriptTag({ content: js })
      await page.getByRole('heading', { name: 'December 2026' }).waitFor()
      await page.getByText('Assignment on this change: Personal').waitFor()
      expect(await page.getByText('Property on this change: Personal').count()).toBe(0)
      await page.getByRole('button', { name: 'Review offer: Bright Cleaning' }).click()
      await page.getByText('Set assignment to Personal').waitFor()
      expect(await page.getByText(/serves more than one/).count()).toBe(0)
      await page.getByText(/Uncheck if future imports should not get this assignment/).waitFor()
      expect(errors).toEqual([])
    } finally { await browser.close() }
  })

  it('saved disposition with a failed reload says saved, blocks decisions and refreshes without replaying the PATCH', { timeout: 30_000 }, async () => {
    const row = {
      id: 'd1', date: '2026-11-28', description: 'Dup Charge', amount: '-60.00', account: 'Checking', currency: 'USD',
      personalLines: 0, assignment: 'Unassigned', projectId: null, category: null, legacy: false,
      split: false, linked: false, locked: false,
      version: { updatedAt: '2026-12-01T00:00:00.000Z', splitRevision: 0 },
    }
    let disposition = 'OPEN'
    let failReload = false
    const patches: Array<Record<string, unknown>> = []
    const detailFor = () => ({
      ...detail,
      canComplete: false,
      openItems: disposition === 'OPEN' ? 1 : 0,
      deferred: disposition === 'DEFERRED' ? 1 : 0,
      queue: {
        groups: [],
        exceptions: [{
          itemKey: 'overlap:1', itemType: 'OVERLAP_AMBIGUOUS', disposition, version: 'v1', note: null,
          rowCount: 1, totalAmount: '-60.00', currency: 'USD',
          reason: 'Possible repeated bank entry.', rows: [row],
        }],
        undecided: [], personal: [], alreadyCategorized: [], total: 1, truncated: false, warning: null,
      },
    })
    const js = await bundle()
    const browser = await chromium.launch({ channel: 'chrome' })
    try {
      const page = await browser.newPage({ viewport: { width: 375, height: 812 } })
      page.setDefaultTimeout(8000)
      const errors: Error[] = []
      page.on('pageerror', error => errors.push(error))
      await page.route('**/*', async route => {
        const request = route.request()
        const path = new URL(request.url()).pathname
        if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<body><div id="root"></div></body>' })
        if (path === '/api/reviews/r1' && request.method() === 'GET') {
          if (failReload) return route.fulfill({ status: 500, json: { error: 'Reload unavailable' } })
          return route.fulfill({ json: { data: detailFor() } })
        }
        if (path === '/api/reviews/r1/items' && request.method() === 'PATCH') {
          const body = request.postDataJSON() as Record<string, unknown>
          patches.push(body)
          disposition = String(body.disposition)
          return route.fulfill({ json: { data: { id: 'r1' } } })
        }
        return route.fulfill({ json: { data: null } })
      })
      await page.goto('http://localhost/')
      await page.addStyleTag({ content: '[role="dialog"]{position:fixed!important;z-index:40!important;inset:0;margin:auto;width:min(32rem,calc(100% - 2rem));max-height:90vh;overflow:auto;background:white;padding:1rem}' })
      await page.addScriptTag({ content: js })
      await page.getByRole('heading', { name: 'December 2026' }).waitFor()
      await page.locator('article', { hasText: 'Dup Charge' }).getByRole('button', { name: 'Review entry' }).click()
      await page.getByRole('heading', { name: 'Review bank entry' }).waitFor()

      // The disposition PATCH saves, but the reload after it fails.
      failReload = true
      await page.getByRole('button', { name: 'Skip for now' }).click()
      const savedAlert = page.getByRole('alert').filter({ hasText: 'Saved, but the review could not be reloaded' }).first()
      await savedAlert.waitFor()
      expect(await page.getByText(/Nothing was applied/).count()).toBe(0)
      // The drawer is closed, so the refresh control is reachable before any
      // further decision; it gains focus for keyboard users.
      expect(await page.getByRole('heading', { name: 'Review bank entry' }).count()).toBe(0)
      const refreshButton = page.getByRole('button', { name: 'Refresh review' })
      await refreshButton.waitFor()
      expect(await refreshButton.isEnabled()).toBe(true)
      await expect.poll(async () => page.evaluate(() => document.activeElement?.textContent)).toBe('Refresh review')
      // No further decisions on stale state, and exactly one PATCH was sent.
      const card = page.locator('article', { hasText: 'Dup Charge' })
      expect(await card.getByRole('button', { name: /Defer item/ }).isDisabled()).toBe(true)
      expect(await card.getByRole('button', { name: /Dismiss item/ }).isDisabled()).toBe(true)
      expect(patches).toHaveLength(1)
      expect(patches[0]).toMatchObject({ itemKey: 'overlap:1', disposition: 'DEFERRED' })

      // Refreshing while the reload still fails keeps the saved message and
      // still does not replay the PATCH.
      await refreshButton.click()
      await savedAlert.waitFor()
      expect(patches).toHaveLength(1)

      // Once the reload succeeds the saved disposition shows and decisions resume.
      failReload = false
      await page.getByRole('button', { name: 'Refresh review' }).click()
      await page.getByRole('alert').filter({ hasText: 'Saved, but the review could not be reloaded' }).waitFor({ state: 'hidden' })
      await card.getByText('Deferred', { exact: true }).waitFor()
      expect(await card.getByRole('button', { name: /Reopen item/ }).isEnabled()).toBe(true)
      expect(patches).toHaveLength(1)
      expect(errors).toEqual([])
    } finally { await browser.close() }
  })

  it('saved finish with a failed reload says saved, blocks refinish and refreshes without replaying the PATCH', { timeout: 30_000 }, async () => {
    let completed = false
    let failReload = false
    const patches: Array<Record<string, unknown>> = []
    const js = await bundle()
    const browser = await chromium.launch({ channel: 'chrome' })
    try {
      const page = await browser.newPage({ viewport: { width: 375, height: 812 } })
      page.setDefaultTimeout(8000)
      const errors: Error[] = []
      page.on('pageerror', error => errors.push(error))
      await page.route('**/*', async route => {
        const request = route.request()
        const path = new URL(request.url()).pathname
        if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<body><div id="root"></div></body>' })
        if (path === '/api/reviews/r1' && request.method() === 'GET') {
          if (failReload) return route.fulfill({ status: 500, json: { error: 'Reload unavailable' } })
          return route.fulfill({ json: { data: { ...detail, status: completed ? 'COMPLETED' : 'IN_PROGRESS' } } })
        }
        if (path === '/api/reviews/r1' && request.method() === 'PATCH') {
          const body = request.postDataJSON() as Record<string, unknown>
          patches.push(body)
          if (body.status === 'COMPLETED') completed = true
          return route.fulfill({ json: { data: { id: 'r1' } } })
        }
        return route.fulfill({ json: { data: null } })
      })
      await page.goto('http://localhost/')
      await page.addStyleTag({ content: '[role="dialog"]{position:fixed!important;z-index:40!important;inset:0;margin:auto;width:min(32rem,calc(100% - 2rem));max-height:90vh;overflow:auto;background:white;padding:1rem}' })
      await page.addScriptTag({ content: js })
      await page.getByRole('heading', { name: 'December 2026' }).waitFor()
      await page.getByRole('button', { name: 'Finish review' }).first().click()
      await page.getByRole('heading', { name: 'Finish review?' }).waitFor()

      // The finish PATCH saves, but the reload after it fails.
      failReload = true
      await page.getByRole('dialog').getByRole('button', { name: 'Finish review' }).click()
      await page.getByRole('alert').filter({ hasText: 'Saved, but the review could not be reloaded' }).first().waitFor()
      expect(await page.getByRole('heading', { name: 'Finish review?' }).count()).toBe(0)
      const refreshButton = page.getByRole('button', { name: 'Refresh review' })
      await refreshButton.waitFor()
      expect(await refreshButton.isEnabled()).toBe(true)
      // Finishing again is blocked on stale state; exactly one PATCH was sent.
      expect(await page.getByRole('button', { name: 'Finish review' }).first().isDisabled()).toBe(true)
      expect(patches).toEqual([{ status: 'COMPLETED', preparedVersion: 'pv-ready' }])

      await refreshButton.click()
      await page.getByRole('alert').filter({ hasText: 'Saved, but the review could not be reloaded' }).first().waitFor()
      expect(patches).toHaveLength(1)

      failReload = false
      await page.getByRole('button', { name: 'Refresh review' }).click()
      await page.getByRole('alert').filter({ hasText: 'Saved, but the review could not be reloaded' }).waitFor({ state: 'hidden' })
      await page.getByText('Finished', { exact: false }).first().waitFor()
      await page.getByRole('button', { name: 'Reopen review' }).waitFor()
      expect(await page.getByRole('button', { name: 'Reopen review' }).isEnabled()).toBe(true)
      expect(patches).toHaveLength(1)
      expect(errors).toEqual([])
    } finally { await browser.close() }
  })

  it('truncated scope with no open rows in the first 10,000 shows a partial check and narrow-scope CTA, never all-clear', { timeout: 30_000 }, async () => {
    const truncatedDetail = {
      ...detail,
      canComplete: false,
      openItems: 0, deferred: 0, dismissed: 0,
      queue: {
        groups: [], exceptions: [], undecided: [], personal: [], alreadyCategorized: detail.queue.alreadyCategorized,
        total: 10000, truncated: true, warning: null,
      },
    }
    const js = await bundle()
    const browser = await chromium.launch({ channel: 'chrome' })
    try {
      const page = await browser.newPage({ viewport: { width: 375, height: 812 } })
      page.setDefaultTimeout(8000)
      const errors: Error[] = []
      page.on('pageerror', error => errors.push(error))
      await page.route('**/*', async route => {
        const request = route.request()
        const path = new URL(request.url()).pathname
        if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<body><div id="root"></div></body>' })
        if (path === '/api/reviews/r1' && request.method() === 'GET') return route.fulfill({ json: { data: truncatedDetail } })
        if (path === '/api/reviews' && request.method() === 'GET') {
          return route.fulfill({ json: { data: {
            accounts: [{ id: 'a1', name: 'Checking', currency: 'USD', institution: 'Bank', type: 'CURRENT', archived: false }],
            reviews: [],
            suggested: { periodStart: '2026-11-01', periodEnd: '2026-11-30', periodLabel: generatedPeriodLabel('2026-11-01', '2026-11-30') },
          } } })
        }
        return route.fulfill({ json: { data: null } })
      })
      await page.goto('http://localhost/')
      await page.addStyleTag({ content: '[role="dialog"]{position:fixed!important;z-index:40!important;inset:0;margin:auto;width:min(32rem,calc(100% - 2rem));max-height:90vh;overflow:auto;background:white;padding:1rem}' })
      await page.addScriptTag({ content: js })
      await page.getByRole('heading', { name: 'December 2026' }).waitFor()

      // Partial, not all-clear, everywhere the old all-clear claims lived.
      await page.getByText('Partial check: no open decisions in the first 10,000 records').waitFor()
      await page.getByText('Transactions: Handled in first 10,000 records — partial check').first().waitFor()
      await page.getByText(/10000 bank records checked — partial/).waitFor()
      expect(await page.getByText('No decisions left', { exact: true }).count()).toBe(0)
      expect(await page.getByText(/All imported entries handled/).count()).toBe(0)
      expect(await page.getByText(/Imported entries handled/).count()).toBe(0)
      expect(await page.getByText(/accounted for/).count()).toBe(0)

      // The finish dialog agrees: partial alert and no way to confirm.
      await page.getByRole('button', { name: 'Finish review' }).first().click()
      const dialog = page.getByRole('dialog')
      await dialog.getByText('Only the first 10,000 bank records were checked. Narrow the dates or accounts before finishing.').waitFor()
      expect(await dialog.getByRole('button', { name: 'Finish with open items' }).isDisabled()).toBe(true)
      await dialog.getByRole('button', { name: 'Cancel' }).click()

      // The narrow-scope CTA opens the scope editor.
      await page.getByRole('button', { name: 'Narrow dates or accounts' }).first().click()
      await page.getByLabel(/Start date/).waitFor()
      expect(errors).toEqual([])
    } finally { await browser.close() }
  })

  it('already finished quiet review does not prompt to finish again', { timeout: 30_000 }, async () => {
    const finishedDetail = { ...detail, status: 'COMPLETED' }
    const js = await bundle()
    const browser = await chromium.launch({ channel: 'chrome' })
    try {
      const page = await browser.newPage({ viewport: { width: 375, height: 812 } })
      page.setDefaultTimeout(8000)
      const errors: Error[] = []
      page.on('pageerror', error => errors.push(error))
      await page.route('**/*', async route => {
        const request = route.request()
        const path = new URL(request.url()).pathname
        if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<body><div id="root"></div></body>' })
        if (path === '/api/reviews/r1' && request.method() === 'GET') return route.fulfill({ json: { data: finishedDetail } })
        return route.fulfill({ json: { data: null } })
      })
      await page.goto('http://localhost/')
      await page.addStyleTag({ content: '[role="dialog"]{position:fixed!important;z-index:40!important;inset:0;margin:auto;width:min(32rem,calc(100% - 2rem));max-height:90vh;overflow:auto;background:white;padding:1rem}' })
      await page.addScriptTag({ content: js })
      await page.getByRole('heading', { name: 'December 2026' }).waitFor()
      await page.getByText('Finished', { exact: false }).first().waitFor()

      expect(await page.getByRole('button', { name: 'Finish review' }).count()).toBe(0)
      expect(await page.getByRole('button', { name: 'Finish with open items' }).count()).toBe(0)
      expect(await page.getByText(/You can finish the review when you are ready/).count()).toBe(0)
      await page.getByText('Review finished. Reopen it to make more changes.').first().waitFor()
      expect(await page.getByRole('button', { name: 'Reopen review' }).isEnabled()).toBe(true)
      expect(errors).toEqual([])
    } finally { await browser.close() }
  })

  it('renders the Approve assistant request sheet when confirmationId is passed', { timeout: 30_000 }, async () => {
    const js = await bundle(undefined, 'conf-1', true)
    const browser = await chromium.launch({ channel: 'chrome' })
    try {
      const page = await browser.newPage({ viewport: { width: 375, height: 812 } })
      page.setDefaultTimeout(8000)
      const errors: Error[] = []
      page.on('pageerror', error => errors.push(error))
      await page.route('**/*', async route => {
        const request = route.request()
        const path = new URL(request.url()).pathname
        if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<body><div id="root"></div></body>' })
        if (path === '/api/reviews/r1' && request.method() === 'GET') return route.fulfill({ json: { data: detail } })
        return route.fulfill({ json: { data: null } })
      })
      await page.goto('http://localhost/')
      await page.addStyleTag({ content: '[role="dialog"]{position:fixed!important;z-index:40!important;inset:0;margin:auto;width:min(32rem,calc(100% - 2rem));max-height:90vh;overflow:auto;background:white;padding:1rem}' })
      await page.addScriptTag({ content: js })
      // The confirmation sheet opens on load and makes the review page inert,
      // so wait for the dialog first; the page heading is hidden until close.
      const dialog = page.getByRole('dialog')
      await dialog.getByRole('heading', { name: 'Approve assistant request' }).waitFor()
      await dialog.getByText('Review the exact change requested before approving.').waitFor()
      await dialog.getByText('Confirmation conf-1 for review r1').waitFor()
      expect(await page.getByRole('dialog').count()).toBe(1)
      // The card owns Close inside the sheet; the review page renders no duplicate footer Close.
      expect(await dialog.getByRole('button', { name: 'Close', exact: true }).count()).toBe(0)
      await dialog.getByRole('button', { name: 'Dismiss confirmation' }).click()
      await page.getByRole('heading', { name: 'Approve assistant request' }).waitFor({ state: 'hidden' })
      expect(await page.getByRole('dialog').count()).toBe(0)
      expect(await page.getByText('Confirmation conf-1 for review r1').count()).toBe(0)
      expect(errors).toEqual([])
    } finally { await browser.close() }
  })

  it('closing via the confirmation card onClose closes the sheet cleanly', { timeout: 30_000 }, async () => {
    const js = await bundle(undefined, 'conf-2', true)
    const browser = await chromium.launch({ channel: 'chrome' })
    try {
      const page = await browser.newPage({ viewport: { width: 375, height: 812 } })
      page.setDefaultTimeout(8000)
      const errors: Error[] = []
      page.on('pageerror', error => errors.push(error))
      await page.route('**/*', async route => {
        const request = route.request()
        const path = new URL(request.url()).pathname
        if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<body><div id="root"></div></body>' })
        if (path === '/api/reviews/r1' && request.method() === 'GET') return route.fulfill({ json: { data: detail } })
        return route.fulfill({ json: { data: null } })
      })
      await page.goto('http://localhost/')
      await page.addStyleTag({ content: '[role="dialog"]{position:fixed!important;z-index:40!important;inset:0;margin:auto;width:min(32rem,calc(100% - 2rem));max-height:90vh;overflow:auto;background:white;padding:1rem}' })
      await page.addScriptTag({ content: js })
      const dialog = page.getByRole('dialog')
      await dialog.getByRole('heading', { name: 'Approve assistant request' }).waitFor()
      await dialog.getByText('Confirmation conf-2 for review r1').waitFor()
      await dialog.getByRole('button', { name: 'Dismiss confirmation' }).click()
      await page.getByRole('heading', { name: 'Approve assistant request' }).waitFor({ state: 'hidden' })
      expect(await page.getByRole('dialog').count()).toBe(0)
      await page.getByRole('heading', { name: 'December 2026' }).waitFor()
      expect(errors).toEqual([])
    } finally { await browser.close() }
  })
})
