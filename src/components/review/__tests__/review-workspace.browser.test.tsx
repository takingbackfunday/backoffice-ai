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

async function bundle() {
  const built = await build({ write: false, bundle: true, jsx: 'automatic', platform: 'browser', plugins: [navStub],
    define: { 'process.env.NODE_ENV': '"production"' },
    banner: { js: 'var process = { env: { NODE_ENV: "production" } };' },
    stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
      import { createRoot } from 'react-dom/client'
      import { ReviewWorkspace } from '@/components/review/review-workspace'
      createRoot(document.getElementById('root')).render(<ReviewWorkspace id="r1" />)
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
      await page.getByText('Coffee').waitFor()
      await page.getByText('Transactions: Imported entries handled').waitFor()
      await page.getByText('Statements: 1 of 1 accounts covered').waitFor()
      await page.getByRole('heading', { name: 'Statements' }).waitFor()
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
      await dialog.getByText(/Statements: 0 of 1 accounts covered · 1 mismatched/).waitFor()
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
      expect(await uploadLinks.first().getAttribute('href')).toBe('/upload?reviewId=r1')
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
            accounts: [{ id: 'a1', name: 'Checking', currency: 'USD' }],
            reviews: [],
            suggested: { periodStart: '2026-11-01', periodEnd: '2026-11-30', periodLabel: generatedPeriodLabel('2026-11-01', '2026-11-30'), accountIds: ['a1'] },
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
})
