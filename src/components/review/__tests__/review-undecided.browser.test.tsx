import { build } from 'esbuild'
import { chromium } from 'playwright-core'
import { describe, expect, it } from 'vitest'

const row = {
  id: 'tx-1', date: '2026-12-01', description: 'Bright Cleaning', amount: '-60.00', account: 'Checking', currency: 'USD',
  personalLines: 0, assignment: 'Unassigned', projectId: null, category: 'Cleaning', legacy: false, split: false,
  linked: false, locked: false, version: { updatedAt: '2026-12-01T00:00:00.000Z', splitRevision: 0 },
}
const item = {
  itemKey: 'undecided:tx-1', itemType: 'UNDECIDED_ASSIGNMENT', disposition: 'OPEN', version: 'v1', note: null,
  reason: 'Category set — assignment still undecided.', rowCount: 1, totalAmount: '-60.00', currency: 'USD', rows: [row],
}
const detail = {
  id: 'r1', status: 'IN_PROGRESS', periodStart: '2026-12-01', periodEnd: '2026-12-31', periodLabel: 'December 2026',
  accountIds: ['a1'], businessType: 'property', preparedVersion: 'pv-ready', canComplete: false, gapCount: 0,
  openItems: 1, deferred: 0, categories: [{ id: 'cat-1', name: 'Cleaning' }], receipts: [], importBatchIds: [],
  features: { broadBatch: false },
  queue: { groups: [], exceptions: [], personal: [], alreadyCategorized: [], undecided: [item], total: 1, truncated: false, warning: null },
  coverage: [{
    accountId: 'a1', accountName: 'Checking', currency: 'USD', rowCountInPeriod: 1,
    earliestTxDateInPeriod: '2026-12-01', latestTxDateInPeriod: '2026-12-31', latestTxDateOverall: '2026-12-31',
    lastImportAt: '2026-12-15T00:00:00.000Z', hasZeroRowsInPeriod: false, hasTrailingGap: false,
    reconciliationNote: 'Observed from bank records. Statement reconciliation is separate in Tax Close.',
  }],
  totals: [{
    currency: 'USD', transactionCount: 1, truncated: false, inflow: '0.00', outflow: '60.00', net: '-60.00',
    assignedInflow: '0.00', assignedOutflow: '0.00', personalNet: '0.00', overheadNet: '0.00', undecidedLines: 1,
    undecidedInflow: '0.00', undecidedOutflow: '60.00',
  }],
}

describe('review undecided assignment in Chrome', () => {
  it('shows the undecided section and finish-with-open-items warning', { timeout: 30_000 }, async () => {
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
      await page.route('**/*', async route => {
        const request = route.request()
        const path = new URL(request.url()).pathname
        if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<body><div id="root"></div></body>' })
        if (path === '/api/reviews/r1' && request.method() === 'GET') return route.fulfill({ json: { data: detail } })
        if (path === '/api/reviews/r1' && request.method() === 'PATCH') {
          const body = request.postDataJSON() as Record<string, unknown>
          patches.push(body)
          return route.fulfill({ json: { data: { id: 'r1' } } })
        }
        return route.fulfill({ json: { data: null } })
      })
      await page.goto('http://localhost/')
      await page.addStyleTag({ content: '[role="dialog"]{position:fixed!important;z-index:40!important;inset:0;margin:auto;width:min(32rem,calc(100% - 2rem));max-height:90vh;overflow:auto;background:white;padding:1rem}' })
      await page.addScriptTag({ content: js.outputFiles[0].text })
      await page.getByRole('heading', { name: 'Review queue' }).waitFor()
      await page.getByText('1 decision left', { exact: true }).waitFor()
      await page.getByRole('heading', { name: 'project assignment · Bright Cleaning' }).waitFor()
      await page.getByText('Totals and activity').click()
      await page.getByText('Undecided (excluded from business measures): in USD 0.00 · out USD 60.00').waitFor()
      await page.getByRole('button', { name: 'Choose assignment' }).click()
      await page.getByRole('heading', { name: 'Choose an assignment' }).waitFor()
      await page.getByRole('button', { name: 'Back' }).click()
      await page.getByRole('button', { name: 'Finish review' }).first().click()
      await page.getByRole('heading', { name: 'Finish review?' }).waitFor()
      await page.getByText('Undecided assignment still open: 1. Assign it or defer/dismiss it to finish without open items.').waitFor()
      await page.getByText('1 undecided assignment still open', { exact: true }).waitFor()
      await page.getByRole('dialog').getByRole('button', { name: 'Finish with open items' }).click()
      expect(patches).toContainEqual({ status: 'COMPLETED', preparedVersion: 'pv-ready' })
      expect(errors).toEqual([])
    } finally { await browser.close() }
  })
})
