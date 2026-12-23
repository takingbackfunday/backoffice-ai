import { build } from 'esbuild'
import { chromium } from 'playwright-core'
import { describe, expect, it } from 'vitest'

const item = {
  itemKey: 'undecided:tx-1', itemType: 'UNDECIDED_ASSIGNMENT', disposition: 'OPEN', version: 'v1', note: null,
  reason: 'Category set — assignment still undecided.', rowCount: 1, totalAmount: '-45.00', currency: 'USD',
  rows: [{
    id: 'tx-1', date: '2026-12-12', description: 'Groceries', amount: '-45.00', account: 'Checking', currency: 'USD',
    personalLines: 0, assignment: 'Unassigned', projectId: null, category: 'Groceries', legacy: false, split: false,
    linked: false, locked: false, version: { updatedAt: '2026-12-12T00:00:00.000Z', splitRevision: 0 },
  }],
}

const projects = [
  { id: 'oak-1', name: 'Oak Street', type: 'PROPERTY', isActive: true, accountingRole: 'STANDARD' },
  { id: 'personal-1', name: 'Personal', type: 'OTHER', isActive: true, accountingRole: 'PERSONAL' },
]

function assignmentPreview(currentProjectId: string) {
  return {
    transactionId: 'tx-1', date: '2026-12-12', description: 'Groceries', amount: '-45.00', account: 'Checking',
    currency: 'USD', category: 'Groceries',
    current: currentProjectId === 'oak-1'
      ? { projectId: 'oak-1', name: 'Oak Street', role: 'STANDARD' }
      : { projectId: 'personal-1', name: 'Personal', role: 'PERSONAL' },
    blocked: null, pendingSuggestions: 0, businessType: 'property', projects, impact: [],
    choices: [
      { projectId: 'oak-1', name: 'Oak Street', role: 'STANDARD', effect: 'Include in this activity.', previewVersion: 'pv-oak' },
      { projectId: 'personal-1', name: 'Personal', role: 'PERSONAL', effect: 'Keep in bank history, exclude from business results.', previewVersion: 'pv-personal' },
    ],
  }
}

