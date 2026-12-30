import { build } from 'esbuild'
import { chromium, type Route } from 'playwright-core'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { SaveAccountantHandoffForm } from './save-accountant-handoff-form'

const WARNING =
  'Unclassified workbook totals — not classified financial-statement figures, bank reconciliation, or statement tie-out (v2).'
const ACCOUNTS = [
  { id: 'acc-1', name: 'Checking' },
  { id: 'acc-2', name: 'Savings' },
]
const PREVIEW_HASH = 'preview-hash-123'
const PREVIEW = {
  previewHash: PREVIEW_HASH,
  rowCount: 42,
  nextRevision: 2,
  builderVersion: 'h2b-1',
  warnings: [WARNING, 'Extra preview warning.'],
  nonStatementWarning: WARNING,
  // Deliberately different from the submitted scope: the form must save the
  // exact scope it submitted to preview, not this serverechoed scope.
  scope: { dateFrom: '1999-01-01', dateTo: '1999-12-31', accountIds: ['other'] },
}
const SAVED = {
  id: 'snap-2',
  revision: 2,
  autoLabel: '2026-01-01 → 2026-12-31 · v2',
  label: 'Sent to CPA',
  scope: { dateFrom: '2026-01-01', dateTo: '2026-12-31', accountIds: ['acc-1', 'acc-2'] },
  rowCount: 42,
  builderVersion: 'h2b-1',
  createdAt: '2026-12-29T10:00:00.000Z',
}
const SUBMITTED_SCOPE = {
  dateFrom: '2026-01-01',
  dateTo: '2026-12-31',
  accountIds: ['acc-1', 'acc-2'],
}

type RouteState = { previewBodies: string[]; saveBodies: string[]; saveStatus: number }

async function handleRoute(route: Route, state: RouteState) {
  const request = route.request()
  const path = new URL(request.url()).pathname
  if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<body><div id="root"></div></body>' })
  if (path === '/api/finance/accountant-export/preview' && request.method() === 'POST') {
    state.previewBodies.push(request.postData() ?? '')
    return route.fulfill({ json: { data: PREVIEW } })
  }
  if (path === '/api/finance/accountant-export' && request.method() === 'POST') {
    state.saveBodies.push(request.postData() ?? '')
    if (state.saveStatus === 409) {
      return route.fulfill({
        status: 409,
        json: { data: null, error: 'Books changed since preview — refresh and try again.' },
      })
    }
    return route.fulfill({ status: 201, json: { data: SAVED } })
  }
  return route.fulfill({ json: { data: null } })
}

async function bundle(contents: string) {
  const js = await build({
    write: false,
    bundle: true,
    jsx: 'automatic',
    platform: 'browser',
    stdin: { resolveDir: process.cwd(), loader: 'tsx', contents },
    define: { 'process.env.NODE_ENV': '"production"' },
    banner: { js: 'var process = { env: { NODE_ENV: "production" } };' },
  })
  return js.outputFiles[0].text
}

function entry(accounts: Array<{ id: string; name: string }>) {
  return `
    import { createRoot } from 'react-dom/client'
    import { SaveAccountantHandoffForm } from '@/components/tax-hub/save-accountant-handoff-form'
    const w = window as unknown as { __savedHandoffs: unknown[] }
    w.__savedHandoffs = []
    createRoot(document.getElementById('root')).render(
      <SaveAccountantHandoffForm
        taxYear={2026}
        accounts={${JSON.stringify(accounts)}}
        onSaved={(saved) => { w.__savedHandoffs.push(saved) }}
      />,
    )
  `
}

async function openPage(accounts: Array<{ id: string; name: string }>, state: RouteState) {
  const js = await bundle(entry(accounts))
  const browser = await chromium.launch({ channel: 'chrome' })
  const page = await browser.newPage()
  page.setDefaultTimeout(8000)
  const errors: Error[] = []
  page.on('pageerror', (error) => errors.push(error))
  await page.route('**/*', (route) => handleRoute(route, state))
  await page.goto('http://localhost/')
  await page.addScriptTag({ content: js })
  return { browser, page, errors }
}

