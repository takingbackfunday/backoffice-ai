import { build } from 'esbuild'
import { chromium } from 'playwright-core'
import { describe, expect, it } from 'vitest'

const item = {
  itemKey: 'group:USD:clean', itemType: 'CATEGORY_GROUP', disposition: 'OPEN', version: 'v1', note: null,
  reason: 'Same payee or similar description.', rowCount: 3, totalAmount: '-180.00', currency: 'USD',
  rows: ['tx-1', 'tx-2', 'tx-3'].map((id, index) => ({
    id, date: `2026-12-0${index + 1}`, description: `Bright Cleaning ${index + 1}`, amount: '-60.00',
    account: 'Checking', currency: 'USD', personalLines: 0, assignment: 'Client A', projectId: 'client-1',
    category: null, legacy: false, split: false, linked: false, locked: false,
    version: { updatedAt: '2026-12-10T00:00:00.000Z', splitRevision: 0 },
  })),
}

describe('category group drawer in Chrome', () => {
  it('excludes rows, previews the live total and confirms a category batch', { timeout: 30_000 }, async () => {
    const js = await build({ write: false, bundle: true, jsx: 'automatic', platform: 'browser',
      define: { 'process.env.NODE_ENV': '"production"' },
      banner: { js: 'var process = { env: { NODE_ENV: "production" } };' },
      stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
        import { createRoot } from 'react-dom/client'
        import { CategoryGroupDrawer } from '@/components/review/category-group-drawer'
        const item = ${JSON.stringify(item)}
        window.__calls = []
        const actions = {
          base: '/api/reviews/r1', busy: false,
          approve: async approval => {
            window.__calls.push({ kind: 'approve', url: approval.url, body: approval.body })
            return { id: 'rcpt-1', actionType: 'CATEGORY_BATCH_APPLY', summary: '2 entries · USD -120.00 → Cleaning',
              createdAt: '2026-12-15T10:00:00.000Z', idempotencyKey: approval.body.idempotencyKey, targetIds: ['tx-1', 'tx-2'],
              reversesReceiptId: null, reversedByReceipt: null, beforeState: {}, afterState: { undecidedAssignmentCount: 2 } }
          },
          patch: async () => true,
        }
        createRoot(document.getElementById('root')).render(
          <CategoryGroupDrawer reviewId="r1" item={item} categories={[{ id: 'cat-1', name: 'Cleaning' }, { id: 'cat-2', name: 'Repairs' }]}
            actions={actions} error="" onClose={() => { window.__calls.push({ kind: 'close' }) }} />
        )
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
        if (path === '/api/reviews/r1/category-batch/preview') {
          const body = request.postDataJSON() as { transactionIds: string[]; targetCategoryId: string }
          previewBodies.push(body)
          return route.fulfill({ json: { data: {
            itemKey: item.itemKey, previewVersion: `pv-${body.transactionIds.length}`,
            eligibleCount: body.transactionIds.length, excludedCount: 3 - body.transactionIds.length,
            totalAmount: (-60 * body.transactionIds.length).toFixed(2), currency: 'USD',
            targetCategoryId: body.targetCategoryId, targetCategoryName: 'Cleaning',
            expectedVersions: Object.fromEntries(body.transactionIds.map(id => [id, { updatedAt: '2026-12-10T00:00:00.000Z', splitRevision: 0 }])),
            blockedRows: [], rows: [], undecidedAssignmentCount: body.transactionIds.length,
          } } })
        }
        return route.fulfill({ json: { data: null } })
      })
      await page.goto('http://localhost/')
      await page.addStyleTag({ content: '[role="dialog"]{position:fixed!important;z-index:40!important;inset:0;margin:auto;width:min(32rem,calc(100% - 2rem));max-height:90vh;overflow:auto;background:white;padding:1rem}' })
      await page.addScriptTag({ content: js.outputFiles[0].text })
      await page.getByRole('heading', { name: 'Choose one category for this group' }).waitFor()

      await page.getByRole('button', { name: 'Choose a category' }).click()
      await page.getByLabel('Search categories').fill('clean')
      await page.getByLabel('Search categories').press('Enter')
      await page.getByText('3 of 3 entries · USD -180.00 → Cleaning').waitFor()
      expect(previewBodies.at(-1)).toEqual({ transactionIds: ['tx-1', 'tx-2', 'tx-3'], targetCategoryId: 'cat-1' })

      await page.getByLabel('Include Bright Cleaning 3 on 2026-12-03').uncheck()
      await page.getByText('2 of 3 entries · USD -120.00 → Cleaning').waitFor()
      expect(await page.getByText(/1 entry excluded/).count()).toBe(1)
      expect(previewBodies.at(-1)).toEqual({ transactionIds: ['tx-1', 'tx-2'], targetCategoryId: 'cat-1' })
      await page.getByText(/assignment stays Unassigned for 2 selected entries/).waitFor()

      await page.getByRole('button', { name: 'Apply to 2 entries' }).click()
      await page.getByRole('heading', { name: 'Category receipt' }).waitFor()
      await page.getByText(/2 entries are still Unassigned/).waitFor()
      const approvals = await page.evaluate(() => (window as unknown as { __calls: { kind: string; url?: string; body?: { transactionIds?: string[]; previewVersion?: string } }[] }).__calls.filter(call => call.kind === 'approve'))
      expect(approvals).toHaveLength(1)
      expect(approvals[0]).toMatchObject({
        url: '/api/reviews/r1/category-batch/commit',
        body: { transactionIds: ['tx-1', 'tx-2'], previewVersion: 'pv-2' },
      })
      expect(errors).toEqual([])
    } finally { await browser.close() }
  })

  it('applies oversized groups batch by batch as applied rows leave the item on reload', { timeout: 90_000 }, async () => {
    const bigItem = bulkItem(1201)
    const js = await buildBulkHarness(bigItem)
    const browser = await chromium.launch({ channel: 'chrome' })
    try {
      const page = await browser.newPage({ viewport: { width: 375, height: 812 } })
      page.setDefaultTimeout(15_000)
      const errors: Error[] = []
      page.on('pageerror', error => errors.push(error))
      const previewBodies: Array<{ transactionIds: string[] }> = []
      await mockCategoryPreview(page, previewBodies)
      await page.goto('http://localhost/')
      await page.addStyleTag({ content: '[role="dialog"]{position:fixed!important;z-index:40!important;inset:0;margin:auto;width:min(32rem,calc(100% - 2rem));max-height:90vh;overflow:auto;background:white;padding:1rem}' })
      await page.addScriptTag({ content: js.outputFiles[0].text })
      await page.getByRole('heading', { name: 'Choose one category for this group' }).waitFor()
      await page.getByText('Batch 1 of 3').first().waitFor()
      // The footer stays reachable at the bottom of the sheet at 375px.
      const applyBox = await page.getByRole('button', { name: 'Apply category' }).boundingBox()
      expect(applyBox).not.toBeNull()
      expect(applyBox!.y + applyBox!.height).toBeLessThanOrEqual(812)

      await chooseCleaning(page)
      await page.getByText(/500 of 500 entries · USD -30000\.00 → Cleaning/).waitFor()
      expect(previewBodies.at(-1)?.transactionIds).toHaveLength(500)
      expect(previewBodies.at(-1)?.transactionIds[0]).toBe('tx-1')
      expect(previewBodies.at(-1)?.transactionIds.at(-1)).toBe('tx-500')

      await page.getByRole('button', { name: 'Apply to 500 entries' }).click()
      await page.getByRole('heading', { name: 'Category receipt' }).waitFor()
      await page.getByRole('button', { name: 'Next batch' }).click()
      await page.getByText('Batch 2 of 3').first().waitFor()
      await page.getByText(/500 of 500 entries · USD -30000\.00 → Cleaning/).waitFor()
      expect(previewBodies.at(-1)?.transactionIds).toHaveLength(500)
      expect(previewBodies.at(-1)?.transactionIds[0]).toBe('tx-501')
      expect(previewBodies.at(-1)?.transactionIds.at(-1)).toBe('tx-1000')

      await page.getByRole('button', { name: 'Apply to 500 entries' }).click()
      await page.getByRole('heading', { name: 'Category receipt' }).waitFor()
      await page.getByRole('button', { name: 'Next batch' }).click()
      await page.getByText('Batch 3 of 3').first().waitFor()
      await page.getByText(/201 of 201 entries · USD -12060\.00 → Cleaning/).waitFor()
      expect(previewBodies.at(-1)?.transactionIds).toHaveLength(201)
      expect(previewBodies.at(-1)?.transactionIds[0]).toBe('tx-1001')

      await page.getByRole('button', { name: 'Apply to 201 entries' }).click()
      await page.getByRole('heading', { name: 'Category receipt' }).waitFor()
      await page.getByRole('button', { name: 'Next' }).click()
      const calls = await page.evaluate(() => (window as unknown as { __calls: Array<{ kind: string; body?: { transactionIds?: string[] } }> }).__calls)
      expect(calls.some(c => c.kind === 'next')).toBe(true)
      const approvals = calls.filter(c => c.kind === 'approve')
      expect(approvals.map(a => a.body?.transactionIds?.length)).toEqual([500, 500, 201])
      const appliedIds = approvals.flatMap(a => a.body?.transactionIds ?? [])
      expect(new Set(appliedIds).size).toBe(1201)
      expect(errors).toEqual([])
    } finally { await browser.close() }
  })

  it('keeps unchecks across batch navigation and still offers earlier batches after applying a later one', { timeout: 90_000 }, async () => {
    const bigItem = bulkItem(501)
    const js = await buildBulkHarness(bigItem)
    const browser = await chromium.launch({ channel: 'chrome' })
    try {
      const page = await browser.newPage({ viewport: { width: 375, height: 812 } })
      page.setDefaultTimeout(15_000)
      const errors: Error[] = []
      page.on('pageerror', error => errors.push(error))
      const previewBodies: Array<{ transactionIds: string[] }> = []
      await mockCategoryPreview(page, previewBodies)
      await page.goto('http://localhost/')
      await page.addStyleTag({ content: '[role="dialog"]{position:fixed!important;z-index:40!important;inset:0;margin:auto;width:min(32rem,calc(100% - 2rem));max-height:90vh;overflow:auto;background:white;padding:1rem}' })
      await page.addScriptTag({ content: js.outputFiles[0].text })
      await page.getByRole('heading', { name: 'Choose one category for this group' }).waitFor()
      await page.getByText('Batch 1 of 2').first().waitFor()

      await page.getByLabel('Include Bulk 1 on 2026-12-01').uncheck()
      await page.getByRole('button', { name: 'Next batch' }).click()
      await page.getByText('Batch 2 of 2').first().waitFor()
      await chooseCleaning(page)
      await page.getByText(/1 of 1 entries · USD -60\.00 → Cleaning/).waitFor()
      expect(previewBodies.at(-1)?.transactionIds).toEqual(['tx-501'])

      await page.getByRole('button', { name: 'Apply to 1 entry' }).click()
      await page.getByRole('heading', { name: 'Category receipt' }).waitFor()
      await page.getByRole('button', { name: 'Next batch' }).click()
      await page.getByText(/499 of 500 entries · USD -29940\.00 → Cleaning/).waitFor()
      expect(await page.getByLabel('Include Bulk 1 on 2026-12-01').isChecked()).toBe(false)
      const ids = previewBodies.at(-1)?.transactionIds ?? []
      expect(ids).toHaveLength(499)
      expect(ids).not.toContain('tx-1')
      expect(ids).not.toContain('tx-501')
      expect(errors).toEqual([])
    } finally { await browser.close() }
  })

  it('regression: batch 2 of a 520-entry group shows its own total and a fresh preview after re-picking the carried category', { timeout: 90_000 }, async () => {
    const bigItem = transportItem(520)
    const js = await buildTransportHarness(bigItem)
    const browser = await chromium.launch({ channel: 'chrome' })
    try {
      const page = await browser.newPage({ viewport: { width: 375, height: 812 } })
      page.setDefaultTimeout(15_000)
      const errors: Error[] = []
      page.on('pageerror', error => errors.push(error))
      const previewBodies: Array<{ transactionIds: string[]; targetCategoryId: string }> = []
      await page.route('**/*', async route => {
        const request = route.request()
        const path = new URL(request.url()).pathname
        if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<body><div id="root"></div></body>' })
        if (path === '/api/reviews/r1/category-batch/rule-check') {
          const body = request.postDataJSON() as { transactionIds: string[] }
          return route.fulfill({ json: { data: {
            activeRuleCount: 0, evaluatedIds: body.transactionIds, winners: [], suggestedKeyword: null,
          } } })
        }
        if (path === '/api/reviews/r1/category-batch/preview') {
          const body = request.postDataJSON() as { transactionIds: string[]; targetCategoryId: string }
          previewBodies.push(body)
          return route.fulfill({ json: { data: {
            itemKey: bigItem.itemKey, itemKeys: [bigItem.itemKey],
            previewVersion: `pv-${body.transactionIds.length}-${body.transactionIds[0] ?? 'none'}-${body.targetCategoryId}`,
            eligibleCount: body.transactionIds.length, excludedCount: 0,
            totalAmount: (-2 * body.transactionIds.length).toFixed(2), currency: 'EUR',
            targetCategoryId: body.targetCategoryId, targetCategoryName: 'Transport',
            expectedVersions: Object.fromEntries(body.transactionIds.map(id => [id, { updatedAt: '2026-12-10T00:00:00.000Z', splitRevision: 0 }])),
            blockedRows: [], undecidedAssignmentCount: 0,
          } } })
        }
        return route.fulfill({ json: { data: null } })
      })
      await page.goto('http://localhost/')
      await page.addStyleTag({ content: '[role="dialog"]{position:fixed!important;z-index:40!important;inset:0;margin:auto;width:min(32rem,calc(100% - 2rem));max-height:90vh;overflow:auto;background:white;padding:1rem}' })
      await page.addScriptTag({ content: js.outputFiles[0].text })
      await page.getByRole('heading', { name: 'Choose one category for this group' }).waitFor()
      // Bug 1: the header shows the selected rows' total, not the whole group's.
      await page.getByText(/Batch 1 of 2 · showing 500 of 520 remaining entries · 500 selected · EUR -1000\.00 selected/).waitFor()
      expect(await page.getByText(/EUR -1040\.00 selected/).count()).toBe(0)
      // Unchecking a row updates the header's selected count and total.
      await page.getByLabel('Include Transport 1 on 2026-12-01').uncheck()
      await page.getByText(/499 selected · EUR -998\.00 selected/).waitFor()
      await page.getByLabel('Include Transport 1 on 2026-12-01').check()
      await page.getByText(/500 selected · EUR -1000\.00 selected/).waitFor()

      await page.getByRole('button', { name: 'Choose a category' }).click()
      await page.getByLabel('Search categories').fill('transport')
      await page.getByLabel('Search categories').press('Enter')
      await page.getByText(/500 of 500 entries · EUR -1000\.00 → Transport/).waitFor()

      await page.getByRole('button', { name: 'Apply to 500 entries' }).click()
      await page.getByRole('heading', { name: 'Category receipt' }).waitFor()
      await page.getByRole('button', { name: 'Next batch' }).click()

      // Bug 3: this is the second batch, labelled as such with its own total.
      await page.getByText(/Batch 2 of 2 · showing 20 of 20 remaining entries · 20 selected · EUR -40\.00 selected/).waitFor()

      // Bug 2: the carried category is still shown in the picker. Re-picking
      // it must produce a fresh preview for the remaining 20 entries.
      await page.getByRole('button', { name: 'Transport' }).click()
      await page.getByLabel('Search categories').fill('transport')
      await page.getByLabel('Search categories').press('Enter')
      await page.getByText(/20 of 20 entries · EUR -40\.00 → Transport/).waitFor()
      expect(previewBodies.at(-1)?.targetCategoryId).toBe('cat-transport')
      expect(previewBodies.at(-1)?.transactionIds).toHaveLength(20)
      expect(previewBodies.at(-1)?.transactionIds[0]).toBe('tx-501')

      await page.getByRole('button', { name: 'Apply to 20 entries' }).click()
      await page.getByRole('heading', { name: 'Category receipt' }).waitFor()
      const calls = await page.evaluate(() => (window as unknown as { __calls: Array<{ kind: string; body?: { transactionIds?: string[] } }> }).__calls)
      expect(calls.filter(c => c.kind === 'approve').map(a => a.body?.transactionIds?.length)).toEqual([500, 20])
      expect(errors).toEqual([])
    } finally { await browser.close() }
  })

  it('regression: a partial apply re-chunks the remainder with unique labels and a selected-only header total', { timeout: 120_000 }, async () => {
    const bigItem = bulkItem(1000)
    const js = await buildBulkHarness(bigItem)
    const browser = await chromium.launch({ channel: 'chrome' })
    try {
      const page = await browser.newPage({ viewport: { width: 375, height: 812 } })
      page.setDefaultTimeout(15_000)
      const errors: Error[] = []
      page.on('pageerror', error => errors.push(error))
      const previewBodies: Array<{ transactionIds: string[] }> = []
      await mockCategoryPreview(page, previewBodies)
      await page.goto('http://localhost/')
      await page.addStyleTag({ content: '[role="dialog"]{position:fixed!important;z-index:40!important;inset:0;margin:auto;width:min(32rem,calc(100% - 2rem));max-height:90vh;overflow:auto;background:white;padding:1rem}' })
      await page.addScriptTag({ content: js.outputFiles[0].text })
      await page.getByRole('heading', { name: 'Choose one category for this group' }).waitFor()
      await page.getByText(/Batch 1 of 2 · showing 500 of 1000 remaining entries · 500 selected · USD -30000\.00 selected/).waitFor()

      // Uncheck 499 of batch 1 in one in-page pass (each click is a real
      // checkbox toggle through React), leaving only Bulk 1 selected.
      // Re-query by label each iteration: React rerenders detach clicked nodes.
      await page.evaluate(async () => {
        const boxes = () => [...document.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')]
          .filter(box => box.getAttribute('aria-label')?.startsWith('Include Bulk'))
        for (const target of boxes().slice(1)) {
          const label = target.getAttribute('aria-label')
          const fresh = boxes().find(box => box.getAttribute('aria-label') === label)
          if (fresh?.checked) fresh.click()
          await new Promise(resolve => setTimeout(resolve, 0))
        }
      })
      await page.getByText(/1 selected · USD -60\.00 selected/).waitFor()
      expect(await page.getByText(/USD -30000\.00 selected/).count()).toBe(0)

      await chooseCleaning(page)
      await page.getByText(/1 of 500 entries · USD -60\.00 → Cleaning/).waitFor()
      await page.getByRole('button', { name: 'Apply to 1 entry' }).click()
      await page.getByRole('heading', { name: 'Category receipt' }).waitFor()
      await page.getByRole('button', { name: 'Next batch' }).click()

      // No original batch is complete, so the 999 pending rows are numbered
      // over their two new chunks — uniquely, not both "Batch 2 of 2".
      await page.getByText(/^Batch 1 of 2$/).first().waitFor()
      await page.getByText(/showing 500 of 999 remaining entries · 1 selected · USD -60\.00 selected/).waitFor()
      await page.getByRole('button', { name: 'Next batch' }).click()
      await page.getByText(/^Batch 2 of 2$/).first().waitFor()
      await page.getByText(/showing 499 of 999 remaining entries · 499 selected · USD -29940\.00 selected/).waitFor()
      expect(errors).toEqual([])
    } finally { await browser.close() }
  })

  it('business: picker starts empty, carries projectId, and omits it for leave-for-later', { timeout: 30_000 }, async () => {
    const js = await buildBusinessHarness(() => ({ id: 'rcpt-1', actionType: 'CATEGORY_BATCH_APPLY', summary: '3 entries categorized', createdAt: '2026-12-15T10:00:00.000Z', idempotencyKey: 'k', targetIds: ['tx-1', 'tx-2', 'tx-3'], reversesReceiptId: null, reversedByReceipt: null, beforeState: {}, afterState: { undecidedAssignmentCount: 0 } }))
    const browser = await chromium.launch({ channel: 'chrome' })
    try {
      const page = await browser.newPage({ viewport: { width: 375, height: 812 } })
      page.setDefaultTimeout(8000)
      const errors: Error[] = []
      page.on('pageerror', error => errors.push(error))
      const previewBodies: Array<Record<string, unknown>> = []
      await mockBusinessPreview(page, previewBodies)
      await page.goto('http://localhost/')
      await page.addStyleTag({ content: '[role="dialog"]{position:fixed!important;z-index:40!important;inset:0;margin:auto;width:min(32rem,calc(100% - 2rem));max-height:90vh;overflow:auto;background:white;padding:1rem}' })
      await page.addScriptTag({ content: js.outputFiles[0].text })
      await page.getByRole('heading', { name: 'Choose one category for this group' }).waitFor()
      const projectSelect = page.getByLabel(/Property \(optional\)/)
      await projectSelect.waitFor()
      expect(await projectSelect.inputValue()).toBe('')
      expect(await page.locator('option', { hasText: 'Leave for later' }).count()).toBeGreaterThan(0)
      expect(await page.locator('option', { hasText: 'Mark as personal' }).count()).toBe(1)
      expect(await page.getByRole('group', { name: 'Properties' }).count()).toBeGreaterThanOrEqual(0)

      await chooseCleaning(page)
      await page.getByText(/3 of 3 entries · USD -180\.00 → Cleaning/).waitFor()
      expect(previewBodies.at(-1)).not.toHaveProperty('projectId')
      await page.getByText(/leave it for later/).waitFor()

      await projectSelect.selectOption('prop-1')
      await page.getByText('3 of 3 entries · USD -180.00 → Cleaning · 12 Oak St').waitFor()
      expect(previewBodies.at(-1)).toMatchObject({ projectId: 'prop-1', targetCategoryId: 'cat-1' })
      await page.getByText(/1 already-assigned entry will move to 12 Oak St/).waitFor()
      await page.getByText(/Affected draft close: tax year 2026/).waitFor()
      await page.getByText(/Pending payment suggestions: 2/).waitFor()

      await page.getByRole('button', { name: /Apply category and property to 3 entries/ }).click()
      await page.getByRole('heading', { name: 'Category receipt' }).waitFor()
      // The summary already names the property; no repeated saved line.
      expect(await page.getByText(/Category and .* saved →/).count()).toBe(0)
      await page.getByText('3 entries categorized → 12 Oak St').waitFor()
      await page.getByText(/The category and assignment were saved/).waitFor()
      expect(await page.getByText(/still Unassigned/).count()).toBe(0)
      const approvals = await page.evaluate(() => (window as unknown as { __calls: Array<{ kind: string; body?: Record<string, unknown> }> }).__calls.filter(c => c.kind === 'approve'))
      expect(approvals).toHaveLength(1)
      expect(approvals[0].body).toMatchObject({ projectId: 'prop-1', targetCategoryId: 'cat-1' })
      expect(errors).toEqual([])
    } finally { await browser.close() }
  })

  it('business: a built-in destination is an assignment, never a property', { timeout: 30_000 }, async () => {
    const js = await buildBusinessHarness(() => ({ id: 'rcpt-1', actionType: 'CATEGORY_BATCH_APPLY', summary: 'x', createdAt: '2026-12-15T10:00:00.000Z', idempotencyKey: 'k', targetIds: [], reversesReceiptId: null, reversedByReceipt: null, beforeState: {}, afterState: {} }))
    const browser = await chromium.launch({ channel: 'chrome' })
    try {
      const page = await browser.newPage({ viewport: { width: 375, height: 812 } })
      page.setDefaultTimeout(8000)
      const errors: Error[] = []
      page.on('pageerror', error => errors.push(error))
      const previewBodies: Array<Record<string, unknown>> = []
      await mockBusinessPreview(page, previewBodies)
      await page.goto('http://localhost/')
      await page.addStyleTag({ content: '[role="dialog"]{position:fixed!important;z-index:40!important;inset:0;margin:auto;width:min(32rem,calc(100% - 2rem));max-height:90vh;overflow:auto;background:white;padding:1rem}' })
      await page.addScriptTag({ content: js.outputFiles[0].text })
      await page.getByRole('heading', { name: 'Choose one category for this group' }).waitFor()
      await chooseCleaning(page)
      await page.getByLabel(/Property \(optional\)/).selectOption('personal-1')
      await page.getByText('3 of 3 entries · USD -180.00 → Cleaning · Personal').waitFor()
      expect(previewBodies.at(-1)).toMatchObject({ projectId: 'personal-1' })
      await page.getByRole('button', { name: /Apply category and assignment to 3 entries/ }).click()
      await page.getByRole('heading', { name: 'Category receipt' }).waitFor()
      expect(await page.getByText(/Category and .* saved →/).count()).toBe(0)
      await page.getByText('3 entries categorized → Personal').waitFor()
      await page.getByText(/The category and assignment were saved/).waitFor()
      expect(errors).toEqual([])
    } finally { await browser.close() }
  })

  it('personal users see no project picker', { timeout: 30_000 }, async () => {
    const js = await buildBusinessHarness(null)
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
      await page.addStyleTag({ content: '[role="dialog"]{position:fixed!important;z-index:40!important;inset:0;margin:auto;width:min(32rem,calc(100% - 2rem));max-height:90vh;overflow:auto;background:white;padding:1rem}' })
      await page.addScriptTag({ content: js.outputFiles[0].text })
      await page.getByRole('heading', { name: 'Choose one category for this group' }).waitFor()
      expect(await page.getByLabel(/Property \(optional\)/).count()).toBe(0)
      expect(await page.getByLabel(/Project \(optional\)/).count()).toBe(0)
      expect(await page.locator('option', { hasText: 'Leave for later' }).count()).toBe(0)
      expect(errors).toEqual([])
    } finally { await browser.close() }
  })

  it('shows the rule panel from the saved pending offer keyword (not the client keyword), with preview retry, then continues', { timeout: 30_000 }, async () => {
    const js = await buildRulesHarness(item)
    const browser = await chromium.launch({ channel: 'chrome' })
    try {
      const page = await browser.newPage({ viewport: { width: 375, height: 812 } })
      page.setDefaultTimeout(8000)
      const errors: Error[] = []
      page.on('pageerror', error => errors.push(error))
      const { offerPreviewBodies } = await mockRulesRoutes(page, { failFirstOfferPreview: true })
      await page.goto('http://localhost/')
      await page.addStyleTag({ content: '[role="dialog"]{position:fixed!important;z-index:40!important;inset:0;margin:auto;width:min(32rem,calc(100% - 2rem));max-height:90vh;overflow:auto;background:white;padding:1rem}' })
      await page.addScriptTag({ content: js.outputFiles[0].text })
      await page.getByRole('heading', { name: 'Choose one category for this group' }).waitFor()

      await page.getByLabel('Include Bright Cleaning 3 on 2026-12-03').uncheck()
      const offer = page.getByLabel(/Offer to save this for future imports/)
      await offer.waitFor()
      await offer.check()
      await chooseCleaning(page)
      await page.getByText(/2 of 3 entries · USD -120\.00 → Cleaning/).waitFor()
      // The server stores a different (pending) keyword on the receipt.
      await page.evaluate(() => { (window as unknown as { __serverKeyword: string }).__serverKeyword = 'Bright Clean' })
      await page.getByRole('button', { name: 'Apply to 2 entries' }).click()

      await page.getByRole('heading', { name: 'Category receipt' }).waitFor()
      await page.getByRole('heading', { name: 'Save this as a rule for future imports?' }).waitFor()
      expect(await page.getByText(/No future-import rule was offered/).count()).toBe(0)
      // First preview fails; retry recovers and previews the server keyword.
      await page.getByRole('button', { name: 'Retry preview' }).waitFor()
      await page.getByRole('button', { name: 'Retry preview' }).click()
      await page.getByText('When description contains “Bright Clean”').waitFor()
      expect(offerPreviewBodies.at(-1)).toMatchObject({ keyword: 'Bright Clean' })

      await page.getByRole('button', { name: 'Keep one-time change' }).click()
      await page.getByText('Kept as a one-time change.').waitFor()
      await page.getByRole('button', { name: 'Next' }).click()
      const calls = await page.evaluate(() => (window as unknown as { __calls: Array<{ kind: string; body?: Record<string, unknown> }> }).__calls)
      expect(calls.some(c => c.kind === 'next')).toBe(true)
      expect(calls.filter(c => c.kind === 'approve')[0].body).toMatchObject({
        offerRule: { keyword: 'Bright Cleaning', excludedIds: ['tx-3'] },
      })
      expect(errors).toEqual([])
    } finally { await browser.close() }
  })

  it('explains when an offer was requested but the saved receipt has no pending offer, and still continues', { timeout: 30_000 }, async () => {
    const js = await buildRulesHarness(item)
    const browser = await chromium.launch({ channel: 'chrome' })
    try {
      const page = await browser.newPage({ viewport: { width: 375, height: 812 } })
      page.setDefaultTimeout(8000)
      const errors: Error[] = []
      page.on('pageerror', error => errors.push(error))
      await mockRulesRoutes(page)
      await page.goto('http://localhost/')
      await page.addStyleTag({ content: '[role="dialog"]{position:fixed!important;z-index:40!important;inset:0;margin:auto;width:min(32rem,calc(100% - 2rem));max-height:90vh;overflow:auto;background:white;padding:1rem}' })
      await page.addScriptTag({ content: js.outputFiles[0].text })
      await page.getByRole('heading', { name: 'Choose one category for this group' }).waitFor()

      await page.getByLabel('Include Bright Cleaning 3 on 2026-12-03').uncheck()
      const offer = page.getByLabel(/Offer to save this for future imports/)
      await offer.waitFor()
      await offer.check()
      await chooseCleaning(page)
      await page.getByText(/2 of 3 entries · USD -120\.00 → Cleaning/).waitFor()
      // Server drops the offer: the receipt carries no pending ruleOffer.
      await page.evaluate(() => { (window as unknown as { __suppressPendingOffer: boolean }).__suppressPendingOffer = true })
      await page.getByRole('button', { name: 'Apply to 2 entries' }).click()

      await page.getByRole('heading', { name: 'Category receipt' }).waitFor()
      await page.getByText(/No future-import rule was offered\. The entries may no longer qualify\. Your category is saved\./).waitFor()
      expect(await page.getByRole('heading', { name: 'Save this as a rule for future imports?' }).count()).toBe(0)
      await page.getByRole('button', { name: 'Next' }).click()
      const calls = await page.evaluate(() => (window as unknown as { __calls: Array<{ kind: string; body?: Record<string, unknown> }> }).__calls)
      expect(calls.some(c => c.kind === 'next')).toBe(true)
      expect(calls.filter(c => c.kind === 'approve')[0].body).toMatchObject({
        offerRule: { keyword: 'Bright Cleaning', excludedIds: ['tx-3'] },
      })
      expect(errors).toEqual([])
    } finally { await browser.close() }
  })

  it('sends excludedIds for outstanding unselected rows across batches when applying a later batch', { timeout: 90_000 }, async () => {
    const bigItem = bulkItem(502)
    const js = await buildRulesHarness(bigItem)
    const browser = await chromium.launch({ channel: 'chrome' })
    try {
      const page = await browser.newPage({ viewport: { width: 375, height: 812 } })
      page.setDefaultTimeout(15_000)
      const errors: Error[] = []
      page.on('pageerror', error => errors.push(error))
      await mockRulesRoutes(page)
      await page.goto('http://localhost/')
      await page.addStyleTag({ content: '[role="dialog"]{position:fixed!important;z-index:40!important;inset:0;margin:auto;width:min(32rem,calc(100% - 2rem));max-height:90vh;overflow:auto;background:white;padding:1rem}' })
      await page.addScriptTag({ content: js.outputFiles[0].text })
      await page.getByRole('heading', { name: 'Choose one category for this group' }).waitFor()
      await page.getByText('Batch 1 of 2').first().waitFor()

      // Uncheck on page 1, move to page 2, uncheck there too, then apply page 2.
      await page.getByLabel('Include Bulk 1 on 2026-12-01').uncheck()
      await page.getByRole('button', { name: 'Next batch' }).click()
      await page.getByText('Batch 2 of 2').first().waitFor()
      await page.getByLabel('Include Bulk 502 on 2026-12-01').uncheck()
      await chooseCleaning(page)
      await page.getByText(/1 of 2 entries · USD -60\.00 → Cleaning/).waitFor()
      const offer = page.getByLabel(/Offer to save this for future imports/)
      await offer.waitFor()
      await offer.check()
      await page.getByRole('button', { name: 'Apply to 1 entry' }).click()

      await page.getByRole('heading', { name: 'Category receipt' }).waitFor()
      await page.getByRole('heading', { name: 'Save this as a rule for future imports?' }).waitFor()
      const calls = await page.evaluate(() => (window as unknown as { __calls: Array<{ kind: string; body?: { offerRule?: { excludedIds?: string[] } } }> }).__calls)
      const approvals = calls.filter(c => c.kind === 'approve')
      expect(approvals).toHaveLength(1)
      expect(approvals[0].body?.offerRule?.excludedIds).toEqual(['tx-1', 'tx-502'])
      // Decide later continues to the next batch of still-outstanding rows,
      // with the page-1 uncheck preserved (page-1 rows were not applied).
      await page.getByRole('button', { name: 'Decide later' }).click()
      await page.getByRole('heading', { name: 'Choose one category for this group' }).waitFor()
      expect(await page.getByLabel('Include Bulk 1 on 2026-12-01').isChecked()).toBe(false)
      const after = await page.evaluate(() => (window as unknown as { __calls: Array<{ kind: string }> }).__calls)
      expect(after.some(c => c.kind === 'next')).toBe(false)
      expect(errors).toEqual([])
    } finally { await browser.close() }
  })
})

