import { build } from 'esbuild'
import { chromium } from 'playwright-core'
import { describe, expect, it } from 'vitest'

const detail = {
  id: 'r1', status: 'IN_PROGRESS', periodStart: '2026-12-01', periodEnd: '2026-12-31', periodLabel: 'December 2026',
  accountIds: ['a1'], businessType: 'personal', preparedVersion: 'pv-ready', canComplete: true, gapCount: 0,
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
    reconciliationNote: 'Observed from bank records. Statement reconciliation is separate in Tax Close.',
  }],
  totals: [{
    currency: 'USD', transactionCount: 1, truncated: false, inflow: '0.00', outflow: '45.00', net: '-45.00',
    assignedInflow: '0.00', assignedOutflow: '45.00', personalNet: '0.00', overheadNet: '0.00', undecidedLines: 0,
    undecidedInflow: '0.00', undecidedOutflow: '0.00',
  }],
}

describe('review workspace in Chrome', () => {
  it('saves completion with preparedVersion and reloads the finished state', { timeout: 30_000 }, async () => {
    const js = await build({ write: false, bundle: true, jsx: 'automatic', platform: 'browser',
      define: { 'process.env.NODE_ENV': '"production"' },
      banner: { js: 'var process = { env: { NODE_ENV: "production" } };' },
      stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
        import { createRoot } from 'react-dom/client'
        import { ReviewWorkspace } from '@/components/review/review-workspace'
        createRoot(document.getElementById('root')).render(<ReviewWorkspace id="r1" />)
      ` } })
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
      await page.addScriptTag({ content: js.outputFiles[0].text })
      await page.getByRole('heading', { name: 'December 2026' }).waitFor()
      await page.getByText('Coffee').waitFor()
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
      gapCount: 1,
      openItems: 1,
      coverage: [{
        ...detail.coverage[0],
        hasTrailingGap: true,
        statementIntervalTier: 'mismatched',
        statementInterval: {
          tier: 'mismatched', periodStart: '2026-12-01', periodEnd: '2026-12-31', source: 'statement-period',
        },
      }],
    }
    const js = await build({ write: false, bundle: true, jsx: 'automatic', platform: 'browser',
      define: { 'process.env.NODE_ENV': '"production"' },
      banner: { js: 'var process = { env: { NODE_ENV: "production" } };' },
      stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
        import { createRoot } from 'react-dom/client'
        import { ReviewWorkspace } from '@/components/review/review-workspace'
        createRoot(document.getElementById('root')).render(<ReviewWorkspace id="r1" />)
      ` } })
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
      await page.addScriptTag({ content: js.outputFiles[0].text })
      await page.getByRole('heading', { name: 'December 2026' }).waitFor()
      const coverage = page.locator('#coverage')
      await coverage.getByRole('alert').filter({ hasText: 'Tax Close reports a mismatch' }).waitFor()
      await coverage.getByRole('status').filter({ hasText: 'Possible gap at the end of the period' }).waitFor()
      const taxCloseLink = page.getByRole('link', { name: 'Resolve statement mismatch in Tax Close' })
      await taxCloseLink.waitFor()
      expect(await taxCloseLink.getAttribute('href')).toBe('/tax-close')
      await page.getByRole('button', { name: 'Finish review' }).first().click()
      const dialog = page.getByRole('dialog')
      await dialog.getByText(/Statement mismatches: 1/).waitFor()
      await dialog.getByRole('alert').filter({ hasText: 'Tax Close reports a statement mismatch' }).waitFor()
      const finishWithOpenItems = dialog.getByRole('button', { name: 'Finish with open items' })
      await finishWithOpenItems.waitFor()
      expect(await finishWithOpenItems.isEnabled()).toBe(true)
      expect(errors).toEqual([])
    } finally { await browser.close() }
  })
})
