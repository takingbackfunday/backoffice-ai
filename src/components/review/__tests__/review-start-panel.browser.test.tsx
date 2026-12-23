import { build, type Plugin } from 'esbuild'
import { chromium, type Route } from 'playwright-core'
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

const listPayload = {
  accounts: [
    { id: 'a1', name: 'Checking', currency: 'USD', institution: 'Chase', type: 'CHECKING', archived: false },
    { id: 'a2', name: 'Savings', currency: 'USD', institution: 'Chase', type: 'SAVINGS', archived: false },
    { id: 'a3', name: 'Everyday Card — Archived', currency: 'EUR', institution: 'Bank', type: 'CARD', archived: true },
    { id: 'a4', name: 'Travel Card', currency: 'USD', institution: 'Bank', type: 'CARD', archived: false },
  ],
  reviews: [
    {
      id: 'r-open', periodStart: '2026-11-01', periodEnd: '2026-11-30', periodLabel: 'November 2026',
      accountIds: ['a1', 'a2'], status: 'IN_PROGRESS', completedAt: null, updatedAt: '2026-12-10T12:00:00.000Z',
    },
    {
      id: 'r-old', periodStart: '2026-10-01', periodEnd: '2026-10-31', periodLabel: 'October 2026',
      accountIds: ['a1'], status: 'COMPLETED', completedAt: '2026-11-05T12:00:00.000Z', updatedAt: '2026-11-05T12:00:00.000Z',
    },
    {
      id: 'r-finished-open', periodStart: '2026-09-01', periodEnd: '2026-09-30', periodLabel: 'September 2026',
      accountIds: ['a1'], status: 'COMPLETED_WITH_OPEN_ITEMS', completedAt: null, updatedAt: '2026-10-02T12:00:00.000Z',
    },
  ],
  suggested: { periodStart: '2026-12-01', periodEnd: '2026-12-31', periodLabel: generatedPeriodLabel('2026-12-01', '2026-12-31') },
}

function previewFor(periodStart: string, periodEnd: string) {
  const zero = (id: string) => ({ id, rowCount: 0, previous: false, suggested: false })
  if (periodStart === '2026-12-01' && periodEnd === '2026-12-31') {
    return {
      periodStart, periodEnd,
      accounts: [
        { id: 'a1', rowCount: 30, previous: true, suggested: true },
        { id: 'a3', rowCount: 12, previous: false, suggested: true },
        { id: 'a2', rowCount: 0, previous: true, suggested: true },
        // suggested is always rowCount>0 || previous, so an account with
        // neither is the only kind that can be unsuggested.
        { id: 'a4', rowCount: 0, previous: false, suggested: false },
      ],
    }
  }
  if (periodStart === '2026-10-01' && periodEnd === '2026-10-31') {
    return {
      periodStart, periodEnd,
      accounts: [
        { id: 'a1', rowCount: 7, previous: true, suggested: true },
        zero('a2'), zero('a3'), zero('a4'),
      ],
    }
  }
  if (periodStart === '2026-11-01' && periodEnd === '2026-11-30') {
    return {
      periodStart, periodEnd,
      accounts: [
        { id: 'a1', rowCount: 10, previous: true, suggested: true },
        { id: 'a2', rowCount: 3, previous: true, suggested: true },
        zero('a3'), zero('a4'),
      ],
    }
  }
  return { periodStart, periodEnd, accounts: [zero('a1'), zero('a2'), zero('a3'), zero('a4')] }
}

type RouteState = { posts: string[]; previewRequests: number; failPreview?: 'first' | 'always'; delayDecMs?: number }

