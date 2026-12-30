import { existsSync } from 'node:fs'
import { build } from 'esbuild'
import path from 'node:path'
import { chromium, type Browser, type BrowserContext, type Page, type Route } from 'playwright-core'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'

const chromeAvailable = ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/opt/google/chrome/chrome'].some(existsSync)

const categoryGroups = [
  {
    id: 'grp-1',
    name: 'Food',
    categories: [
      { id: 'cat-1', name: 'Groceries' },
      { id: 'cat-2', name: 'Dining' },
      { id: 'cat-ambient', name: 'Ambient Category' },
    ],
  },
]

const payees = [
  { id: 'pay-1', name: 'Amazon' },
  { id: 'pay-2', name: 'Apple' },
  { id: 'pay-ambient', name: 'Ambient Payee' },
]

function fixtureRow(id: string) {
  return {
    id,
    accountId: 'acct-1',
    date: '2026-12-01T00:00:00.000Z',
    amount: '12.50',
    description: `Synthetic ${id}`,
    notes: null,
    category: 'Ambient Category',
    categoryId: 'cat-ambient',
    categoryRef: { id: 'cat-ambient', name: 'Ambient Category', group: { id: 'grp-1', name: 'Food' } },
    payeeId: 'pay-ambient',
    payee: { id: 'pay-ambient', name: 'Ambient Payee' },
    projectId: null,
    project: null,
    splits: [],
    receipts: [],
    account: { id: 'acct-1', name: 'Synthetic account', currency: 'USD', userId: 'synthetic-owner' },
  }
}

interface SnapShape {
  description: string
  payeeId: string | null
  payeeName: string | null
  categoryId: string | null
  categoryName: string | null
}

interface HookSnapshot {
  editingRowId: string | null
  makeRuleSnap: SnapShape | null
  lastEditedRowId: string | null
  showMakeRuleEditor: boolean
  rows: { id: string; payeeId: string | null; categoryId: string | null }[]
}

declare global {
  interface Window {
    fixtureLatest: {
      edit: {
        editingRowId: string | null
        makeRuleSnap: SnapShape | null
        lastEditedRowId: string | null
        showMakeRuleEditor: boolean
        startEdit: (id: string, field: string) => void
        exitRowEdit: (id: string) => void
        commitEdit: (id: string, field: string, value: string | null) => Promise<void>
      }
      localRows: { id: string; payeeId: string | null; categoryId: string | null }[]
    }
  }
}

