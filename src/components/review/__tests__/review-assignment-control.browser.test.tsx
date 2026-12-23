import { build } from 'esbuild'
import { chromium } from 'playwright-core'
import { describe, expect, it } from 'vitest'

describe('review assignment control in Chrome', () => {
  it('offers Mark as personal, confirms with reviewId and corrects via the review receipt route', { timeout: 30_000 }, async () => {
    const js = await build({ write: false, bundle: true, jsx: 'automatic', platform: 'browser',
      define: { 'process.env.NODE_ENV': '"production"' },
      banner: { js: 'var process = { env: { NODE_ENV: "production" } };' },
      stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
        import { createRoot } from 'react-dom/client'
        import { ReviewAssignmentControl } from '@/components/review/review-assignment-control'
        window.__changed = 0
        createRoot(document.getElementById('root')).render(
          <ReviewAssignmentControl reviewId="r1" businessType="property"
            row={{ id: 'tx-1', description: 'Groceries', assignment: 'Client A', split: false }}
            onChanged={() => { window.__changed += 1 }} />
        )
      ` } })
    const browser = await chromium.launch({ channel: 'chrome' })
    try {
      const page = await browser.newPage({ viewport: { width: 375, height: 812 } })
      page.setDefaultTimeout(8000)
      const errors: Error[] = []
      page.on('pageerror', error => errors.push(error))
      const calls: Array<{ method: string; path: string; query: string; body: Record<string, unknown> | null }> = []
      const projects = [
        { id: 'oak-1', name: 'Oak Street', type: 'PROPERTY', isActive: true, accountingRole: 'STANDARD' },
        { id: 'personal-1', name: 'Personal', type: 'OTHER', isActive: true, accountingRole: 'PERSONAL' },
        { id: 'overhead-1', name: 'Business overhead', type: 'OTHER', isActive: true, accountingRole: 'SHARED_OVERHEAD' },
      ]
      const preview = {
        transactionId: 'tx-1', date: '2026-12-12', description: 'Groceries', amount: '-45.00', account: 'Checking',
        currency: 'USD', category: 'Groceries', current: { projectId: 'oak-1', name: 'Oak Street', role: 'STANDARD' },
        blocked: null, pendingSuggestions: 0, businessType: 'property', projects, impact: [],
        choices: [
          { projectId: 'oak-1', name: 'Oak Street', role: 'STANDARD', effect: 'Include in this activity.', previewVersion: 'pv-oak' },
          { projectId: 'personal-1', name: 'Personal', role: 'PERSONAL', effect: 'Keep in bank history, exclude from business results.', previewVersion: 'pv-personal' },
          { projectId: 'overhead-1', name: 'Business overhead', role: 'SHARED_OVERHEAD', effect: 'Shared costs across the business', previewVersion: 'pv-overhead' },
          { projectId: null, name: 'Unassigned', role: null, effect: 'Leave undecided.', previewVersion: 'pv-none' },
        ],
      }
      await page.route('**/*', async route => {
        const request = route.request()
        const url = new URL(request.url())
        if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<body><div id="root"></div></body>' })
        const body = request.postData() ? request.postDataJSON() as Record<string, unknown> : null
        calls.push({ method: request.method(), path: url.pathname, query: url.search, body })
        if (url.pathname === '/api/transactions/tx-1' && request.method() === 'GET') {
          return route.fulfill({ json: { data: preview } })
        }
        if (url.pathname === '/api/transactions/tx-1' && request.method() === 'PATCH') {
          return route.fulfill({ json: { data: {
            id: 'rcpt-a1', actionType: 'ASSIGNMENT_SET', summary: 'USD -45.00 · Oak Street → Mark as personal',
            createdAt: '2026-12-15T10:00:00.000Z', idempotencyKey: body?.idempotencyKey, targetIds: ['tx-1'],
            reversesReceiptId: null, reversedByReceipt: null, beforeState: {}, afterState: {},
          } } })
        }
        if (url.pathname === '/api/reviews/receipts/rcpt-a1/reverse' && request.method() === 'GET') {
          return route.fulfill({ json: { data: { original: 'USD -45.00 · Oak Street → Personal',
            effect: 'Restore Oak Street on this entry.', previewVersion: 'pv-correct' } } })
        }
        if (url.pathname === '/api/reviews/receipts/rcpt-a1/reverse' && request.method() === 'POST') {
          return route.fulfill({ json: { data: {
            id: 'rcpt-a2', actionType: 'ASSIGNMENT_REVERSE', summary: 'USD -45.00 · Personal → Oak Street',
            createdAt: '2026-12-15T10:01:00.000Z', idempotencyKey: body?.idempotencyKey, targetIds: ['tx-1'],
            reversesReceiptId: 'rcpt-a1', reversedByReceipt: null, beforeState: {}, afterState: {},
          } } })
        }
        return route.fulfill({ json: { data: null } })
      })
      await page.goto('http://localhost/')
      await page.addStyleTag({ content: '[role="dialog"]{position:fixed!important;z-index:40!important;inset:0;margin:auto;width:min(32rem,calc(100% - 2rem));max-height:90vh;overflow:auto;background:white;padding:1rem}' })
      await page.addScriptTag({ content: js.outputFiles[0].text })
      await page.getByRole('button', { name: 'Change assignment for Groceries' }).click()
      await page.getByRole('heading', { name: 'Change assignment' }).waitFor()
      await page.getByText('Current: Client A').waitFor()
      // The dialog description renders before the asynchronous preview choices.
      await page.getByLabel('Mark as personal').waitFor()
      expect(await page.getByText('Business overhead').count()).toBeGreaterThan(0)
      await page.getByLabel('Mark as personal').check()
      await page.getByText('Keep in bank history, exclude from business results. The amount and category stay the same. No payment or deposit will be recorded.').waitFor()
      await page.getByRole('button', { name: 'Continue' }).click()
      await page.getByRole('heading', { name: 'Confirm assignment' }).waitFor()
      await page.getByText('Oak Street → Personal').waitFor()
      await page.getByText('Keep in bank history, exclude from business results. The amount and category stay the same. No payment or deposit will be recorded.').waitFor()
      expect(await page.evaluate(() => (window as unknown as { __changed: number }).__changed)).toBe(0)
      await page.getByRole('button', { name: 'Confirm assignment' }).click()
      await page.getByRole('heading', { name: 'Assignment receipt' }).waitFor()
      expect(calls.find(call => call.method === 'GET' && call.path === '/api/transactions/tx-1')?.query).toBe('?reviewId=r1')
      const patch = calls.find(call => call.method === 'PATCH' && call.path === '/api/transactions/tx-1')
      expect(patch?.body).toMatchObject({ reviewId: 'r1', projectId: 'personal-1', previewVersion: 'pv-personal' })
      expect(typeof patch?.body?.idempotencyKey).toBe('string')
      expect(await page.evaluate(() => (window as unknown as { __changed: number }).__changed)).toBe(0)

      await page.getByRole('button', { name: 'Correct this' }).click()
      await page.getByRole('heading', { name: 'Confirm correction' }).waitFor()
      await page.getByLabel('Reason for correction').fill('Wrong personal choice')
      await page.getByRole('button', { name: 'Confirm correction' }).click()
      await page.getByText('USD -45.00 · Personal → Oak Street').waitFor()
      const reverse = calls.find(call => call.method === 'POST' && call.path === '/api/reviews/receipts/rcpt-a1/reverse')
      expect(reverse?.body).toMatchObject({ reason: 'Wrong personal choice', previewVersion: 'pv-correct' })
      expect(calls.some(call => call.path.startsWith('/api/transactions/receipts/'))).toBe(false)
      await page.getByRole('button', { name: 'Done' }).click()
      expect(await page.evaluate(() => (window as unknown as { __changed: number }).__changed)).toBe(1)
      expect(errors).toEqual([])
    } finally { await browser.close() }
  })
})
