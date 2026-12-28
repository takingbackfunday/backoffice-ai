import { existsSync } from 'node:fs'
import { build } from 'esbuild'
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'

// Real-browser tests for SDD bank-to-books §5 D2 client behaviour: the actual
// TransactionTable (with useTransactionData URL sync + totals) mounted in
// Chrome against scripted /api/transactions responses. R1a adds line-basis
// totals (`lineCount`), `categoryGroupId` URL sync and split `matchedAmount`.

interface FixtureSplit {
  id: string
  amount: string
  categoryId: string | null
  projectId: string | null
  sortOrder: number
}

interface FixtureRow {
  id: string
  accountId: string
  date: string
  amount: string
  description: string
  categoryId: string | null
  projectId: string | null
  splits?: FixtureSplit[]
  matchedAmount?: string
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

// cat-1 and cat-2 both live in group-1 (see the harness category groups).
const CATEGORY_GROUP: Record<string, string> = { 'cat-1': 'group-1', 'cat-2': 'group-1' }

// −€100.00 split: −€30.00 on cat-1/project-1 and −€70.00 on cat-2/unassigned.
const splitRowFixture: FixtureRow = row({
  id: 'tx-5',
  date: '2026-12-07T00:00:00.000Z',
  amount: '-100.00',
  description: 'Split purchase',
  splits: [
    { id: 'split-1', amount: '-30.00', categoryId: 'cat-1', projectId: 'project-1', sortOrder: 0 },
    { id: 'split-2', amount: '-70.00', categoryId: 'cat-2', projectId: null, sortOrder: 1 },
  ],
})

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
  let postedTransactionViews: { id: string; name: string; filters: Record<string, string> }[] | undefined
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
            project: null,
            splits: (r.splits ?? []).map((s) => ({ ...s, project: null })),
            ...(r.matchedAmount !== undefined ? { matchedAmount: r.matchedAmount } : {}),
            receipts: [],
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
                initialTransactionViews={[
                  { id: 'view-fixed', name: 'Fixed view', createdAt: '2026-12-01T00:00:00.000Z', filters: { accountId: 'acc-2', dateFrom: '2026-12-01', dateTo: '2026-12-31' } },
                  { id: 'view-preset', name: 'Preset view', createdAt: '2026-12-01T00:00:00.000Z', filters: { datePreset: 'last-month', projectId: 'unassigned' } },
                  { id: 'view-broken', name: 'Broken view', createdAt: '2026-12-01T00:00:00.000Z', filters: { accountId: 'acc-deleted' } },
                ]}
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
    postedTransactionViews = undefined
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

  const hasLineFilter = (params: URLSearchParams) =>
    Boolean(params.get('projectId') || params.get('categoryId') || params.get('categoryGroupId'))

  // One ledger line (an unsplit parent or a single split) satisfies every
  // present line predicate — same-line semantics, like the real builder.
  function lineMatches(
    fields: { categoryId: string | null; projectId: string | null },
    params: URLSearchParams,
  ): boolean {
    if (params.get('categoryId') && fields.categoryId !== params.get('categoryId')) return false
    if (params.get('categoryGroupId') && (
      !fields.categoryId || CATEGORY_GROUP[fields.categoryId] !== params.get('categoryGroupId')
    )) return false
    if (params.get('projectId') && fields.projectId !== params.get('projectId')) return false
    return true
  }

  function matchingSplitAmounts(r: FixtureRow, params: URLSearchParams): number[] {
    return (r.splits ?? []).filter((s) => lineMatches(s, params)).map((s) => Number(s.amount))
  }

  function rowMatchesLineFilters(r: FixtureRow, params: URLSearchParams): boolean {
    if (r.splits?.length) return matchingSplitAmounts(r, params).length > 0
    return lineMatches(r, params)
  }

