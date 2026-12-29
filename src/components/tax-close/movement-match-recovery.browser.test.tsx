import { build } from 'esbuild'
import { chromium } from 'playwright-core'
import { describe, expect, it } from 'vitest'

const revision = '2025-01-12T00:00:00.000Z'
const leg = (over: Record<string, unknown> = {}) => ({
  transactionId: 'tx-leg', accountId: 'acct-1', accountName: 'Checking', accountReference: '4321',
  date: '2025-01-10', description: 'Transfer', amountCents: -50_000, currency: 'USD', ...over,
})
const saved = {
  closeId: 'close-1', closeUpdatedAt: revision, editable: true, lockedThroughDate: null,
  matches: [{
    id: 'match-secret-id', kind: 'TRANSFER', matchedCents: 50_000, remainderCents: 0, createdAt: revision,
    fromLeg: leg(),
    toLeg: leg({
      transactionId: 'tx-in', accountId: 'acct-2', accountName: 'Savings', accountReference: '9876',
      date: '2025-01-12', description: 'Transfer from checking', amountCents: 50_000,
    }),
  }],
}

async function bundleRecovery() {
  return build({
    write: false, bundle: true, jsx: 'automatic', platform: 'browser',
    define: { 'process.env.NODE_ENV': '"production"' },
    banner: { js: 'var process = { env: { NODE_ENV: "production" } };' },
    stdin: {
      resolveDir: process.cwd(), loader: 'tsx',
      contents: `
        import { createRoot } from 'react-dom/client'
        import { MovementMatchRecovery } from '@/components/tax-close/movement-match-recovery'
        window.changed = 0
        createRoot(document.getElementById('root')).render(
          <MovementMatchRecovery closeId="close-1" onChanged={() => { window.changed += 1 }} />
        )
      `,
    },
  })
}

describe('movement match recovery in Chrome', () => {
  it('removes a saved match with the reviewed revision, reloads, and enables editing recovery', { timeout: 30_000 }, async () => {
    const js = await bundleRecovery()
    const browser = await chromium.launch({ channel: 'chrome' })
    try {
      const page = await browser.newPage()
      page.setDefaultTimeout(8000)
      const errors: Error[] = []
      const unexpected: string[] = []
      const deletes: unknown[] = []
      let gets = 0
      let view = saved
      let dialog = ''
      page.on('pageerror', error => errors.push(error))
      page.on('dialog', async prompt => { dialog = prompt.message(); await prompt.accept() })

      await page.route('**/*', async route => {
        const request = route.request()
        const url = new URL(request.url())
        if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<body><div id="root"></div></body>' })
        if (url.pathname === '/api/finance/tax-close/close-1/movements' && request.method() === 'GET') {
          gets += 1
          return route.fulfill({ json: { data: view, error: null } })
        }
        if (url.pathname === '/api/finance/tax-close/close-1/movements/match-secret-id' && request.method() === 'DELETE') {
          deletes.push(request.postDataJSON())
          view = { ...view, matches: [] }
          return route.fulfill({ json: { data: { matchId: 'match-secret-id', closeId: 'close-1', deleted: true, closeUpdatedAt: revision }, error: null } })
        }
        unexpected.push(`${request.method()} ${url.pathname}`)
        return route.fulfill({ status: 404, json: { data: null, error: 'Not found' } })
      })

      await page.goto('http://localhost/')
      await page.addScriptTag({ content: js.outputFiles[0].text })
      const button = page.getByRole('button', { name: 'Unmatch' })
      await button.waitFor()
      const text = await page.locator('section').innerText()
      expect(text).toContain('Checking')
      expect(text).toContain('Savings')
      expect(text).not.toContain('match-secret-id')

      await button.click()
      await page.getByText('Match removed. Both entries can be edited again.').waitFor()
      expect(await page.getByText('No saved transfer or card-settlement matches in this close.').count()).toBe(1)
      expect(await page.getByRole('button', { name: 'Unmatch' }).count()).toBe(0)
      expect(dialog).toContain('Remove this saved transfer match of 500.00 USD between Checking and Savings?')
      expect(deletes).toEqual([{ expectedUpdatedAt: revision }])
      expect(gets).toBe(2)
      expect(await page.evaluate(() => (window as unknown as { changed: number }).changed)).toBe(1)
      expect(unexpected).toEqual([])
      expect(errors).toEqual([])
    } finally {
      await browser.close()
    }
  })

  it('shows finalized guidance and drops the action after a refused unmatch reloads the close state', { timeout: 30_000 }, async () => {
    const js = await bundleRecovery()
    const browser = await chromium.launch({ channel: 'chrome' })
    try {
      const page = await browser.newPage()
      page.setDefaultTimeout(8000)
      const errors: Error[] = []
      let gets = 0
      let view = saved
      page.on('pageerror', error => errors.push(error))
      page.on('dialog', async prompt => { await prompt.accept() })

      await page.route('**/*', async route => {
        const request = route.request()
        const url = new URL(request.url())
        if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<body><div id="root"></div></body>' })
        if (url.pathname === '/api/finance/tax-close/close-1/movements' && request.method() === 'GET') {
          gets += 1
          if (gets > 1) view = { ...view, editable: false }
          return route.fulfill({ json: { data: view, error: null } })
        }
        if (url.pathname === '/api/finance/tax-close/close-1/movements/match-secret-id' && request.method() === 'DELETE') {
          return route.fulfill({ status: 409, json: { data: null, error: 'This close is finalized and cannot be edited.' } })
        }
        return route.fulfill({ status: 404, json: { data: null, error: 'Not found' } })
      })

      await page.goto('http://localhost/')
      await page.addScriptTag({ content: js.outputFiles[0].text })
      await page.getByRole('button', { name: 'Unmatch' }).click()
      await page.getByText('This close is finalized. Saved matches cannot be removed.').waitFor()
      expect(await page.getByRole('alert').innerText()).toContain('This close is finalized and cannot be edited.')
      expect(await page.getByRole('button', { name: 'Unmatch' }).count()).toBe(0)
      expect(gets).toBe(2)
      expect(errors).toEqual([])
    } finally {
      await browser.close()
    }
  })
})
