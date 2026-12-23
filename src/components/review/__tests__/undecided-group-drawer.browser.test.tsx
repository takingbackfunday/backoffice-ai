import { build } from 'esbuild'
import { chromium } from 'playwright-core'
import { describe, expect, it } from 'vitest'
import type { Page } from 'playwright-core'

type RecordedCall = {
  kind: string
  url?: string
  id?: string
  ids?: string[]
  select?: boolean
  body?: { transactionIds: string[]; [key: string]: unknown }
}

const choices = [
  { projectId: 'oak', name: 'Oak', role: 'STANDARD', effect: 'Include in this activity.' },
  { projectId: 'pine', name: 'Pine', role: 'STANDARD', effect: 'Include in this activity.' },
  { projectId: 'personal-1', name: 'Personal', role: 'PERSONAL', effect: 'Keep in bank history, exclude from business results' },
  { projectId: null, name: 'Unassigned', role: null, effect: 'Leave undecided.' },
]

function groupedItem(count = 3) {
  return {
    itemKey: 'undecided_group:USD:bright-cleaning', itemType: 'UNDECIDED_ASSIGNMENT', disposition: 'OPEN', version: 'v1', note: null,
    reason: 'Category set — assignment still undecided.', rowCount: count, totalAmount: (-60 * count).toFixed(2), currency: 'USD',
    rows: Array.from({ length: count }, (_, i) => ({
      id: `tx-${i + 1}`, date: `2026-12-0${(i % 9) + 1}`, description: `Bright Cleaning ${i + 1}`, amount: '-60.00',
      account: 'Checking', currency: 'USD', personalLines: 0, assignment: 'Unassigned', projectId: null,
      category: 'Cleaning', legacy: false, split: false, linked: false, locked: false,
      version: { updatedAt: '2026-12-01T00:00:00.000Z', splitRevision: 0 },
    })),
  }
}

