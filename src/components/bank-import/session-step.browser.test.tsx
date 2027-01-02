import { build } from 'esbuild'
import { chromium, type Browser, type Page } from 'playwright-core'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import type { SessionSnapshot } from './hooks/use-bank-import-session'

const base = '/api/bank-import/sessions/session_test'
const viewerUrl = 'https://live.browser-use.com/?wss=wss%3A%2F%2Fbrowser.eu.browser-use.com%2Ftest'
const fragmentViewer = 'https://live.browser-use.com/#wss=https%3A%2F%2Fexample.test%2F%3Ftoken%3Dprivate-marker'
const success = { json: { data: { url: viewerUrl } } }
const failure = { status: 503, json: { error: 'private-marker' } }
const login: SessionSnapshot = {
  id: 'session_test', status: 'AWAITING_LOGIN', needsUserReason: 'login',
  bankKey: 'test', bankName: 'Synthetic Bank', accountId: 'test', accountName: 'Checking',
  dateFrom: '2026-12-01', dateTo: '2026-12-31', errorCode: null, errorMessage: null,
  hasLiveView: true, artifacts: [], createdAt: '2027-01-02T10:00:00.000Z',
  startedAt: '2027-01-02T10:00:01.000Z', capturedAt: null, updatedAt: '2027-01-02T10:00:03.000Z',
}
const starting: SessionSnapshot = { ...login, status: 'STARTING', hasLiveView: false, updatedAt: login.startedAt! }
const cancelled: SessionSnapshot = { ...login, status: 'CANCELLED', hasLiveView: false, updatedAt: '2027-01-02T10:00:05.000Z' }

let browser: Browser
let bundle: string
let page: Page
let errors: Error[]

beforeAll(async () => {
  const result = await build({
    write: false, bundle: true, jsx: 'automatic', platform: 'browser',
    define: { 'process.env.NODE_ENV': '"production"' },
    plugins: [{
      name: 'stub-router',
      setup(api) {
        api.onResolve({ filter: /^next\/navigation$/ }, args => ({ path: args.path, namespace: 'router' }))
        api.onLoad({ filter: /.*/, namespace: 'router' }, () => ({ contents: 'export const useRouter = () => ({ push() {} })' }))
      },
    }],
    stdin: {
      resolveDir: process.cwd(), loader: 'tsx',
      contents: `
        import { createRoot } from 'react-dom/client'
        import { SessionStep } from '@/components/bank-import/session-step'
        window.EventSource = class {
          constructor() {
            window.emitSnapshot = session => this.onmessage({ data: JSON.stringify({ type: 'snapshot', session }) })
          }
          close() {}
        }
        createRoot(document.getElementById('root')).render(
          <SessionStep id="${login.id}" onClose={() => {}} onRetry={() => {}} />
        )
      `,
    },
  })
  bundle = result.outputFiles[0].text
  browser = await chromium.launch({ channel: 'chrome' })
})

afterEach(async () => {
  await page.close()
  expect(errors).toEqual([])
})
afterAll(async () => { await browser?.close() })

type Reply = { status?: number; json: unknown } | 'hang'

// All network traffic, including the standalone iframe, is intercepted.
async function openSession(viewer: (attempt: number) => Reply, session: (attempt: number) => SessionSnapshot | 'hang' | 'unauthorized' = () => login) {
  page = await browser.newPage()
  errors = []
  page.on('pageerror', error => errors.push(error))
  await page.clock.install()
  const log = { sessions: 0, views: 0, unexpected: [] as string[] }
  await page.route('**/*', async route => {
    const request = route.request()
    const url = new URL(request.url())
    if (request.method() === 'GET') {
      if (url.href === viewerUrl || url.href === 'https://live.browser-use.com/') {
        return route.fulfill({ contentType: 'text/html', body: 'synthetic viewer' })
      }
      if (url.origin === 'http://localhost') {
        if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' })
        if (url.pathname === base) {
          const data = session(++log.sessions)
          if (data === 'unauthorized') return route.fulfill({ status: 401, json: { error: 'private-marker' } })
          if (data !== 'hang') return route.fulfill({ json: { data } })
          return
        }
        if (url.pathname === `${base}/live-view`) {
          const reply = viewer(++log.views)
          if (reply !== 'hang') return route.fulfill(reply)
          return
        }
      }
    }
    log.unexpected.push(`${request.method()} ${url.pathname}`)
    return route.abort()
  })
  await page.goto('http://localhost/')
  await page.addScriptTag({ content: bundle })
  await expect.poll(() => log.sessions).toBe(1)
  return log
}