async function waitUntil(fn: () => Promise<boolean>) {
  const deadline = Date.now() + 8000
  while (Date.now() < deadline) {
    try {
      if (await fn()) return
    } catch {
      // keep polling
    }
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  throw new Error('Timed out waiting for condition')
}

async function preview(page: Awaited<ReturnType<typeof openPage>>['page']) {
  await page.getByRole('button', { name: 'Preview handoff' }).click()
  await page.getByRole('button', { name: 'Save version' }).waitFor()
}

describe('SaveAccountantHandoffForm (static)', () => {
  it('renders no delete/edit/diff affordance and no nested form', () => {
    const html = renderToStaticMarkup(
      <SaveAccountantHandoffForm taxYear={2026} accounts={ACCOUNTS} onSaved={() => {}} />,
    )
    expect(html).toContain('Preview handoff')
    expect(html).not.toContain('<form')
    expect(html).not.toContain('Delete')
    expect(html).not.toContain('Edit')
    expect(html).not.toContain('Diff')
  })

  it('disables Preview when there are no accounts', () => {
    const html = renderToStaticMarkup(
      <SaveAccountantHandoffForm taxYear={2026} accounts={[]} onSaved={() => {}} />,
    )
    expect(html).toContain('No accounts available')
    expect(html).toMatch(/<button[^>]*disabled/)
  })
})

describe('SaveAccountantHandoffForm (in Chrome)', () => {
  it('preview success displays revision, row count, builder version, and warnings; changing scope clears it', { timeout: 30_000 }, async () => {
    const state: RouteState = { previewBodies: [], saveBodies: [], saveStatus: 201 }
    const { browser, page, errors } = await openPage(ACCOUNTS, state)
    try {
      await preview(page)
      await page.getByText('v2', { exact: true }).waitFor()
      expect(await page.getByText('42 rows').isVisible()).toBe(true)
      expect(await page.getByText('Builder h2b-1').isVisible()).toBe(true)
      expect(await page.getByText(WARNING).isVisible()).toBe(true)
      expect(await page.getByText('Extra preview warning.').isVisible()).toBe(true)
      expect(JSON.parse(state.previewBodies[0])).toEqual(SUBMITTED_SCOPE)

      const buttonTexts = await page.getByRole('button').allTextContents()
      expect(buttonTexts.join(' ')).not.toMatch(/delete|edit|diff/i)

      await page.getByLabel(/Date from/).fill('2026-02-01')
      expect(await page.getByRole('button', { name: 'Save version' }).count()).toBe(0)
      expect(await page.getByText('42 rows').count()).toBe(0)
      expect(errors).toEqual([])
    } finally {
      await browser.close()
    }
  })

  it('save success sends the exact expectedPreviewHash and trimmed label, clears preview, and calls onSaved', { timeout: 30_000 }, async () => {
    const state: RouteState = { previewBodies: [], saveBodies: [], saveStatus: 201 }
    const { browser, page, errors } = await openPage(ACCOUNTS, state)
    try {
      await preview(page)
      await page.getByPlaceholder('Optional label (e.g. Sent to CPA)').fill('  Sent to CPA  ')
      await page.getByRole('button', { name: 'Save version' }).click()
      await waitUntil(async () => state.saveBodies.length === 1)

      expect(JSON.parse(state.saveBodies[0])).toEqual({
        scope: SUBMITTED_SCOPE,
        expectedPreviewHash: PREVIEW_HASH,
        label: 'Sent to CPA',
      })
      await page.getByText(/Saved 2026-01-01 → 2026-12-31 · v2/).waitFor()
      expect(await page.getByRole('button', { name: 'Save version' }).count()).toBe(0)
      expect(await page.getByPlaceholder('Optional label (e.g. Sent to CPA)').count()).toBe(0)
      expect(await page.getByText('42 rows').count()).toBe(0)

      const saved = await page.evaluate(
        () => (window as unknown as { __savedHandoffs: unknown[] }).__savedHandoffs,
      )
      expect(saved).toEqual([SAVED])
      expect(errors).toEqual([])
    } finally {
      await browser.close()
    }
  })

  it('save 409 clears the stale preview, shows a refresh prompt, does not call onSaved, and does not auto-retry', { timeout: 30_000 }, async () => {
    const state: RouteState = { previewBodies: [], saveBodies: [], saveStatus: 409 }
    const { browser, page, errors } = await openPage(ACCOUNTS, state)
    try {
      await preview(page)
      await page.getByRole('button', { name: 'Save version' }).click()

      const alert = page.getByRole('alert')
      await alert.waitFor()
      expect((await alert.textContent())?.toLowerCase()).toContain('refresh')
      expect(await page.getByRole('button', { name: 'Save version' }).count()).toBe(0)
      expect(await page.getByText('42 rows').count()).toBe(0)

      const saved = await page.evaluate(
        () => (window as unknown as { __savedHandoffs: unknown[] }).__savedHandoffs,
      )
      expect(saved).toEqual([])

      await page.waitForTimeout(400)
      expect(state.saveBodies).toHaveLength(1)
      expect(state.previewBodies).toHaveLength(1)
      expect(errors).toEqual([])
    } finally {
      await browser.close()
    }
  })

  it('empty accounts disables the Preview button', { timeout: 30_000 }, async () => {
    const state: RouteState = { previewBodies: [], saveBodies: [], saveStatus: 201 }
    const { browser, page, errors } = await openPage([], state)
    try {
      await page.getByText(/No accounts available/).waitFor()
      expect(await page.getByRole('button', { name: 'Preview handoff' }).isDisabled()).toBe(true)
      expect(state.previewBodies).toEqual([])
      expect(errors).toEqual([])
    } finally {
      await browser.close()
    }
  })
})
