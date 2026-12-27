import { existsSync } from 'node:fs'
import { build } from 'esbuild'
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'

// Real-browser tests for SDD bank-to-books §5 D2 client behaviour: the actual
// TransactionTable (with useTransactionData URL sync + parent-basis totals)
// mounted in Chrome against scripted /api/transactions responses.

interface FixtureRow {
  id: string
  accountId: string
  date: string
  amount: string
  description: string
  categoryId: string | null
  projectId: string | null
}

const row = (over: Partial<FixtureRow> & { id: string }): FixtureRow => ({
  accountId: 'acc-1',
  date: '2026-12-05T00:00:00.000Z',
  amount: '0.00',
  description: over.id,
  categoryId: null,
  projectId: null,
  ...over,
})

const ssrRows = [
  row({ id: 'tx-1', date: '2026-12-05T00:00:00.000Z', amount: '200.00', description: 'Salary', categoryId: 'cat-1' }),
  row({ id: 'tx-2', date: '2026-12-10T00:00:00.000Z', amount: '-50.00', description: 'Coffee', categoryId: 'cat-2' }),
]

const ACCOUNT_CURRENCY: Record<string, string> = { 'acc-1': 'EUR', 'acc-2': 'EUR' }

const ACCOUNT_MONTH_URL = 'accountId=acc-1&dateFrom=2026-12-01&dateTo=2026-12-31&returnTo=%2Freview%2Freview-1'

const chromeAvailable = ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/opt/google/chrome/chrome'].some(existsSync)