async function emit(session: SessionSnapshot) {
  await page.evaluate(snapshot => {
    (window as unknown as { emitSnapshot: (s: SessionSnapshot) => void }).emitSnapshot(snapshot)
  }, session)
}

const frame = () => page.locator('iframe[title="Bank browser"]')
const reconnect = () => page.getByRole('button', { name: 'Reconnect viewer' })

describe('bank import viewer', { timeout: 15_000 }, () => {
  it('loads the EU viewer with the signed fragment intact and absent from the HTTP request', async () => {
    const log = await openSession(() => ({ json: { data: { url: fragmentViewer } } }))
    expect(await frame().getAttribute('src')).toBe(fragmentViewer)
    await page.frameLocator('iframe[title="Bank browser"]').getByText('synthetic viewer').waitFor()
    expect(await page.locator('body').innerText()).not.toContain('private-marker')
    expect(log.views).toBe(1)
    expect(log.unexpected).toEqual([])
  })

  it.each(['503', 'timeout'])('recovers after a viewer %s', async reason => {
    const log = await openSession(n => n > 1 ? success : reason === '503' ? failure : 'hang')
    await expect.poll(() => log.views).toBe(1)
    if (reason === 'timeout') await page.clock.fastForward(7_100)
    await page.getByText(/attempt 2 of 3/).waitFor()
    await page.clock.fastForward(800)
    expect(await frame().getAttribute('src')).toBe(viewerUrl)
    expect(log.views).toBe(2)
    expect(await page.locator('body').innerText()).not.toContain('private-marker')
  })

  it('stops after three failures and reconnects with only GETs for this session', async () => {
    const log = await openSession(n => n <= 3 ? failure : success)
    await reconnect().waitFor()
    expect(log.views).toBe(3)
    expect(await page.getByRole('alert').innerText()).toContain('Could not connect')
    expect(await page.locator('body').innerText()).not.toContain('private-marker')
    await reconnect().click()
    await frame().waitFor()
    expect(await page.getByRole('alert').count()).toBe(0)
    expect(log.views).toBe(4)
    expect(log.unexpected).toEqual([])
  })

  it('reports a permanent viewer failure without echoing the response or retrying', async () => {
    const log = await openSession(() => ({ status: 409, json: { error: 'private-marker', meta: { code: 'VIEWER_UNREADABLE' } } }))
    expect(await page.getByRole('alert').innerText()).toContain('could not open the secure viewer')
    await page.clock.fastForward(5_000)
    expect(log.views).toBe(1)
    expect(await page.locator('body').innerText()).not.toContain('private-marker')
  })

  it.each(['ready', 'pending'])('removes the %s viewer on cancellation and ignores late sign-in snapshots', async state => {
    const log = await openSession(() => state === 'ready' ? success : 'hang')
    await expect.poll(() => log.views).toBe(1)
    if (state === 'ready') await frame().waitFor()
    await emit(cancelled)
    await page.getByText('Cancelled', { exact: true }).waitFor()
    await emit(login)
    await page.clock.fastForward(15_000)
    expect(await frame().count()).toBe(0)
    expect(await reconnect().count()).toBe(0)
    expect(await page.getByText(/Starting secure bank browser|Connecting to the bank browser/).count()).toBe(0)
    expect(log.views).toBe(1)
    expect(log.sessions).toBe(1)
  })

  it('keeps the sign-in viewer when a pending initial GET is superseded and an older update arrives', async () => {
    const log = await openSession(() => success, () => 'hang')
    await emit(login)
    await frame().waitFor()
    await emit(starting)
    await page.clock.fastForward(8_100)
    expect(await frame().count()).toBe(1)
    expect(await page.getByRole('alert').count()).toBe(0)
    expect(log.views).toBe(1)
  })

  it('finds the viewer via a fresh status GET when the event stream stays silent', async () => {
    const log = await openSession(() => success, n => n === 1 ? starting : login)
    await page.getByText('Starting a secure browser…').waitFor()
    expect(log.views).toBe(0)
    await page.clock.fastForward(10_100)
    await frame().waitFor()
    expect(log.sessions).toBe(2)
    expect(log.views).toBe(1)
  })

  it('removes the iframe and stops checking a session that has lost access', async () => {
    const log = await openSession(() => success, n => n === 1 ? login : 'unauthorized')
    await frame().waitFor()
    await page.clock.fastForward(10_100)
    expect(await page.getByRole('alert').innerText()).toContain('Backoffice sign-in')
    expect(await frame().count()).toBe(0)
    await page.clock.fastForward(15_000)
    expect(log.sessions).toBe(2)
    expect(log.views).toBe(1)
  })
})
