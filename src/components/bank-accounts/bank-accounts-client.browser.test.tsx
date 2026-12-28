import { build, type Plugin } from 'esbuild'
import { chromium } from 'playwright-core'
import { describe, expect, it } from 'vitest'

const T1 = '2026-12-18T10:00:00.000Z'
const T1R = '2026-12-18T10:30:00.000Z'
const T1B = '2026-12-18T11:00:00.000Z'
const T1C = '2026-12-18T12:00:00.000Z'
const T2 = '2026-12-18T13:00:00.000Z'
const T3 = '2026-12-18T14:00:00.000Z'
const T_ARCHIVED = '2026-01-05T09:00:00.000Z'

function account(overrides: Record<string, unknown>) {
  return {
    type: 'CHECKING',
    currency: 'USD',
    lastImportAt: null,
    archivedAt: null,
    createdAt: T1,
    institution: { name: 'Chase' },
    ...overrides,
  }
}

// Two lookalike "Checking" accounts (one archived) plus a deletable mistake.
const ACCOUNTS = [
  account({ id: 'acc-1', name: 'Checking', updatedAt: T1 }),
  account({
    id: 'acc-2',
    name: 'Checking',
    type: 'SAVINGS',
    currency: 'EUR',
    archivedAt: T_ARCHIVED,
    updatedAt: T2,
    institution: { name: 'Example Bank' },
  }),
  account({ id: 'acc-3', name: 'Mistake', updatedAt: T3 }),
]

// BankAccountsClient uses next/navigation + next/link (via OnboardingBanner); stub both.
const stubNext: Plugin = {
  name: 'stub-next',
  setup(buildApi) {
    buildApi.onResolve({ filter: /^next\/(navigation|link)$/ }, (args) => ({ path: args.path, namespace: 'stub-next' }))
    buildApi.onLoad({ filter: /.*/, namespace: 'stub-next' }, (args) => ({
      contents:
        args.path === 'next/navigation'
          ? `export const useRouter = () => ({ push: () => {}, refresh: () => { window.__refreshes = (window.__refreshes || 0) + 1 } })`
          : `import React from 'react'\nexport default function Link(props) { const href = typeof props.href === 'string' ? props.href : '#'; const { href: _ignored, ...rest } = props; return <a href={href} {...rest}>{props.children}</a> }`,
      loader: 'jsx',
      resolveDir: process.cwd(),
    }))
  },
}

async function bundleClient() {
  const js = await build({
    write: false,
    bundle: true,
    jsx: 'automatic',
    platform: 'browser',
    define: { 'process.env.NODE_ENV': '"production"' },
    banner: { js: 'var process = { env: { NODE_ENV: "production" } };' },
    plugins: [stubNext],
    stdin: {
      resolveDir: process.cwd(),
      loader: 'tsx',
      contents: `
        import { createRoot } from 'react-dom/client'
        import { BankAccountsClient } from '@/components/bank-accounts/bank-accounts-client'
        createRoot(document.getElementById('root')).render(
          <BankAccountsClient accounts={${JSON.stringify(ACCOUNTS)}} onboarding={false} bankImportEnabled={false} renderToken="harness-token" />
        )
      `,
    },
  })
  return js.outputFiles?.[0]?.text ?? ''
}

interface ApiLog {
  patches: Array<{ id: string; body: Record<string, unknown> }>
  deletes: string[]
  gets: string[]
}

type Handlers = {
  getDelayMs?: number
  onGetImpact: (id: string, getCount: number) => { status?: number; body: unknown }
  onPatch: (id: string, body: Record<string, unknown>) => { status?: number; body: unknown }
  onDelete: (id: string, url: string, deleteCount: number) => { status?: number; body?: unknown }
}