  function filteredRows(params: URLSearchParams): FixtureRow[] {
    return serverRows.filter((r) => {
      if (params.get('accountId') && r.accountId !== params.get('accountId')) return false
      if (hasLineFilter(params) && !rowMatchesLineFilters(r, params)) return false
      const day = r.date.slice(0, 10)
      if (params.get('dateFrom') && day < params.get('dateFrom')!) return false
      if (params.get('dateTo') && day > params.get('dateTo')!) return false
      const search = params.get('search')?.toLowerCase()
      if (search && !r.description.toLowerCase().includes(search)) return false
      return true
    })
  }

  function totalsFor(
    rows: FixtureRow[],
    params: URLSearchParams,
  ): { currency: string; netActivity: string; entryCount: number; lineCount?: number }[] {
    const lineFiltered = hasLineFilter(params)
    const buckets = new Map<string, { sum: number; count: number; lines: number }>()
    for (const r of rows) {
      const currency = ACCOUNT_CURRENCY[r.accountId] ?? 'EUR'
      const bucket = buckets.get(currency) ?? { sum: 0, count: 0, lines: 0 }
      if (lineFiltered && r.splits?.length) {
        // Line-basis: matching split portions only, each line counted.
        const amounts = matchingSplitAmounts(r, params)
        bucket.sum += amounts.reduce((acc, n) => acc + n, 0)
        bucket.lines += amounts.length
      } else if (lineFiltered) {
        bucket.sum += Number(r.amount)
        bucket.lines += 1
      } else {
        bucket.sum += Number(r.amount)
      }
      bucket.count += 1
      buckets.set(currency, bucket)
    }
    return [...buckets.entries()].map(([currency, b]) => ({
      currency,
      netActivity: b.sum.toFixed(2),
      entryCount: b.count,
      ...(lineFiltered ? { lineCount: b.lines } : {}),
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
        const lineFiltered = hasLineFilter(params)
        const toApiRow = (r: FixtureRow) => {
          const matched = lineFiltered && r.splits?.length ? matchingSplitAmounts(r, params) : undefined
          return {
            ...r,
            notes: null,
            category: null,
            categoryRef: null,
            payeeId: null,
            payee: null,
            project: null,
            splits: (r.splits ?? []).map((s) => ({ ...s, project: null })),
            ...(matched ? { matchedAmount: matched.reduce((acc, n) => acc + n, 0).toFixed(2) } : {}),
            receipts: [],
            account: r.accountId === 'acc-1'
              ? { id: 'acc-1', name: 'Checking', currency: 'EUR', institution: null }
              : { id: 'acc-2', name: 'Savings', currency: 'EUR', institution: null },
          }
        }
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
              totalsByCurrency: totalsFor(filtered, params),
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
      if (url.pathname === '/api/preferences' && request.method() === 'POST') {
        events.push('POST /api/preferences')
        const body = request.postDataJSON() as { transactionViews: typeof postedTransactionViews }
        postedTransactionViews = body.transactionViews
        await route.fulfill({
          contentType: 'application/json',
          body: JSON.stringify({ data: { transactionViews: body.transactionViews }, error: null }),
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

  it('shows line-basis totals while a category line filter is active, then restores parent-basis totals', { timeout: 30_000 }, async () => {
    await mount()
    await page.getByTestId('observed-net-activity').getByText('Observed net activity (2 entries): +€150.00').waitFor()

    await selectFilter('Category', 'cat-1')
    // R1a: the category filter now reports the matching line (+€200.00 over
    // the single cat-1 line) instead of hiding totals entirely.
    await page.getByTestId('observed-net-activity').getByText('Observed net activity (1 matching line): +€200.00').waitFor()
    expect(await page.getByTestId('totals-hidden-line-filter').count()).toBe(0)
    await expect.poll(() => events.some((e) => e.includes('categoryId=cat-1'))).toBe(true)
    expect(urlParams().get('categoryId')).toBe('cat-1')

    await selectFilter('Category', '')
    await page.getByTestId('observed-net-activity').getByText('Observed net activity (2 entries): +€150.00').waitFor()
    expect(await page.getByTestId('observed-net-activity').getByText('matching line').count()).toBe(0)
    expect(urlParams().has('categoryId')).toBe(false)
    expect(urlParams().get('accountId')).toBe('acc-1')
  })

  it('syncs categoryGroupId to the URL and shows group line-basis totals', { timeout: 30_000 }, async () => {
    await mount()
    await page.getByTestId('observed-net-activity').getByText('Observed net activity (2 entries): +€150.00').waitFor()

    await selectFilter('Group', 'group-1')
    // Both December rows sit in group-1 (cat-1 Food, cat-2 Travel): +€200.00
    // and −€50.00 over 2 matching lines.
    await page.getByTestId('observed-net-activity').getByText('Observed net activity (2 matching lines): +€150.00').waitFor()
    await expect.poll(() => events.some((e) => e.includes('categoryGroupId=group-1'))).toBe(true)
    expect(urlParams().get('categoryGroupId')).toBe('group-1')
    expect(urlParams().get('accountId')).toBe('acc-1')
    expect(await page.getByTestId('totals-hidden-line-filter').count()).toBe(0)

    await selectFilter('Group', '')
    await page.getByTestId('observed-net-activity').getByText('Observed net activity (2 entries): +€150.00').waitFor()
    expect(urlParams().has('categoryGroupId')).toBe(false)
    expect(urlParams().get('accountId')).toBe('acc-1')
  })

  it('shows the matching split portion alongside the full bank amount', { timeout: 30_000 }, async () => {
    await mount()
    await page.getByTestId('observed-net-activity').getByText('Observed net activity (2 entries): +€150.00').waitFor()

    // The split lands in the scripted set only now, so the SSR-seeded
    // parent-basis totals above stay untouched.
    serverRows.push({ ...splitRowFixture })

    await selectFilter('Category', 'cat-1')
    // tx-1 (+€200.00, 1 line) plus the split's −€30.00 cat-1 line.
    await page.getByTestId('observed-net-activity').getByText('Observed net activity (2 matching lines): +€170.00').waitFor()

    const splitRow = page.locator('[data-row-id="tx-5"]')
    await splitRow.waitFor()
    await splitRow.getByText('-30.00 matching of -100.00 bank entry').waitFor()
    // The parent bank amount stays primary and labelled as the bank entry;
    // the partial amount is never presented as the bank amount.
    const amountCell = await splitRow.getByTestId('cell-amount').innerText()
    expect(amountCell).toContain('-100.00')
    expect(amountCell).toContain('bank entry')
  })

  it('hides stale line-basis totals when a refresh under a line filter fails, then Retry restores them', { timeout: 45_000 }, async () => {
    await mount()
    await page.getByTestId('observed-net-activity').getByText('Observed net activity (2 entries): +€150.00').waitFor()

    await selectFilter('Category', 'cat-1')
    await page.getByTestId('observed-net-activity').getByText('Observed net activity (1 matching line): +€200.00').waitFor()
    // Let the line-filter fetch settle so the scripted failure hits the next change.
    await page.waitForTimeout(1300)

    failNextGet = true
    await selectFilter('Category', '')

    const alert = page.getByRole('alert').filter({ hasText: 'Could not refresh' })
    await alert.waitFor()
    expect(await alert.innerText()).toContain('Could not refresh — figures may be out of date')
    // The stale line-basis figure is never presented as current.
    expect(await page.getByTestId('observed-net-activity').count()).toBe(0)

    await page.getByRole('button', { name: 'Retry' }).click()
    await page.getByTestId('observed-net-activity').getByText('Observed net activity (2 entries): +€150.00').waitFor()
    expect(await page.getByRole('alert').count()).toBe(0)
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

  it('applies a fixed saved view: URL filters and totals follow the view exactly', { timeout: 30_000 }, async () => {
    await mount()
    await page.getByTestId('observed-net-activity').getByText('Observed net activity (2 entries): +€150.00').waitFor()

    await page.getByTestId('saved-views-btn').click()
    await page.getByTestId('saved-view-apply-view-fixed').click()

    await page.getByTestId('observed-net-activity').getByText('Observed net activity (1 entry): +€30.00').waitFor()
    expect(urlParams().get('accountId')).toBe('acc-2')
    expect(urlParams().get('dateFrom')).toBe('2026-12-01')
    expect(urlParams().get('dateTo')).toBe('2026-12-31')
    await expect.poll(() => events.some((e) => e.includes('accountId=acc-2'))).toBe(true)
  })

  it('rolls a preset saved view forward and replaces (never merges) prior filters', { timeout: 30_000 }, async () => {
    await mount()
    await page.getByTestId('observed-net-activity').waitFor()

    const now = new Date()
    const pad = (n: number) => String(n).padStart(2, '0')
    const fmt = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
    const expectedFrom = fmt(new Date(now.getFullYear(), now.getMonth() - 1, 1))
    const expectedTo = fmt(new Date(now.getFullYear(), now.getMonth(), 0))

    await page.getByTestId('saved-views-btn').click()
    await page.getByTestId('saved-view-apply-view-preset').click()

    await expect.poll(() => urlParams().get('projectId')).toBe('unassigned')
    expect(urlParams().get('dateFrom')).toBe(expectedFrom)
    expect(urlParams().get('dateTo')).toBe(expectedTo)
    // The saved view has no account, so applying it clears the acc-1 deep link rather than intersecting.
    expect(urlParams().has('accountId')).toBe(false)
    await expect.poll(() => events.some(
      (e) => e.includes('projectId=unassigned') && e.includes(`dateFrom=${expectedFrom}`),
    )).toBe(true)
  })

  it('fails closed on a view referencing deleted scope: not applied, never widened', { timeout: 30_000 }, async () => {
    await mount()
    await page.getByTestId('observed-net-activity').waitFor()

    await page.getByTestId('saved-views-btn').click()
    const missing = page.getByTestId('saved-view-missing-view-broken')
    await missing.waitFor()
    expect(await missing.innerText()).toContain('Missing account')
    expect(await page.getByTestId('saved-view-apply-view-broken').isDisabled()).toBe(true)

    // Nothing was applied: the account deep link is untouched and no fetch widened to all accounts.
    expect(urlParams().get('accountId')).toBe('acc-1')
    expect(events.some((e) => e.includes('accountId=acc-deleted'))).toBe(false)
    await page.getByTestId('observed-net-activity').getByText('Observed net activity (2 entries): +€150.00').waitFor()
  })

  it('creates a view from the current URL filters and deletes one, via /api/preferences only', { timeout: 30_000 }, async () => {
    await mount()
    await page.getByTestId('observed-net-activity').waitFor()

    await page.getByTestId('saved-views-btn').click()
    await page.getByTestId('saved-view-name-input').fill('My December view')
    await page.getByTestId('saved-view-save-btn').click()

    await expect.poll(() => postedTransactionViews?.some((v) => v.name === 'My December view')).toBe(true)
    const created = postedTransactionViews!.find((v) => v.name === 'My December view')!
    expect(created.filters).toEqual({ accountId: 'acc-1', dateFrom: '2026-12-01', dateTo: '2026-12-31' })
    await page.getByTestId('saved-views-notice').getByText('“My December view” saved.').waitFor()
    await page.getByTestId('saved-views-panel').locator('[data-testid^="saved-view-apply-"]', { hasText: 'My December view' }).first().waitFor()

    await page.getByTestId('saved-view-delete-view-fixed').click()
    await expect.poll(() => postedTransactionViews?.some((v) => v.id === 'view-fixed')).toBe(false)
    await expect.poll(async () => page.getByTestId('saved-view-apply-view-fixed').count()).toBe(0)
  })
})
