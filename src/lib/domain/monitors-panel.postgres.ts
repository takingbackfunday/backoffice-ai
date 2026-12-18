import { build } from 'esbuild'
import { chromium } from 'playwright-core'
import { afterAll, afterEach, expect, it, vi } from 'vitest'
import { GET } from '@/app/api/monitors/route'
import { PATCH } from '@/app/api/monitors/[id]/route'
import { db, owner } from './postgres-fixture'
import { createMonitor, getMonitor, isMonitorEligible } from './proactive-monitors'

const session = vi.hoisted(() => ({ userId: '', sessionClaims: { metadata: { role: 'owner' } } }))
vi.mock('@clerk/nextjs/server', () => ({ auth: () => session }))
vi.mock('@/lib/prisma', async () => ({ prisma: (await import('./postgres-fixture')).db }))
afterAll(() => db.$disconnect())
afterEach(() => vi.unstubAllEnvs())

it('makes a snoozed monitor eligible immediately on Resume in Settings', async () => {
  vi.stubEnv('PROACTIVE_MONITORS_ENABLED', '1')
  const { userId } = await owner('personal')
  session.userId = userId
  const monitor = await createMonitor(db, userId, { type: 'REVIEW_CADENCE', config: { cadence: 'MONTHLY' } })
  const js = await build({ write: false, bundle: true, jsx: 'automatic', platform: 'browser',
    define: { 'process.env.NODE_ENV': '"production"' },
    stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
      import { createRoot } from 'react-dom/client'
      import { MonitorsPanel } from '@/components/settings/monitors-panel'
      createRoot(document.getElementById('root')).render(<MonitorsPanel />)
    ` } })
  const browser = await chromium.launch({ channel: 'chrome' })
  try {
    const page = await browser.newPage({ viewport: { width: 375, height: 812 } })
    page.setDefaultTimeout(5000)
    const errors: Error[] = []
    page.on('pageerror', error => errors.push(error))
    await page.route('**/*', async route => {
      const request = route.request()
      const path = new URL(request.url()).pathname
      if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<body><div id="root"></div></body>' })
      if (path !== '/api/monitors' && path !== `/api/monitors/${monitor.id}`) return route.abort()
      const req = new Request(request.url(), { method: request.method(), body: request.postData() })
      const response = request.method() === 'GET'
        ? await GET(req)
        : await PATCH(req, { params: Promise.resolve({ id: monitor.id }) })
      await route.fulfill({ status: response.status, json: await response.json() })
    })
    await page.goto('http://localhost/')
    await page.addScriptTag({ content: js.outputFiles[0].text })
    const actions = page.getByRole('button', { name: 'Actions for Review reminder' })
    await actions.click()
    await page.getByRole('menuitem', { name: 'Snooze 7 days' }).click()
    await page.getByText(/^Status: SNOOZED until /).waitFor()
    expect(isMonitorEligible(await getMonitor(db, userId, monitor.id))).toBe(false)

    await actions.click()
    await page.getByRole('menuitem', { name: 'Resume' }).click()
    await page.getByText(/^Status: ACTIVE/).waitFor()
    expect(errors).toEqual([])
    const resumed = await getMonitor(db, userId, monitor.id)
    expect(resumed).toMatchObject({ status: 'ACTIVE', snoozedUntil: null, lastEvaluatedAt: null, findings: [] })
    expect(isMonitorEligible(resumed)).toBe(true)
  } finally { await browser.close() }
})
