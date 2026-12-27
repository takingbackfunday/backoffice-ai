import { existsSync } from 'node:fs'
import { build } from 'esbuild'
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'

// Real-browser interaction tests for the Slice B bulk-delete flow: a harness
// mounts the actual useBulkSelect hook with BulkDeleteBar/BulkDeleteDialog/
// BulkDeleteStatus; Playwright intercepts POST /api/transactions/bulk-delete
// with programmable envelopes so confirm / blocked / stale / lost-response /
// success paths are exercised through real clicks.

const fixtureRow = (over: Record<string, unknown>) => ({
  id: 'x',
  date: '2026-01-10',
  description: 'Row',
  receipts: [],
  splits: [],
  ...over,
})

const fixtureRows = [
  fixtureRow({
    id: 'a',
    date: '2026-01-15',
    description: 'Coffee',
    receipts: [{ id: 'r1' }],
    splits: [{ id: 's1' }],
  }),
  fixtureRow({ id: 'b', date: '2026-01-10', description: 'Salary' }),
  fixtureRow({ id: 'c', date: '2026-01-20', description: 'Rent', receipts: [{ id: 'r2' }] }),
]

const chromeAvailable = ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/opt/google/chrome/chrome'].some(existsSync)

type ScriptedResponse = { status: number; body: unknown } | 'abort'
type CallBody = { ids: string[]; confirmCascade?: { splitCount: number; receiptCount: number } }