describe.skipIf(!chromeAvailable)('transaction table D2 totals + URL sync in Chrome', () => {
  let browser: Browser
  let context: BrowserContext | undefined
  let page: Page
  let bundle: string
  let serverRows: FixtureRow[]
  let events: string[]
  let failNextGet: boolean
  let forcedTotal: number | undefined
  const pageErrors: string[] = []
  const unexpectedRequests: string[] = []

  beforeAll(async () => {
    const result = await build({
      absWorkingDir: process.cwd(),
      stdin: {
        contents: `
          import React from 'react';
          import { createRoot } from 'react-dom/client';
          import { TransactionTable } from '@/components/transactions/transaction-table';
          const accountFor = (id, name) => ({ id, name, currency: 'EUR', institution: null });
          const toRow = (r) => ({
            ...r, notes: null, category: null, categoryRef: null, payeeId: null, payee: null,
            project: null, splits: [], receipts: [],
            account: r.accountId === 'acc-1' ? accountFor('acc-1', 'Checking') : accountFor('acc-2', 'Savings'),
          });
          const ssr = ${JSON.stringify(ssrRows)};
          function Harness() {
            return (
              <TransactionTable
                initialRows={ssr.map(toRow)}
                initialTotal={ssr.length}
                initialProjects={[{ id: 'project-1', name: 'Client A', type: 'CLIENT', isActive: true }]}
                initialCategoryGroups={[{ id: 'group-1', name: 'Expenses', categories: [{ id: 'cat-1', name: 'Food' }, { id: 'cat-2', name: 'Travel' }] }]}
                initialPayees={[]}
                initialAccounts={[
                  { id: 'acc-1', name: 'Checking', currency: 'EUR', institution: { name: 'Bank' } },
                  { id: 'acc-2', name: 'Savings', currency: 'EUR', institution: { name: 'Bank' } },
                ]}
                initialFilters={{ accountId: 'acc-1' }}
                initialDateFrom="2026-12-01"
                initialDateTo="2026-12-31"
                initialTotalsByCurrency={[{ currency: 'EUR', netActivity: '150.00', entryCount: 2 }]}
                returnTo="/review/review-1"
              />
            );
          }
          createRoot(document.getElementById('root')).render(<Harness />);
        `,
        loader: 'tsx',
        resolveDir: process.cwd(),
      },
      bundle: true,
      write: false,
      format: 'iife',
      platform: 'browser',
      jsx: 'automatic',
      define: { 'process.env.NODE_ENV': '"production"' },
      banner: { js: 'var process = { env: { NODE_ENV: "production" } };' },
      plugins: [{
        name: 'isolate-unrelated-rule-ui',
        setup(builder: {
          onResolve: (options: { filter: RegExp }, callback: () => { path: string; namespace: string }) => void
          onLoad: (options: { filter: RegExp; namespace: string }, callback: () => { contents: string }) => void
        }) {
          builder.onResolve({ filter: /^@\/components\/rules\/(rule-editor|rules-agent)$/ }, () => ({ path: 'rule-ui', namespace: 'fixture' }))
          builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ contents: 'export const RuleEditor = () => null; export const RulesAgent = () => null;' }))
        },
      }],
      logLevel: 'silent',
    })
    bundle = result.outputFiles[0].text
    browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--disable-background-networking'] })
  }, 60_000)

  beforeEach(() => {
    serverRows = [
      ...ssrRows.map((r) => ({ ...r })),
      row({ id: 'tx-3', accountId: 'acc-2', date: '2026-12-03T00:00:00.000Z', amount: '30.00', description: 'Interest' }),
      row({ id: 'tx-4', date: '2026-11-15T00:00:00.000Z', amount: '999.00', description: 'November' }),
    ]
    events = []
    failNextGet = false
    forcedTotal = undefined
    pageErrors.length = 0
    unexpectedRequests.length = 0
  })

  afterEach(async () => {
    await context?.close()
    context = undefined
    expect(pageErrors).toEqual([])
    expect(unexpectedRequests).toEqual([])
  })

  afterAll(async () => { await browser?.close() })

  function filteredRows(params: URLSearchParams): FixtureRow[] {
    return serverRows.filter((r) => {
      if (params.get('accountId') && r.accountId !== params.get('accountId')) return false
      if (params.get('categoryId') && r.categoryId !== params.get('categoryId')) return false
      if (params.get('projectId') && r.projectId !== params.get('projectId')) return false
      const day = r.date.slice(0, 10)
      if (params.get('dateFrom') && day < params.get('dateFrom')!) return false
      if (params.get('dateTo') && day > params.get('dateTo')!) return false
      const search = params.get('search')?.toLowerCase()
      if (search && !r.description.toLowerCase().includes(search)) return false
      return true
    })
  }

  function totalsFor(rows: FixtureRow[]): { currency: string; netActivity: string; entryCount: number }[] {
    const buckets = new Map<string, { sum: number; count: number }>()
    for (const r of rows) {
      const currency = ACCOUNT_CURRENCY[r.accountId] ?? 'EUR'
      const bucket = buckets.get(currency) ?? { sum: 0, count: 0 }
      bucket.sum += Number(r.amount)
      bucket.count += 1
      buckets.set(currency, bucket)
    }
    return [...buckets.entries()].map(([currency, b]) => ({
      currency,
      netActivity: b.sum.toFixed(2),
      entryCount: b.count,
    }))
  }

  async function mount() {
    context = await browser.newContext({ locale: 'en-US', serviceWorkers: 'block' })
    await context.route('**/*', async (route) => {
      const request = route.request()
      const url = new URL(request.url())
      if (url.origin !== 'http://127.0.0.1') {
        unexpectedRequests.push(url.origin)
        await route.abort()
        return
      }
      if (url.pathname === '/fixture') {
        await route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' })
        return
      }
      if (url.pathname === '/api/transactions' && request.method() === 'GET') {
        events.push(`GET /api/transactions?${url.searchParams.toString()}`)
        if (failNextGet) {
          failNextGet = false
          await route.abort('failed')
          return
        }
        const params = url.searchParams
        const filtered = filteredRows(params)
        const pageNum = Math.max(1, Number(params.get('page') ?? '1'))
        const pageSize = Number(params.get('pageSize') ?? '200')
        const total = forcedTotal ?? filtered.length
        const lineFiltered = Boolean(params.get('projectId') || params.get('categoryId') || params.get('categoryGroupId'))
        const toApiRow = (r: FixtureRow) => ({
          ...r,
          notes: null,
          category: null,
          categoryRef: null,
          payeeId: null,
          payee: null,
          project: null,
          splits: [],
          receipts: [],
          account: r.accountId === 'acc-1'
            ? { id: 'acc-1', name: 'Checking', currency: 'EUR', institution: null }
            : { id: 'acc-2', name: 'Savings', currency: 'EUR', institution: null },
        })
        await route.fulfill({
          contentType: 'application/json',
          body: JSON.stringify({
            data: filtered.slice((pageNum - 1) * pageSize, pageNum * pageSize).map(toApiRow),
            error: null,
            meta: {
              page: pageNum,
              pageSize,
              total,
              totalPages: Math.ceil(total / pageSize),
              ...(lineFiltered ? {} : { totalsByCurrency: totalsFor(filtered) }),
            },
          }),
        })
        return
      }
      if (url.pathname === '/api/transactions/bulk-delete' && request.method() === 'POST') {
        events.push('POST /api/transactions/bulk-delete')
        const body = request.postDataJSON() as { ids: string[] }
        serverRows = serverRows.filter((r) => !body.ids.includes(r.id))
        await route.fulfill({
          contentType: 'application/json',
          body: JSON.stringify({
            data: { deletedCount: body.ids.length, deletedIds: body.ids, unlinkedReceiptCount: 0 },
            error: null,
          }),
        })
        return
      }
      unexpectedRequests.push(`${request.method()} ${url.pathname}`)
      await route.abort()
    })
    page = await context.newPage()
    page.on('pageerror', (error) => pageErrors.push(error.message))
    await page.goto(`http://127.0.0.1/fixture?${ACCOUNT_MONTH_URL}`)
    await page.addScriptTag({ content: bundle })
    await page.getByTestId('observed-net-activity').waitFor()
  }

  const urlParams = () => new URL(page.url()).searchParams
  const getCount = () => events.filter((e) => e.startsWith('GET')).length

  async function selectFilter(label: string, value: string) {
    await page.getByRole('button', { name: `Filter by ${label}` }).click()
    await page.waitForSelector('[data-portal-dropdown] select')
    await page.locator('[data-portal-dropdown] select').selectOption(value)
  }

  it('shows the exact observed-net-activity label and Back link without stripping account/month/returnTo from the URL', { timeout: 30_000 }, async () => {
    await mount()
    await page.getByTestId('observed-net-activity').getByText('Observed net activity (2 entries): +€150.00').waitFor()
    const totalsText = await page.getByTestId('observed-net-activity').innerText()
    expect(totalsText).not.toContain('Balance')

    const back = page.getByRole('link', { name: '← Back' })
    await back.waitFor()
    expect(await back.getAttribute('href')).toBe('/review/review-1')

    expect(urlParams().get('accountId')).toBe('acc-1')
    expect(urlParams().get('dateFrom')).toBe('2026-12-01')
    expect(urlParams().get('dateTo')).toBe('2026-12-31')
    expect(urlParams().get('returnTo')).toBe('/review/review-1')
  })

  it('hides parent-basis totals with the exact explanation while a category line filter is active, then restores them', { timeout: 30_000 }, async () => {
    await mount()
    await page.getByTestId('observed-net-activity').getByText('Observed net activity (2 entries): +€150.00').waitFor()

    await selectFilter('Category', 'cat-1')
    await page.getByTestId('totals-hidden-line-filter').waitFor()
    expect(await page.getByTestId('totals-hidden-line-filter').innerText()).toBe(
      'Filtered by project/category — full-account net activity hidden to avoid counting unallocated split portions',
    )
    expect(await page.getByTestId('observed-net-activity').count()).toBe(0)
    await expect.poll(() => events.some((e) => e.includes('categoryId=cat-1'))).toBe(true)
    expect(urlParams().get('categoryId')).toBe('cat-1')

    await selectFilter('Category', '')
    await page.getByTestId('observed-net-activity').getByText('Observed net activity (2 entries): +€150.00').waitFor()
    expect(await page.getByTestId('totals-hidden-line-filter').count()).toBe(0)
    expect(urlParams().has('categoryId')).toBe(false)
    expect(urlParams().get('accountId')).toBe('acc-1')
  })

  it('syncs account and page to the URL without losing dates, returnTo or search text, and without fetch loops', { timeout: 45_000 }, async () => {
    forcedTotal = 250
    await mount()
    await page.getByTestId('next-page-btn').waitFor()

    await page.getByTestId('transaction-search').fill('Salary')
    await expect.poll(() => events.some((e) => e.includes('search=Salary'))).toBe(true)

    await page.getByTestId('next-page-btn').click()
    await expect.poll(() => urlParams().get('page')).toBe('2')
    expect(urlParams().get('accountId')).toBe('acc-1')
    expect(urlParams().get('dateFrom')).toBe('2026-12-01')
    expect(urlParams().get('returnTo')).toBe('/review/review-1')

    await selectFilter('Account', 'acc-2')
    await expect.poll(() => urlParams().get('accountId')).toBe('acc-2')
    expect(urlParams().has('page')).toBe(false)
    expect(urlParams().get('dateFrom')).toBe('2026-12-01')
    expect(urlParams().get('dateTo')).toBe('2026-12-31')
    expect(urlParams().get('returnTo')).toBe('/review/review-1')
    // Client-only state survives the URL sync (no remount): the search text is intact.
    expect(await page.getByTestId('transaction-search').inputValue()).toBe('Salary')

    await expect.poll(() => events.some((e) => e.includes('accountId=acc-2'))).toBe(true)
    const settled = getCount()
    await page.waitForTimeout(1000)
    expect(getCount()).toBe(settled)
  })

  it('returns to page one when the last page disappears on the server', async () => {
    forcedTotal = 201
    await mount()
    await page.getByTestId('next-page-btn').waitFor()
    forcedTotal = undefined
    await page.getByTestId('next-page-btn').click()
    await expect.poll(() => events.some(e => e.includes('page=2'))).toBe(true)
    await expect.poll(() => urlParams().has('page')).toBe(false)
    await page.getByTestId('next-page-btn').waitFor({ state: 'detached' })
    expect(await page.locator('[data-row-id="tx-1"]').count()).toBe(1)
  })

  it('refetches after a successful bulk delete so the totals are never stale', { timeout: 30_000 }, async () => {
    await mount()
    await page.getByTestId('observed-net-activity').getByText('Observed net activity (2 entries): +€150.00').waitFor()

    await page.getByTestId('delete-transactions-btn').click()
    await page.locator('[data-row-id="tx-1"] input[type="checkbox"]').check()
    await page.getByTestId('bulk-delete-open-btn').click()
    await page.getByTestId('bulk-delete-dialog').waitFor()
    // The CSS-less fixture leaves the shadcn dialog overlay unstyled and covering
    // the button for hit-testing; dispatch the click on the element itself.
    await page.getByTestId('bulk-delete-confirm-btn').dispatchEvent('click')

    await page.getByTestId('bulk-delete-success').waitFor()
    expect(await page.getByTestId('bulk-delete-success').innerText()).toContain('Deleted 1 transaction.')

    await page.getByTestId('observed-net-activity').getByText('Observed net activity (1 entry): -€50.00').waitFor()
    expect(await page.getByText('Observed net activity (2 entries): +€150.00').count()).toBe(0)
    expect(await page.locator('[data-row-id="tx-1"]').count()).toBe(0)

    const postIndex = events.findIndex((e) => e === 'POST /api/transactions/bulk-delete')
    expect(postIndex).toBeGreaterThanOrEqual(0)
    expect(events.findLastIndex((e) => e.startsWith('GET'))).toBeGreaterThan(postIndex)
  })

  it('shows a stale-refresh error and hides totals when a refetch fails, then Retry restores them', { timeout: 45_000 }, async () => {
    await mount()
    await page.getByTestId('observed-net-activity').getByText('Observed net activity (2 entries): +€150.00').waitFor()
    // Let mount-time debounced fetches settle so the scripted failure hits the next change.
    await page.waitForTimeout(1300)

    failNextGet = true
    await selectFilter('Account', 'acc-2')

    const alert = page.getByRole('alert').filter({ hasText: 'Could not refresh' })
    await alert.waitFor()
    expect(await alert.innerText()).toContain('Could not refresh — figures may be out of date')
    // No stale acc-1 totals are presented as current.
    expect(await page.getByTestId('observed-net-activity').count()).toBe(0)
    expect(urlParams().get('accountId')).toBe('acc-2')

    await page.getByRole('button', { name: 'Retry' }).click()
    await page.getByTestId('observed-net-activity').getByText('Observed net activity (1 entry): +€30.00').waitFor()
    expect(await page.getByRole('alert').count()).toBe(0)
  })
})