function bulkItem(count: number) {
  return {
    itemKey: 'group:USD:bulk', itemType: 'CATEGORY_GROUP', disposition: 'OPEN', version: 'v1', note: null,
    reason: 'Same payee or similar description.', rowCount: count, totalAmount: (-60 * count).toFixed(2), currency: 'USD',
    rows: Array.from({ length: count }, (_, i) => ({
      id: `tx-${i + 1}`, date: '2026-12-01', description: `Bulk ${i + 1}`, amount: '-60.00',
      account: 'Checking', currency: 'USD', personalLines: 0, assignment: 'Client A', projectId: 'client-1',
      category: null, legacy: false, split: false, linked: false, locked: false,
      version: { updatedAt: '2026-12-10T00:00:00.000Z', splitRevision: 0 },
    })),
  }
}

async function buildBulkHarness(bigItem: ReturnType<typeof bulkItem>) {
  return build({ write: false, bundle: true, jsx: 'automatic', platform: 'browser',
    define: { 'process.env.NODE_ENV': '"production"' },
    banner: { js: 'var process = { env: { NODE_ENV: "production" } };' },
    stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
      import { useState } from 'react'
      import { createRoot } from 'react-dom/client'
      import { CategoryGroupDrawer } from '@/components/review/category-group-drawer'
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
              if (remaining.length === 1) {
                return { ...previous, itemKey: 'tx:' + remaining[0].id, itemType: 'OUTLIER_TX', rows: remaining, rowCount: 1, reason: 'Choose a category for this entry.' }
              }
              return { ...previous, rows: remaining, rowCount: remaining.length }
            })
            return { id: 'rcpt-batch', actionType: 'CATEGORY_BATCH_APPLY', summary: ids.length + ' entries categorized',
              createdAt: '2026-12-15T10:00:00.000Z', idempotencyKey: approval.body.idempotencyKey,
              targetIds: ids, reversesReceiptId: null, reversedByReceipt: null, beforeState: {}, afterState: {} }
          },
          patch: async () => true,
        }
        const drawerItem = liveItem.itemKey === snapshot.itemKey && liveItem.itemType === snapshot.itemType ? liveItem : snapshot
        return (
          <CategoryGroupDrawer key="drawer" reviewId="r1" item={drawerItem} categories={[{ id: 'cat-1', name: 'Cleaning' }]}
            actions={actions} error=""
            onClose={() => { window.__calls.push({ kind: 'close' }) }}
            onNext={() => { window.__calls.push({ kind: 'next' }) }}
            onViewReceipt={() => { window.__calls.push({ kind: 'view-receipt' }) }} />
        )
      }
      createRoot(document.getElementById('root')).render(<Harness />)
    ` } })
}

function transportItem(count: number) {
  return {
    itemKey: 'group:EUR:transport', itemType: 'CATEGORY_GROUP', disposition: 'OPEN', version: 'v1', note: null,
    reason: 'Same payee or similar description.', rowCount: count, totalAmount: (-2 * count).toFixed(2), currency: 'EUR',
    rows: Array.from({ length: count }, (_, i) => ({
      id: `tx-${i + 1}`, date: '2026-12-01', description: `Transport ${i + 1}`, amount: '-2.00',
      account: 'Checking', currency: 'EUR', personalLines: 0, assignment: 'Client A', projectId: 'client-1',
      category: null, legacy: false, split: false, linked: false, locked: false,
      version: { updatedAt: '2026-12-10T00:00:00.000Z', splitRevision: 0 },
    })),
  }
}

async function buildTransportHarness(bigItem: ReturnType<typeof transportItem>) {
  return build({ write: false, bundle: true, jsx: 'automatic', platform: 'browser',
    define: { 'process.env.NODE_ENV': '"production"' },
    banner: { js: 'var process = { env: { NODE_ENV: "production" } };' },
    stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
      import { useState } from 'react'
      import { createRoot } from 'react-dom/client'
      import { CategoryGroupDrawer } from '@/components/review/category-group-drawer'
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
              return { ...previous, rows: remaining, rowCount: remaining.length, totalAmount: (-2 * remaining.length).toFixed(2) }
            })
            return { id: 'rcpt-batch', actionType: 'CATEGORY_BATCH_APPLY', summary: ids.length + ' entries categorized',
              createdAt: '2026-12-15T10:00:00.000Z', idempotencyKey: approval.body.idempotencyKey,
              targetIds: ids, reversesReceiptId: null, reversedByReceipt: null, beforeState: {}, afterState: {} }
          },
          patch: async () => true,
        }
        return (
          <CategoryGroupDrawer key="drawer" reviewId="r1" item={liveItem} categories={[{ id: 'cat-transport', name: 'Transport' }, { id: 'cat-other', name: 'Other' }]}
            actions={actions} error="" rulesEnabled
            onClose={() => { window.__calls.push({ kind: 'close' }) }}
            onNext={() => { window.__calls.push({ kind: 'next' }) }}
            onViewReceipt={() => { window.__calls.push({ kind: 'view-receipt' }) }} />
        )
      }
      createRoot(document.getElementById('root')).render(<Harness />)
    ` } })
}