async function buildDrawerHarness(item: ReturnType<typeof groupedItem>, rulesEnabled = false) {
  return build({ write: false, bundle: true, jsx: 'automatic', platform: 'browser',
    define: { 'process.env.NODE_ENV': '"production"' },
    banner: { js: 'var process = { env: { NODE_ENV: "production" } };' },
    stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
      import { useState } from 'react'
      import { createRoot } from 'react-dom/client'
      import { UndecidedGroupDrawer } from '@/components/review/undecided-group-drawer'
      const item = ${JSON.stringify(item)}
      window.__calls = []
      function Harness() {
        const [error, setError] = useState('')
        const actions = {
          base: '/api/reviews/r1', busy: false,
          approve: async approval => {
            window.__calls.push({ kind: 'approve', url: approval.url, body: approval.body })
            if (window.__failApprove) { setError('Assignment could not be saved.'); return undefined }
            return { id: 'rcpt-1', actionType: 'ASSIGNMENT_BATCH_APPLY',
              summary: approval.body.transactionIds.length + ' entries assigned',
              createdAt: '2026-12-15T10:00:00.000Z', idempotencyKey: approval.body.idempotencyKey,
              targetIds: approval.body.transactionIds, reversesReceiptId: null, reversedByReceipt: null, beforeState: {},
              afterState: approval.body.offerRule && !window.__suppressPendingOffer ? { ruleOffer: { status: 'pending', keyword: approval.body.offerRule.keyword } } : {} }
          },
          patch: async body => { window.__calls.push({ kind: 'patch', body }); return true },
        }
        return <UndecidedGroupDrawer reviewId="r1" item={item} businessType="property"
          projectChoices={[{ projectId: 'oak', name: 'Oak', role: 'STANDARD' }, { projectId: 'pine', name: 'Pine', role: 'STANDARD' }, { projectId: 'personal-1', name: 'Personal', role: 'PERSONAL' }]}
          actions={actions} error={error} rulesEnabled={${rulesEnabled}}
          onClose={() => { window.__calls.push({ kind: 'close' }) }}
          onNext={() => { window.__calls.push({ kind: 'next' }) }}
          onViewReceipt={() => { window.__calls.push({ kind: 'view-receipt' }) }} />
      }
      createRoot(document.getElementById('root')).render(<Harness />)
    ` } })
}

type MockOptions = {
  blockedIds?: string[]
  delayWithoutBlocked?: boolean
  ruleCheck?: 'keyword' | 'winner' | 'fail' | 'partialOverlap'
}

async function mockDrawerRoutes(page: Page, options: MockOptions = {}) {
  const previewBodies: Array<Record<string, unknown>> = []
  const ruleCheckBodies: Array<Record<string, unknown>> = []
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
      const blockedIds = options.blockedIds ?? []
      const blocked = body.transactionIds.filter(id => blockedIds.includes(id))
      if (options.delayWithoutBlocked && blocked.length === 0) await new Promise(resolve => setTimeout(resolve, 1500))
      const eligible = body.transactionIds.filter(id => !blockedIds.includes(id))
      const names: Record<string, string> = { oak: 'Oak', pine: 'Pine', 'personal-1': 'Personal' }
      return route.fulfill({ json: { data: {
        reviewId: 'r1', previewVersion: `pv-${eligible.length}`, targetProjectId: body.projectId,
        targetName: body.projectId ? names[body.projectId] ?? body.projectId : 'Unassigned',
        targetRole: body.projectId === 'oak' || body.projectId === 'pine' ? 'STANDARD' : body.projectId ? 'PERSONAL' : null,
        businessType: 'property', totalSelected: body.transactionIds.length, eligibleCount: eligible.length,
        blockedRows: blocked.map(id => ({ id, reason: 'Already assigned to this destination.', description: `Bright Cleaning ${id.slice(3)}` })),
        currencyTotals: [{ currency: 'USD', count: eligible.length, totalAmount: (-60 * eligible.length).toFixed(2) }],
        pendingSuggestionCount: 0, impact: [],
        expectedVersions: Object.fromEntries(eligible.map(id => [id, { updatedAt: '2026-12-01T00:00:00.000Z', splitRevision: 0 }])),
      } } })
    }
    if (path === '/api/reviews/r1/category-batch/rule-check') {
      const body = request.postDataJSON() as { transactionIds: string[] }
      ruleCheckBodies.push(body)
      if (options.ruleCheck === 'fail') return route.fulfill({ status: 500, json: { error: 'Rule check unavailable.' } })
      if (options.ruleCheck === 'partialOverlap') {
        return route.fulfill({ json: { data: {
          activeRuleCount: 2, evaluatedIds: body.transactionIds, suggestedKeyword: null,
          winners: [
            { ruleId: 'rule-all', ruleName: 'Cleaning rule', priority: 40, categoryId: 'cat-1', categoryName: 'Cleaning',
              transactionIds: body.transactionIds, setsProject: false, projectName: null, setsPayee: false },
            { ruleId: 'rule-one', ruleName: 'First entry rule', priority: 30, categoryId: 'cat-1', categoryName: 'Cleaning',
              transactionIds: body.transactionIds.slice(0, 1), setsProject: false, projectName: null, setsPayee: false },
          ],
        } } })
      }
      if (options.ruleCheck === 'winner') {
        return route.fulfill({ json: { data: {
          activeRuleCount: 1, evaluatedIds: body.transactionIds, suggestedKeyword: null,
          winners: [{ ruleId: 'rule-1', ruleName: 'Cleaning rule', priority: 40, categoryId: 'cat-1', categoryName: 'Cleaning',
            transactionIds: body.transactionIds, setsProject: false, projectName: null, setsPayee: false }],
        } } })
      }
      return route.fulfill({ json: { data: {
        activeRuleCount: 0, evaluatedIds: body.transactionIds, winners: [], suggestedKeyword: 'Bright Cleaning',
      } } })
    }
    if (path === '/api/reviews/r1/rule-offers/rcpt-1/preview') {
      return route.fulfill({ json: { data: {
        status: 'ready', keyword: 'Bright Cleaning', priority: 40, categoryName: 'Cleaning',
        selectedCount: 2, matchedSelectedCount: 2, excludedMatches: [], displaced: [], competing: [],
        previewVersion: 'opv-1', previewHash: 'hash-1', expiresAt: new Date(Date.now() + 3600_000).toISOString(),
        projectName: 'Oak', receiptProjectName: 'Oak',
      } } })
    }
    if (path === '/api/reviews/r1/rule-offers/rcpt-1/decline') {
      return route.fulfill({ json: { data: { status: 'declined' } } })
    }
    return route.fulfill({ json: { data: null } })
  })
  return { previewBodies, ruleCheckBodies }
}

async function openDrawer(page: Page, js: { outputFiles: Array<{ text: string }> }) {
  await page.goto('http://localhost/')
  await page.addStyleTag({ content: '[role="dialog"]{position:fixed!important;z-index:40!important;inset:0;margin:auto;width:min(32rem,calc(100% - 2rem));max-height:90vh;overflow:auto;background:white;padding:1rem}' })
  await page.addScriptTag({ content: js.outputFiles[0].text })
  await page.getByRole('heading', { name: 'Choose one assignment for this group' }).waitFor()
}

describe('undecided group drawer in Chrome', () => {
  it('previews blocked rows, unchecks them synchronously, applies and advances from the receipt', { timeout: 30_000 }, async () => {
    const js = await buildDrawerHarness(groupedItem())
    const browser = await chromium.launch({ channel: 'chrome' })
    try {
      const page = await browser.newPage({ viewport: { width: 375, height: 812 } })
      page.setDefaultTimeout(8000)
      const errors: Error[] = []
      page.on('pageerror', error => errors.push(error))
      const { previewBodies } = await mockDrawerRoutes(page, { blockedIds: ['tx-3'], delayWithoutBlocked: true })
      await openDrawer(page, js)

      // Small groups show the selected count and total too, not just batches.
      await page.getByText(/3 selected · USD -180\.00 selected/).waitFor()
      // Nothing is preselected and every row starts checked.
      expect(await page.evaluate(() => document.querySelectorAll('input[type="radio"]:checked').length)).toBe(0)
      expect(await page.getByRole('button', { name: 'Apply assignment' }).isDisabled()).toBe(true)
      for (const n of [1, 2, 3]) {
        expect(await page.getByLabel(`Include Bright Cleaning ${n} on 2026-12-0${n}`).isChecked()).toBe(true)
      }

      await page.getByLabel('Oak').check()
      await page.getByText('2 of 3 entries → Oak').waitFor()
      await page.getByText('Bright Cleaning 3: Already assigned to this destination.').waitFor()
      await page.getByText('Cannot apply: Already assigned to this destination.').waitFor()
      expect(await page.getByRole('button', { name: 'Apply to 2 entries' }).isDisabled()).toBe(true)

      await page.getByRole('button', { name: 'Uncheck 1 blocked entry' }).click()
      // The old preview is gone synchronously while the new one is in flight.
      const apply = page.getByRole('button', { name: 'Apply assignment' })
      await apply.waitFor()
      expect(await apply.isDisabled()).toBe(true)
      expect(await page.getByText('2 of 3 entries → Oak').count()).toBe(0)

      await page.getByText('2 of 2 entries → Oak').waitFor()
      await page.getByRole('button', { name: 'Apply to 2 entries' }).click()
      await page.getByRole('heading', { name: 'Assignment receipt' }).waitFor()
      await page.getByText('2 entries assigned').waitFor()
      await page.getByRole('button', { name: 'View receipt' }).click()
      await page.getByRole('button', { name: 'Next' }).waitFor()
      const calls = await page.evaluate(() => (window as unknown as { __calls: Array<RecordedCall> }).__calls)
      expect(calls.some(c => c.kind === 'view-receipt')).toBe(true)
      const approvals = calls.filter(c => c.kind === 'approve')
      expect(approvals).toHaveLength(1)
      expect(approvals[0]).toMatchObject({
        url: '/api/reviews/r1/assignment-batch/commit',
        body: { transactionIds: ['tx-1', 'tx-2'], projectId: 'oak', previewVersion: 'pv-2' },
      })
      expect(approvals[0].body).not.toHaveProperty('offerRule')
      expect(previewBodies.at(-1)).toEqual({ transactionIds: ['tx-1', 'tx-2'], projectId: 'oak' })
      expect(errors).toEqual([])
    } finally { await browser.close() }
  })

  it('offers a saved rule only after a clean check, sends excluded ids, hides the project opt-out and declines harmlessly', { timeout: 30_000 }, async () => {
    const js = await buildDrawerHarness(groupedItem(), true)
    const browser = await chromium.launch({ channel: 'chrome' })
    try {
      const page = await browser.newPage({ viewport: { width: 375, height: 812 } })
      page.setDefaultTimeout(8000)
      const errors: Error[] = []
      page.on('pageerror', error => errors.push(error))
      const { ruleCheckBodies } = await mockDrawerRoutes(page, { ruleCheck: 'keyword' })
      await openDrawer(page, js)

      await page.getByLabel('Include Bright Cleaning 3 on 2026-12-03').uncheck()
      await page.getByText(/2 selected · USD -120\.00 selected/).waitFor()
      await page.getByLabel('Oak').check()
      const offer = page.getByLabel(/Offer to save this for future imports/)
      await offer.waitFor()
      expect(await offer.isChecked()).toBe(false)
      expect(ruleCheckBodies.at(-1)).toEqual({ transactionIds: ['tx-1', 'tx-2'] })

      await offer.check()
      await page.getByText('2 of 2 entries → Oak').waitFor()
      await page.getByRole('button', { name: 'Apply to 2 entries' }).click()

      await page.getByRole('heading', { name: 'Assignment receipt' }).waitFor()
      await page.getByRole('heading', { name: 'Save this as a rule for future imports?' }).waitFor()
      await page.getByText('Set property to Oak').waitFor()
      expect(await page.getByText('Also assign future imports to Oak').count()).toBe(0)

      await page.getByRole('button', { name: 'Keep one-time change' }).click()
      await page.getByText('Kept as a one-time change.').waitFor()
      // Declining changed nothing about the assignment itself.
      await page.getByText('2 entries assigned').waitFor()
      const calls = await page.evaluate(() => (window as unknown as { __calls: Array<RecordedCall> }).__calls)
      const approvals = calls.filter(c => c.kind === 'approve')
      expect(approvals).toHaveLength(1)
      expect(approvals[0].body).toMatchObject({ offerRule: { keyword: 'Bright Cleaning', excludedIds: ['tx-3'] } })

      await page.getByRole('button', { name: 'Next' }).click()
      expect(calls.some(c => c.kind === 'next')).toBe(false)
      const after = await page.evaluate(() => (window as unknown as { __calls: Array<RecordedCall> }).__calls)
      expect(after.some(c => c.kind === 'next')).toBe(true)
      expect(errors).toEqual([])
    } finally { await browser.close() }
  })

  it('shows the existing-rule summary instead of the offer checkbox when a rule wins, and still assigns', { timeout: 30_000 }, async () => {
    const js = await buildDrawerHarness(groupedItem(), true)
    const browser = await chromium.launch({ channel: 'chrome' })
    try {
      const page = await browser.newPage({ viewport: { width: 375, height: 812 } })
      page.setDefaultTimeout(8000)
      const errors: Error[] = []
      page.on('pageerror', error => errors.push(error))
      await mockDrawerRoutes(page, { ruleCheck: 'winner' })
      await openDrawer(page, js)

      await page.getByLabel('Oak').check()
      await page.getByText('Cleaning rule matches 3 of 3 → Cleaning').waitFor()
      expect(await page.getByText('Offer to save this for future imports').count()).toBe(0)
      await page.getByText('3 of 3 entries → Oak').waitFor()
      const apply = page.getByRole('button', { name: 'Apply to 3 entries' })
      expect(await apply.isDisabled()).toBe(false)
      await apply.click()
      await page.getByRole('heading', { name: 'Assignment receipt' }).waitFor()
      const calls = await page.evaluate(() => (window as unknown as { __calls: Array<RecordedCall> }).__calls)
      const approvals = calls.filter(c => c.kind === 'approve')
      expect(approvals).toHaveLength(1)
      expect(approvals[0].body).not.toHaveProperty('offerRule')
      expect(errors).toEqual([])
    } finally { await browser.close() }
  })

  it('refetches the rule check when switching between STANDARD destinations', { timeout: 30_000 }, async () => {
    const js = await buildDrawerHarness(groupedItem(), true)
    const browser = await chromium.launch({ channel: 'chrome' })
    try {
      const page = await browser.newPage({ viewport: { width: 375, height: 812 } })
      page.setDefaultTimeout(8000)
      const errors: Error[] = []
      page.on('pageerror', error => errors.push(error))
      const { ruleCheckBodies } = await mockDrawerRoutes(page, { ruleCheck: 'keyword' })
      await openDrawer(page, js)

      await page.getByLabel('Oak').check()
      const offer = page.getByLabel(/Offer to save this for future imports/)
      await offer.waitFor()
      await offer.check()
      expect(ruleCheckBodies).toHaveLength(1)

      await page.getByLabel('Pine').check()
      await page.getByText('3 of 3 entries → Pine').waitFor()
      await offer.waitFor()
      expect(await offer.isChecked()).toBe(false)
      expect(ruleCheckBodies.length).toBeGreaterThan(1)
      expect(ruleCheckBodies.at(-1)).toEqual({ transactionIds: ['tx-1', 'tx-2', 'tx-3'] })

      await page.getByRole('button', { name: 'Apply to 3 entries' }).click()
      await page.getByRole('heading', { name: 'Assignment receipt' }).waitFor()
      expect(await page.getByText(/No future-import rule was offered/).count()).toBe(0)
      const calls = await page.evaluate(() => (window as unknown as { __calls: Array<RecordedCall> }).__calls)
      expect(calls.filter(c => c.kind === 'approve')[0].body).not.toHaveProperty('offerRule')
      expect(errors).toEqual([])
    } finally { await browser.close() }
  })

  it('restores the preview and rule check when selecting an unchanged subset', { timeout: 30_000 }, async () => {
    const js = await buildDrawerHarness(groupedItem(), true)
    const browser = await chromium.launch({ channel: 'chrome' })
    try {
      const page = await browser.newPage({ viewport: { width: 375, height: 812 } })
      page.setDefaultTimeout(8000)
      const errors: Error[] = []
      page.on('pageerror', error => errors.push(error))
      const { previewBodies, ruleCheckBodies } = await mockDrawerRoutes(page, { ruleCheck: 'partialOverlap' })
      await openDrawer(page, js)

      await page.getByLabel('Oak').check()
      await page.getByText('Existing rules match part of this selection').waitFor()
      await page.getByText('3 of 3 entries → Oak').waitFor()
      const previewCount = previewBodies.length
      const checkCount = ruleCheckBodies.length

      await page.getByRole('button', { name: 'Select just these 3 entries' }).click()
      await page.getByText('3 of 3 entries → Oak').waitFor()
      await page.getByRole('button', { name: 'Select just these 3 entries' }).waitFor()
      expect(previewBodies.length).toBeGreaterThan(previewCount)
      expect(ruleCheckBodies.length).toBeGreaterThan(checkCount)
      expect(await page.getByRole('button', { name: 'Apply to 3 entries' }).isDisabled()).toBe(false)
      expect(errors).toEqual([])
    } finally { await browser.close() }
  })

  it('does not run a rule check or offer for a PERSONAL destination', { timeout: 30_000 }, async () => {
    const js = await buildDrawerHarness(groupedItem(), true)
    const browser = await chromium.launch({ channel: 'chrome' })
    try {
      const page = await browser.newPage({ viewport: { width: 375, height: 812 } })
      page.setDefaultTimeout(8000)
      const errors: Error[] = []
      page.on('pageerror', error => errors.push(error))
      const { ruleCheckBodies } = await mockDrawerRoutes(page, { ruleCheck: 'keyword' })
      await openDrawer(page, js)

      await page.getByLabel(/Mark as personal/).check()
      await page.getByText('3 of 3 entries → Personal').waitFor()
      expect(ruleCheckBodies).toHaveLength(0)
      expect(await page.getByText('Offer to save this for future imports').count()).toBe(0)

      await page.getByRole('button', { name: 'Apply to 3 entries' }).click()
      await page.getByRole('heading', { name: 'Assignment receipt' }).waitFor()
      expect(await page.getByRole('heading', { name: 'Save this as a rule for future imports?' }).count()).toBe(0)
      expect(await page.getByText(/No future-import rule was offered/).count()).toBe(0)
      const calls = await page.evaluate(() => (window as unknown as { __calls: Array<RecordedCall> }).__calls)
      expect(calls.filter(c => c.kind === 'approve')[0].body).not.toHaveProperty('offerRule')
      expect(errors).toEqual([])
    } finally { await browser.close() }
  })

  it('explains when an offer was requested but the saved receipt has no pending offer', { timeout: 30_000 }, async () => {
    const js = await buildDrawerHarness(groupedItem(), true)
    const browser = await chromium.launch({ channel: 'chrome' })
    try {
      const page = await browser.newPage({ viewport: { width: 375, height: 812 } })
      page.setDefaultTimeout(8000)
      const errors: Error[] = []
      page.on('pageerror', error => errors.push(error))
      await mockDrawerRoutes(page, { ruleCheck: 'keyword' })
      await openDrawer(page, js)

      await page.getByLabel('Oak').check()
      const offer = page.getByLabel(/Offer to save this for future imports/)
      await offer.waitFor()
      await offer.check()
      await page.evaluate(() => { (window as unknown as { __suppressPendingOffer: boolean }).__suppressPendingOffer = true })
      await page.getByText('3 of 3 entries → Oak').waitFor()
      await page.getByRole('button', { name: 'Apply to 3 entries' }).click()

      await page.getByRole('heading', { name: 'Assignment receipt' }).waitFor()
      await page.getByText(/No future-import rule was offered/).waitFor()
      expect(await page.getByRole('heading', { name: 'Save this as a rule for future imports?' }).count()).toBe(0)
      await page.getByRole('button', { name: 'Next' }).waitFor()
      const calls = await page.evaluate(() => (window as unknown as { __calls: Array<RecordedCall> }).__calls)
      expect(calls.filter(c => c.kind === 'approve')[0].body).toMatchObject({ offerRule: { keyword: 'Bright Cleaning' } })
      expect(errors).toEqual([])
    } finally { await browser.close() }
  })

  it('keeps the selection and shows the error when saving fails', { timeout: 30_000 }, async () => {
    const js = await buildDrawerHarness(groupedItem())
    const browser = await chromium.launch({ channel: 'chrome' })
    try {
      const page = await browser.newPage({ viewport: { width: 375, height: 812 } })
      page.setDefaultTimeout(8000)
      const errors: Error[] = []
      page.on('pageerror', error => errors.push(error))
      await mockDrawerRoutes(page)
      await openDrawer(page, js)

      await page.getByLabel('Oak').check()
      await page.getByText('3 of 3 entries → Oak').waitFor()
      await page.evaluate(() => { (window as unknown as { __failApprove: boolean }).__failApprove = true })
      await page.getByRole('button', { name: 'Apply to 3 entries' }).click()
      await page.getByText(/Assignment could not be saved\. Nothing was applied and your selection is unchanged/).waitFor()
      await page.getByRole('heading', { name: 'Choose one assignment for this group' }).waitFor()
      expect(await page.getByLabel('Include Bright Cleaning 2 on 2026-12-02').isChecked()).toBe(true)
      expect(await page.getByRole('button', { name: 'Next' }).count()).toBe(0)
      const calls = await page.evaluate(() => (window as unknown as { __calls: Array<RecordedCall> }).__calls)
      expect(calls.some(c => c.kind === 'next')).toBe(false)
      expect(errors).toEqual([])
    } finally { await browser.close() }
  })

  it('applies oversized groups in explicit batches of at most 500', { timeout: 90_000 }, async () => {
    const bigItem = groupedItem(501)
    const js = await build({ write: false, bundle: true, jsx: 'automatic', platform: 'browser',
      define: { 'process.env.NODE_ENV': '"production"' },
      banner: { js: 'var process = { env: { NODE_ENV: "production" } };' },
      stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
        import { useState } from 'react'
        import { createRoot } from 'react-dom/client'
        import { UndecidedGroupDrawer } from '@/components/review/undecided-group-drawer'
        const snapshot = ${JSON.stringify(bigItem)}
        window.__calls = []
        function Harness() {
          const [liveItem, setLiveItem] = useState(snapshot)
          const actions = {
            base: '/api/reviews/r1', busy: false,
            approve: async approval => {
              window.__calls.push({ kind: 'approve', body: approval.body })
              const ids = approval.body.transactionIds
              setLiveItem(previous => {
                const remaining = previous.rows.filter(row => !ids.includes(row.id))
                return { ...previous, rows: remaining, rowCount: remaining.length }
              })
              return { id: 'rcpt-batch', actionType: 'ASSIGNMENT_BATCH_APPLY', summary: ids.length + ' entries assigned',
                createdAt: '2026-12-15T10:00:00.000Z', idempotencyKey: approval.body.idempotencyKey,
                targetIds: ids, reversesReceiptId: null, reversedByReceipt: null, beforeState: {}, afterState: {} }
            },
            patch: async () => true,
          }
          return <UndecidedGroupDrawer reviewId="r1" item={liveItem} businessType="property" actions={actions} error=""
            onClose={() => { window.__calls.push({ kind: 'close' }) }}
            onNext={() => { window.__calls.push({ kind: 'next' }) }} />
        }
        createRoot(document.getElementById('root')).render(<Harness />)
      ` } })
    const browser = await chromium.launch({ channel: 'chrome' })
    try {
      const page = await browser.newPage({ viewport: { width: 375, height: 812 } })
      page.setDefaultTimeout(15_000)
      const errors: Error[] = []
      page.on('pageerror', error => errors.push(error))
      const { previewBodies } = await mockDrawerRoutes(page)
      await openDrawer(page, js)
      await page.getByText('Batch 1 of 2').first().waitFor()

      await page.getByLabel('Oak').check()
      await page.getByText('500 of 500 entries → Oak').waitFor()
      expect(previewBodies.at(-1)?.transactionIds).toHaveLength(500)

      await page.getByRole('button', { name: 'Apply to 500 entries' }).click()
      await page.getByRole('heading', { name: 'Assignment receipt' }).waitFor()
      await page.getByRole('button', { name: 'Next batch' }).click()
      await page.getByText('Batch 2 of 2').first().waitFor()
      await page.getByText('1 of 1 entry → Oak').waitFor()
      expect(previewBodies.at(-1)?.transactionIds).toEqual(['tx-501'])

      await page.getByRole('button', { name: 'Apply to 1 entry' }).click()
      await page.getByRole('heading', { name: 'Assignment receipt' }).waitFor()
      await page.getByRole('button', { name: 'Next' }).click()
      const calls = await page.evaluate(() => (window as unknown as { __calls: Array<RecordedCall> }).__calls)
      expect(calls.filter(c => c.kind === 'approve').map(c => c.body?.transactionIds.length)).toEqual([500, 1])
      expect(calls.some(c => c.kind === 'next')).toBe(true)
      expect(errors).toEqual([])
    } finally { await browser.close() }
  })

  it('workspace routes grouped items to the drawer and counts items when finishing', { timeout: 30_000 }, async () => {
    const item = groupedItem()
    const detail = {
      id: 'r1', status: 'IN_PROGRESS', periodStart: '2026-12-01', periodEnd: '2026-12-31', periodLabel: 'December 2026',
      accountIds: ['a1'], businessType: 'property', preparedVersion: 'pv-ready', canComplete: false, gapCount: 0,
      openItems: 1, deferred: 0, categories: [{ id: 'cat-1', name: 'Cleaning' }], receipts: [], importBatchIds: [],
      features: { broadBatch: false },
      queue: { groups: [], exceptions: [], personal: [], alreadyCategorized: [], undecided: [item], total: 3, truncated: false, warning: null },
      coverage: [{
        accountId: 'a1', accountName: 'Checking', currency: 'USD', rowCountInPeriod: 3,
        earliestTxDateInPeriod: '2026-12-01', latestTxDateInPeriod: '2026-12-31', latestTxDateOverall: '2026-12-31',
        lastImportAt: '2026-12-15T00:00:00.000Z', hasZeroRowsInPeriod: false, hasTrailingGap: false,
        reconciliationNote: 'Observed from bank records. Statement reconciliation is separate in Tax Close.',
      }],
      totals: [{
        currency: 'USD', transactionCount: 3, truncated: false, inflow: '0.00', outflow: '180.00', net: '-180.00',
        assignedInflow: '0.00', assignedOutflow: '0.00', personalNet: '0.00', overheadNet: '0.00', undecidedLines: 3,
        undecidedInflow: '0.00', undecidedOutflow: '180.00',
      }],
    }
    const js = await build({ write: false, bundle: true, jsx: 'automatic', platform: 'browser',
      define: { 'process.env.NODE_ENV': '"production"' },
      banner: { js: 'var process = { env: { NODE_ENV: "production" } };' },
      stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
        import { createRoot } from 'react-dom/client'
        import { ReviewWorkspace } from '@/components/review/review-workspace'
        createRoot(document.getElementById('root')).render(<ReviewWorkspace id="r1" />)
      ` } })
    const browser = await chromium.launch({ channel: 'chrome' })
    try {
      const page = await browser.newPage({ viewport: { width: 375, height: 812 } })
      page.setDefaultTimeout(8000)
      const errors: Error[] = []
      page.on('pageerror', error => errors.push(error))
      await page.route('**/*', async route => {
        const request = route.request()
        const path = new URL(request.url()).pathname
        if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<body><div id="root"></div></body>' })
        if (path === '/api/reviews/r1' && request.method() === 'GET') return route.fulfill({ json: { data: detail } })
        if (path === '/api/reviews/r1/assignment-batch/preview' && request.method() === 'GET') {
          return route.fulfill({ json: { data: { reviewId: 'r1', businessType: 'property', choices } } })
        }
        return route.fulfill({ json: { data: null } })
      })
      await page.goto('http://localhost/')
      await page.addStyleTag({ content: '[role="dialog"]{position:fixed!important;z-index:40!important;inset:0;margin:auto;width:min(32rem,calc(100% - 2rem));max-height:90vh;overflow:auto;background:white;padding:1rem}' })
      await page.addScriptTag({ content: js.outputFiles[0].text })
      await page.getByRole('heading', { name: 'Review queue' }).waitFor()
      await page.getByRole('heading', { name: 'project assignment · Bright Cleaning 1 · 3 entries' }).waitFor()
      await page.getByRole('button', { name: 'Choose assignment' }).click()
      await page.getByRole('heading', { name: 'Choose one assignment for this group' }).waitFor()
      await page.getByRole('button', { name: 'Back' }).click()
      await page.getByRole('heading', { name: 'Choose one assignment for this group' }).waitFor({ state: 'hidden' })

      await page.getByRole('button', { name: 'Finish review' }).first().click()
      await page.getByRole('heading', { name: 'Finish review?' }).waitFor()
      await page.getByText('Undecided assignment still open: 1. Assign it or defer/dismiss it to finish without open items.').waitFor()
      expect(errors).toEqual([])
    } finally { await browser.close() }
  })

  it('queue list checkbox selects a whole group and shows indeterminate for a partial selection', { timeout: 30_000 }, async () => {
    const item = groupedItem()
    const detail = {
      id: 'r1', businessType: 'property',
      queue: { groups: [], exceptions: [], personal: [], alreadyCategorized: [], undecided: [item], total: 3, truncated: false, warning: null },
    }
    const js = await build({ write: false, bundle: true, jsx: 'automatic', platform: 'browser',
      define: { 'process.env.NODE_ENV': '"production"' },
      banner: { js: 'var process = { env: { NODE_ENV: "production" } };' },
      stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
        import { useState } from 'react'
        import { createRoot } from 'react-dom/client'
        import { ReviewQueueList } from '@/components/review/review-queue-list'
        const detail = ${JSON.stringify(detail)}
        window.__calls = []
        function Harness() {
          const [selectedIds, setSelectedIds] = useState(new Set(['tx-1']))
          return <ReviewQueueList review={detail} busy={false}
            onSelect={() => {}} onDisposition={() => {}} onChanged={() => {}}
            selectedIds={selectedIds}
            onToggleSelect={id => window.__calls.push({ kind: 'toggle', id })}
            onToggleSelectMany={(ids, select) => {
              window.__calls.push({ kind: 'toggle-many', ids, select })
              setSelectedIds(previous => {
                const next = new Set(previous)
                for (const id of ids) { if (select) next.add(id); else next.delete(id) }
                return next
              })
              return true
            }} />
        }
        createRoot(document.getElementById('root')).render(<Harness />)
      ` } })
    const browser = await chromium.launch({ channel: 'chrome' })
    try {
      const page = await browser.newPage({ viewport: { width: 375, height: 812 } })
      page.setDefaultTimeout(8000)
      const errors: Error[] = []
      page.on('pageerror', error => errors.push(error))
      await page.route('**/*', async route => {
        if (new URL(route.request().url()).pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<body><div id="root"></div></body>' })
        return route.fulfill({ json: { data: null } })
      })
      await page.goto('http://localhost/')
      await page.addScriptTag({ content: js.outputFiles[0].text })
      const box = page.getByLabel('Select all 3 Bright Cleaning 1 entries for batch assignment')
      await box.waitFor()
      expect(await page.evaluate(() => {
        const el = document.querySelector<HTMLInputElement>('input[type="checkbox"][aria-label^="Select all"]')
        return { checked: el?.checked, indeterminate: el?.indeterminate }
      })).toEqual({ checked: false, indeterminate: true })

      await box.click()
      expect(await page.evaluate(() => {
        const el = document.querySelector<HTMLInputElement>('input[type="checkbox"][aria-label^="Select all"]')
        return { checked: el?.checked, indeterminate: el?.indeterminate }
      })).toEqual({ checked: true, indeterminate: false })

      await box.click()
      expect(await page.evaluate(() => document.querySelector<HTMLInputElement>('input[type="checkbox"][aria-label^="Select all"]')?.checked)).toBe(false)
      const calls = await page.evaluate(() => (window as unknown as { __calls: Array<RecordedCall> }).__calls)
      expect(calls).toEqual([
        { kind: 'toggle-many', ids: ['tx-1', 'tx-2', 'tx-3'], select: true },
        { kind: 'toggle-many', ids: ['tx-1', 'tx-2', 'tx-3'], select: false },
      ])
      expect(errors).toEqual([])
    } finally { await browser.close() }
  })
})
