import { build } from 'esbuild'
import { chromium } from 'playwright-core'
import { describe, expect, it } from 'vitest'

const choices = [
  { projectId: 'oak', name: 'Oak', role: 'STANDARD', effect: 'Include in this activity.' },
  { projectId: 'personal', name: 'Personal', role: 'PERSONAL', effect: 'Keep in bank history, exclude from business results' },
  { projectId: null, name: 'Unassigned', role: null, effect: 'Leave undecided.' },
]

describe('assignment batch dialog in Chrome', () => {
  it('previews blocked rows, unchecks them, confirms one destination and shows the receipt', { timeout: 30_000 }, async () => {
    const js = await build({ write: false, bundle: true, jsx: 'automatic', platform: 'browser',
      define: { 'process.env.NODE_ENV': '"production"' },
      banner: { js: 'var process = { env: { NODE_ENV: "production" } };' },
      stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
        import { useState } from 'react'
        import { createRoot } from 'react-dom/client'
        import { AssignmentBatchDialog } from '@/components/review/assignment-batch-dialog'
        window.__calls = []
        const actions = {
          base: '/api/reviews/r1', busy: false,
          approve: async approval => {
            window.__calls.push({ kind: 'approve', url: approval.url, body: approval.body })
            return { id: 'rcpt-1', actionType: 'ASSIGNMENT_BATCH_APPLY', summary: '2 entries · USD -120.00 → Oak',
              createdAt: '2026-12-16T10:00:00.000Z', idempotencyKey: approval.body.idempotencyKey, targetIds: ['tx-1', 'tx-2'],
              reversesReceiptId: null, reversedByReceipt: null, beforeState: {}, afterState: {} }
          },
          patch: async () => true,
        }
        function Harness() {
          const [ids, setIds] = useState(['tx-1', 'tx-2', 'tx-3'])
          return <AssignmentBatchDialog reviewId="r1" businessType="property" selectedIds={ids} actions={actions}
            onDeselect={blocked => { window.__calls.push({ kind: 'deselect', blocked }); setIds(previous => previous.filter(id => !blocked.includes(id))) }}
            onDone={() => { window.__calls.push({ kind: 'done' }) }} onClose={() => { window.__calls.push({ kind: 'close' }) }} />
        }
        createRoot(document.getElementById('root')).render(<Harness />)
      ` } })
    const browser = await chromium.launch({ channel: 'chrome' })
    try {
      const page = await browser.newPage({ viewport: { width: 375, height: 812 } })
      page.setDefaultTimeout(8000)
      const errors: Error[] = []
      page.on('pageerror', error => errors.push(error))
      const previewBodies: Array<Record<string, unknown>> = []
      await page.route('**/*', async route => {
        const request = route.request()
        const path = new URL(request.url()).pathname
        if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<body><div id="root"></div></body>' })
        if (path === '/api/reviews/r1/assignment-batch/preview' && request.method() === 'GET') {
          return route.fulfill({ json: { data: { reviewId: 'r1', businessType: 'property', choices } } })
        }
        if (path === '/api/reviews/r1/assignment-batch/preview' && request.method() === 'POST') {
          const body = request.postDataJSON() as { transactionIds: string[]; projectId: string | null }
          previewBodies.push(body)
          const blocked = body.transactionIds.includes('tx-3')
          const eligible = body.transactionIds.filter(id => id !== 'tx-3')
          return route.fulfill({ json: { data: {
            reviewId: 'r1', previewVersion: `pv-${eligible.length}`, targetProjectId: body.projectId, targetName: 'Oak', targetRole: 'STANDARD',
            businessType: 'property', totalSelected: body.transactionIds.length, eligibleCount: eligible.length,
            blockedRows: blocked ? [{ id: 'tx-3', reason: 'Already assigned to this destination.', description: 'Bright Cleaning 3' }] : [],
            currencyTotals: [{ currency: 'USD', count: eligible.length, totalAmount: (-60 * eligible.length).toFixed(2) }],
            pendingSuggestionCount: 0, impact: [],
            expectedVersions: Object.fromEntries(eligible.map(id => [id, { updatedAt: '2026-12-10T00:00:00.000Z', splitRevision: 0 }])),
          } } })
        }
        return route.fulfill({ json: { data: null } })
      })
      await page.goto('http://localhost/')
      await page.addStyleTag({ content: '[role="dialog"]{position:fixed!important;z-index:40!important;inset:0;margin:auto;width:min(32rem,calc(100% - 2rem));max-height:90vh;overflow:auto;background:white;padding:1rem}' })
      await page.addScriptTag({ content: js.outputFiles[0].text })
      await page.getByRole('heading', { name: 'Assign selected entries' }).waitFor()
      await page.getByText('3 entries selected. Choose one destination').waitFor()

      await page.getByLabel('Oak').check()
      await page.getByText('2 of 3 entries → Oak').waitFor()
      await page.getByText('Bright Cleaning 3: Already assigned to this destination.').waitFor()
      expect(await page.getByRole('button', { name: 'Apply to 2 entries' }).isDisabled()).toBe(true)
      expect(previewBodies.at(-1)).toEqual({ transactionIds: ['tx-1', 'tx-2', 'tx-3'], projectId: 'oak' })

      await page.getByRole('button', { name: 'Uncheck 1 blocked entry' }).click()
      await page.getByText('2 of 2 entries → Oak').waitFor()
      expect(previewBodies.at(-1)).toEqual({ transactionIds: ['tx-1', 'tx-2'], projectId: 'oak' })
      const apply = page.getByRole('button', { name: 'Apply to 2 entries' })
      expect(await apply.isDisabled()).toBe(false)
      await apply.click()

      await page.getByRole('heading', { name: 'Assignment receipt' }).waitFor()
      await page.getByText('2 entries · USD -120.00 → Oak').waitFor()
      await page.getByRole('button', { name: 'Done' }).click()
      const calls = await page.evaluate(() => (window as unknown as { __calls: Array<Record<string, unknown>> }).__calls)
      expect(calls.filter(call => call.kind === 'deselect')).toEqual([{ kind: 'deselect', blocked: ['tx-3'] }])
      const approvals = calls.filter(call => call.kind === 'approve')
      expect(approvals).toHaveLength(1)
      expect(approvals[0]).toMatchObject({
        url: '/api/reviews/r1/assignment-batch/commit',
        body: { transactionIds: ['tx-1', 'tx-2'], projectId: 'oak', previewVersion: 'pv-2' },
      })
      expect(calls.some(call => call.kind === 'done')).toBe(true)
      expect(errors).toEqual([])
    } finally { await browser.close() }
  })

  it('refuses to preview or apply more than 500 entries', { timeout: 30_000 }, async () => {
    const manyIds = Array.from({ length: 501 }, (_, i) => `tx-${i + 1}`)
    const js = await build({ write: false, bundle: true, jsx: 'automatic', platform: 'browser',
      define: { 'process.env.NODE_ENV': '"production"' },
      banner: { js: 'var process = { env: { NODE_ENV: "production" } };' },
      stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
        import { createRoot } from 'react-dom/client'
        import { AssignmentBatchDialog } from '@/components/review/assignment-batch-dialog'
        const actions = { base: '/api/reviews/r1', busy: false, approve: async () => { throw new Error('must not approve') }, patch: async () => true }
        createRoot(document.getElementById('root')).render(
          <AssignmentBatchDialog reviewId="r1" businessType="property" selectedIds={${JSON.stringify(manyIds)}} actions={actions}
            onDeselect={() => {}} onDone={() => {}} onClose={() => {}} />
        )
      ` } })
    const browser = await chromium.launch({ channel: 'chrome' })
    try {
      const page = await browser.newPage({ viewport: { width: 375, height: 812 } })
      page.setDefaultTimeout(8000)
      const errors: Error[] = []
      page.on('pageerror', error => errors.push(error))
      const previewPosts: unknown[] = []
      await page.route('**/*', async route => {
        const request = route.request()
        const path = new URL(request.url()).pathname
        if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<body><div id="root"></div></body>' })
        if (path === '/api/reviews/r1/assignment-batch/preview' && request.method() === 'POST') {
          previewPosts.push(request.postDataJSON())
          return route.fulfill({ json: { data: null } })
        }
        if (path === '/api/reviews/r1/assignment-batch/preview' && request.method() === 'GET') {
          return route.fulfill({ json: { data: { reviewId: 'r1', businessType: 'property', choices } } })
        }
        return route.fulfill({ json: { data: null } })
      })
      await page.goto('http://localhost/')
      await page.addStyleTag({ content: '[role="dialog"]{position:fixed!important;z-index:40!important;inset:0;margin:auto;width:min(32rem,calc(100% - 2rem));max-height:90vh;overflow:auto;background:white;padding:1rem}' })
      await page.addScriptTag({ content: js.outputFiles[0].text })
      await page.getByRole('heading', { name: 'Assign selected entries' }).waitFor()
      await page.getByText(/At most 500 entries can be assigned at once\. 501 entries are selected/).waitFor()
      await page.getByLabel('Oak').check()
      await page.waitForTimeout(300)
      expect(previewPosts).toEqual([])
      expect(await page.getByRole('button', { name: 'Apply assignment' }).isDisabled()).toBe(true)
      expect(errors).toEqual([])
    } finally { await browser.close() }
  })

  it('clears the old preview synchronously when the selection changes', { timeout: 30_000 }, async () => {
    const js = await build({ write: false, bundle: true, jsx: 'automatic', platform: 'browser',
      define: { 'process.env.NODE_ENV': '"production"' },
      banner: { js: 'var process = { env: { NODE_ENV: "production" } };' },
      stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
        import { useState } from 'react'
        import { createRoot } from 'react-dom/client'
        import { AssignmentBatchDialog } from '@/components/review/assignment-batch-dialog'
        window.__calls = []
        const actions = {
          base: '/api/reviews/r1', busy: false,
          approve: async approval => {
            window.__calls.push({ kind: 'approve', body: approval.body })
            return { id: 'rcpt-1', actionType: 'ASSIGNMENT_BATCH_APPLY', summary: 'assigned',
              createdAt: '2026-12-16T10:00:00.000Z', idempotencyKey: approval.body.idempotencyKey, targetIds: approval.body.transactionIds,
              reversesReceiptId: null, reversedByReceipt: null, beforeState: {}, afterState: {} }
          },
          patch: async () => true,
        }
        function Harness() {
          const [ids, setIds] = useState(['tx-1', 'tx-2', 'tx-3'])
          return <AssignmentBatchDialog reviewId="r1" businessType="property" selectedIds={ids} actions={actions}
            onDeselect={blocked => setIds(previous => previous.filter(id => !blocked.includes(id)))}
            onDone={() => {}} onClose={() => {}} />
        }
        createRoot(document.getElementById('root')).render(<Harness />)
      ` } })
    const browser = await chromium.launch({ channel: 'chrome' })
    try {
      const page = await browser.newPage({ viewport: { width: 375, height: 812 } })
      page.setDefaultTimeout(8000)
      const errors: Error[] = []
      page.on('pageerror', error => errors.push(error))
      const previewBodies: Array<{ transactionIds: string[] }> = []
      await page.route('**/*', async route => {
        const request = route.request()
        const path = new URL(request.url()).pathname
        if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<body><div id="root"></div></body>' })
        if (path === '/api/reviews/r1/assignment-batch/preview' && request.method() === 'GET') {
          return route.fulfill({ json: { data: { reviewId: 'r1', businessType: 'property', choices } } })
        }
        if (path === '/api/reviews/r1/assignment-batch/preview' && request.method() === 'POST') {
          const body = request.postDataJSON() as { transactionIds: string[]; projectId: string | null }
          previewBodies.push(body)
          if (!body.transactionIds.includes('tx-3')) await new Promise(resolve => setTimeout(resolve, 1500))
          const blocked = body.transactionIds.includes('tx-3')
          const eligible = body.transactionIds.filter(id => id !== 'tx-3')
          return route.fulfill({ json: { data: {
            reviewId: 'r1', previewVersion: `pv-${eligible.length}`, targetProjectId: body.projectId, targetName: 'Oak', targetRole: 'STANDARD',
            businessType: 'property', totalSelected: body.transactionIds.length, eligibleCount: eligible.length,
            blockedRows: blocked ? [{ id: 'tx-3', reason: 'Already assigned to this destination.', description: 'Bright Cleaning 3' }] : [],
            currencyTotals: [{ currency: 'USD', count: eligible.length, totalAmount: (-60 * eligible.length).toFixed(2) }],
            pendingSuggestionCount: 0, impact: [],
            expectedVersions: Object.fromEntries(eligible.map(id => [id, { updatedAt: '2026-12-10T00:00:00.000Z', splitRevision: 0 }])),
          } } })
        }
        return route.fulfill({ json: { data: null } })
      })
      await page.goto('http://localhost/')
      await page.addStyleTag({ content: '[role="dialog"]{position:fixed!important;z-index:40!important;inset:0;margin:auto;width:min(32rem,calc(100% - 2rem));max-height:90vh;overflow:auto;background:white;padding:1rem}' })
      await page.addScriptTag({ content: js.outputFiles[0].text })
      await page.getByRole('heading', { name: 'Assign selected entries' }).waitFor()
      await page.getByLabel('Oak').check()
      await page.getByText('2 of 3 entries → Oak').waitFor()

      await page.getByRole('button', { name: 'Uncheck 1 blocked entry' }).click()
      // While the new preview is in flight, the old one must already be gone:
      // the button falls back to the generic label and cannot confirm.
      const apply = page.getByRole('button', { name: 'Apply assignment' })
      await apply.waitFor()
      expect(await apply.isDisabled()).toBe(true)
      expect(await page.getByText('2 of 3 entries → Oak').count()).toBe(0)

      await page.getByText('2 of 2 entries → Oak').waitFor()
      await page.getByRole('button', { name: 'Apply to 2 entries' }).click()
      await page.getByRole('heading', { name: 'Assignment receipt' }).waitFor()
      const calls = await page.evaluate(() => (window as unknown as { __calls: Array<{ kind: string; body?: { transactionIds?: string[]; previewVersion?: string } }> }).__calls)
      const approvals = calls.filter(call => call.kind === 'approve')
      expect(approvals).toHaveLength(1)
      expect(approvals[0].body).toMatchObject({ transactionIds: ['tx-1', 'tx-2'], previewVersion: 'pv-2' })
      expect(previewBodies.at(-1)).toEqual({ transactionIds: ['tx-1', 'tx-2'], projectId: 'oak' })
      expect(errors).toEqual([])
    } finally { await browser.close() }
  })
})