async function buildRulesHarness(rulesItem: ReturnType<typeof bulkItem>) {
  return build({ write: false, bundle: true, jsx: 'automatic', platform: 'browser',
    define: { 'process.env.NODE_ENV': '"production"' },
    banner: { js: 'var process = { env: { NODE_ENV: "production" } };' },
    stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
      import { createRoot } from 'react-dom/client'
      import { CategoryGroupDrawer } from '@/components/review/category-group-drawer'
      const item = ${JSON.stringify(rulesItem)}
      window.__calls = []
      const actions = {
        base: '/api/reviews/r1', busy: false,
        approve: async approval => {
          window.__calls.push({ kind: 'approve', url: approval.url, body: approval.body })
          return { id: 'rcpt-1', actionType: 'CATEGORY_BATCH_APPLY', summary: 'entries categorized',
            createdAt: '2026-12-15T10:00:00.000Z', idempotencyKey: approval.body.idempotencyKey,
            targetIds: approval.body.transactionIds, reversesReceiptId: null, reversedByReceipt: null, beforeState: {},
            afterState: approval.body.offerRule && !window.__suppressPendingOffer
              ? { ruleOffer: { status: 'pending', keyword: window.__serverKeyword || approval.body.offerRule.keyword }, undecidedAssignmentCount: 0 }
              : { undecidedAssignmentCount: 0 } }
        },
        patch: async () => true,
      }
      createRoot(document.getElementById('root')).render(
        <CategoryGroupDrawer reviewId="r1" item={item} categories={[{ id: 'cat-1', name: 'Cleaning' }, { id: 'cat-2', name: 'Repairs' }]}
          actions={actions} error="" rulesEnabled
          onClose={() => { window.__calls.push({ kind: 'close' }) }}
          onNext={() => { window.__calls.push({ kind: 'next' }) }}
          onViewReceipt={() => { window.__calls.push({ kind: 'view-receipt' }) }} />
      )
    ` } })
}

async function mockRulesRoutes(page: import('playwright-core').Page, options: { failFirstOfferPreview?: boolean } = {}) {
  const offerPreviewBodies: Array<Record<string, unknown>> = []
  let offerPreviewAttempts = 0
  await page.route('**/*', async route => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<body><div id="root"></div></body>' })
    if (path === '/api/reviews/r1/category-batch/rule-check') {
      const body = request.postDataJSON() as { transactionIds: string[] }
      return route.fulfill({ json: { data: {
        activeRuleCount: 0, evaluatedIds: body.transactionIds, winners: [], suggestedKeyword: 'Bright Cleaning',
      } } })
    }
    if (path === '/api/reviews/r1/category-batch/preview') {
      const body = request.postDataJSON() as { transactionIds: string[]; targetCategoryId: string }
      return route.fulfill({ json: { data: {
        itemKey: item.itemKey, previewVersion: `pv-${body.transactionIds.length}-${body.transactionIds[0] ?? 'none'}`,
        eligibleCount: body.transactionIds.length, excludedCount: 0,
        totalAmount: (-60 * body.transactionIds.length).toFixed(2), currency: 'USD',
        targetCategoryId: body.targetCategoryId, targetCategoryName: 'Cleaning',
        expectedVersions: Object.fromEntries(body.transactionIds.map(id => [id, { updatedAt: '2026-12-10T00:00:00.000Z', splitRevision: 0 }])),
        blockedRows: [], rows: [], undecidedAssignmentCount: 0,
      } } })
    }
    if (path === '/api/reviews/r1/rule-offers/rcpt-1/preview') {
      const body = request.postDataJSON() as Record<string, unknown>
      offerPreviewBodies.push(body)
      offerPreviewAttempts++
      if (options.failFirstOfferPreview && offerPreviewAttempts === 1) {
        return route.fulfill({ status: 500, json: { error: 'Preview unavailable.' } })
      }
      return route.fulfill({ json: { data: {
        status: 'ready', keyword: body.keyword, priority: 40, categoryName: 'Cleaning',
        selectedCount: 2, matchedSelectedCount: 2, excludedMatches: [], displaced: [], competing: [],
        previewVersion: 'opv-1', previewHash: 'hash-1', expiresAt: new Date(Date.now() + 3600_000).toISOString(),
      } } })
    }
    if (path === '/api/reviews/r1/rule-offers/rcpt-1/decline') {
      return route.fulfill({ json: { data: { status: 'declined' } } })
    }
    return route.fulfill({ json: { data: null } })
  })
  return { offerPreviewBodies }
}

async function mockCategoryPreview(page: import('playwright-core').Page, previewBodies: Array<{ transactionIds: string[] }>) {
  await page.route('**/*', async route => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<body><div id="root"></div></body>' })
    if (path === '/api/reviews/r1/category-batch/preview') {
      const body = request.postDataJSON() as { transactionIds: string[]; targetCategoryId: string }
      previewBodies.push(body)
      return route.fulfill({ json: { data: {
        itemKey: 'group:USD:bulk', previewVersion: `pv-${body.transactionIds.length}-${body.transactionIds[0] ?? 'none'}`,
        eligibleCount: body.transactionIds.length, excludedCount: 0,
        totalAmount: (-60 * body.transactionIds.length).toFixed(2), currency: 'USD',
        targetCategoryId: body.targetCategoryId, targetCategoryName: 'Cleaning',
        expectedVersions: Object.fromEntries(body.transactionIds.map(id => [id, { updatedAt: '2026-12-10T00:00:00.000Z', splitRevision: 0 }])),
        blockedRows: [], rows: [], undecidedAssignmentCount: 0,
      } } })
    }
    return route.fulfill({ json: { data: null } })
  })
}

async function chooseCleaning(page: import('playwright-core').Page) {
  await page.getByRole('button', { name: 'Choose a category' }).click()
  await page.getByLabel('Search categories').fill('clean')
  await page.getByLabel('Search categories').press('Enter')
}

const businessProjectChoices = [
  { projectId: 'prop-1', name: '12 Oak St', role: 'STANDARD' },
  { projectId: 'prop-2', name: '9 Pine Ave', role: 'STANDARD' },
  { projectId: 'overhead-1', name: 'Business overhead', role: 'SHARED_OVERHEAD' },
  { projectId: 'personal-1', name: 'Personal', role: 'PERSONAL' },
]

async function buildBusinessHarness(receipt: (() => Record<string, unknown>) | null) {
  const business = receipt !== null
  return build({ write: false, bundle: true, jsx: 'automatic', platform: 'browser',
    define: { 'process.env.NODE_ENV': '"production"' },
    banner: { js: 'var process = { env: { NODE_ENV: "production" } };' },
    stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
      import { createRoot } from 'react-dom/client'
      import { CategoryGroupDrawer } from '@/components/review/category-group-drawer'
      const item = ${JSON.stringify(item)}
      window.__calls = []
      const actions = {
        base: '/api/reviews/r1', busy: false,
        approve: async approval => {
          window.__calls.push({ kind: 'approve', url: approval.url, body: approval.body })
          return { id: 'rcpt-1', actionType: 'CATEGORY_BATCH_APPLY', summary: approval.body.projectId === 'personal-1' ? '3 entries categorized → Personal' : approval.body.projectId ? '3 entries categorized → 12 Oak St' : '3 entries categorized',
            createdAt: '2026-12-15T10:00:00.000Z', idempotencyKey: approval.body.idempotencyKey,
            targetIds: approval.body.transactionIds, reversesReceiptId: null, reversedByReceipt: null,
            beforeState: {}, afterState: { undecidedAssignmentCount: ${business ? 0 : 2} } }
        },
        patch: async () => true,
      }
      createRoot(document.getElementById('root')).render(
        <CategoryGroupDrawer reviewId="r1" item={item} categories={[{ id: 'cat-1', name: 'Cleaning' }, { id: 'cat-2', name: 'Repairs' }]}
          ${business ? `businessType="property" projectChoices={${JSON.stringify(businessProjectChoices)}}` : ''}
          actions={actions} error="" onClose={() => { window.__calls.push({ kind: 'close' }) }} />
      )
    ` } })
}

