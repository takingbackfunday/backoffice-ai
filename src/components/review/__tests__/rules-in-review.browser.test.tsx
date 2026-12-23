import { build, type Plugin } from 'esbuild'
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

const categories = [
  { id: 'cat-1', name: 'Cleaning' },
  { id: 'cat-2', name: 'Repairs' },
  { id: 'cat-3', name: 'General' },
]
const categoryNames: Record<string, string> = Object.fromEntries(categories.map(c => [c.id, c.name]))

const linkStub: Plugin = {
  name: 'link-stub',
  setup(b) {
    b.onResolve({ filter: /^next\/link$/ }, () => ({ path: 'link', namespace: 'stub' }))
    b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
      contents: `import React from 'react'
        export default function Link(props) { const href = typeof props.href === 'string' ? props.href : '#'; const { href: _i, ...rest } = props; return <a href={href} {...rest}>{props.children}</a> }`,
      loader: 'jsx', resolveDir: process.cwd(),
    }))
  },
}

async function buildDrawerHarness(rulesEnabled = true) {
  return build({ write: false, bundle: true, jsx: 'automatic', platform: 'browser', plugins: [linkStub],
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
          return { id: 'rcpt-1', actionType: 'CATEGORY_BATCH_APPLY', summary: '3 entries categorized',
            createdAt: '2026-12-15T10:00:00.000Z', idempotencyKey: approval.body.idempotencyKey,
            targetIds: approval.body.transactionIds, reversesReceiptId: null, reversedByReceipt: null,
            beforeState: {}, afterState: {} }
        },
        patch: async () => true,
      }
      createRoot(document.getElementById('root')).render(
        <CategoryGroupDrawer reviewId="r1" item={item} categories={${JSON.stringify(categories)}}
          actions={actions} error="" rulesEnabled={${rulesEnabled}}
          onClose={() => { window.__calls.push({ kind: 'close' }) }}
          onNext={() => { window.__calls.push({ kind: 'next' }) }} />
      )
    ` } })
}

async function openDrawerPage(browser: import('playwright-core').Browser) {
  const page = await browser.newPage({ viewport: { width: 375, height: 812 } })
  page.setDefaultTimeout(8000)
  const errors: Error[] = []
  page.on('pageerror', error => errors.push(error))
  await page.addStyleTag({ content: '[role="dialog"]{position:fixed!important;z-index:40!important;inset:0;margin:auto;width:min(32rem,calc(100% - 2rem));max-height:90vh;overflow:auto;background:white;padding:1rem}' })
  return { page, errors }
}

function mockCategoryPreview(route: import('playwright-core').Route, body: { transactionIds: string[]; targetCategoryId: string }) {
  return route.fulfill({ json: { data: {
    itemKey: item.itemKey, itemKeys: [item.itemKey], previewVersion: `pv-${body.transactionIds.length}-${body.targetCategoryId}`,
    eligibleCount: body.transactionIds.length, excludedCount: 3 - body.transactionIds.length,
    totalAmount: (-60 * body.transactionIds.length).toFixed(2), currency: 'USD',
    targetCategoryId: body.targetCategoryId, targetCategoryName: categoryNames[body.targetCategoryId] ?? 'Cleaning',
    expectedVersions: Object.fromEntries(body.transactionIds.map(id => [id, { updatedAt: '2026-12-10T00:00:00.000Z', splitRevision: 0 }])),
    blockedRows: [], undecidedAssignmentCount: 0,
  } } })
}

type OfferScenarioResponse = { status?: number; data: unknown }

/** Drive the drawer through an opted-in category apply up to the rule-offer panel. */
async function openOfferScenario(
  browser: import('playwright-core').Browser,
  opts: { preview: OfferScenarioResponse[]; apply?: OfferScenarioResponse[]; uncheckLabels?: string[] },
) {
  const js = await buildDrawerHarness()
  const { page, errors } = await openDrawerPage(browser)
  const calls = {
    previewBodies: [] as Array<Record<string, unknown>>,
    applyBodies: [] as Array<Record<string, unknown>>,
    decline: 0,
  }
  let previewIndex = 0
  let applyIndex = 0
  await page.route('**/*', async route => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<body><div id="root"></div></body>' })
    if (path === '/api/reviews/r1/category-batch/rule-check') {
      const body = request.postDataJSON() as { transactionIds: string[] }
      return route.fulfill({ json: { data: { activeRuleCount: 0, evaluatedIds: body.transactionIds, winners: [], suggestedKeyword: 'Bright Cleaning' } } })
    }
    if (path === '/api/reviews/r1/category-batch/preview') return mockCategoryPreview(route, request.postDataJSON())
    if (path === '/api/reviews/r1/rule-offers/rcpt-1/preview') {
      calls.previewBodies.push(request.postDataJSON() as Record<string, unknown>)
      const response = opts.preview[Math.min(previewIndex++, opts.preview.length - 1)]
      return response.status && response.status >= 400
        ? route.fulfill({ status: response.status, json: { error: String(response.data) } })
        : route.fulfill({ json: { data: response.data } })
    }
    if (path === '/api/reviews/r1/rule-offers/rcpt-1/apply') {
      calls.applyBodies.push(request.postDataJSON() as Record<string, unknown>)
      const responses = opts.apply ?? [{ data: { status: 'saved', ruleId: 'rule-new' } }]
      const response = responses[Math.min(applyIndex++, responses.length - 1)]
      return response.status && response.status >= 400
        ? route.fulfill({ status: response.status, json: { error: String(response.data) } })
        : route.fulfill({ json: { data: response.data } })
    }
    if (path === '/api/reviews/r1/rule-offers/rcpt-1/decline') {
      calls.decline++
      return route.fulfill({ json: { data: { status: 'declined' } } })
    }
    return route.fulfill({ json: { data: null } })
  })
  await page.goto('http://localhost/')
  await page.addStyleTag({ content: '[role="dialog"]{position:fixed!important;z-index:40!important;inset:0;margin:auto;width:min(32rem,calc(100% - 2rem));max-height:90vh;overflow:auto;background:white;padding:1rem}' })
  await page.addScriptTag({ content: js.outputFiles[0].text })
  await page.getByRole('heading', { name: 'Choose one category for this group' }).waitFor()
  for (const label of opts.uncheckLabels ?? []) await page.getByLabel(label).uncheck()
  await page.getByLabel(/Offer to save this for future imports/).check()
  await page.getByRole('button', { name: 'Choose a category' }).click()
  await page.getByLabel('Search categories').fill('clean')
  await page.getByLabel('Search categories').press('Enter')
  const applyCount = item.rows.length - (opts.uncheckLabels?.length ?? 0)
  await page.getByRole('button', { name: `Apply to ${applyCount} ${applyCount === 1 ? 'entry' : 'entries'}` }).click()
  return { page, errors, calls }
}

const readyPreview = {
  status: 'ready', keyword: 'Bright Cleaning', priority: 40, categoryName: 'Cleaning',
  selectedCount: 3, matchedSelectedCount: 3,
  excludedMatches: [{ id: 'tx-9', date: '2026-12-09', description: 'Bright Cleaning excluded', amount: '-60.00', currency: 'USD' }],
  displaced: [{ ruleName: 'General services', categoryName: 'General', projectName: 'Client A', losesProject: true, count: 2 }],
  competing: [{ ruleName: 'Cleaning suppliers', priority: 10, count: 1 }],
  previewVersion: 'opv-1', previewHash: 'hash-1', expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
}

describe('rules in review (category drawer)', () => {
  it('preselects a unanimous winning category and explains overriding it', { timeout: 30_000 }, async () => {
    const js = await buildDrawerHarness()
    const browser = await chromium.launch({ channel: 'chrome' })
    try {
      const { page, errors } = await openDrawerPage(browser)
      const ruleCheckBodies: Array<Record<string, unknown>> = []
      await page.route('**/*', async route => {
        const request = route.request()
        const path = new URL(request.url()).pathname
        if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<body><div id="root"></div></body>' })
        if (path === '/api/reviews/r1/category-batch/rule-check') {
          const body = request.postDataJSON() as { transactionIds: string[] }
          ruleCheckBodies.push(body)
          return route.fulfill({ json: { data: {
            activeRuleCount: 1, evaluatedIds: body.transactionIds,
            winners: [{ ruleId: 'rule-1', ruleName: 'Cleaning suppliers', priority: 10, categoryId: 'cat-1',
              categoryName: 'Cleaning', transactionIds: body.transactionIds, setsProject: true, projectName: 'Client A', setsPayee: true }],
            suggestedKeyword: null,
          } } })
        }
        if (path === '/api/reviews/r1/category-batch/preview') return mockCategoryPreview(route, request.postDataJSON())
        return route.fulfill({ json: { data: null } })
      })
      await page.goto('http://localhost/')
      await page.addStyleTag({ content: '[role="dialog"]{position:fixed!important;z-index:40!important;inset:0;margin:auto;width:min(32rem,calc(100% - 2rem));max-height:90vh;overflow:auto;background:white;padding:1rem}' })
      await page.addScriptTag({ content: js.outputFiles[0].text })
      await page.getByRole('heading', { name: 'Choose one category for this group' }).waitFor()
      await page.getByText('Cleaning suppliers matches 3 of 3 → Cleaning').waitFor()
      expect(ruleCheckBodies[0]).toEqual({ transactionIds: ['tx-1', 'tx-2', 'tx-3'] })
      // Preselected, and project/payee actions are explained, not applied here.
      await page.getByText(/set project to Client A/).waitFor()
      await page.getByText(/3 of 3 entries · USD -180\.00 → Cleaning/).waitFor()
      expect(await page.getByText('Offer to save this for future imports').count()).toBe(0)

      // Override the winner with a different category.
      await page.locator('button').filter({ hasText: 'Cleaning' }).first().click()
      await page.getByLabel('Search categories').fill('repairs')
      await page.getByLabel('Search categories').press('Enter')
      await page.getByText('Just these entries.').waitFor()
      await page.getByText(/next import will still get Cleaning/).waitFor()
      const reviewLink = page.getByRole('link', { name: 'Review existing rule' })
      await reviewLink.waitFor()
      expect(await reviewLink.getAttribute('href')).toBe('/rules?returnTo=/review/r1')
      expect(errors).toEqual([])
    } finally { await browser.close() }
  })

  it('shows per-rule counts and lets the owner select just one group when winners differ', { timeout: 30_000 }, async () => {
    const js = await buildDrawerHarness()
    const browser = await chromium.launch({ channel: 'chrome' })
    try {
      const { page, errors } = await openDrawerPage(browser)
      const ruleCheckBodies: Array<{ transactionIds: string[] }> = []
      const previewBodies: Array<{ transactionIds: string[]; targetCategoryId: string }> = []
      await page.route('**/*', async route => {
        const request = route.request()
        const path = new URL(request.url()).pathname
        if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<body><div id="root"></div></body>' })
        if (path === '/api/reviews/r1/category-batch/rule-check') {
          const body = request.postDataJSON() as { transactionIds: string[] }
          ruleCheckBodies.push(body)
          const inSelection = (ids: string[]) => ids.filter(id => body.transactionIds.includes(id))
          const winners = [
            { ruleId: 'rule-1', ruleName: 'Cleaning suppliers', priority: 10, categoryId: 'cat-1', categoryName: 'Cleaning',
              transactionIds: inSelection(['tx-1', 'tx-2']), setsProject: false, projectName: null, setsPayee: false },
            { ruleId: 'rule-2', ruleName: 'Repair crew', priority: 20, categoryId: 'cat-2', categoryName: 'Repairs',
              transactionIds: inSelection(['tx-3']), setsProject: false, projectName: null, setsPayee: false },
          ].filter(w => w.transactionIds.length > 0)
          return route.fulfill({ json: { data: { activeRuleCount: 2, evaluatedIds: body.transactionIds, winners, suggestedKeyword: null } } })
        }
        if (path === '/api/reviews/r1/category-batch/preview') {
          const body = request.postDataJSON() as { transactionIds: string[]; targetCategoryId: string }
          previewBodies.push(body)
          return mockCategoryPreview(route, body)
        }
        return route.fulfill({ json: { data: null } })
      })
      await page.goto('http://localhost/')
      await page.addStyleTag({ content: '[role="dialog"]{position:fixed!important;z-index:40!important;inset:0;margin:auto;width:min(32rem,calc(100% - 2rem));max-height:90vh;overflow:auto;background:white;padding:1rem}' })
      await page.addScriptTag({ content: js.outputFiles[0].text })
      await page.getByRole('heading', { name: 'Choose one category for this group' }).waitFor()
      await page.getByText('Cleaning suppliers” matches 2 entries → Cleaning').waitFor()
      await page.getByText(/0 unmatched/).waitFor()
      // No unanimous preselection from a partial match.
      expect(await page.getByText('Choose a category').count()).toBeGreaterThan(0)
      await page.getByRole('button', { name: 'Inspect entries' }).first().click()
      await page.getByText('2026-12-01 · Bright Cleaning 1').waitFor()
      // Picking a category for the mixed selection is a one-time decision.
      await page.getByRole('button', { name: 'Choose a category' }).click()
      await page.getByLabel('Search categories').fill('general')
      await page.getByLabel('Search categories').press('Enter')
      await page.getByText('Just these entries.').waitFor()
      await page.getByText(/will still match 2 → Cleaning/).waitFor()
      await page.getByText(/will still match 1 → Repairs/).waitFor()
      const partialReviewLink = page.getByRole('link', { name: 'Review existing rule' })
      await partialReviewLink.waitFor()
      expect(await partialReviewLink.getAttribute('href')).toBe('/rules?returnTo=/review/r1')
      await page.getByRole('button', { name: 'Select just these 2 entries' }).click()
      await page.getByText('Cleaning suppliers matches 2 of 2 → Cleaning').waitFor()
      expect(ruleCheckBodies.at(-1)).toEqual({ transactionIds: ['tx-1', 'tx-2'] })
      await page.getByText(/2 of 3 entries · USD -120\.00 → Cleaning/).waitFor()
      expect(previewBodies.at(-1)?.transactionIds).toEqual(['tx-1', 'tx-2'])
      expect(errors).toEqual([])
    } finally { await browser.close() }
  })

  it('offers a future rule only with no winner, previews conflicts, and allows retry after a failed save', { timeout: 30_000 }, async () => {
    const js = await buildDrawerHarness()
    const browser = await chromium.launch({ channel: 'chrome' })
    try {
      const { page, errors } = await openDrawerPage(browser)
      const applyBodies: Array<Record<string, unknown>> = []
      let applyAttempts = 0
      await page.route('**/*', async route => {
        const request = route.request()
        const path = new URL(request.url()).pathname
        if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<body><div id="root"></div></body>' })
        if (path === '/api/reviews/r1/category-batch/rule-check') {
          const body = request.postDataJSON() as { transactionIds: string[] }
          return route.fulfill({ json: { data: { activeRuleCount: 0, evaluatedIds: body.transactionIds, winners: [], suggestedKeyword: 'Bright Cleaning' } } })
        }
        if (path === '/api/reviews/r1/category-batch/preview') return mockCategoryPreview(route, request.postDataJSON())
        if (path === '/api/reviews/r1/rule-offers/rcpt-1/preview') {
          return route.fulfill({ json: { data: readyPreview } })
        }
        if (path === '/api/reviews/r1/rule-offers/rcpt-1/apply') {
          applyBodies.push(request.postDataJSON() as Record<string, unknown>)
          applyAttempts++
          if (applyAttempts === 1) return route.fulfill({ status: 500, json: { error: 'Saving timed out.' } })
          return route.fulfill({ json: { data: { status: 'saved', ruleId: 'rule-new' } } })
        }
        return route.fulfill({ json: { data: null } })
      })
      await page.goto('http://localhost/')
      await page.addStyleTag({ content: '[role="dialog"]{position:fixed!important;z-index:40!important;inset:0;margin:auto;width:min(32rem,calc(100% - 2rem));max-height:90vh;overflow:auto;background:white;padding:1rem}' })
      await page.addScriptTag({ content: js.outputFiles[0].text })
      await page.getByRole('heading', { name: 'Choose one category for this group' }).waitFor()
      const offerBox = page.getByLabel(/Offer to save this for future imports/)
      await offerBox.waitFor()
      expect(await offerBox.isChecked()).toBe(false)
      await offerBox.check()
      await page.getByRole('button', { name: 'Choose a category' }).click()
      await page.getByLabel('Search categories').fill('clean')
      await page.getByLabel('Search categories').press('Enter')
      await page.getByRole('button', { name: 'Apply to 3 entries' }).click()

      // Preview appears before advancing; Next is not offered yet.
      await page.getByText('When description contains “Bright Cleaning”').waitFor()
      await page.getByText('Set category to Cleaning').waitFor()
      await page.getByText('Future imports · All accounts · Priority 40').waitFor()
      await page.getByText('3 of 3 selected entries would match.').waitFor()
      await page.getByText(/Also matches 1 entry you excluded/).waitFor()
      await page.getByRole('button', { name: 'Inspect' }).click()
      await page.getByText(/Bright Cleaning excluded/).waitFor()
      await page.getByText(/Would replace “General services” \(General\) on 2 examples/).waitFor()
      await page.getByText(/project assignment would no longer apply \(Client A\)/).waitFor()
      await page.getByText(/Competing rule “Cleaning suppliers” \(priority 10\) matches 1 entry/).waitFor()
      await page.getByText(/condition is description only/).waitFor()
      expect(await page.getByRole('button', { name: 'Next', exact: true }).count()).toBe(0)
      const saveButton = page.getByRole('button', { name: 'Save rule' })
      expect(await saveButton.isDisabled()).toBe(true)
      const approvals = await page.evaluate(() => (window as unknown as { __calls: Array<{ kind: string; body?: Record<string, unknown> }> }).__calls.filter(c => c.kind === 'approve'))
      expect(approvals).toHaveLength(1)
      expect(approvals[0].body).toMatchObject({ offerRule: { keyword: 'Bright Cleaning', excludedIds: [] } })

      await page.getByLabel(/I understand this rule would also apply/).check()
      await saveButton.click()
      await page.getByRole('alert').filter({ hasText: 'Saving timed out.' }).waitFor()
      await page.getByRole('heading', { name: 'Category receipt' }).waitFor()
      await page.getByRole('button', { name: 'Retry save' }).click()
      await page.getByText('Rule saved.').waitFor()
      await page.getByText('Reversing the category receipt does not disable this rule; pausing the rule does not undo prior entries.').waitFor()
      expect(applyBodies).toHaveLength(2)
      expect(applyBodies[1]).toEqual(applyBodies[0])
      expect(applyBodies[0]).toMatchObject({
        keyword: 'Bright Cleaning', priority: 40, previewVersion: 'opv-1', previewHash: 'hash-1',
        expiresAt: readyPreview.expiresAt, acknowledgeExcluded: true,
      })
      await page.getByRole('button', { name: 'Next', exact: true }).click()
      const calls = await page.evaluate(() => (window as unknown as { __calls: Array<{ kind: string }> }).__calls)
      expect(calls.some(c => c.kind === 'next')).toBe(true)
      expect(errors).toEqual([])
    } finally { await browser.close() }
  })

  it('keeps a one-time change when the owner declines, and survives a failed rule check manually', { timeout: 30_000 }, async () => {
    const js = await buildDrawerHarness()
    const browser = await chromium.launch({ channel: 'chrome' })
    try {
      const { page, errors } = await openDrawerPage(browser)
      let declineCalls = 0
      let ruleCheckShouldFail = true
      await page.route('**/*', async route => {
        const request = route.request()
        const path = new URL(request.url()).pathname
        if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<body><div id="root"></div></body>' })
        if (path === '/api/reviews/r1/category-batch/rule-check') {
          if (ruleCheckShouldFail) return route.fulfill({ status: 503, json: { error: 'Rules unavailable' } })
          const body = request.postDataJSON() as { transactionIds: string[] }
          return route.fulfill({ json: { data: { activeRuleCount: 0, evaluatedIds: body.transactionIds, winners: [], suggestedKeyword: 'Bright Cleaning' } } })
        }
        if (path === '/api/reviews/r1/category-batch/preview') return mockCategoryPreview(route, request.postDataJSON())
        if (path === '/api/reviews/r1/rule-offers/rcpt-1/preview') return route.fulfill({ json: { data: { ...readyPreview, excludedMatches: [] } } })
        if (path === '/api/reviews/r1/rule-offers/rcpt-1/decline') {
          declineCalls++
          return route.fulfill({ json: { data: { status: 'declined' } } })
        }
        return route.fulfill({ json: { data: null } })
      })
      await page.goto('http://localhost/')
      await page.addStyleTag({ content: '[role="dialog"]{position:fixed!important;z-index:40!important;inset:0;margin:auto;width:min(32rem,calc(100% - 2rem));max-height:90vh;overflow:auto;background:white;padding:1rem}' })
      await page.addScriptTag({ content: js.outputFiles[0].text })
      await page.getByRole('heading', { name: 'Choose one category for this group' }).waitFor()
      await page.getByText('Rule check unavailable').waitFor()
      // Manual categorization still works and Apply is not blocked by the check.
      await page.getByRole('button', { name: 'Choose a category' }).click()
      await page.getByLabel('Search categories').fill('clean')
      await page.getByLabel('Search categories').press('Enter')
      await page.getByText(/3 of 3 entries · USD -180\.00 → Cleaning/).waitFor()
      expect(await page.getByRole('button', { name: 'Apply to 3 entries' }).isEnabled()).toBe(true)

      // Recover the check, opt in, apply, then decline the rule.
      ruleCheckShouldFail = false
      await page.getByRole('button', { name: 'Retry rule check' }).click()
      await page.getByLabel(/Offer to save this for future imports/).check()
      await page.getByRole('button', { name: 'Apply to 3 entries' }).click()
      await page.getByText('When description contains “Bright Cleaning”').waitFor()
      await page.getByRole('button', { name: 'Keep one-time change' }).click()
      await page.getByText('Kept as a one-time change.').waitFor()
      expect(declineCalls).toBe(1)
      await page.getByRole('button', { name: 'Next', exact: true }).click()
      expect(errors).toEqual([])
    } finally { await browser.close() }
  })

  it('does not run the rule check at all when rules are disabled', { timeout: 30_000 }, async () => {
    const js = await buildDrawerHarness(false)
    const browser = await chromium.launch({ channel: 'chrome' })
    try {
      const { page, errors } = await openDrawerPage(browser)
      let ruleCheckCalls = 0
      await page.route('**/*', async route => {
        const request = route.request()
        const path = new URL(request.url()).pathname
        if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<body><div id="root"></div></body>' })
        if (path.includes('rule-check')) ruleCheckCalls++
        if (path === '/api/reviews/r1/category-batch/preview') return mockCategoryPreview(route, request.postDataJSON())
        return route.fulfill({ json: { data: null } })
      })
      await page.goto('http://localhost/')
      await page.addStyleTag({ content: '[role="dialog"]{position:fixed!important;z-index:40!important;inset:0;margin:auto;width:min(32rem,calc(100% - 2rem));max-height:90vh;overflow:auto;background:white;padding:1rem}' })
      await page.addScriptTag({ content: js.outputFiles[0].text })
      await page.getByRole('heading', { name: 'Choose one category for this group' }).waitFor()
      await page.getByRole('button', { name: 'Choose a category' }).click()
      await page.getByLabel('Search categories').fill('clean')
      await page.getByLabel('Search categories').press('Enter')
      await page.getByText(/3 of 3 entries · USD -180\.00 → Cleaning/).waitFor()
      expect(ruleCheckCalls).toBe(0)
      expect(await page.getByText('Offer to save this for future imports').count()).toBe(0)
      expect(errors).toEqual([])
    } finally { await browser.close() }
  })

  it('re-preselects for a new subset after a manual pick for the old selection', { timeout: 30_000 }, async () => {
    const js = await buildDrawerHarness()
    const browser = await chromium.launch({ channel: 'chrome' })
    try {
      const { page, errors } = await openDrawerPage(browser)
      await page.route('**/*', async route => {
        const request = route.request()
        const path = new URL(request.url()).pathname
        if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<body><div id="root"></div></body>' })
        if (path === '/api/reviews/r1/category-batch/rule-check') {
          const body = request.postDataJSON() as { transactionIds: string[] }
          return route.fulfill({ json: { data: {
            activeRuleCount: 1, evaluatedIds: body.transactionIds,
            winners: [{ ruleId: 'rule-1', ruleName: 'Cleaning suppliers', priority: 10, categoryId: 'cat-1',
              categoryName: 'Cleaning', transactionIds: body.transactionIds, setsProject: false, projectName: null, setsPayee: false }],
            suggestedKeyword: null,
          } } })
        }
        if (path === '/api/reviews/r1/category-batch/preview') return mockCategoryPreview(route, request.postDataJSON())
        return route.fulfill({ json: { data: null } })
      })
      await page.goto('http://localhost/')
      await page.addStyleTag({ content: '[role="dialog"]{position:fixed!important;z-index:40!important;inset:0;margin:auto;width:min(32rem,calc(100% - 2rem));max-height:90vh;overflow:auto;background:white;padding:1rem}' })
      await page.addScriptTag({ content: js.outputFiles[0].text })
      await page.getByRole('heading', { name: 'Choose one category for this group' }).waitFor()
      await page.getByText('Cleaning suppliers matches 3 of 3 → Cleaning').waitFor()
      // Manual override for this exact selection sticks...
      await page.locator('button').filter({ hasText: 'Cleaning' }).first().click()
      await page.getByLabel('Search categories').fill('repairs')
      await page.getByLabel('Search categories').press('Enter')
      await page.getByText('Just these entries.').waitFor()
      // ...but a new subset is unanimous again and preselects the winner.
      await page.getByLabel('Include Bright Cleaning 3 on 2026-12-03').uncheck()
      await page.getByText('Cleaning suppliers matches 2 of 2 → Cleaning').waitFor()
      await page.getByText(/2 of 3 entries · USD -120\.00 → Cleaning/).waitFor()
      expect(await page.getByText('Just these entries.').count()).toBe(0)
      expect(errors).toEqual([])
    } finally { await browser.close() }
  })

  it('makes no suggestion when evaluatedIds does not cover the selection', { timeout: 30_000 }, async () => {
    const js = await buildDrawerHarness()
    const browser = await chromium.launch({ channel: 'chrome' })
    try {
      const { page, errors } = await openDrawerPage(browser)
      await page.route('**/*', async route => {
        const request = route.request()
        const path = new URL(request.url()).pathname
        if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<body><div id="root"></div></body>' })
        if (path === '/api/reviews/r1/category-batch/rule-check') {
          const body = request.postDataJSON() as { transactionIds: string[] }
          return route.fulfill({ json: { data: {
            activeRuleCount: 1, evaluatedIds: body.transactionIds.slice(0, 2),
            winners: [{ ruleId: 'rule-1', ruleName: 'Cleaning suppliers', priority: 10, categoryId: 'cat-1',
              categoryName: 'Cleaning', transactionIds: body.transactionIds, setsProject: false, projectName: null, setsPayee: false }],
            suggestedKeyword: 'Bright Cleaning',
          } } })
        }
        if (path === '/api/reviews/r1/category-batch/preview') return mockCategoryPreview(route, request.postDataJSON())
        return route.fulfill({ json: { data: null } })
      })
      await page.goto('http://localhost/')
      await page.addStyleTag({ content: '[role="dialog"]{position:fixed!important;z-index:40!important;inset:0;margin:auto;width:min(32rem,calc(100% - 2rem));max-height:90vh;overflow:auto;background:white;padding:1rem}' })
      await page.addScriptTag({ content: js.outputFiles[0].text })
      await page.getByRole('heading', { name: 'Choose one category for this group' }).waitFor()
      await page.getByText('Rule check unavailable for this selection').waitFor()
      expect(await page.getByText(/matches 3 of 3/).count()).toBe(0)
      expect(await page.getByText('Offer to save this for future imports').count()).toBe(0)
      expect(await page.getByText('Choose a category').count()).toBeGreaterThan(0)
      await page.getByRole('button', { name: 'Choose a category' }).click()
      await page.getByLabel('Search categories').fill('clean')
      await page.getByLabel('Search categories').press('Enter')
      await page.getByText(/3 of 3 entries · USD -180\.00 → Cleaning/).waitFor()
      expect(await page.getByRole('button', { name: 'Apply to 3 entries' }).isEnabled()).toBe(true)
      expect(errors).toEqual([])
    } finally { await browser.close() }
  })

  it('disables Save when the proposed rule would not match every selected entry', { timeout: 30_000 }, async () => {
    const browser = await chromium.launch({ channel: 'chrome' })
    try {
      const { page, errors, calls } = await openOfferScenario(browser, {
        preview: [{ data: { ...readyPreview, matchedSelectedCount: 2, excludedMatches: [] } }],
      })
      await page.getByText('2 of 3 selected entries would match.').waitFor()
      await page.getByText(/would not match every selected entry, so it cannot be saved/).waitFor()
      expect(await page.getByRole('button', { name: 'Save rule' }).isDisabled()).toBe(true)
      expect(calls.applyBodies).toHaveLength(0)
      expect(errors).toEqual([])
    } finally { await browser.close() }
  })

  it('validates the edit draft client-side and keeps the form available after a preview error', { timeout: 30_000 }, async () => {
    const browser = await chromium.launch({ channel: 'chrome' })
    try {
      const { page, errors, calls } = await openOfferScenario(browser, {
        preview: [
          { status: 500, data: 'Preview unavailable.' },
          { data: { ...readyPreview, keyword: 'Bright', excludedMatches: [] } },
        ],
      })
      await page.getByText(/could not be loaded\. Preview unavailable/).waitFor()
      const keywordInput = page.getByLabel('Description contains')
      await keywordInput.waitFor()
      await keywordInput.fill('x'.repeat(121))
      await page.getByRole('button', { name: 'Preview updated rule' }).click()
      await page.getByText('Keyword must be between 1 and 120 characters.').waitFor()
      expect(calls.previewBodies).toHaveLength(1)
      await keywordInput.fill('Bright')
      await page.getByLabel(/Priority/).fill('0')
      await page.getByRole('button', { name: 'Preview updated rule' }).click()
      await page.getByText('Priority must be a whole number between 1 and 99.').waitFor()
      expect(calls.previewBodies).toHaveLength(1)
      await page.getByLabel(/Priority/).fill('40')
      await page.getByRole('button', { name: 'Preview updated rule' }).click()
      await page.getByText('When description contains “Bright”').waitFor()
      expect(calls.previewBodies).toHaveLength(2)
      expect(errors).toEqual([])
    } finally { await browser.close() }
  })

  it('declines an equivalent offer automatically and keeps the existing-rule link', { timeout: 30_000 }, async () => {
    const browser = await chromium.launch({ channel: 'chrome' })
    try {
      const { page, errors, calls } = await openOfferScenario(browser, {
        preview: [{ data: { status: 'equivalent', ruleId: 'rule-1', ruleName: 'Bright Cleaning rule', isActive: false } }],
      })
      await page.getByText(/An equivalent rule already exists: “Bright Cleaning rule” \(paused\)/).waitFor()
      await expect.poll(() => calls.decline).toBe(1)
      const link = page.getByRole('link', { name: 'Review existing rule' })
      await link.waitFor()
      expect(await link.getAttribute('href')).toBe('/rules?returnTo=/review/r1')
      expect(await page.getByRole('button', { name: 'Save rule' }).count()).toBe(0)
      await page.getByRole('button', { name: 'Next', exact: true }).waitFor()
      expect(errors).toEqual([])
    } finally { await browser.close() }
  })

  it('shows a deleted rule truthfully instead of a save offer', { timeout: 30_000 }, async () => {
    const browser = await chromium.launch({ channel: 'chrome' })
    try {
      const { page, errors } = await openOfferScenario(browser, {
        preview: [{ data: { status: 'deleted' } }],
      })
      await page.getByText('This rule no longer exists.').waitFor()
      expect(await page.getByRole('button', { name: 'Save rule' }).count()).toBe(0)
      await page.getByRole('button', { name: 'Next', exact: true }).waitFor()
      expect(errors).toEqual([])
    } finally { await browser.close() }
  })

  it('sends only the shown-and-unchecked rows as offer excludedIds', { timeout: 30_000 }, async () => {
    const browser = await chromium.launch({ channel: 'chrome' })
    try {
      const { page, errors } = await openOfferScenario(browser, {
        preview: [{ data: { ...readyPreview, excludedMatches: [] } }],
        uncheckLabels: ['Include Bright Cleaning 3 on 2026-12-03'],
      })
      await page.getByText('When description contains “Bright Cleaning”').waitFor()
      const approvals = await page.evaluate(() => (window as unknown as { __calls: Array<{ kind: string; body?: Record<string, unknown> }> }).__calls.filter(c => c.kind === 'approve'))
      expect(approvals).toHaveLength(1)
      expect(approvals[0].body).toMatchObject({
        transactionIds: ['tx-1', 'tx-2'],
        offerRule: { keyword: 'Bright Cleaning', excludedIds: ['tx-3'] },
      })
      expect(errors).toEqual([])
    } finally { await browser.close() }
  })

  it('reports a saved rule that is paused and used a different keyword', { timeout: 30_000 }, async () => {
    const browser = await chromium.launch({ channel: 'chrome' })
    try {
      const { page, errors, calls } = await openOfferScenario(browser, {
        preview: [{ data: { ...readyPreview, excludedMatches: [] } }],
        apply: [{ data: { status: 'saved', ruleId: 'rule-9', isActive: false, keyword: 'Bright Clean', differs: true } }],
      })
      await page.getByText('When description contains “Bright Cleaning”').waitFor()
      await page.getByRole('button', { name: 'Save rule' }).click()
      await page.getByText('Rule saved with a different keyword “Bright Clean”.').waitFor()
      await page.getByText(/This rule is paused and will not run/).waitFor()
      expect(calls.applyBodies).toHaveLength(1)
      expect(errors).toEqual([])
    } finally { await browser.close() }
  })
})


describe('rules back-to-review link', () => {
  it.each([
    ['/review/r1', true],
    ['//evil.example/phish', false],
    ['https://evil.example/phish', false],
    ['/review/../rules', false],
    ['/rules', false],
  ])('returnTo=%s shows link=%s', async (returnTo, shouldShow) => {
    const navPlugin: Plugin = {
      name: 'nav-returnto',
      setup(b) {
        b.onResolve({ filter: /^next\/(navigation|link)$/ }, args => ({ path: args.path, namespace: 'stubrt' }))
        b.onLoad({ filter: /.*/, namespace: 'stubrt' }, args => ({
          contents: args.path === 'next/navigation'
            ? `export const useSearchParams = () => new URLSearchParams(${JSON.stringify(`returnTo=${returnTo}`)})`
            : `import React from 'react'\nexport default function Link(props) { const href = typeof props.href === 'string' ? props.href : '#'; const { href: _i, ...rest } = props; return <a href={href} {...rest}>{props.children}</a> }`,
          loader: 'jsx', resolveDir: process.cwd(),
        }))
      },
    }
    const js = await build({ write: false, bundle: true, jsx: 'automatic', platform: 'browser', plugins: [navPlugin],
      define: { 'process.env.NODE_ENV': '"production"' },
      banner: { js: 'var process = { env: { NODE_ENV: "production" } };' },
      stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
        import { createRoot } from 'react-dom/client'
        import { RulesManager } from '@/components/rules/rules-manager'
        createRoot(document.getElementById('root')).render(
          <RulesManager initialRules={[]} initialProjects={[]} initialPayees={[]} initialAccounts={[]}
            initialCategoryGroups={[]} aiSuggestionsEnabled={false} aiNudgeDismissed={true} />)
      ` } })
    const browser = await chromium.launch({ channel: 'chrome' })
    try {
      const page = await browser.newPage({ viewport: { width: 375, height: 812 } })
      page.setDefaultTimeout(8000)
      const errors: Error[] = []
      page.on('pageerror', error => errors.push(error))
      await page.route('**/*', async route => {
        const request = route.request()
        if (new URL(request.url()).pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<body><div id="root"></div></body>' })
        return route.fulfill({ json: { data: [] } })
      })
      await page.goto('http://localhost/')
      await page.addStyleTag({ content: '[role="dialog"]{position:fixed!important;z-index:40!important;inset:0;margin:auto;width:min(32rem,calc(100% - 2rem));max-height:90vh;overflow:auto;background:white;padding:1rem}' })
      await page.addScriptTag({ content: js.outputFiles[0].text })
      await page.getByRole('heading', { name: 'Your rules' }).waitFor()
      const link = page.getByRole('link', { name: /Back to review/ })
      if (shouldShow) {
        await link.waitFor()
        expect(await link.getAttribute('href')).toBe('/review/r1')
      } else {
        expect(await link.count()).toBe(0)
      }
      expect(errors).toEqual([])
    } finally { await browser.close() }
  })
})