async function openPage(handlers: Handlers) {
  const browser = await chromium.launch({ channel: 'chrome' })
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } })
  page.setDefaultTimeout(8000)
  const errors: Error[] = []
  page.on('pageerror', (error) => errors.push(error))
  const log: ApiLog = { patches: [], deletes: [], gets: [] }
  const getCounts = new Map<string, number>()
  const deleteCounts = new Map<string, number>()

  await page.route('**/*', async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    const path = url.pathname
    if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<body><div id="root"></div>' })
    const accountMatch = path.match(/^\/api\/accounts\/([\w-]+)$/)
    if (accountMatch) {
      const id = accountMatch[1]
      if (request.method() === 'GET') {
        if (handlers.getDelayMs) await new Promise((resolve) => setTimeout(resolve, handlers.getDelayMs))
        log.gets.push(id)
        const count = (getCounts.get(id) ?? 0) + 1
        getCounts.set(id, count)
        const result = handlers.onGetImpact(id, count)
        return route.fulfill({ status: result.status ?? 200, json: result.body })
      }
      if (request.method() === 'PATCH') {
        const body = request.postDataJSON() as Record<string, unknown>
        log.patches.push({ id, body })
        const result = handlers.onPatch(id, body)
        return route.fulfill({ status: result.status ?? 200, json: result.body })
      }
      if (request.method() === 'DELETE') {
        log.deletes.push(request.url())
        const count = (deleteCounts.get(id) ?? 0) + 1
        deleteCounts.set(id, count)
        const result = handlers.onDelete(id, request.url(), count)
        if (result.status === 204) return route.fulfill({ status: 204 })
        return route.fulfill({ status: result.status ?? 200, json: result.body ?? {} })
      }
    }
    return route.fulfill({ json: { data: null } })
  })
  await page.goto('http://localhost/')
  await page.addScriptTag({ content: await bundleClient() })
  // No Tailwind in the harness page: keep the Base UI popup above its backdrop.
  await page.addStyleTag({
    content:
      '[role="dialog"]{position:fixed!important;z-index:60!important;inset:0;margin:auto;width:min(32rem,calc(100% - 2rem));height:fit-content;max-height:90vh;overflow:auto;background:white;padding:1rem}',
  })
  await page.getByTestId('accounts-list').waitFor()
  return { browser, page, errors, log }
}

const eligible = (id: string, name: string, updatedAt: string) => ({
  data: { id, name, updatedAt, archivedAt: null, blockers: [], pendingImport: false },
})

