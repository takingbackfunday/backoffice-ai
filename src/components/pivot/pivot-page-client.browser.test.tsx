import { build, type Plugin } from 'esbuild'
import { chromium } from 'playwright-core'
import { describe, expect, it } from 'vitest'

const nextLinkStub: Plugin = {
  name: 'next-link-stub',
  setup(builder) {
    builder.onResolve({ filter: /^next\/link$/ }, () => ({ path: 'next-link', namespace: 'next-link-stub' }))
    builder.onLoad({ filter: /.*/, namespace: 'next-link-stub' }, () => ({
      resolveDir: process.cwd(),
      loader: 'tsx',
      contents: `
        export default function Link({ href, children, ...props }) {
          return <a href={href} {...props}>{children}</a>
        }
      `,
    }))
  },
}

const row = {
  id: 'tx-1', date: '2026-12-01', month: 'Dec 2026', quarter: 'Q4 2026', year: '2026',
  dayOfWeek: 'Tuesday', category: 'General', categoryGroup: 'Expenses', taxType: 'None',
  payee: 'Coffee Shop', account: 'Checking', accountType: 'Bank', project: 'Project A',
  projectType: 'CLIENT', type: 'Expense', description: 'Coffee', amount: 12.5, tags: [],
}

async function bundlePivotPage() {
  return build({ write: false, bundle: true, jsx: 'automatic', platform: 'browser',
    define: { 'process.env.NODE_ENV': '"production"' },
    banner: { js: 'var process = { env: { NODE_ENV: "production" } };' },
    plugins: [nextLinkStub],
    stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
      import { createRoot } from 'react-dom/client'
      import { PivotPageClient } from '@/components/pivot/pivot-page-client'
      import { useCurrencyStore } from '@/stores/currency-store'
      useCurrencyStore.setState({ currency: 'USD', hydrated: true })
      createRoot(document.getElementById('root')).render(<PivotPageClient />)
    ` } })
}

describe('pivot preferences hydration races in Chrome', () => {
  it('keeps and posts a user aggregation edit when delayed preferences conflict', { timeout: 30_000 }, async () => {
    const js = await bundlePivotPage()
    const browser = await chromium.launch({ channel: 'chrome' })
    let releasePreferences: () => void = () => {}
    try {
      const page = await browser.newPage({ viewport: { width: 1280, height: 900 } })
      page.setDefaultTimeout(8000)
      const errors: Error[] = []
      page.on('pageerror', error => errors.push(error))
      const posts: Array<{ pivotConfig: { aggregation: string } }> = []
      let notifyPreferencesStarted: () => void = () => {}
      let notifyPostStarted: () => void = () => {}
      const preferencesStarted = new Promise<void>(resolve => { notifyPreferencesStarted = resolve })
      const postStarted = new Promise<void>(resolve => { notifyPostStarted = resolve })
      const preferencesReleased = new Promise<void>(resolve => { releasePreferences = resolve })

      await page.route('**/*', async route => {
        const request = route.request()
        const path = new URL(request.url()).pathname
        if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<body><div id="root"></div></body>' })
        if (path === '/api/pivot' && request.method() === 'GET') {
          return route.fulfill({ json: { data: [row] } })
        }
        if (path === '/api/preferences' && request.method() === 'GET') {
          notifyPreferencesStarted()
          await preferencesReleased
          return route.fulfill({ json: { data: { pivotConfig: { aggregation: 'avg' } } } })
        }
        if (path === '/api/preferences' && request.method() === 'POST') {
          posts.push(request.postDataJSON() as { pivotConfig: { aggregation: string } })
          notifyPostStarted()
          return route.fulfill({ json: { data: null } })
        }
        return route.fulfill({ json: { data: null } })
      })

      await page.goto('http://localhost/')
      await page.addScriptTag({ content: js.outputFiles[0].text })
      const aggregation = page.locator('select:has(option[value="count"])')
      await aggregation.waitFor()
      await preferencesStarted
      expect(await aggregation.inputValue()).toBe('sum')

      await aggregation.selectOption('count')
      expect(await aggregation.inputValue()).toBe('count')
      releasePreferences()
      await postStarted

      expect(await aggregation.inputValue()).toBe('count')
      expect(posts).toHaveLength(1)
      expect(posts[0].pivotConfig.aggregation).toBe('count')
      expect(errors).toEqual([])
    } finally {
      releasePreferences()
      await browser.close()
    }
  })

  it('posts an aggregation edit made before an empty failed preferences response', { timeout: 30_000 }, async () => {
    const js = await bundlePivotPage()
    const browser = await chromium.launch({ channel: 'chrome' })
    let releasePreferences: () => void = () => {}
    try {
      const page = await browser.newPage({ viewport: { width: 1280, height: 900 } })
      page.setDefaultTimeout(8000)
      const errors: Error[] = []
      page.on('pageerror', error => errors.push(error))
      const posts: Array<{ pivotConfig: { aggregation: string } }> = []
      let notifyPreferencesStarted: () => void = () => {}
      let notifyPostStarted: () => void = () => {}
      const preferencesStarted = new Promise<void>(resolve => { notifyPreferencesStarted = resolve })
      const postStarted = new Promise<void>(resolve => { notifyPostStarted = resolve })
      const preferencesReleased = new Promise<void>(resolve => { releasePreferences = resolve })

      await page.route('**/*', async route => {
        const request = route.request()
        const path = new URL(request.url()).pathname
        if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<body><div id="root"></div></body>' })
        if (path === '/api/pivot' && request.method() === 'GET') {
          return route.fulfill({ json: { data: [row] } })
        }
        if (path === '/api/preferences' && request.method() === 'GET') {
          notifyPreferencesStarted()
          await preferencesReleased
          return route.fulfill({ status: 500, contentType: 'text/plain', body: '' })
        }
        if (path === '/api/preferences' && request.method() === 'POST') {
          posts.push(request.postDataJSON() as { pivotConfig: { aggregation: string } })
          notifyPostStarted()
          return route.fulfill({ json: { data: null } })
        }
        return route.fulfill({ json: { data: null } })
      })

      await page.goto('http://localhost/')
      await page.addScriptTag({ content: js.outputFiles[0].text })
      const aggregation = page.locator('select:has(option[value="count"])')
      await aggregation.waitFor()
      await preferencesStarted

      await aggregation.selectOption('count')
      releasePreferences()
      await postStarted

      expect(await aggregation.inputValue()).toBe('count')
      expect(posts).toHaveLength(1)
      expect(posts[0].pivotConfig.aggregation).toBe('count')
      expect(errors).toEqual([])
    } finally {
      releasePreferences()
      await browser.close()
    }
  })
})