async function bundleExceptionDrawer() {
  return build({ write: false, bundle: true, jsx: 'automatic', platform: 'browser',
    define: { 'process.env.NODE_ENV': '"production"' },
    banner: { js: 'var process = { env: { NODE_ENV: "production" } };' },
    stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
      import { createRoot } from 'react-dom/client'
      import { ReviewExceptionDrawer } from '@/components/review/review-exception-drawer'
      const item = ${JSON.stringify(item)}
      window.__calls = []
      const actions = { base: '/api/reviews/r1', busy: false, approve: async () => undefined, patch: async () => true }
      createRoot(document.getElementById('root')).render(
        <ReviewExceptionDrawer reviewId="r1" item={item} businessType="property" actions={actions} error=""
          onChanged={() => { window.__calls.push({ kind: 'changed' }) }}
          onNext={() => { window.__calls.push({ kind: 'next' }) }}
          onViewReceipt={() => { window.__calls.push({ kind: 'view-receipt' }) }}
          onClose={() => { window.__calls.push({ kind: 'close' }) }} />
      )
    ` } })
}

async function mockAssignmentRoutes(page: import('playwright-core').Page) {
  await page.route('**/*', async route => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<body><div id="root"></div></body>' })
    const body = request.postData() ? request.postDataJSON() as Record<string, unknown> : null
    if (url.pathname === '/api/transactions/tx-1' && request.method() === 'GET') {
      return route.fulfill({ json: { data: assignmentPreview('oak-1') } })
    }
    if (url.pathname === '/api/transactions/tx-1' && request.method() === 'PATCH') {
      return route.fulfill({ json: { data: {
        id: 'rcpt-a1', actionType: 'ASSIGNMENT_SET', summary: 'USD -45.00 · Oak Street → Personal',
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
}

async function assignToPersonal(page: import('playwright-core').Page) {
  await page.getByRole('heading', { name: 'Choose an assignment' }).waitFor()
  await page.getByRole('button', { name: 'Change assignment for Groceries' }).click()
  await page.getByLabel('Mark as personal').waitFor()
  await page.getByLabel('Mark as personal').check()
  await page.getByRole('button', { name: 'Continue' }).click()
  await page.getByRole('heading', { name: 'Confirm assignment' }).waitFor()
  await page.getByRole('button', { name: 'Confirm assignment' }).click()
  await page.getByRole('heading', { name: 'Assignment receipt' }).waitFor()
}

describe('review exception drawer in Chrome', () => {
  it('shows the saved confirmation with Next after a fresh assignment', { timeout: 30_000 }, async () => {
    const js = await bundleExceptionDrawer()
    const browser = await chromium.launch({ channel: 'chrome' })
    try {
      const page = await browser.newPage({ viewport: { width: 375, height: 812 } })
      page.setDefaultTimeout(8000)
      const errors: Error[] = []
      page.on('pageerror', error => errors.push(error))
      await mockAssignmentRoutes(page)
      await page.goto('http://localhost/')
      await page.addStyleTag({ content: '[role="dialog"]{position:fixed!important;z-index:40!important;inset:0;margin:auto;width:min(32rem,calc(100% - 2rem));max-height:90vh;overflow:auto;background:white;padding:1rem}' })
      await page.addScriptTag({ content: js.outputFiles[0].text })
      await page.getByText(/Not assigned yet/).waitFor()
      expect(await page.getByText(/Assigned to Unassigned/).count()).toBe(0)
      await assignToPersonal(page)
      await page.getByRole('button', { name: 'Done' }).click()
      await page.getByText('Assignment saved').waitFor()
      await page.getByRole('button', { name: 'View receipt' }).waitFor()
      await page.getByRole('button', { name: 'Next' }).click()
      expect(await page.evaluate(() => (window as unknown as { __calls: { kind: string }[] }).__calls.some(call => call.kind === 'next'))).toBe(true)
      expect(errors).toEqual([])
    } finally { await browser.close() }
  })

  it('does not offer Next after correcting the assignment (a reversal receipt)', { timeout: 30_000 }, async () => {
    const js = await bundleExceptionDrawer()
    const browser = await chromium.launch({ channel: 'chrome' })
    try {
      const page = await browser.newPage({ viewport: { width: 375, height: 812 } })
      page.setDefaultTimeout(8000)
      const errors: Error[] = []
      page.on('pageerror', error => errors.push(error))
      await mockAssignmentRoutes(page)
      await page.goto('http://localhost/')
      await page.addStyleTag({ content: '[role="dialog"]{position:fixed!important;z-index:40!important;inset:0;margin:auto;width:min(32rem,calc(100% - 2rem));max-height:90vh;overflow:auto;background:white;padding:1rem}' })
      await page.addScriptTag({ content: js.outputFiles[0].text })
      await assignToPersonal(page)
      await page.getByRole('button', { name: 'Correct this' }).click()
      await page.getByRole('heading', { name: 'Confirm correction' }).waitFor()
      await page.getByLabel('Reason for correction').fill('Wrong personal choice')
      await page.getByRole('button', { name: 'Confirm correction' }).click()
      await page.getByText('USD -45.00 · Personal → Oak Street').waitFor()
      await page.getByRole('button', { name: 'Done' }).click()
      // The correction refreshed the drawer but must not masquerade as a fresh
      // assignment decision: no "Assignment saved" confirmation, no Next.
      await page.getByRole('heading', { name: 'Choose an assignment' }).waitFor()
      expect(await page.getByText('Assignment saved').count()).toBe(0)
      expect(await page.getByRole('button', { name: 'Next' }).count()).toBe(0)
      expect(errors).toEqual([])
    } finally { await browser.close() }
  })
})