async function handleRoute(route: Route, state: RouteState) {
  const request = route.request()
  const url = new URL(request.url())
  const path = url.pathname
  if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<body><div id="root"></div></body>' })
  if (path === '/api/reviews/preview' && request.method() === 'GET') {
    state.previewRequests += 1
    const start = url.searchParams.get('periodStart') ?? ''
    const end = url.searchParams.get('periodEnd') ?? ''
    if (state.delayDecMs && start.startsWith('2026-12')) await new Promise(r => setTimeout(r, state.delayDecMs))
    if (state.failPreview === 'always' || (state.failPreview === 'first' && state.previewRequests === 1)) {
      return route.fulfill({ status: 500, json: { error: 'Preview unavailable' } })
    }
    return route.fulfill({ json: { data: previewFor(start, end) } })
  }
  if (path === '/api/reviews' && request.method() === 'GET') return route.fulfill({ json: { data: listPayload } })
  if (path === '/api/reviews' && request.method() === 'POST') {
    state.posts.push(request.postData() ?? '')
    return route.fulfill({ json: { data: { id: 'r-new' } } })
  }
  return route.fulfill({ json: { data: null } })
}

async function waitUntil(fn: () => Promise<boolean>) {
  const deadline = Date.now() + 8000
  while (Date.now() < deadline) {
    try { if (await fn()) return } catch { /* keep polling */ }
    await new Promise(r => setTimeout(r, 50))
  }
  throw new Error('Timed out waiting for condition')
}

async function bundle(contents: string) {
  const js = await build({
    write: false, bundle: true, jsx: 'automatic', platform: 'browser', plugins: [navStub],
    define: { 'process.env.NODE_ENV': '"production"' },
    banner: { js: 'var process = { env: { NODE_ENV: "production" } };' },
    stdin: { resolveDir: process.cwd(), loader: 'tsx', contents },
  })
  return js.outputFiles[0].text
}

async function openPage(js: string, state: RouteState) {
  const browser = await chromium.launch({ channel: 'chrome' })
  const page = await browser.newPage({ viewport: { width: 375, height: 812 } })
  page.setDefaultTimeout(8000)
  const errors: Error[] = []
  page.on('pageerror', error => errors.push(error))
  await page.route('**/*', route => handleRoute(route, state))
  await page.goto('http://localhost/')
  await page.addScriptTag({ content: js })
  return { browser, page, errors }
}