describe.skipIf(!chromeAvailable)('bulk delete confirmation flow in Chrome', () => {
  let browser: Browser
  let context: BrowserContext | undefined
  let page: Page
  let bundle: string
  let responseQueue: ScriptedResponse[]
  let calls: CallBody[]
  const pageErrors: string[] = []
  const unexpectedRequests: string[] = []

  beforeAll(async () => {
    const result = await build({
      absWorkingDir: process.cwd(),
      stdin: {
        contents: `
          import React from 'react';
          import { createRoot } from 'react-dom/client';
          import { useBulkSelect } from '@/components/transactions/hooks/use-bulk-select';
          import { BulkDeleteBar } from '@/components/transactions/toolbar/bulk-delete-bar';
          import { BulkDeleteDialog } from '@/components/transactions/toolbar/bulk-delete-dialog';
          import { BulkDeleteStatus } from '@/components/transactions/toolbar/bulk-delete-status';
          const initialRows = ${JSON.stringify(fixtureRows)};
          window.__serverRows = initialRows.map((r) => ({ ...r }));
          function Harness() {
            const [rows, setRows] = React.useState(initialRows);
            const [total, setTotal] = React.useState(10);
            const bulk = useBulkSelect({
              localRows: rows,
              setLocalRows: setRows,
              setTotal: setTotal,
              onRefresh: () => setRows(window.__serverRows.map((r) => ({ ...r }))),
            });
            return (<div>
              <output data-testid="total">{total}</output>
              <output data-testid="selected">{[...bulk.selectedIds].sort().join(',')}</output>
              <output data-testid="select-mode">{String(bulk.selectMode)}</output>
              <ul>{rows.map((r) => (
                <li key={r.id} data-row-id={r.id}>
                  <label><input type="checkbox" data-testid={'row-' + r.id} checked={bulk.selectedIds.has(r.id)} disabled={!bulk.selectMode} onChange={() => bulk.toggleRow(r.id)} />{r.description}</label>
                </li>))}
              </ul>
              <BulkDeleteBar selectMode={bulk.selectMode} selectedIds={bulk.selectedIds} bulkDeleting={bulk.bulkDeleting} bulkDeletedCount={bulk.bulkDeletedCount} deletingIds={bulk.deletingIds} onRequestBulkDelete={bulk.openBulkDeleteConfirm} onExitSelectMode={bulk.exitSelectMode} onSetSelectMode={bulk.setSelectMode} onSetAddingRow={() => {}} addingRow={false} deleteUnknown={bulk.deleteUnknown} />
              <BulkDeleteStatus status={bulk.deleteStatus} blockedEntries={bulk.blockedEntries} blockedCount={bulk.blockedCount} unknown={bulk.deleteUnknown} error={bulk.deleteError} onDeselectBlocked={bulk.deselectBlocked} onDismissBlocked={bulk.clearDeleteBlockers} onRefresh={bulk.refreshAfterUnknown} onDismissStatus={bulk.dismissDeleteStatus} onDismissError={bulk.dismissDeleteError} />
              <BulkDeleteDialog pending={bulk.deleteConfirm} deleting={bulk.bulkDeleting} onConfirm={bulk.confirmBulkDelete} onClose={bulk.closeBulkDeleteConfirm} />
            </div>);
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
      logLevel: 'silent',
    })
    bundle = result.outputFiles[0].text
    browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--disable-background-networking'] })
  }, 60_000)

  beforeEach(() => {
    responseQueue = []
    calls = []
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
      if (url.pathname === '/api/transactions/bulk-delete' && request.method() === 'POST') {
        calls.push(request.postDataJSON() as CallBody)
        const scripted = responseQueue.shift()
        if (!scripted) {
          unexpectedRequests.push('unscripted bulk-delete')
          await route.abort()
          return
        }
        if (scripted === 'abort') {
          await route.abort('failed')
          return
        }
        await route.fulfill({ status: scripted.status, contentType: 'application/json', body: JSON.stringify(scripted.body) })
        return
      }
      unexpectedRequests.push(`${request.method()} ${url.pathname}`)
      await route.abort()
    })
    page = await context.newPage()
    page.setDefaultTimeout(8000)
    page.on('pageerror', (error) => pageErrors.push(error.message))
    await page.goto('http://127.0.0.1/fixture')
    // No Tailwind in the harness bundle: give the Base UI dialog/backdrop the
    // minimum positioning the production stylesheet provides.
    await page.addStyleTag({ content: '[role="dialog"]{position:fixed!important;z-index:60!important;inset:0;margin:auto;width:min(28rem,calc(100% - 2rem));height:fit-content;max-height:90vh;overflow:auto;background:white;padding:1rem} [data-base-ui-inert]{pointer-events:none!important}' })
    await page.addScriptTag({ content: bundle })
    await page.getByTestId('delete-transactions-btn').waitFor()
  }

  const selected = () => page.getByTestId('selected').innerText()
  const total = () => page.getByTestId('total').innerText()
  const dialog = () => page.getByTestId('bulk-delete-dialog')

  async function enterSelectAndCheck(...ids: string[]) {
    await page.getByTestId('delete-transactions-btn').click()
    for (const id of ids) await page.getByTestId(`row-${id}`).check()
  }

  async function openDialogAndConfirm() {
    await page.getByTestId('bulk-delete-open-btn').click()
    await dialog().waitFor()
    await page.getByTestId('bulk-delete-confirm-btn').click()
  }

  const success = (deletedCount: number, deletedIds: string[], unlinkedReceiptCount: number): ScriptedResponse => ({
    status: 200,
    body: { data: { deletedCount, deletedIds, unlinkedReceiptCount }, error: null },
  })

  it('confirmation dialog shows counts and date span; cancel sends nothing; confirm deletes with exact total and status', { timeout: 30_000 }, async () => {
    await mount()
    await enterSelectAndCheck('a', 'b', 'c')
    await page.getByTestId('bulk-delete-open-btn').click()
    await dialog().waitFor()
    const dialogText = await dialog().innerText()
    expect(dialogText).toContain('Delete 3 transactions?')
    expect(dialogText).toContain('Entries from 2026-01-10 to 2026-01-20 will be permanently deleted.')
    expect(dialogText).toContain('1 split line will also be deleted.')
    expect(dialogText).toContain('2 linked receipts will be unlinked.')

    await dialog().getByRole('button', { name: 'Cancel' }).click()
    await expect.poll(async () => dialog().count()).toBe(0)
    expect(calls).toEqual([])

    responseQueue.push(success(3, ['a', 'b', 'c'], 2))
    await openDialogAndConfirm()

    await expect.poll(() => calls).toHaveLength(1)
    expect(calls[0]).toEqual({ ids: ['a', 'b', 'c'], confirmCascade: { splitCount: 1, receiptCount: 2 } })
    await page.getByTestId('bulk-delete-success').waitFor()
    expect(await page.getByTestId('bulk-delete-success').innerText()).toContain('Deleted 3 transactions. 2 linked receipts were unlinked.')
    expect(await selected()).toBe('')
    expect(await total()).toBe('7')
    expect(await page.getByTestId('select-mode').innerText()).toBe('false')
    expect(await page.locator('[data-row-id="a"]').count()).toBe(0)
    expect(await page.locator('[data-row-id="b"]').count()).toBe(0)
    expect(await page.locator('[data-row-id="c"]').count()).toBe(0)
    await page.getByTestId('delete-transactions-btn').waitFor()
  })

  it('blocked delete deletes nothing, preserves selection, and Deselect blocked enables a clean retry', { timeout: 30_000 }, async () => {
    await mount()
    await enterSelectAndCheck('a', 'b', 'c')
    responseQueue.push({
      status: 409,
      body: {
        data: {
          deletedCount: 0,
          blockers: [{ id: 'b', code: 'LINKED_BILL', message: 'Linked to a bill. Unlink or correct the bill first.' }],
        },
        error: 'Some transactions cannot be deleted.',
        meta: { code: 'BULK_DELETE_BLOCKED' },
      },
    })
    await openDialogAndConfirm()

    await page.getByTestId('bulk-delete-blocked').waitFor()
    expect(await dialog().count()).toBe(0)
    const blockedText = await page.getByTestId('bulk-delete-blocked').innerText()
    expect(blockedText).toContain('2026-01-10 — Salary: Linked to a bill. Unlink or correct the bill first.')
    expect(await selected()).toBe('a,b,c')
    expect(await page.locator('[data-row-id]').count()).toBe(3)
    expect(await total()).toBe('10')
    // Selection is preserved, so the blocked entry can be intentionally dropped.
    expect(await page.getByTestId('bulk-delete-open-btn').isEnabled()).toBe(true)

    await page.getByTestId('bulk-delete-deselect-blocked-btn').click()
    await expect.poll(async () => page.getByTestId('bulk-delete-blocked').count()).toBe(0)
    expect(await selected()).toBe('a,c')

    responseQueue.push(success(2, ['a', 'c'], 2))
    await openDialogAndConfirm()
    await expect.poll(() => calls).toHaveLength(2)
    expect(calls[1]).toEqual({ ids: ['a', 'c'], confirmCascade: { splitCount: 1, receiptCount: 2 } })
    await page.getByTestId('bulk-delete-success').waitFor()
    expect(await page.getByTestId('bulk-delete-success').innerText()).toContain('Deleted 2 transactions.')
    expect(await page.locator('[data-row-id="a"]').count()).toBe(0)
    expect(await page.locator('[data-row-id="c"]').count()).toBe(0)
    expect(await page.locator('[data-row-id="b"]').count()).toBe(1)
    expect(await total()).toBe('8')
  })

  it('stale cascade counts keep the dialog open with fresh counts and require re-confirmation', { timeout: 30_000 }, async () => {
    await mount()
    await enterSelectAndCheck('a')
    responseQueue.push(
      {
        status: 409,
        body: {
          data: { deletedCount: 0, blockers: [], cascadeCounts: { splitCount: 2, receiptCount: 3 } },
          error: 'The selection changed since confirmation. Review the updated counts and confirm again.',
          meta: { code: 'CONFIRMATION_STALE' },
        },
      },
      success(1, ['a'], 3),
    )
    await openDialogAndConfirm()

    // First request carried the counts captured when the dialog opened.
    await expect.poll(() => calls).toHaveLength(1)
    expect(calls[0].confirmCascade).toEqual({ splitCount: 1, receiptCount: 1 })
    // Dialog stays open, now showing the server's fresh counts; nothing deleted.
    await expect.poll(async () => dialog().count()).toBe(1)
    await expect.poll(async () => dialog().innerText()).toContain('These counts changed since you opened this confirmation.')
    const dialogText = await dialog().innerText()
    expect(dialogText).toContain('These counts changed since you opened this confirmation.')
    expect(dialogText).toContain('2 split lines will also be deleted.')
    expect(dialogText).toContain('3 linked receipts will be unlinked.')
    expect(await page.locator('[data-row-id="a"]').count()).toBe(1)
    expect(await selected()).toBe('a')

    await page.getByTestId('bulk-delete-confirm-btn').click()
    await expect.poll(() => calls).toHaveLength(2)
    expect(calls[1].confirmCascade).toEqual({ splitCount: 2, receiptCount: 3 })
    await page.getByTestId('bulk-delete-success').waitFor()
    expect(await page.getByTestId('bulk-delete-success').innerText()).toContain('Deleted 1 transaction. 3 linked receipts were unlinked.')
    expect(await page.locator('[data-row-id="a"]').count()).toBe(0)
    expect(await total()).toBe('9')
  })

  it('lost response preserves selection, disables delete, and Refresh list reconciles both ways', { timeout: 30_000 }, async () => {
    await mount()
    await enterSelectAndCheck('a', 'b')
    responseQueue.push('abort')
    await openDialogAndConfirm()

    const unknown = page.getByTestId('bulk-delete-unknown')
    await unknown.waitFor()
    expect(await unknown.innerText()).toContain(
      'Connection lost while deleting. Some or all selected entries may already have been deleted — refresh before trying again.',
    )
    expect(await dialog().count()).toBe(0)
    expect(await page.getByTestId('bulk-delete-success').count()).toBe(0)
    expect(await selected()).toBe('a,b')
    expect(calls).toHaveLength(1)
    // Delete is visually disabled until the owner refreshes.
    expect(await page.getByTestId('bulk-delete-open-btn').isDisabled()).toBe(true)

    // Server actually applied the delete: a and b are gone there.
    await page.evaluate((rowsJson) => {
      ;(window as unknown as { __serverRows: unknown }).__serverRows = JSON.parse(rowsJson)
    }, JSON.stringify([fixtureRows[2]]))
    await page.getByTestId('bulk-delete-refresh-btn').click()
    await expect.poll(async () => page.locator('[data-row-id]').count()).toBe(1)
    expect(await page.locator('[data-row-id="c"]').count()).toBe(1)
    expect(await selected()).toBe('')
    await expect.poll(async () => page.getByTestId('bulk-delete-unknown').count()).toBe(0)

    // Second lost response, but this time the server deleted nothing:
    // refreshing must keep the surviving selection.
    await page.getByTestId('row-c').check()
    expect(await page.getByTestId('bulk-delete-open-btn').isEnabled()).toBe(true)
    responseQueue.push('abort')
    await openDialogAndConfirm()
    await page.getByTestId('bulk-delete-unknown').waitFor()
    expect(calls).toHaveLength(2)
    expect(await page.getByTestId('bulk-delete-open-btn').isDisabled()).toBe(true)

    await page.evaluate((rowsJson) => {
      ;(window as unknown as { __serverRows: unknown }).__serverRows = JSON.parse(rowsJson)
    }, JSON.stringify([fixtureRows[2]]))
    await page.getByTestId('bulk-delete-refresh-btn').click()
    await expect.poll(async () => page.getByTestId('bulk-delete-unknown').count()).toBe(0)
    expect(await page.locator('[data-row-id="c"]').count()).toBe(1)
    expect(await selected()).toBe('c')
  })
})
