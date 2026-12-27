import { existsSync } from 'node:fs'
import { build, type Plugin } from 'esbuild'
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'

const chromeAvailable = ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/opt/google/chrome/chrome'].some(existsSync)

const CAPTION = 'Attached receipt — receipts support a charge and do not establish bank reconciliation.'
const RETURN_TO = '/transactions?accountId=acc-1&dateFrom=2026-12-01&dateTo=2026-12-31'

function fixtureReceipt(id: string, vendor: string, transactionId: string | null) {
  return {
    id,
    status: 'READY',
    thumbnailUrl: null,
    ocrMarkdown: null,
    extractedData: { vendor, total: 10, date: '2026-12-01', currency: 'EUR', subtotal: 9, tax: 1 },
    createdAt: '2026-12-01T10:00:00.000Z',
    project: null,
    projectId: null,
    transaction: transactionId
      ? { id: transactionId, date: '2026-12-01T00:00:00.000Z', amount: '-10.00', description: `Purchase ${vendor}`, category: null }
      : null,
  }
}

const FIXTURES = [
  fixtureReceipt('receipt-1', 'Exact Coffee', 'tx-1'),
  fixtureReceipt('receipt-2', 'Other Shop', 'tx-2'),
  fixtureReceipt('receipt-3', 'Second Receipt', 'tx-2'),
]

const stubUpload: Plugin = {
  name: 'stub-upload',
  setup(buildApi) {
    buildApi.onResolve({ filter: /receipt-upload$/ }, (args) => ({ path: args.path, namespace: 'stubbed' }))
    buildApi.onLoad({ filter: /.*/, namespace: 'stubbed' }, () => ({
      contents: `export const ReceiptUpload = () => null`,
      loader: 'jsx',
      resolveDir: process.cwd(),
    }))
  },
}

