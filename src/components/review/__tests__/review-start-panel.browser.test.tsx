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

const listPayload = {
  accounts: [{ id: 'a1', name: 'Checking', currency: 'USD' }],
  reviews: [
    {
      id: 'r-old', periodStart: '2026-10-01', periodEnd: '2026-10-31', periodLabel: 'October 2026',
      accountIds: ['a1'], status: 'COMPLETED', completedAt: '2026-11-05T12:00:00.000Z', updatedAt: '2026-11-05T12:00:00.000Z',
    },
    {
      id: 'r-open', periodStart: '2026-09-01', periodEnd: '2026-09-30', periodLabel: 'September 2026',
      accountIds: ['a1'], status: 'COMPLETED_WITH_OPEN_ITEMS', completedAt: null, updatedAt: '2026-10-02T12:00:00.000Z',
    },
  ],
  suggested: { periodStart: '2026-12-01', periodEnd: '2026-12-31', periodLabel: generatedPeriodLabel('2026-12-01', '2026-12-31'), accountIds: ['a1'] },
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

describe('review start panel in Chrome', () => {
  it('shows last reviewed for completed saved reviews and follows dates in a new review name', { timeout: 30_000 }, async () => {
    const js = await bundle(`
      import { createRoot } from 'react-dom/client'
      import { ReviewStartPanel } from '@/components/review/review-start-panel'
      createRoot(document.getElementById('root')).render(<ReviewStartPanel />)
    `)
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
        if (path === '/api/reviews' && request.method() === 'GET') return route.fulfill({ json: { data: listPayload } })
        return route.fulfill({ json: { data: null } })
      })
      await page.goto('http://localhost/')
      await page.addScriptTag({ content: js })
      await page.getByRole('heading', { name: 'Saved reviews' }).waitFor()
      const finished = page.getByRole('link').filter({ hasText: 'October 2026' })
      expect(await finished.textContent()).toContain('Last reviewed 2026-11-05')
      expect(await finished.textContent()).not.toContain('Finished')
      const openLink = page.getByRole('link').filter({ hasText: 'September 2026' })
      expect(await openLink.textContent()).toContain('Finished with open items')

      const name = page.getByLabel(/Period name/)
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
        if (path === '/api/reviews' && request.method() === 'GET') return route.fulfill({ json: { data: listPayload } })
        return route.fulfill({ json: { data: null } })
      })
      await page.goto('http://localhost/')
      await page.addScriptTag({ content: js })
      const name = page.getByLabel(/Period name/)
      await name.waitFor()
      expect(await name.inputValue()).toBe('November 2026')
      await page.getByLabel(/End date/).fill('2026-11-20')
      expect(await name.inputValue()).toBe('2026-11-01 – 2026-11-20')
      await page.getByLabel(/Start date/).fill('2026-10-01')
      await page.getByLabel(/End date/).fill('2026-10-31')
      expect(await name.inputValue()).toBe('October 2026')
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
        if (path === '/api/reviews' && request.method() === 'GET') return route.fulfill({ json: { data: listPayload } })
        return route.fulfill({ json: { data: null } })
      })
      await page.goto('http://localhost/')
      await page.addScriptTag({ content: js })
      const name = page.getByLabel(/Period name/)
      await name.waitFor()
      expect(await name.inputValue()).toBe('2026-11')
      await page.getByLabel(/Start date/).fill('2026-10-01')
      expect(await name.inputValue()).toBe('2026-10-01 – 2026-11-30')
      await page.getByLabel(/End date/).fill('2026-10-31')
      expect(await name.inputValue()).toBe('October 2026')
      expect(errors).toEqual([])
    } finally { await browser.close() }
  })
})