describe('review start panel in Chrome', () => {
  it('prompts resume, suggests the previous month without a checkbox wall, and never POSTs on load', { timeout: 30_000 }, async () => {
    const js = await bundle(`
      import { createRoot } from 'react-dom/client'
      import { ReviewStartPanel } from '@/components/review/review-start-panel'
      createRoot(document.getElementById('root')).render(<ReviewStartPanel />)
    `)
    const state: RouteState = { posts: [], previewRequests: 0 }
    const { browser, page, errors } = await openPage(js, state)
    try {
      const resume = page.getByRole('link', { name: /Resume review — November 2026/ })
      await resume.waitFor()
      expect(await resume.textContent()).toContain('2026-11-01 – 2026-11-30')
      expect(await resume.textContent()).toContain('2 accounts')

      await page.getByRole('heading', { name: 'December 2026' }).waitFor()
      await page.getByText(/3 accounts with activity or in your last review · 42 bank records/).waitFor()
      expect(await page.getByText(/1 archived account/).textContent()).toBeTruthy()
      expect(await page.locator('body').textContent()).toContain('silent since your last review')

      const notIncludedSummary = page.locator('summary', { hasText: '1 other account not included' })
      await notIncludedSummary.waitFor()
      // The flex summary drops the native disclosure marker, so an explicit
      // chevron must signal that "Change month or accounts" opens.
      const changeSummary = page.locator('summary', { hasText: 'Change month or accounts' })
      expect(await changeSummary.locator('svg').count()).toBe(1)
      expect(await changeSummary.textContent()).toContain('Change month or accounts')
      const notIncludedItem = page.locator('li', { hasText: 'Travel Card' })
      expect(await notIncludedItem.isVisible()).toBe(false)
      await notIncludedSummary.click()
      expect(await notIncludedItem.isVisible()).toBe(true)

      expect(await page.getByLabel(/Checking/).isVisible()).toBe(false)

      const otherDetails = page.locator('details', { hasText: 'Other reviews' })
      await page.locator('summary', { hasText: 'Other reviews' }).click()
      expect(await otherDetails.textContent()).not.toContain('November 2026')
      const finished = page.getByRole('link').filter({ hasText: 'October 2026' })
      expect(await finished.textContent()).toContain('Last reviewed 2026-11-05')
      expect(await finished.textContent()).not.toContain('Finished')
      const openLink = page.getByRole('link').filter({ hasText: 'September 2026' })
      expect(await openLink.textContent()).toContain('Finished with open items')

      const widths = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, inner: window.innerWidth }))
      expect(widths.scroll).toBeLessThanOrEqual(widths.inner)
      expect(state.posts).toEqual([])

      await page.locator('summary', { hasText: 'Change month or accounts' }).click()
      const name = page.getByLabel(/Period name/)
      await name.waitFor()
      expect(await name.inputValue()).toBe('December 2026')
      await page.getByLabel(/Start date/).fill('2026-11-01')
      expect(await name.inputValue()).toBe('2026-11-01 – 2026-12-31')
      await page.getByLabel(/End date/).fill('2026-11-30')
      expect(await name.inputValue()).toBe('November 2026')
      await page.getByLabel(/End date/).fill('2026-11-20')
      expect(await name.inputValue()).toBe('2026-11-01 – 2026-11-20')
      await page.getByLabel(/Start date/).fill('2026-11-15')
      await page.getByLabel(/End date/).fill('2026-11-15')
      expect(await name.inputValue()).toBe('2026-11-15')

      await page.getByLabel(/Start date/).fill('2026-11-01')
      await page.getByLabel(/End date/).fill('2026-11-30')
      expect(await name.inputValue()).toBe('November 2026')
      await name.fill('My November')
      await page.getByLabel(/Start date/).fill('2026-10-01')
      expect(await name.inputValue()).toBe('My November')
      expect(state.posts).toEqual([])
      expect(errors).toEqual([])
    } finally { await browser.close() }
  })

  it('resets selection when the month changes, keeps manual choices until then, and does not duplicate the promoted resume for an exact scope', { timeout: 30_000 }, async () => {
    const js = await bundle(`
      import { createRoot } from 'react-dom/client'
      import { ReviewStartPanel } from '@/components/review/review-start-panel'
      createRoot(document.getElementById('root')).render(<ReviewStartPanel />)
    `)
    const state: RouteState = { posts: [], previewRequests: 0 }
    const { browser, page, errors } = await openPage(js, state)
    try {
      await page.getByRole('heading', { name: 'December 2026' }).waitFor()
      await page.locator('summary', { hasText: 'Change month or accounts' }).click()
      const checking = page.getByLabel(/Checking/)
      const savings = page.getByLabel(/Savings/)
      const card = page.getByLabel(/Everyday Card/)
      const travel = page.getByLabel(/Travel Card/)
      await checking.waitFor()
      await waitUntil(async () => (await checking.isChecked()) && (await savings.isChecked()) && (await card.isChecked()) && !(await travel.isChecked()))

      await page.getByLabel('Month', { exact: true }).fill('2026-11')
      await page.getByRole('heading', { name: 'November 2026' }).waitFor()
      await waitUntil(async () => (await checking.isChecked()) && (await savings.isChecked()) && !(await card.isChecked()))

      // Manual choices are kept while the dates stay put.
      await savings.click()
      await card.click()
      expect(await savings.isChecked()).toBe(false)
      expect(await card.isChecked()).toBe(true)
      await page.getByRole('button', { name: 'Clear' }).click()
      expect(await checking.isChecked()).toBe(false)
      await page.getByRole('button', { name: 'Select all' }).click()
      expect(await travel.isChecked()).toBe(true)

      await page.getByLabel(/Search accounts/).fill('savings')
      expect(await savings.isVisible()).toBe(true)
      expect(await checking.isVisible()).toBe(false)
      await page.getByLabel(/Search accounts/).fill('')

      // Changing month resets to that month's suggestion.
      await page.getByLabel('Month', { exact: true }).fill('2026-12')
      await waitUntil(async () => (await checking.isChecked()) && (await savings.isChecked()) && (await card.isChecked()) && !(await travel.isChecked()))

      // November suggestion exactly matches the unfinished November review,
      // which the promoted link above already resumes: no duplicate control
      // in the form, and no POST.
      await page.getByLabel('Month', { exact: true }).fill('2026-11')
      await waitUntil(async () => (await checking.isChecked()) && (await savings.isChecked()) && !(await card.isChecked()))
      await page.getByRole('link', { name: 'unfinished review above' }).waitFor()
      expect(await page.getByRole('button', { name: 'Resume review' }).count()).toBe(0)
      expect(await page.getByRole('button', { name: 'Open review' }).count()).toBe(0)
      const resumeLink = page.getByRole('link', { name: /Resume review — November 2026/ })
      expect(await resumeLink.count()).toBe(1)
      expect(await resumeLink.getAttribute('href')).toBe('/review/r-open')
      expect(state.posts).toEqual([])

      // A different scope is still reachable: changing the selection brings
      // back a plain Start review for the new scope.
      await savings.click()
      await page.getByRole('button', { name: 'Start review' }).waitFor()
      expect(state.posts).toEqual([])
      expect(errors).toEqual([])
    } finally { await browser.close() }
  })

  it('never celebrates an empty month and offers a quiet-account Start anyway', { timeout: 30_000 }, async () => {
    const js = await bundle(`
      import { createRoot } from 'react-dom/client'
      import { ReviewStartPanel } from '@/components/review/review-start-panel'
      createRoot(document.getElementById('root')).render(<ReviewStartPanel />)
    `)
    const state: RouteState = { posts: [], previewRequests: 0 }
    const { browser, page, errors } = await openPage(js, state)
    try {
      await page.getByRole('heading', { name: 'December 2026' }).waitFor()
      await page.locator('summary', { hasText: 'Change month or accounts' }).click()
      await page.getByLabel('Month', { exact: true }).fill('2026-08')
      await page.getByText('No bank records for August 2026').waitFor()
      expect(await page.getByText(/statement evidence can still be reviewed/).isVisible()).toBe(true)
      const importLink = page.getByRole('link', { name: 'Import transactions' })
      expect(await importLink.getAttribute('href')).toBe('/upload')
      await page.getByRole('button', { name: 'Choose another month' }).click()
      await waitUntil(async () => page.evaluate(() => document.activeElement === document.querySelector('input[type="month"]')))
      expect(await page.getByRole('button', { name: 'Start review' }).count()).toBe(0)

      await page.getByLabel(/Checking/).click()
      await page.getByRole('button', { name: 'Start anyway' }).waitFor()
      expect(errors).toEqual([])
    } finally { await browser.close() }
  })

  it('shows a preview error with Retry and still allows manual selection and Start', { timeout: 30_000 }, async () => {
    const js = await bundle(`
      import { createRoot } from 'react-dom/client'
      import { ReviewStartPanel } from '@/components/review/review-start-panel'
      createRoot(document.getElementById('root')).render(<ReviewStartPanel />)
    `)
    const state: RouteState = { posts: [], previewRequests: 0, failPreview: 'always' }
    const { browser, page, errors } = await openPage(js, state)
    try {
      await page.getByRole('alert').filter({ hasText: 'Preview unavailable' }).waitFor()
      await page.locator('summary', { hasText: 'Change month or accounts' }).click()
      const checking = page.getByLabel(/Checking/)
      await checking.waitFor()
      await checking.click()
      const start = page.getByRole('button', { name: 'Start review' })
      expect(await start.isEnabled()).toBe(true)
      // Retry is discoverable alongside the manual path.
      expect(await page.getByRole('button', { name: 'Retry' }).isVisible()).toBe(true)
      await start.click()
      await waitUntil(async () => state.posts.length === 1)
      expect(JSON.parse(state.posts[0]).accountIds).toEqual(['a1'])
      expect(errors).toEqual([])
    } finally { await browser.close() }
  })

  it('recovers the suggestion when preview Retry succeeds', { timeout: 30_000 }, async () => {
    const js = await bundle(`
      import { createRoot } from 'react-dom/client'
      import { ReviewStartPanel } from '@/components/review/review-start-panel'
      createRoot(document.getElementById('root')).render(<ReviewStartPanel />)
    `)
    const state: RouteState = { posts: [], previewRequests: 0, failPreview: 'first' }
    const { browser, page, errors } = await openPage(js, state)
    try {
      await page.getByRole('alert').filter({ hasText: 'Preview unavailable' }).waitFor()
      await page.getByRole('button', { name: 'Retry' }).click()
      await page.locator('summary', { hasText: 'Change month or accounts' }).click()
      const card = page.getByLabel(/Everyday Card/)
      await card.waitFor()
      await waitUntil(async () => card.isChecked())
      expect(errors).toEqual([])
    } finally { await browser.close() }
  })

  it('ignores a stale preview response after the month changes again', { timeout: 30_000 }, async () => {
    const js = await bundle(`
      import { createRoot } from 'react-dom/client'
      import { ReviewStartPanel } from '@/components/review/review-start-panel'
      createRoot(document.getElementById('root')).render(<ReviewStartPanel />)
    `)
    const state: RouteState = { posts: [], previewRequests: 0, delayDecMs: 700 }
    const { browser, page, errors } = await openPage(js, state)
    try {
      await page.getByRole('heading', { name: 'December 2026' }).waitFor()
      await page.locator('summary', { hasText: 'Change month or accounts' }).click()
      await page.getByLabel('Month', { exact: true }).fill('2026-11')
      await page.getByRole('heading', { name: 'November 2026' }).waitFor()
      const savings = page.getByLabel(/Savings/)
      const card = page.getByLabel(/Everyday Card/)
      await waitUntil(async () => (await savings.isChecked()) && !(await card.isChecked()))
      await page.waitForTimeout(1000)
      expect(await page.getByRole('heading', { name: 'November 2026' }).isVisible()).toBe(true)
      expect(await savings.isChecked()).toBe(true)
      expect(await card.isChecked()).toBe(false)
      expect(errors).toEqual([])
    } finally { await browser.close() }
  })

  it('does not overwrite a manual selection when a Retry preview arrives, and disables accounts while loading', { timeout: 30_000 }, async () => {
    const js = await bundle(`
      import { createRoot } from 'react-dom/client'
      import { ReviewStartPanel } from '@/components/review/review-start-panel'
      createRoot(document.getElementById('root')).render(<ReviewStartPanel />)
    `)
    const state: RouteState = { posts: [], previewRequests: 0, failPreview: 'first', delayDecMs: 700 }
    const { browser, page, errors } = await openPage(js, state)
    try {
      await page.getByRole('alert').filter({ hasText: 'Preview unavailable' }).waitFor()
      await page.locator('summary', { hasText: 'Change month or accounts' }).click()
      const checking = page.getByLabel(/Checking/)
      const savings = page.getByLabel(/Savings/)
      const card = page.getByLabel(/Everyday Card/)
      await checking.waitFor()
      await checking.click()
      expect(await checking.isChecked()).toBe(true)

      await page.getByRole('button', { name: 'Retry' }).click()
      await waitUntil(async () => checking.isDisabled())
      await page.getByText(/3 accounts with activity or in your last review/).waitFor()
      // The successful Retry must not overwrite the manual [a1] selection
      // with December's suggestion ([a1, a2, a3]).
      expect(await checking.isChecked()).toBe(true)
      expect(await savings.isChecked()).toBe(false)
      expect(await card.isChecked()).toBe(false)
      expect(errors).toEqual([])
    } finally { await browser.close() }
  })

  it('ignores an in-flight preview after dates change to an invalid range', { timeout: 30_000 }, async () => {
    const js = await bundle(`
      import { createRoot } from 'react-dom/client'
      import { ReviewStartPanel } from '@/components/review/review-start-panel'
      createRoot(document.getElementById('root')).render(<ReviewStartPanel />)
    `)
    const state: RouteState = { posts: [], previewRequests: 0, delayDecMs: 900 }
    const { browser, page, errors } = await openPage(js, state)
    try {
      await page.getByRole('heading', { name: 'December 2026' }).waitFor()
      await page.locator('summary', { hasText: 'Change month or accounts' }).click()
      await page.getByLabel(/End date/).fill('2026-11-30')
      await page.getByRole('heading', { name: '2026-12-01 – 2026-11-30' }).waitFor()
      // Let the delayed December response arrive; it must be ignored.
      await page.waitForTimeout(1200)
      const checking = page.getByLabel(/Checking/)
      expect(await checking.isChecked()).toBe(false)
      expect(await page.getByText(/accounts with activity or in your last review/).count()).toBe(0)
      expect(await page.getByRole('button', { name: 'Start review' }).isDisabled()).toBe(true)
      expect(state.posts).toEqual([])
      expect(errors).toEqual([])
    } finally { await browser.close() }
  })

  it('names the distinct finished review that matches the scope', { timeout: 30_000 }, async () => {
    const js = await bundle(`
      import { createRoot } from 'react-dom/client'
      import { ReviewStartPanel } from '@/components/review/review-start-panel'
      createRoot(document.getElementById('root')).render(<ReviewStartPanel />)
    `)
    const state: RouteState = { posts: [], previewRequests: 0 }
    const { browser, page, errors } = await openPage(js, state)
    try {
      await page.getByRole('heading', { name: 'December 2026' }).waitFor()
      await page.locator('summary', { hasText: 'Change month or accounts' }).click()
      await page.getByLabel('Month', { exact: true }).fill('2026-10')
      const openExact = page.getByRole('button', { name: 'Open October 2026' })
      await openExact.waitFor()
      const checking = page.getByLabel(/Checking/)
      const savings = page.getByLabel(/Savings/)
      await waitUntil(async () => (await checking.isChecked()) && !(await savings.isChecked()))
      expect(await openExact.isVisible()).toBe(true)
      expect(await page.getByRole('button', { name: 'Open review', exact: true }).count()).toBe(0)
      expect(await page.getByRole('button', { name: 'Resume review' }).count()).toBe(0)
      await openExact.click()
      await waitUntil(async () => state.posts.length === 1)
      expect(JSON.parse(state.posts[0])).toEqual({
        periodStart: '2026-10-01', periodEnd: '2026-10-31', periodLabel: 'October 2026', accountIds: ['a1'],
      })
      expect(errors).toEqual([])
    } finally { await browser.close() }
  })

  it('does not submit the form when Enter is pressed in the account search box', { timeout: 30_000 }, async () => {
    const js = await bundle(`
      import { createRoot } from 'react-dom/client'
      import { ReviewStartPanel } from '@/components/review/review-start-panel'
      createRoot(document.getElementById('root')).render(<ReviewStartPanel />)
    `)
    const state: RouteState = { posts: [], previewRequests: 0 }
    const { browser, page, errors } = await openPage(js, state)
    try {
      await page.getByText(/3 accounts with activity or in your last review/).waitFor()
      await page.locator('summary', { hasText: 'Change month or accounts' }).click()
      const search = page.getByLabel(/Search accounts/)
      await search.waitFor()
      await search.fill('sav')
      await search.press('Enter')
      await page.waitForTimeout(300)
      expect(state.posts).toEqual([])
      expect(await search.inputValue()).toBe('sav')
      expect(await page.getByLabel(/Savings/).isVisible()).toBe(true)
      expect(errors).toEqual([])
    } finally { await browser.close() }
  })

  it('counts accounts not included from the current selection, not the suggestion', { timeout: 30_000 }, async () => {
    const js = await bundle(`
      import { createRoot } from 'react-dom/client'
      import { ReviewStartPanel } from '@/components/review/review-start-panel'
      createRoot(document.getElementById('root')).render(<ReviewStartPanel />)
    `)
    const state: RouteState = { posts: [], previewRequests: 0 }
    const { browser, page, errors } = await openPage(js, state)
    try {
      await page.getByText(/3 accounts with activity or in your last review/).waitFor()
      await page.locator('summary', { hasText: '1 other account not included' }).waitFor()
      await page.locator('summary', { hasText: 'Change month or accounts' }).click()
      const savings = page.getByLabel(/Savings/)
      const travel = page.getByLabel(/Travel Card/)
      await savings.waitFor()
      await waitUntil(async () => savings.isChecked())

      // Deselecting a suggested account moves it into "not included".
      await savings.click()
      await page.locator('summary', { hasText: '2 other accounts not included' }).waitFor()
      await page.locator('summary', { hasText: '2 other accounts not included' }).click()
      expect(await page.locator('li', { hasText: 'Savings' }).isVisible()).toBe(true)
      expect(await page.locator('li', { hasText: 'Travel Card' }).isVisible()).toBe(true)

      // Selecting an unsuggested account moves it back out.
      await travel.click()
      await page.locator('summary', { hasText: '1 other account not included' }).waitFor()
      expect(await page.locator('li', { hasText: 'Travel Card' }).count()).toBe(0)
      expect(await page.locator('li', { hasText: 'Savings' }).isVisible()).toBe(true)
      expect(errors).toEqual([])
    } finally { await browser.close() }
  })

  it('keeps following dates when editing a review whose name matches its generated label', { timeout: 30_000 }, async () => {
    const js = await bundle(`
      import { createRoot } from 'react-dom/client'
      import { ReviewStartPanel } from '@/components/review/review-start-panel'
      const current = { id: 'r9', periodStart: '2026-11-01', periodEnd: '2026-11-30', periodLabel: 'November 2026', accountIds: ['a1'] }
      createRoot(document.getElementById('root')).render(<ReviewStartPanel current={current} onSaved={() => {}} />)
    `)
    const state: RouteState = { posts: [], previewRequests: 0 }
    const { browser, page, errors } = await openPage(js, state)
    try {
      const name = page.getByLabel(/Period name/)
      await name.waitFor()
      expect(await name.inputValue()).toBe('November 2026')
      await page.getByLabel(/Search accounts/).fill('savings')
      expect(await page.getByLabel(/Checking/).isVisible()).toBe(false)
      expect(await page.getByLabel(/Savings/).isVisible()).toBe(true)
      await page.getByLabel(/Search accounts/).fill('')
      await page.getByLabel(/End date/).fill('2026-11-20')
      expect(await name.inputValue()).toBe('2026-11-01 – 2026-11-20')
      await page.getByLabel(/Start date/).fill('2026-10-01')
      await page.getByLabel(/End date/).fill('2026-10-31')
      expect(await name.inputValue()).toBe('October 2026')
      expect(state.previewRequests).toBe(0)
      expect(errors).toEqual([])
    } finally { await browser.close() }
  })

  it('keeps following dates when editing a review whose name is the legacy YYYY-MM label', { timeout: 30_000 }, async () => {
    const js = await bundle(`
      import { createRoot } from 'react-dom/client'
      import { ReviewStartPanel } from '@/components/review/review-start-panel'
      const current = { id: 'r9', periodStart: '2026-11-01', periodEnd: '2026-11-30', periodLabel: '2026-11', accountIds: ['a1'] }
      createRoot(document.getElementById('root')).render(<ReviewStartPanel current={current} onSaved={() => {}} />)
    `)
    const state: RouteState = { posts: [], previewRequests: 0 }
    const { browser, page, errors } = await openPage(js, state)
    try {
      const name = page.getByLabel(/Period name/)
      await name.waitFor()
      expect(await name.inputValue()).toBe('2026-11')
      await page.getByLabel(/Start date/).fill('2026-10-01')
      expect(await name.inputValue()).toBe('2026-10-01 – 2026-11-30')
      await page.getByLabel(/End date/).fill('2026-10-31')
      expect(await name.inputValue()).toBe('October 2026')
      expect(state.previewRequests).toBe(0)
      expect(errors).toEqual([])
    } finally { await browser.close() }
  })

  it('keeps the checkbox beside a long account name at 375px, with name and hint wrapping in the next column', { timeout: 30_000 }, async () => {
    const js = await bundle(`
      import { createRoot } from 'react-dom/client'
      import { ScopeAccountList } from '@/components/review/scope-account-list'
      const accounts = [{ id: 'a1', name: 'Holiday Savings Pot With A Very Long Account Name' }]
      createRoot(document.getElementById('root')).render(
        <ScopeAccountList accounts={accounts} selectedIds={[]} onChange={() => {}} hints={{ a1: '3 bank records' }} />
      )
    `)
    const state: RouteState = { posts: [], previewRequests: 0 }
    const { browser, page, errors } = await openPage(js, state)
    try {
      const checkbox = page.getByRole('checkbox')
      await checkbox.waitFor()
      // This harness loads no Tailwind; supply the utility semantics the row
      // relies on so the geometry assertions measure the component's flex
      // structure (nowrap row, shrinkable column) rather than unstyled flow.
      await page.addStyleTag({ content: '.flex{display:flex;align-items:flex-start;gap:.5rem}.mt-1{margin-top:.25rem}.size-5{width:1.25rem;height:1.25rem}.shrink-0{flex-shrink:0}.min-w-0{min-width:0}.block{display:block}.break-words{overflow-wrap:break-word}.text-sm{font-size:.875rem}.space-y-0\\.5>*+*{margin-top:.125rem}' })
      const name = page.getByText('Holiday Savings Pot With A Very Long Account Name')
      const hint = page.getByText('3 bank records')
      const checkboxBox = await checkbox.boundingBox()
      const nameBox = await name.boundingBox()
      const hintBox = await hint.boundingBox()
      expect(checkboxBox).not.toBeNull()
      expect(nameBox).not.toBeNull()
      expect(hintBox).not.toBeNull()
      // Checkbox sits beside the name's first line, not on its own line above it.
      expect(checkboxBox!.x).toBeLessThan(nameBox!.x)
      expect(checkboxBox!.y).toBeGreaterThanOrEqual(nameBox!.y - 2)
      expect(checkboxBox!.y).toBeLessThan(nameBox!.y + nameBox!.height)
      // Name wraps within the column next to the checkbox, and the hint
      // follows it in that same column.
      expect(nameBox!.height).toBeGreaterThan(24)
      expect(hintBox!.x).toBeGreaterThanOrEqual(nameBox!.x - 1)
      expect(hintBox!.y).toBeGreaterThanOrEqual(nameBox!.y + nameBox!.height - 1)

      const widths = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, inner: window.innerWidth }))
      expect(widths.scroll).toBeLessThanOrEqual(widths.inner)
      expect(errors).toEqual([])
    } finally { await browser.close() }
  })
})