describe.skipIf(!chromeAvailable)('useInlineEdit make-rule snap reachability (synthetic browser fixture)', () => {
  let browser: Browser
  let context: BrowserContext | undefined
  let page: Page
  let bundle: string
  let patchHandler: ((route: Route, body: Record<string, unknown>) => Promise<void>) | undefined

  beforeAll(async () => {
    const result = await build({
      absWorkingDir: path.resolve(import.meta.dirname, '../../../..'),
      stdin: {
        contents: `
          import React from 'react';
          import { createRoot } from 'react-dom/client';
          import { useInlineEdit } from '@/components/transactions/hooks/use-inline-edit';
          const initialRows = ${JSON.stringify([fixtureRow('row-1'), fixtureRow('row-2')])};
          const categoryGroups = ${JSON.stringify(categoryGroups)};
          const payees = ${JSON.stringify(payees)};
          function Fixture() {
            const [localRows, setLocalRows] = React.useState(initialRows);
            const [payeeList, setPayees] = React.useState(payees);
            const edit = useInlineEdit({
              localRows, setLocalRows, setError: () => {}, projects: [],
              categoryGroups, payees: payeeList, setPayees,
              selectMode: false, deletingIds: new Set(), setDeletingIds: () => {},
            });
            window.fixtureLatest = { edit, localRows };
            return null;
          }
          createRoot(document.getElementById('root')).render(<Fixture />);
        `,
        loader: 'tsx',
        resolveDir: path.resolve(import.meta.dirname, '../../../..'),
      },
      bundle: true,
      write: false,
      format: 'iife',
      platform: 'browser',
      jsx: 'automatic',
      define: { 'process.env.NODE_ENV': '"test"' },
      logLevel: 'silent',
    })
    bundle = result.outputFiles[0].text
    browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--disable-background-networking'] })
  })

  afterAll(async () => { await browser?.close() })

  beforeEach(async () => {
    patchHandler = async (route) => { await route.fulfill({ status: 200, json: { ok: true } }) }
    context = await browser.newContext({ serviceWorkers: 'block' })
    await context.route('**/*', async (route) => {
      const request = route.request()
      const url = new URL(request.url())
      if (url.origin !== 'http://127.0.0.1') { await route.abort(); return }
      if (url.pathname === '/fixture') {
        await route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' })
        return
      }
      if (url.pathname === '/bundle.js') {
        await route.fulfill({ contentType: 'application/javascript', body: bundle })
        return
      }
      if (url.pathname.startsWith('/api/transactions/') && request.method() === 'PATCH') {
        await patchHandler!(route, request.postDataJSON() as Record<string, unknown>)
        return
      }
      await route.fulfill({ status: 404, json: {} })
    })
    page = await context.newPage()
    await page.goto('http://127.0.0.1/fixture')
    await page.addScriptTag({ url: 'http://127.0.0.1/bundle.js' })
    await page.waitForFunction(() => Boolean(window.fixtureLatest))
  })

  afterEach(async () => {
    await context?.close()
    context = undefined
  })

  async function readState(): Promise<HookSnapshot> {
    return page.evaluate(() => ({
      editingRowId: window.fixtureLatest.edit.editingRowId,
      makeRuleSnap: window.fixtureLatest.edit.makeRuleSnap,
      lastEditedRowId: window.fixtureLatest.edit.lastEditedRowId,
      showMakeRuleEditor: window.fixtureLatest.edit.showMakeRuleEditor,
      rows: window.fixtureLatest.localRows.map((r) => ({ id: r.id, payeeId: r.payeeId, categoryId: r.categoryId })),
    }))
  }

  async function commit(id: string, field: string, value: string | null) {
    await page.evaluate(([rowId, f, v]) => window.fixtureLatest.edit.commitEdit(rowId, f, v), [id, field, value] as const)
  }

  async function flushFrames() {
    await page.evaluate(() => new Promise<void>((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 0)))
    }))
  }

  it('category-only commit does not seed ambient payee (stays out of simplified Payee snap)', async () => {
    await page.evaluate(() => window.fixtureLatest.edit.startEdit('row-1', 'categoryId'))
    await commit('row-1', 'categoryId', 'cat-1')
    await page.evaluate(() => window.fixtureLatest.edit.exitRowEdit('row-1'))
    await flushFrames()

    const state = await readState()
    expect(state.makeRuleSnap).toEqual({
      description: 'Synthetic row-1',
      payeeId: null,
      payeeName: null,
      categoryId: 'cat-1',
      categoryName: 'Groceries',
    })
    expect(state.lastEditedRowId).toBe('row-1')
  })

  it('payee-only commit does not seed ambient category', async () => {
    await page.evaluate(() => window.fixtureLatest.edit.startEdit('row-1', 'payeeId'))
    await commit('row-1', 'payeeId', 'pay-1')
    await page.evaluate(() => window.fixtureLatest.edit.exitRowEdit('row-1'))
    await flushFrames()

    const state = await readState()
    expect(state.makeRuleSnap).toEqual({
      description: 'Synthetic row-1',
      payeeId: 'pay-1',
      payeeName: 'Amazon',
      categoryId: null,
      categoryName: null,
    })
  })

  it.each(['categoryId', 'payeeId'])('keeps the saved %s and its offer when an earlier Payee change fails late', async field => {
    let release!: () => void
    const pending = new Promise<void>(resolve => { release = resolve })
    patchHandler = async (route, body) => {
      if (body.payeeId === 'pay-1') {
        await pending
        await route.fulfill({ status: 500, json: { error: 'Synthetic failure' } })
      } else await route.fulfill({ status: 200, json: { ok: true } })
    }
    await page.evaluate(() => window.fixtureLatest.edit.startEdit('row-1', 'payeeId'))
    const first = commit('row-1', 'payeeId', 'pay-1')
    await page.waitForFunction(() => window.fixtureLatest.localRows[0]?.payeeId === 'pay-1')
    await commit('row-1', field, field === 'categoryId' ? 'cat-2' : 'pay-2')
    await page.evaluate(() => window.fixtureLatest.edit.exitRowEdit('row-1'))
    release()
    await first
    await flushFrames()
    const state = await readState()
    expect(state.rows[0]).toMatchObject(field === 'categoryId'
      ? { categoryId: 'cat-2', payeeId: 'pay-ambient' } : { categoryId: 'cat-ambient', payeeId: 'pay-2' })
    expect(state.makeRuleSnap).toMatchObject(field === 'categoryId'
      ? { categoryId: 'cat-2', payeeId: null } : { categoryId: null, payeeId: 'pay-2' })
  })

  it('preserves both explicit category and payee edits within one session in either order', async () => {
    // Order 1: category then payee on row-1
    await page.evaluate(() => window.fixtureLatest.edit.startEdit('row-1', 'categoryId'))
    await commit('row-1', 'categoryId', 'cat-2')
    await commit('row-1', 'payeeId', 'pay-2')
    await page.evaluate(() => window.fixtureLatest.edit.exitRowEdit('row-1'))
    await flushFrames()
    expect((await readState()).makeRuleSnap).toEqual({
      description: 'Synthetic row-1',
      payeeId: 'pay-2',
      payeeName: 'Apple',
      categoryId: 'cat-2',
      categoryName: 'Dining',
    })

    // Order 2: payee then category on row-2 — row-1 session values must not leak
    await page.evaluate(() => window.fixtureLatest.edit.startEdit('row-2', 'payeeId'))
    await commit('row-2', 'payeeId', 'pay-1')
    await commit('row-2', 'categoryId', 'cat-1')
    await page.evaluate(() => window.fixtureLatest.edit.exitRowEdit('row-2'))
    await flushFrames()
    expect((await readState()).makeRuleSnap).toEqual({
      description: 'Synthetic row-2',
      payeeId: 'pay-1',
      payeeName: 'Amazon',
      categoryId: 'cat-1',
      categoryName: 'Groceries',
    })
  })

  it('explicit null clear does not resurrect the earlier payee and keeps the explicit category', async () => {
    await page.evaluate(() => window.fixtureLatest.edit.startEdit('row-1', 'payeeId'))
    await commit('row-1', 'payeeId', 'pay-1')
    await commit('row-1', 'categoryId', 'cat-1')
    await commit('row-1', 'payeeId', null)
    await page.evaluate(() => window.fixtureLatest.edit.exitRowEdit('row-1'))
    await flushFrames()

    expect((await readState()).makeRuleSnap).toEqual({
      description: 'Synthetic row-1',
      payeeId: null,
      payeeName: null,
      categoryId: 'cat-1',
      categoryName: 'Groceries',
    })
  })

  it('suppresses the offer when the only explicit edit is cleared to null (never fills from ambient fields)', async () => {
    // Category set then cleared on a row that has an ambient payee AND ambient category.
    await page.evaluate(() => window.fixtureLatest.edit.startEdit('row-1', 'categoryId'))
    await commit('row-1', 'categoryId', 'cat-1')
    await commit('row-1', 'categoryId', null)
    await page.evaluate(() => window.fixtureLatest.edit.exitRowEdit('row-1'))
    await flushFrames()

    expect((await readState()).makeRuleSnap).toBeNull()

    // Payee set then cleared on a row that also has an ambient category.
    await page.evaluate(() => window.fixtureLatest.edit.startEdit('row-2', 'payeeId'))
    await commit('row-2', 'payeeId', 'pay-1')
    await commit('row-2', 'payeeId', null)
    await page.evaluate(() => window.fixtureLatest.edit.exitRowEdit('row-2'))
    await flushFrames()

    expect((await readState()).makeRuleSnap).toBeNull()
  })

  it('cancels a queued promotion rAF when the user starts editing again before the frame fires', async () => {
    await page.evaluate(() => window.fixtureLatest.edit.startEdit('row-1', 'categoryId'))
    await commit('row-1', 'categoryId', 'cat-1')

    // Exit and immediately re-enter synchronously — rAF cannot interleave between them.
    await page.evaluate(() => {
      window.fixtureLatest.edit.exitRowEdit('row-1')
      window.fixtureLatest.edit.startEdit('row-1', 'payeeId')
    })
    await flushFrames()

    const duringEdit = await readState()
    expect(duringEdit.editingRowId).toBe('row-1')
    expect(duringEdit.makeRuleSnap).toBeNull()

    // Subsequent edits in the new session only capture the new session's fields.
    await commit('row-1', 'payeeId', 'pay-2')
    await page.evaluate(() => window.fixtureLatest.edit.exitRowEdit('row-1'))
    await flushFrames()
    expect((await readState()).makeRuleSnap).toEqual({
      description: 'Synthetic row-1',
      payeeId: 'pay-2',
      payeeName: 'Apple',
      categoryId: null,
      categoryName: null,
    })
  })

  it('only the latest of two quick row promotions is shown after rAF flushes', async () => {
    await page.evaluate(() => window.fixtureLatest.edit.startEdit('row-1', 'categoryId'))
    await commit('row-1', 'categoryId', 'cat-1')

    await page.evaluate(() => {
      window.fixtureLatest.edit.exitRowEdit('row-1')
      window.fixtureLatest.edit.startEdit('row-2', 'payeeId')
    })
    await commit('row-2', 'payeeId', 'pay-2')
    await page.evaluate(() => window.fixtureLatest.edit.exitRowEdit('row-2'))
    await flushFrames()

    const state = await readState()
    expect(state.lastEditedRowId).toBe('row-2')
    expect(state.makeRuleSnap).toEqual({
      description: 'Synthetic row-2',
      payeeId: 'pay-2',
      payeeName: 'Apple',
      categoryId: null,
      categoryName: null,
    })
  })

  it('async PATCH resolution and late failure never overwrite a newer staged snap', async () => {
    let releaseFirst: (() => void) | undefined
    const firstGate = new Promise<void>((resolve) => { releaseFirst = resolve })
    let calls = 0
    patchHandler = async (route) => {
      calls += 1
      if (calls === 1) await firstGate
      await route.fulfill({ status: 200, json: { ok: true } })
    }

    await page.evaluate(() => window.fixtureLatest.edit.startEdit('row-1', 'categoryId'))
    // Dispatch first PATCH without awaiting its network completion.
    void page.evaluate(() => { void window.fixtureLatest.edit.commitEdit('row-1', 'categoryId', 'cat-1') })
    await page.waitForFunction(() => window.fixtureLatest.localRows[0]?.categoryId === 'cat-1')

    // Stage a newer category edit and exit before the first PATCH resolves.
    await commit('row-1', 'categoryId', 'cat-2')
    await page.evaluate(() => window.fixtureLatest.edit.exitRowEdit('row-1'))
    await flushFrames()
    expect((await readState()).makeRuleSnap).toBeNull()

    // Late first PATCH success must not revert the snap.
    releaseFirst?.()
    await page.waitForFunction(() => window.fixtureLatest.edit.makeRuleSnap?.categoryId === 'cat-2')
    expect((await readState()).makeRuleSnap?.categoryId).toBe('cat-2')

    // Failed edits must not be offered as saved changes.
    patchHandler = async (route) => { await route.fulfill({ status: 500, json: { error: 'Synthetic failure' } }) }
    await page.evaluate(() => window.fixtureLatest.edit.startEdit('row-1', 'payeeId'))
    await commit('row-1', 'payeeId', 'pay-1')
    expect((await readState()).makeRuleSnap).toBeNull() // startEdit cleared previous offer
    await page.evaluate(() => window.fixtureLatest.edit.exitRowEdit('row-1'))
    await flushFrames()
    expect((await readState()).makeRuleSnap).toBeNull()
  })
})
