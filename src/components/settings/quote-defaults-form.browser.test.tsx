import { build } from 'esbuild'
import { chromium } from 'playwright-core'
import { describe, expect, it } from 'vitest'

describe('quote defaults form in Chrome', () => {
  it('renders initial values and saves edits while pending without fetching preferences', { timeout: 30_000 }, async () => {
    const js = await build({ write: false, bundle: true, jsx: 'automatic', platform: 'browser',
      define: { 'process.env.NODE_ENV': '"production"' },
      banner: { js: 'var process = { env: { NODE_ENV: "production" } };' },
      stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
        import { createRoot } from 'react-dom/client'
        import { QuoteDefaultsForm } from '@/components/settings/quote-defaults-form'
        createRoot(document.getElementById('root')).render(<QuoteDefaultsForm initialValidityDays={45} initialTerms="Net 15" />)
      ` } })
    const browser = await chromium.launch({ channel: 'chrome' })
    let releasePost: () => void = () => {}
    try {
      const page = await browser.newPage({ viewport: { width: 375, height: 812 } })
      page.setDefaultTimeout(8000)
      const errors: Error[] = []
      page.on('pageerror', error => errors.push(error))
      const posts: Array<Record<string, unknown>> = []
      let preferenceGets = 0
      let notifyPostStarted: () => void = () => {}
      const postStarted = new Promise<void>(resolve => { notifyPostStarted = resolve })
      const postReleased = new Promise<void>(resolve => { releasePost = resolve })
      await page.route('**/*', async route => {
        const request = route.request()
        const path = new URL(request.url()).pathname
        if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<body><div id="root"></div></body>' })
        if (path === '/api/preferences' && request.method() === 'GET') {
          preferenceGets += 1
          return route.fulfill({ json: { data: null } })
        }
        if (path === '/api/preferences' && request.method() === 'POST') {
          posts.push(request.postDataJSON() as Record<string, unknown>)
          notifyPostStarted()
          await postReleased
          return route.fulfill({ json: { data: null } })
        }
        return route.fulfill({ json: { data: null } })
      })
      await page.goto('http://localhost/')
      await page.addScriptTag({ content: js.outputFiles[0].text })

      const form = page.locator('#quote-defaults')
      const validity = form.locator('input[type="number"]')
      const terms = form.locator('textarea')
      const saveButton = form.locator('button[type="button"]')
      await validity.waitFor()
      expect(await validity.inputValue()).toBe('45')
      expect(await terms.inputValue()).toBe('Net 15')
      expect(preferenceGets).toBe(0)

      await validity.fill('60')
      await terms.fill('Net 30')
      await saveButton.click()
      await postStarted
      await form.getByText('Saving…').waitFor()
      expect(posts).toEqual([{ quoteValidityDays: 60, quoteTerms: 'Net 30' }])
      expect(await validity.isDisabled()).toBe(true)
      expect(await terms.isDisabled()).toBe(true)
      expect(await saveButton.isDisabled()).toBe(true)

      releasePost()
      await page.getByText('Quote defaults saved!').waitFor()
      await form.getByText('Save', { exact: true }).waitFor()
      expect(await validity.isEnabled()).toBe(true)
      expect(await terms.isEnabled()).toBe(true)
      expect(await saveButton.isEnabled()).toBe(true)
      expect(preferenceGets).toBe(0)
      expect(errors).toEqual([])
    } finally {
      releasePost()
      await browser.close()
    }
  })
})