describe.skipIf(!chromeAvailable)('ReceiptsPageClient exact navigation (D4)', () => {
  let browser: Browser
  let context: BrowserContext | undefined
  let page: Page
  let bundle: string
  let requestedUrls: string[]
  const pageErrors: string[] = []

  beforeAll(async () => {
    const js = await build({
      absWorkingDir: process.cwd(),
      stdin: {
        resolveDir: process.cwd(),
        loader: 'tsx',
        contents: `
          import { createRoot } from 'react-dom/client'
          import { ReceiptsPageClient } from '@/components/receipts/receipts-page-client'
          let root
          window.__mountReceipts = (props) => {
            root?.unmount()
            root = createRoot(document.getElementById('root'))
            root.render(<ReceiptsPageClient projects={[]} {...props} />)
          }
        `,
      },
      bundle: true,
      write: false,
      platform: 'browser',
      jsx: 'automatic',
      define: { 'process.env.NODE_ENV': '"production"' },
      banner: { js: 'var process = { env: { NODE_ENV: "production" } };' },
      plugins: [stubUpload],
      logLevel: 'silent',
    })
    bundle = js.outputFiles?.[0]?.text ?? ''
    browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--disable-background-networking'] })
  })

  beforeEach(() => {
    requestedUrls = []
    pageErrors.length = 0
  })

  afterEach(async () => {
    await context?.close()
    context = undefined
    expect(pageErrors).toEqual([])
  })

  afterAll(async () => { await browser?.close() })

  async function mount(props: Record<string, unknown>) {
    context = await browser.newContext({ locale: 'en-US', serviceWorkers: 'block' })
    await context.route('**/*', async (route) => {
      const request = route.request()
      const url = new URL(request.url())
      if (url.origin !== 'http://127.0.0.1') return route.abort()
      if (url.pathname === '/fixture') {
        return route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' })
      }
      if (url.pathname === '/api/receipts/receipt-2' && request.method() === 'PATCH') {
        return route.fulfill({ json: { data: { ...FIXTURES[1], transaction: null } } })
      }
      if (url.pathname === '/api/receipts' && request.method() === 'GET') {
        requestedUrls.push(url.toString())
        const receiptId = url.searchParams.get('receiptId')
        const transactionId = url.searchParams.get('transactionId')
        const data = FIXTURES.filter((r) =>
          receiptId ? r.id === receiptId
          : transactionId ? r.transaction?.id === transactionId
          : true)
        return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ data, error: null }) })
      }
      return route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ data: null, error: 'unexpected request' }) })
    })
    page = await context.newPage()
    page.setDefaultTimeout(8000)
    page.on('pageerror', (error) => pageErrors.push(error.message))
    await page.goto('http://127.0.0.1/fixture')
    await page.addScriptTag({ content: bundle })
    await page.evaluate((p) => {
      ;(window as unknown as { __mountReceipts: (props: Record<string, unknown>) => void }).__mountReceipts(p)
    }, props)
  }

  function lastReceiptRequest(): URL {
    expect(requestedUrls.length).toBeGreaterThan(0)
    return new URL(requestedUrls.at(-1)!)
  }

  // Vitest's expect shadows Playwright's web assertions, so poll locators.
  async function expectVisible(locator: ReturnType<Page['getByText']>) {
    await expect.poll(async () => locator.isVisible(), { timeout: 8000, interval: 100 }).toBe(true)
  }

  async function expectCount(locator: ReturnType<Page['getByText']>, count: number) {
    await expect.poll(async () => locator.count(), { timeout: 8000, interval: 100 }).toBe(count)
  }

  it('opens the exact receipt auto-expanded, with caption and a Back link to the exact account+month', async () => {
    await mount({ initialTransactionId: 'tx-1', initialReceiptId: 'receipt-1', returnTo: RETURN_TO })
    await expectVisible(page.getByText('Exact Coffee', { exact: true }))
    await expectCount(page.getByText('Other Shop', { exact: true }), 0)
    await expectVisible(page.getByText(CAPTION, { exact: true }))
    const back = page.getByRole('link', { name: /Back/ })
    await expect.poll(async () => back.getAttribute('href'), { timeout: 8000, interval: 100 }).toBe(RETURN_TO)
    // Auto-expanded by receiptId: the details sub-row is open.
    await expectCount(page.getByRole('button', { name: 'Collapse' }), 1)
    await expectVisible(page.getByText('Subtotal', { exact: true }))
    const url = lastReceiptRequest()
    expect(url.searchParams.get('receiptId')).toBe('receipt-1')
    expect(url.searchParams.get('transactionId')).toBe('tx-1')
  }, 15000)

  it('scopes strictly to the transaction receipts when several are attached', async () => {
    await mount({ initialTransactionId: 'tx-2' })
    await expectVisible(page.getByText('Other Shop', { exact: true }))
    await expectVisible(page.getByText('Second Receipt', { exact: true }))
    await expectCount(page.getByText('Exact Coffee', { exact: true }), 0)
    await expectVisible(page.getByText(CAPTION, { exact: true }))
    await expectCount(page.getByRole('link', { name: /Back/ }), 0)
    await expectCount(page.getByRole('button', { name: 'Collapse' }), 0)
    const url = lastReceiptRequest()
    expect(url.searchParams.get('transactionId')).toBe('tx-2')
    expect(url.searchParams.has('receiptId')).toBe(false)
    await page.getByRole('row').filter({ hasText: 'Other Shop' }).getByTitle('Unlink transaction').click()
    await expectCount(page.getByText('Other Shop', { exact: true }), 0)
    await expectVisible(page.getByText('Second Receipt', { exact: true }))
  }, 15000)

  it('shows the unfiltered list without caption or Back when no exact-link props are given', async () => {
    await mount({})
    await expectVisible(page.getByText('Exact Coffee', { exact: true }))
    await expectVisible(page.getByText('Other Shop', { exact: true }))
    await expectCount(page.getByText(CAPTION, { exact: true }), 0)
    await expectCount(page.getByRole('link', { name: /Back/ }), 0)
    const url = lastReceiptRequest()
    expect(url.searchParams.has('transactionId')).toBe(false)
    expect(url.searchParams.has('receiptId')).toBe(false)
  }, 15000)
})