async function mockBusinessPreview(page: import('playwright-core').Page, previewBodies: Array<Record<string, unknown>>) {
  const names: Record<string, string> = Object.fromEntries(businessProjectChoices.map(c => [c.projectId, c.name]))
  await page.route('**/*', async route => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<body><div id="root"></div></body>' })
    if (path === '/api/reviews/r1/category-batch/preview') {
      const body = request.postDataJSON() as { transactionIds: string[]; targetCategoryId: string; projectId?: string }
      previewBodies.push(body)
      const hasProject = Boolean(body.projectId)
      return route.fulfill({ json: { data: {
        itemKey: item.itemKey, previewVersion: `pv-${body.transactionIds.length}-${body.projectId ?? 'none'}`,
        eligibleCount: body.transactionIds.length, excludedCount: 3 - body.transactionIds.length,
        totalAmount: (-60 * body.transactionIds.length).toFixed(2), currency: 'USD',
        targetCategoryId: body.targetCategoryId, targetCategoryName: 'Cleaning',
        ...(hasProject ? { targetProjectId: body.projectId, targetProjectName: names[body.projectId!] ?? body.projectId, reassignCount: 1, impact: [{ closeId: 'close-1', taxYear: 2026 }], pendingSuggestionCount: 2 } : {}),
        expectedVersions: Object.fromEntries(body.transactionIds.map(id => [id, { updatedAt: '2026-12-10T00:00:00.000Z', splitRevision: 0 }])),
        blockedRows: [], undecidedAssignmentCount: hasProject ? 0 : body.transactionIds.length,
      } } })
    }
    return route.fulfill({ json: { data: null } })
  })
}
