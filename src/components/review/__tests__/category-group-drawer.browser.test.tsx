import { build } from 'esbuild'
import { chromium } from 'playwright-core'
import { describe, expect, it } from 'vitest'

const item = {
  itemKey: 'group:USD:clean', itemType: 'CATEGORY_GROUP', disposition: 'OPEN', version: 'v1', note: null,
  reason: 'Same payee or similar description.', rowCount: 3, totalAmount: '-180.00', currency: 'USD',
  rows: ['tx-1', 'tx-2', 'tx-3'].map((id, index) => ({
    id, date: `2026-12-0${index + 1}`, description: `Bright Cleaning ${index + 1}`, amount: '-60.00',
    account: 'Checking', currency: 'USD', personalLines: 0, assignment: 'Client A', projectId: 'client-1',
    category: null, legacy: false, split: false, linked: false, locked: false,
    version: { updatedAt: '2026-12-10T00:00:00.000Z', splitRevision: 0 },
  })),
}

describe('category group drawer in Chrome', () => {
  it('excludes rows, previews the live total and confirms a category batch', { timeout: 30_000 }, async () => {
    const js = await build({ write: false, bundle: true, jsx: 'automatic', platform: 'browser',
      define: { 'process.env.NODE_ENV': '"production"' },
      banner: { js: 'var process = { env: { NODE_ENV: "production" } };' },
      stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
        import { createRoot } from 'react-dom/client'
        import { CategoryGroupDrawer } from '@/components/review/category-group-drawer'
        const item = ${JSON.stringify(item)}
        window.__calls = []
        const actions = {
          base: '/api/reviews/r1', busy: false,
          approve: async approval => {
            window.__calls.push({ kind: 'approve', url: approval.url, body: approval.body })
            return { id: 'rcpt-1', actionType: 'CATEGORY_BATCH_APPLY', summary: '2 entries · USD -120.00 → Cleaning',
              createdAt: '2026-12-15T10:00:00.000Z', idempotencyKey: approval.body.idempotencyKey, targetIds: ['tx-1', 'tx-2'],
              reversesReceiptId: null, reversedByReceipt: null, beforeState: {}, afterState: { undecidedAssignmentCount: 2 } }
          },
          patch: async () => true,
        }
        createRoot(document.getElementById('root')).render(
          <CategoryGroupDrawer reviewId="r1" item={item} categories={[{ id: 'cat-1', name: 'Cleaning' }, { id: 'cat-2', name: 'Repairs' }]}
            actions={actions} error="" onClose={() => { window.__calls.push({ kind: 'close' }) }} />
        )
      ` } })
    const browser = await chromium.launch({ channel: 'chrome' })
    try {
      const page = await browser.newPage({ viewport: { width: 375, height: 812 } })
      page.setDefaultTimeout(8000)
      const errors: Error[] = []
      page.on('pageerror', error => errors.push(error))
      const previewBodies: Array<Record<string, unknown>> = []
      await page.route('**/*', async route => {
        const request = route.request()
        const path = new URL(request.url()).pathname
        if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<body><div id="root"></div></body>' })
        if (path === '/api/reviews/r1/category-batch/preview') {
          const body = request.postDataJSON() as { transactionIds: string[]; targetCategoryId: string }
          previewBodies.push(body)
          return route.fulfill({ json: { data: {
            itemKey: item.itemKey, previewVersion: `pv-${body.transactionIds.length}`,
            eligibleCount: body.transactionIds.length, excludedCount: 3 - body.transactionIds.length,
            totalAmount: (-60 * body.transactionIds.length).toFixed(2), currency: 'USD',
            targetCategoryId: body.targetCategoryId, targetCategoryName: 'Cleaning',
            expectedVersions: Object.fromEntries(body.transactionIds.map(id => [id, { updatedAt: '2026-12-10T00:00:00.000Z', splitRevision: 0 }])),
            blockedRows: [], rows: [], undecidedAssignmentCount: body.transactionIds.length,
          } } })
        }
        return route.fulfill({ json: { data: null } })
      })
      await page.goto('http://localhost/')
      await page.addStyleTag({ content: '[role="dialog"]{position:fixed!important;z-index:40!important;inset:0;margin:auto;width:min(32rem,calc(100% - 2rem));max-height:90vh;overflow:auto;background:white;padding:1rem}' })
      await page.addScriptTag({ content: js.outputFiles[0].text })
      await page.getByRole('heading', { name: 'Choose one category for this group' }).waitFor()

      await page.getByRole('button', { name: 'Choose a category' }).click()
      await page.getByLabel('Search categories').fill('clean')
      await page.getByLabel('Search categories').press('Enter')
      await page.getByText('3 of 3 entries · USD -180.00 → Cleaning').waitFor()
      expect(previewBodies.at(-1)).toEqual({ transactionIds: ['tx-1', 'tx-2', 'tx-3'], targetCategoryId: 'cat-1' })

      await page.getByLabel('Include Bright Cleaning 3 on 2026-12-03').uncheck()
      await page.getByText('2 of 3 entries · USD -120.00 → Cleaning').waitFor()
      expect(await page.getByText(/1 entry excluded/).count()).toBe(1)
      expect(previewBodies.at(-1)).toEqual({ transactionIds: ['tx-1', 'tx-2'], targetCategoryId: 'cat-1' })
      await page.getByText(/assignment stays Unassigned for 2 selected entries/).waitFor()

      await page.getByRole('button', { name: 'Apply to 2 entries' }).click()
      await page.getByRole('heading', { name: 'Category receipt' }).waitFor()
      await page.getByText(/2 entries are still Unassigned/).waitFor()
      const approvals = await page.evaluate(() => (window as unknown as { __calls: { kind: string; url?: string; body?: { transactionIds?: string[]; previewVersion?: string } }[] }).__calls.filter(call => call.kind === 'approve'))
      expect(approvals).toHaveLength(1)
      expect(approvals[0]).toMatchObject({
        url: '/api/reviews/r1/category-batch/commit',
        body: { transactionIds: ['tx-1', 'tx-2'], previewVersion: 'pv-2' },
      })
      expect(errors).toEqual([])
    } finally { await browser.close() }
  })
})