describe('bank accounts management UI', () => {
  it('links names to filtered transactions, hides archived behind the toggle, and every cancel path sends nothing', { timeout: 30_000 }, async () => {
    const { browser, page, errors, log } = await openPage({
      onGetImpact: () => ({ body: eligible('acc-3', 'Mistake', T3) }),
      onPatch: () => ({ body: { data: {} } }),
      onDelete: () => ({ status: 204 }),
    })
    try {
      // Name links to Transactions filtered by this account's ID (A5 distinct lookalikes).
      expect(await page.locator('a[href="/transactions?accountId=acc-1"]').count()).toBe(1)
      // Archived account hidden until the toggle; toggle only rendered because one exists.
      await page.getByLabel('Show archived (1)').waitFor()
      expect(await page.getByText('Example Bank').count()).toBe(0)
      // Identical names carry the short ID reference in the row.
      expect(await page.getByText(/· #acc-1/).count()).toBe(1)

      // Active rows offer month links back to Bank Accounts and an upload link
      // preselected for that account (D2).
      expect(await page.locator('a[href="/upload?accountId=acc-1"]').count()).toBe(1)
      const monthHrefs = await page.locator('a[href^="/transactions?accountId=acc-1&dateFrom="]')
        .evaluateAll((els) => els.map((el) => el.getAttribute('href') ?? ''))
      expect(monthHrefs).toHaveLength(2)
      const ranges = monthHrefs.map((href) => {
        const url = new URL(href, 'http://localhost')
        return {
          from: url.searchParams.get('dateFrom') ?? '',
          to: url.searchParams.get('dateTo') ?? '',
          returnTo: url.searchParams.get('returnTo') ?? '',
        }
      }).sort((a, b) => a.from.localeCompare(b.from))
      expect(ranges.every((r) => r.returnTo === '/bank-accounts')).toBe(true)
      expect(ranges[0].from.slice(-2)).toBe('01')
      expect(ranges[1].from.slice(-2)).toBe('01')
      const dayAfterLastMonth = new Date(`${ranges[0].to}T00:00:00.000Z`)
      dayAfterLastMonth.setUTCDate(dayAfterLastMonth.getUTCDate() + 1)
      expect(dayAfterLastMonth.toISOString().slice(0, 10)).toBe(ranges[1].from)

      // Archived account: history links stay, upload is replaced by the restore
      // explanation, and no upload link targets the archived account (D1/D2).
      await page.getByLabel('Show archived (1)').click()
      await page.getByText('Archived account — restore in Bank Accounts before importing.').waitFor()
      expect(await page.locator('a[href="/upload?accountId=acc-2"]').count()).toBe(0)
      expect(await page.locator('a[href^="/transactions?accountId=acc-2&dateFrom="]').count()).toBe(2)
      expect(await page.locator('a[href="/transactions?accountId=acc-2"]').count()).toBe(1)

      // Keyboard: ArrowDown on the trigger opens to the first item, arrows/Home/End move, Escape refocuses.
      const focusedText = () => page.evaluate(() => document.activeElement?.textContent?.trim() ?? '')
      await page.getByRole('button', { name: 'Actions for Checking (#acc-1) at Chase' }).focus()
      await page.keyboard.press('ArrowDown')
      await page.getByRole('menuitem', { name: 'Rename' }).waitFor()
      await page.waitForFunction(() => document.activeElement?.textContent?.trim() === 'Rename')
      expect(await focusedText()).toBe('Rename')
      await page.keyboard.press('ArrowDown')
      expect(await focusedText()).toBe('Archive')
      await page.keyboard.press('End')
      expect(await focusedText()).toBe('Delete account…')
      await page.keyboard.press('ArrowDown')
      expect(await focusedText()).toBe('Rename')
      await page.keyboard.press('Home')
      expect(await focusedText()).toBe('Rename')
      await page.keyboard.press('Escape')
      await page.waitForFunction(() => document.querySelectorAll('[role="menuitem"]').length === 0)
      expect(await page.evaluate(() => document.activeElement?.getAttribute('aria-label'))).toBe('Actions for Checking (#acc-1) at Chase')

      // Rename: rules caveat visible, cancel sends no PATCH (A5).
      await page.getByRole('button', { name: 'Actions for Checking (#acc-1) at Chase' }).click()
      await page.getByRole('menuitem', { name: 'Rename' }).click()
      const nameInput = page.getByLabel('Account name')
      await nameInput.waitFor()
      expect(await page.getByText(/Rules that match an account name may work differently/).count()).toBeGreaterThan(0)
      await nameInput.fill('Main Checking')
      await page.getByRole('button', { name: 'Cancel' }).click()
      await page.waitForFunction(() => !document.body.innerText.includes('Save name'))
      await page.getByText('Action cancelled — no changes saved.').waitFor()
      expect(log.patches).toEqual([])
      expect(await page.locator('a[href="/transactions?accountId=acc-1"]').innerText()).toBe('Checking')

      // Archive: cancel sends no PATCH (A3 cancel).
      await page.getByRole('button', { name: 'Actions for Checking (#acc-1) at Chase' }).click()
      await page.getByRole('menuitem', { name: 'Archive' }).click()
      await page.getByText('Its transactions will still appear in reports.').waitFor()
      await page.getByRole('button', { name: 'Cancel' }).click()
      expect(log.patches).toEqual([])

      // Delete: review is fetched on demand, cancel sends no DELETE (A1 cancel).
      await page.getByRole('button', { name: 'Actions for Mistake (#acc-3) at Chase' }).click()
      await page.getByRole('menuitem', { name: 'Delete account…' }).click()
      await page.getByText("Permanently delete Mistake (#acc-3) at Chase? This can't be undone.").waitFor()
      expect(log.gets).toEqual(['acc-3'])
      await page.getByRole('button', { name: 'Cancel' }).click()
      await page.waitForFunction(() => !document.body.innerText.includes("can't be undone"))
      expect(log.deletes).toEqual([])
      expect(await page.getByText('Mistake').count()).toBeGreaterThan(0)
      expect(errors).toEqual([])
    } finally {
      await browser.close()
    }
  })

  it('confirms deletion of only that account, offers Archive instead for a blocked account, and restores from the notice', { timeout: 30_000 }, async () => {
    const { browser, page, errors, log } = await openPage({
      onGetImpact: (id) =>
        id === 'acc-1'
          ? {
              body: {
                data: {
                  id,
                  name: 'Checking',
                  updatedAt: T1R,
                  archivedAt: null,
                  blockers: [
                    { label: 'tax closes', count: 1 },
                    { label: 'imports', count: 2 },
                    { label: 'source statement evidence batches', count: 3, hint: 'Deleting a transaction keeps the uploaded evidence for comparison. Approved owner erasure removes all automatic-check evidence for that owner, including earlier versions. Contact the operator to purge it before deleting this account.' },
                  ],
                  pendingImport: false,
                },
              },
            }
          : { body: eligible(id, 'Mistake', T3) },
      onPatch: (id, body) => ({
        body: {
          data: {
            id,
            name: 'Checking',
            updatedAt: body.archived === true ? T1B : T1C,
            archivedAt: body.archived === true ? T1B : null,
          },
        },
      }),
      onDelete: () => ({ status: 204 }),
    })
    try {
      // Confirm delete: only Mistake disappears, Add account remains (A1).
      await page.getByRole('button', { name: 'Actions for Mistake (#acc-3) at Chase' }).click()
      await page.getByRole('menuitem', { name: 'Delete account…' }).click()
      await page.getByRole('button', { name: 'Delete account', exact: true }).click()
      await page.waitForFunction(
        () => document.querySelectorAll('a[href="/transactions?accountId=acc-3"]').length === 0,
      )
      expect(log.deletes).toHaveLength(1)
      expect(log.deletes[0]).toContain(`expectedUpdatedAt=${encodeURIComponent(T3)}`)
      await page.getByTestId('add-account-btn').waitFor()
      await page.getByText('Mistake deleted.').waitFor()

      // Blocked delete explains why, without unrelated detail, and offers Archive instead (A2).
      await page.getByRole('button', { name: 'Actions for Checking (#acc-1) at Chase' }).click()
      await page.getByRole('menuitem', { name: 'Delete account…' }).click()
      await page.getByText(/Checking \(#acc-1\) is in use: 1 tax closes, 2 imports, 3 source statement evidence batches\. Deleting it would break those records\./).waitFor()
      await page.getByText('Deleting a transaction keeps the uploaded evidence for comparison. Approved owner erasure removes all automatic-check evidence for that owner, including earlier versions. Contact the operator to purge it before deleting this account.').waitFor()
      await page.getByText(/Archiving instead hides it from new entries and imports/).waitFor()
      expect(log.deletes).toHaveLength(1)
      await page.getByRole('button', { name: 'Archive instead' }).click()
      await page.getByRole('button', { name: 'Restore' }).waitFor()
      // Archive uses the reviewed revision (T1R), not the row's stale one (T1).
      expect(log.patches).toEqual([{ id: 'acc-1', body: { archived: true, expectedUpdatedAt: T1R } }])
      // Last active account archived: archived rows show immediately, toggle reflects it.
      expect(await page.evaluate(() => document.querySelectorAll('a[href="/transactions?accountId=acc-1"]').length)).toBe(1)
      expect(await page.getByText('Show archived (2)').count()).toBeGreaterThan(0)
      expect(
        await page.evaluate(() => (document.querySelector('input[type="checkbox"]') as HTMLInputElement | null)?.checked ?? false),
      ).toBe(true)
      expect(
        await page.evaluate(() => (window as unknown as { __refreshes?: number }).__refreshes ?? 0),
      ).toBeGreaterThanOrEqual(1)

      // Restore is offered in the success message and uses the PATCH-returned revision.
      await page.getByRole('button', { name: 'Restore' }).click()
      await page.getByText('Checking restored.').waitFor()
      // router.refresh() returns void, so the client must not claim the figures
      // are current: it shows a pending state until a new server render lands.
      // The harness token never changes, so no landed refresh is ever signalled.
      await page.getByText('Refreshing…').waitFor()
      expect(log.patches[1]).toEqual({ id: 'acc-1', body: { archived: false, expectedUpdatedAt: T1B } })
      await page.getByRole('button', { name: 'Actions for Checking (#acc-1) at Chase' }).waitFor()

      // Archived row offers View transactions / Restore / Delete, never Rename (A3/A5).
      await page.getByLabel('Show archived (1)').click()
      await page.getByText('Example Bank').waitFor()
      await page.getByRole('button', { name: 'Actions for Checking (#acc-2) at Example Bank' }).click()
      expect(await page.getByRole('menuitem', { name: 'View transactions' }).getAttribute('href')).toBe(
        '/transactions?accountId=acc-2',
      )
      expect(await page.getByRole('menuitem', { name: 'Restore' }).count()).toBe(1)
      expect(await page.getByRole('menuitem', { name: 'Delete account…' }).count()).toBe(1)
      expect(await page.getByRole('menuitem', { name: 'Rename' }).count()).toBe(0)

      // No new server render arrived within the refresh window: say the
      // figures may be out of date and offer an explicit reload (8s timeout).
      await page.getByText('Could not refresh. Figures may be out of date.').waitFor({ timeout: 15_000 })
      expect(await page.getByRole('button', { name: 'Reload page' }).count()).toBe(1)
      expect(await page.getByRole('button', { name: 'Refresh again' }).count()).toBe(1)
      expect(errors).toEqual([])
    } finally {
      await browser.close()
    }
  })

  it('refreshes the review on a stale delete (412), blocks with the new explanation, and routes pending imports away from delete', { timeout: 30_000 }, async () => {
    const { browser, page, errors, log } = await openPage({
      onGetImpact: (id, count) => {
        if (id === 'acc-2') {
          return {
            body: { data: { id, name: 'Checking', updatedAt: T2, archivedAt: T_ARCHIVED, blockers: [], pendingImport: true } },
          }
        }
        return count === 1
          ? { body: eligible(id, 'Mistake', T3) }
          : {
              body: {
                data: {
                  id,
                  name: 'Mistake',
                  updatedAt: T1B,
                  archivedAt: null,
                  blockers: [{ label: 'imports', count: 1 }],
                  pendingImport: false,
                },
              },
            }
      },
      onPatch: () => ({ body: { data: {} } }),
      onDelete: () => ({ status: 412, body: { error: 'This account has changed.', code: 'ACCOUNT_STALE' } }),
    })
    try {
      // A dependency lands during confirmation: DELETE answers 412, UI refetches and shows why (A6).
      await page.getByRole('button', { name: 'Actions for Mistake (#acc-3) at Chase' }).click()
      await page.getByRole('menuitem', { name: 'Delete account…' }).click()
      await page.getByRole('button', { name: 'Delete account', exact: true }).click()
      await page.getByText('Information changed — review refreshed.').waitFor()
      await page.getByText(/Mistake \(#acc-3\) is in use: 1 imports\. Deleting it would break those records\./).waitFor()
      expect(log.gets.filter((id) => id === 'acc-3')).toHaveLength(2)
      expect(log.deletes).toHaveLength(1)
      await page.getByRole('button', { name: 'Cancel' }).click()
      await page.getByRole('button', { name: 'Actions for Mistake (#acc-3) at Chase' }).waitFor()

      // Pending import: no delete offered, only a link back to the import flow (A4).
      await page.getByLabel('Show archived (1)').click()
      await page.getByRole('button', { name: 'Actions for Checking (#acc-2) at Example Bank' }).click()
      await page.getByRole('menuitem', { name: 'Delete account…' }).click()
      await page.getByText('Finish or discard the bank import for Checking (#acc-2) first.').waitFor()
      expect(await page.getByRole('link', { name: 'Go to the bank import' }).getAttribute('href')).toBe('/upload')
      expect(await page.getByRole('button', { name: 'Delete account', exact: true }).count()).toBe(0)
      await page.getByRole('button', { name: 'Done' }).click()
      await page.waitForFunction(() => !document.body.innerText.includes('Finish or discard'))
      expect(errors).toEqual([])
    } finally {
      await browser.close()
    }
  })

  it('never enables Delete for a malformed review (missing blockers, wrong id, invalid blocker hints) and renders a 300-char hint; Retry re-checks', { timeout: 30_000 }, async () => {
    const invalidHints: unknown[] = [7, null, '', '   ', 'x'.repeat(301)]
    const boundaryHint = 'x'.repeat(300)
    expect(boundaryHint).toHaveLength(300)
    const { browser, page, errors, log } = await openPage({
      onGetImpact: (id, count) =>
        id === 'acc-1'
          ? { body: { data: { id, name: 'Checking', updatedAt: T1, archivedAt: null, pendingImport: false } } }
          : id === 'acc-2'
            ? {
                body: {
                  data: {
                    id, name: 'Checking', updatedAt: T2, archivedAt: T_ARCHIVED,
                    blockers: [{ label: 'imports', count: 1, hint: count <= invalidHints.length ? invalidHints[count - 1] : boundaryHint }],
                    pendingImport: false,
                  },
                },
              }
            : { body: { data: { id: 'acc-999', name: 'Mistake', updatedAt: T3, archivedAt: null, blockers: [], pendingImport: false } } },
      onPatch: () => ({ body: { data: {} } }),
      onDelete: () => ({ status: 204 }),
    })
    try {
      await page.getByLabel('Show archived (1)').click()
      for (const trigger of ['Actions for Checking (#acc-1) at Chase', 'Actions for Mistake (#acc-3) at Chase']) {
        await page.getByRole('button', { name: trigger }).click()
        await page.getByRole('menuitem', { name: 'Delete account…' }).click()
        await page.getByText(/review was unexpected\. Nothing was deleted/).waitFor()
        expect(await page.getByRole('button', { name: 'Delete account', exact: true }).count()).toBe(0)
        await page.getByRole('button', { name: 'Retry' }).click()
        await page.getByText(/review was unexpected\. Nothing was deleted/).waitFor()
        await page.getByRole('button', { name: 'Cancel' }).click()
        await page.waitForFunction(() => !document.body.innerText.includes('Nothing was deleted'))
      }

      // Each invalid hint (wrong type, null, empty, whitespace-only, 301 chars)
      // is malformed on its own GET for acc-2: Retry shown, never Delete.
      for (let i = 0; i < invalidHints.length; i++) {
        await page.getByRole('button', { name: 'Actions for Checking (#acc-2) at Example Bank' }).click()
        await page.getByRole('menuitem', { name: 'Delete account…' }).click()
        await page.getByText(/review was unexpected\. Nothing was deleted/).waitFor()
        expect(await page.getByRole('button', { name: 'Retry' }).count()).toBe(1)
        expect(await page.getByRole('button', { name: 'Delete account', exact: true }).count()).toBe(0)
        await page.getByRole('button', { name: 'Cancel' }).click()
        await page.waitForFunction(() => !document.body.innerText.includes('Nothing was deleted'))
      }

      // The next GET for acc-2 returns a 300-char hint: accepted and rendered.
      await page.getByRole('button', { name: 'Actions for Checking (#acc-2) at Example Bank' }).click()
      await page.getByRole('menuitem', { name: 'Delete account…' }).click()
      await page.getByText(/Checking \(#acc-2\) is in use: 1 imports\. Deleting it would break those records\./).waitFor()
      await page.getByText(boundaryHint).waitFor()
      expect(await page.getByRole('button', { name: 'Delete account', exact: true }).count()).toBe(0)
      await page.getByRole('button', { name: 'Done' }).click()
      await page.waitForFunction(() => !document.body.innerText.includes('is in use: 1 imports'))
      expect(log.deletes).toEqual([])
      expect(errors).toEqual([])
    } finally {
      await browser.close()
    }
  })

  it('cancels while the review is loading and the late response never reopens the dialog', { timeout: 30_000 }, async () => {
    const { browser, page, errors, log } = await openPage({
      getDelayMs: 1500,
      onGetImpact: () => ({ body: eligible('acc-3', 'Mistake', T3) }),
      onPatch: () => ({ body: { data: {} } }),
      onDelete: () => ({ status: 204 }),
    })
    try {
      await page.getByRole('button', { name: 'Actions for Mistake (#acc-3) at Chase' }).click()
      await page.getByRole('menuitem', { name: 'Delete account…' }).click()
      await page.getByText('Checking what depends on this account…').waitFor()
      await page.getByRole('button', { name: 'Cancel' }).click()
      await page.waitForFunction(() => !document.body.innerText.includes('Checking what depends'))
      await page.waitForTimeout(2000)
      expect(await page.getByText('Checking what depends').count()).toBe(0)
      expect(await page.getByRole('button', { name: 'Delete account', exact: true }).count()).toBe(0)
      expect(log.deletes).toEqual([])
      expect(errors).toEqual([])
    } finally {
      await browser.close()
    }
  })
})
