import { build } from 'esbuild'
import { chromium } from 'playwright-core'
import { describe, expect, it } from 'vitest'

const FUTURE = '2999-01-01T12:00:00.000Z'
const PAST = '2000-01-01T12:00:00.000Z'

const rowFact = {
  id: 'r-1', updatedAt: '2026-12-20T00:00:00.000Z', splitRevision: 0, amount: '-20.00', currency: 'USD',
  categoryId: null, projectId: null, accountId: 'acc-1', locked: false, split: false, linked: false, personalLines: 0,
}

function dispositionBoundState(over: Record<string, unknown> = {}) {
  return {
    action: { kind: 'SET_DISPOSITION', disposition: 'DEFERRED' },
    before: { disposition: 'OPEN' },
    after: { disposition: 'DEFERRED' },
    entryCount: 2,
    currency: 'USD',
    totalAmount: '-50.00',
    countsBefore: { open: 2, deferred: 0, dismissed: 0, unresolved: 2 },
    countsAfter: { open: 1, deferred: 1, dismissed: 0, unresolved: 1 },
    liveStatusBefore: 'IN_PROGRESS',
    liveStatusAfter: 'COMPLETED_WITH_OPEN_ITEMS',
    canCompleteAfter: false,
    warnings: [],
    ruleCheck: null,
    undecidedAssignmentCount: null,
    rowFacts: [rowFact],
    ...over,
  }
}

function categorizeBoundState(over: Record<string, unknown> = {}) {
  return {
    action: {
      kind: 'CATEGORIZE', targetCategoryId: 'cat-food', targetCategoryName: 'Food',
      projectId: 'proj-1', targetProjectName: 'Oak Street',
    },
    beforeCategories: [
      { categoryId: 'cat-groceries', categoryName: 'Groceries', count: 1 },
      { categoryId: null, categoryName: null, count: 1 },
    ],
    assignment: {
      mode: 'set', projectId: 'proj-1', projectName: 'Oak Street', projectRole: 'STANDARD',
      reassignCount: 1, pendingSuggestionCount: 0, closeImpact: [{ closeId: 'close-1', taxYear: 2026 }],
    },
    entryCount: 2,
    currency: 'USD',
    totalAmount: '-50.00',
    countsBefore: { open: 2, deferred: 0, dismissed: 0, unresolved: 2 },
    countsAfter: { open: 1, deferred: 0, dismissed: 0, unresolved: 1 },
    liveStatusBefore: 'IN_PROGRESS',
    liveStatusAfter: 'IN_PROGRESS',
    canCompleteAfter: false,
    warnings: [{
      code: 'RULE_CONFLICTS_PRESENT',
      message: '1 of 1 matched entry would match an existing rule differently (Coffee rule).',
    }],
    ruleCheck: {
      status: 'checked', activeRuleCount: 2, evaluatedCount: 2, matchedCount: 1,
      alignedCount: 0, conflictCount: 1,
      conflicts: [{
        ruleId: 'rule-1', ruleName: 'Coffee rule', priority: 10, categoryId: 'cat-travel',
        categoryName: 'Travel', setsProject: false, projectId: null, projectName: null,
        setsPayee: true, count: 1, conflictKinds: ['category', 'payee'],
      }],
      conflictsTruncated: false,
    },
    undecidedAssignmentCount: 0,
    rowFacts: [rowFact],
    ...over,
  }
}

function dto(over: Record<string, unknown> = {}) {
  const { boundState, ...rest } = over
  return {
    id: 'conf-1', reviewId: 'rev-1', status: 'PENDING', itemType: 'CATEGORY_GROUP',
    itemKey: 'group:USD:abc', itemVersion: 'v-1', actionKind: 'SET_DISPOSITION',
    disposition: 'DEFERRED', targetCategoryId: null, projectId: null, clientName: 'Test client',
    receiptId: null, expiresAt: FUTURE, approvedAt: null, consumedAt: null,
    createdAt: '2026-12-24T12:00:00.000Z',
    boundState: dispositionBoundState(),
    ...rest,
    ...(boundState !== undefined ? { boundState } : {}),
  }
}

function withoutBoundState(over: Record<string, unknown> = {}) {
  const value = dto(over) as Record<string, unknown>
  delete value.boundState
  return value
}

function categorizeDto(assignment: Record<string, unknown>) {
  return dto({
    actionKind: 'CATEGORIZE',
    disposition: null,
    targetCategoryId: 'cat-food',
    projectId: assignment.mode === 'set' ? 'proj-1' : null,
    boundState: categorizeBoundState({
      assignment,
      ...(assignment.mode === 'set'
        ? {}
        : { action: { kind: 'CATEGORIZE', targetCategoryId: 'cat-food', targetCategoryName: 'Food', projectId: null, targetProjectName: null } }),
    }),
  })
}

interface MockReply { status?: number; body: unknown }
interface Scenario { get: MockReply; approve: MockReply; reject: MockReply }

function ok(body: unknown): MockReply {
  return { body }
}

async function bundleConfirmationCard() {
  return build({ write: false, bundle: true, jsx: 'automatic', platform: 'browser',
    define: { 'process.env.NODE_ENV': '"production"' },
    banner: { js: 'var process = { env: { NODE_ENV: "production" } };' },
    stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
      import { createRoot } from 'react-dom/client'
      import { ReviewConfirmationCard } from '@/components/review/review-confirmation-card'
      window.__calls = []
      createRoot(document.getElementById('root')).render(
        <ReviewConfirmationCard reviewId="rev-1" confirmationId="conf-1"
          onClose={() => { window.__calls.push({ kind: 'close' }) }} />
      )
    ` } })
}

async function mockConfirmationRoutes(
  page: import('playwright-core').Page,
  scenario: () => Scenario,
  calls: string[],
) {
  await page.route('**/*', async route => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<body><div id="root"></div></body>' })
    const current = scenario()
    if (url.pathname === '/api/reviews/rev-1/confirmations/conf-1' && request.method() === 'GET') {
      calls.push(`${request.method()} ${url.pathname}`)
      return route.fulfill({ status: current.get.status ?? 200, json: current.get.body })
    }
    if (url.pathname === '/api/reviews/rev-1/confirmations/conf-1/approve' && request.method() === 'POST') {
      calls.push(`${request.method()} ${url.pathname}`)
      return route.fulfill({ status: current.approve.status ?? 200, json: current.approve.body })
    }
    if (url.pathname === '/api/reviews/rev-1/confirmations/conf-1/reject' && request.method() === 'POST') {
      calls.push(`${request.method()} ${url.pathname}`)
      return route.fulfill({ status: current.reject.status ?? 200, json: current.reject.body })
    }
    return route.fulfill({ json: { data: null } })
  })
}

async function openCard(page: import('playwright-core').Page, js: Awaited<ReturnType<typeof bundleConfirmationCard>>) {
  await page.goto('http://localhost/')
  await page.addScriptTag({ content: js.outputFiles[0].text })
}

describe('review confirmation card in Chrome', () => {
  it('renders a SET_DISPOSITION pending confirmation and approves cleanly, keeping boundState visible', { timeout: 30_000 }, async () => {
    const js = await bundleConfirmationCard()
    const browser = await chromium.launch({ channel: 'chrome' })
    try {
      const calls: string[] = []
      const scenario: Scenario = {
        get: ok({ data: dto() }),
        approve: ok({ data: withoutBoundState({ status: 'APPROVED', approvedAt: '2026-12-24T12:05:00.000Z' }) }),
        reject: ok({ data: withoutBoundState({ status: 'REJECTED' }) }),
      }
      const page = await browser.newPage({ viewport: { width: 375, height: 812 } })
      page.setDefaultTimeout(8000)
      const errors: Error[] = []
      page.on('pageerror', error => errors.push(error))
      await mockConfirmationRoutes(page, () => scenario, calls)
      await openCard(page, js)
      await page.getByText(/Requested by Test client/).waitFor()
      await page.getByText(/Open → Deferred/).waitFor()
      await page.getByText(/2 entries/).waitFor()
      await page.getByText(/USD -50\.00/).waitFor()
      await page.getByText(/Open: 2 → 1/).waitFor()
      await page.getByText(/Deferred: 0 → 1/).waitFor()
      await page.getByText(/Dismissed: 0 → 0/).waitFor()
      await page.getByText(/Unresolved: 2 → 1/).waitFor()
      await page.getByText(/In progress → Finished with open items/).waitFor()
      await page.getByText(/2999-01-01 12:00 UTC/).waitFor()
      await page.getByRole('button', { name: 'Approve' }).waitFor()
      expect(await page.getByRole('button', { name: 'Reject' }).count()).toBe(1)
      await page.getByRole('button', { name: 'Approve' }).click()
      await page.getByRole('status').filter({ hasText: /assistant can now apply this exact decision/ }).waitFor()
      await page.getByText(/2026-12-24 12:05 UTC/).waitFor()
      expect(await page.getByRole('button', { name: 'Approve' }).count()).toBe(0)
      // The approve response carries no boundState; the GET summary stays.
      await page.getByText(/Open → Deferred/).waitFor()
      await page.getByText(/USD -50\.00/).waitFor()
      expect(await page.getByRole('button', { name: 'Reject' }).count()).toBe(1)
      expect(calls).toContain('POST /api/reviews/rev-1/confirmations/conf-1/approve')
      expect(errors).toEqual([])
    } finally { await browser.close() }
  })

  it('renders a CATEGORIZE pending confirmation with target category, project assignment and rule conflicts', { timeout: 30_000 }, async () => {
    const js = await bundleConfirmationCard()
    const browser = await chromium.launch({ channel: 'chrome' })
    try {
      const calls: string[] = []
      const setAssignment = {
        mode: 'set', projectId: 'proj-1', projectName: 'Oak Street', projectRole: 'STANDARD',
        reassignCount: 1, pendingSuggestionCount: 0, closeImpact: [{ closeId: 'close-1', taxYear: 2026 }],
      }
      const scenario: Scenario = {
        get: ok({ data: categorizeDto(setAssignment) }),
        approve: ok({ data: withoutBoundState({ status: 'APPROVED', approvedAt: '2026-12-24T12:05:00.000Z' }) }),
        reject: ok({ data: withoutBoundState({ status: 'REJECTED' }) }),
      }
      const page = await browser.newPage({ viewport: { width: 375, height: 812 } })
      page.setDefaultTimeout(8000)
      const errors: Error[] = []
      page.on('pageerror', error => errors.push(error))
      await mockConfirmationRoutes(page, () => scenario, calls)
      await openCard(page, js)
      await page.getByText(/Category: Food/).waitFor()
      await page.getByText(/Before: Groceries × 1, No category × 1/).waitFor()
      await page.getByText(/Project assignment: set to Oak Street \(Standard\) · 1 to reassign/).waitFor()
      await page.getByText(/Close impact: 2026 \(close-1\)/).waitFor()
      await page.getByText(/would match an existing rule differently \(Coffee rule\)/).waitFor()
      await page.getByText(/Priority 10: Coffee rule/).waitFor()
      await page.getByText(/category, payee/).waitFor()
      await page.getByText(/future imports may still follow the rule/).waitFor()
      // The unchanged-assignment branch renders its own summary.
      scenario.get = ok({ data: categorizeDto({ mode: 'unchanged' }) })
      await openCard(page, js)
      await page.getByText(/Project assignment: unchanged/).waitFor()
      await page.getByText(/Category: Food/).waitFor()
      expect(errors).toEqual([])
    } finally { await browser.close() }
  })

  it('shows the exact server error on an approve 409 and keeps Reject available', { timeout: 30_000 }, async () => {
    const js = await bundleConfirmationCard()
    const browser = await chromium.launch({ channel: 'chrome' })
    try {
      const calls: string[] = []
      const scenario: Scenario = {
        get: ok({ data: dto() }),
        approve: { status: 409, body: { error: 'This decision changed since you approved it. Preview and request it again.' } },
        reject: ok({ data: withoutBoundState({ status: 'REJECTED' }) }),
      }
      const page = await browser.newPage({ viewport: { width: 375, height: 812 } })
      page.setDefaultTimeout(8000)
      const errors: Error[] = []
      page.on('pageerror', error => errors.push(error))
      await mockConfirmationRoutes(page, () => scenario, calls)
      await openCard(page, js)
      await page.getByRole('button', { name: 'Approve' }).click()
      await page.getByRole('alert').filter({ hasText: /This decision changed since you approved it/ }).waitFor()
      expect((await page.getByRole('alert').innerText()).trim())
        .toBe('This decision changed since you approved it. Preview and request it again.')
      expect(await page.getByRole('button', { name: 'Reject' }).count()).toBe(1)
      expect(await page.getByRole('button', { name: 'Reject' }).isEnabled()).toBe(true)
      expect(calls).toContain('POST /api/reviews/rev-1/confirmations/conf-1/approve')
      expect(errors).toEqual([])
    } finally { await browser.close() }
  })

  it('rejects a pending confirmation and transitions to Rejected', { timeout: 30_000 }, async () => {
    const js = await bundleConfirmationCard()
    const browser = await chromium.launch({ channel: 'chrome' })
    try {
      const calls: string[] = []
      const scenario: Scenario = {
        get: ok({ data: dto() }),
        approve: ok({ data: withoutBoundState({ status: 'APPROVED', approvedAt: '2026-12-24T12:05:00.000Z' }) }),
        reject: ok({ data: withoutBoundState({ status: 'REJECTED' }) }),
      }
      const page = await browser.newPage({ viewport: { width: 375, height: 812 } })
      page.setDefaultTimeout(8000)
      const errors: Error[] = []
      page.on('pageerror', error => errors.push(error))
      await mockConfirmationRoutes(page, () => scenario, calls)
      await openCard(page, js)
      await page.getByRole('button', { name: 'Reject' }).click()
      await page.getByRole('status').filter({ hasText: /declined in Backoffice/ }).waitFor()
      expect(await page.getByRole('button', { name: 'Approve' }).count()).toBe(0)
      expect(await page.getByRole('button', { name: 'Reject' }).count()).toBe(0)
      await page.getByText(/USD -50\.00/).waitFor()
      expect(calls).toContain('POST /api/reviews/rev-1/confirmations/conf-1/reject')
      expect(errors).toEqual([])
    } finally { await browser.close() }
  })

  it('renders CONSUMED, EXPIRED, REJECTED and APPROVED initial statuses without Approve', { timeout: 30_000 }, async () => {
    const js = await bundleConfirmationCard()
    const browser = await chromium.launch({ channel: 'chrome' })
    try {
      const calls: string[] = []
      const scenario: Scenario = {
        get: ok({ data: dto() }),
        approve: ok({ data: withoutBoundState({ status: 'APPROVED', approvedAt: '2026-12-24T12:05:00.000Z' }) }),
        reject: ok({ data: withoutBoundState({ status: 'REJECTED' }) }),
      }
      const page = await browser.newPage({ viewport: { width: 375, height: 812 } })
      page.setDefaultTimeout(8000)
      const errors: Error[] = []
      page.on('pageerror', error => errors.push(error))
      await mockConfirmationRoutes(page, () => scenario, calls)
      const cases: { data: Record<string, unknown>; text: RegExp; stamp?: RegExp; reject: boolean }[] = [
        {
          data: dto({ status: 'CONSUMED', consumedAt: '2026-12-24T12:06:00.000Z' }),
          text: /already been used/, stamp: /2026-12-24 12:06 UTC/, reject: false,
        },
        {
          data: dto({ status: 'EXPIRED', expiresAt: PAST }),
          text: /This confirmation expired\. Preview and request it again\./, reject: false,
        },
        {
          data: dto({ status: 'PENDING', expiresAt: PAST }),
          text: /This confirmation expired\. Preview and request it again\./, reject: true,
        },
        {
          data: dto({ status: 'REJECTED' }),
          text: /declined in Backoffice/, reject: false,
        },
        {
          data: dto({ status: 'APPROVED', approvedAt: '2026-12-24T12:05:00.000Z' }),
          text: /assistant can now apply this exact decision/, stamp: /2026-12-24 12:05 UTC/, reject: true,
        },
      ]
      for (const item of cases) {
        scenario.get = ok({ data: item.data })
        await openCard(page, js)
        await page.getByRole('status').filter({ hasText: item.text }).waitFor()
        if (item.stamp) await page.getByText(item.stamp).waitFor()
        expect(await page.getByRole('button', { name: 'Approve' }).count()).toBe(0)
        expect(await page.getByRole('button', { name: 'Reject' }).count()).toBe(item.reject ? 1 : 0)
      }
      expect(errors).toEqual([])
    } finally { await browser.close() }
  })

  it('renders a 404 load error in an alert', { timeout: 30_000 }, async () => {
    const js = await bundleConfirmationCard()
    const browser = await chromium.launch({ channel: 'chrome' })
    try {
      const calls: string[] = []
      const scenario: Scenario = {
        get: { status: 404, body: { error: 'Record not found.' } },
        approve: ok({ data: withoutBoundState({ status: 'APPROVED', approvedAt: '2026-12-24T12:05:00.000Z' }) }),
        reject: ok({ data: withoutBoundState({ status: 'REJECTED' }) }),
      }
      const page = await browser.newPage({ viewport: { width: 375, height: 812 } })
      page.setDefaultTimeout(8000)
      const errors: Error[] = []
      page.on('pageerror', error => errors.push(error))
      await mockConfirmationRoutes(page, () => scenario, calls)
      await openCard(page, js)
      await page.getByRole('alert').filter({ hasText: /Record not found\./ }).waitFor()
      expect((await page.getByRole('alert').innerText()).trim()).toBe('Record not found.')
      expect(await page.getByRole('button', { name: 'Approve' }).count()).toBe(0)
      expect(errors).toEqual([])
    } finally { await browser.close() }
  })

  it('fires no POST on mount and only one POST on a rapid double-click Approve', { timeout: 30_000 }, async () => {
    const js = await bundleConfirmationCard()
    const browser = await chromium.launch({ channel: 'chrome' })
    try {
      const calls: string[] = []
      const page = await browser.newPage({ viewport: { width: 375, height: 812 } })
      page.setDefaultTimeout(8000)
      const errors: Error[] = []
      page.on('pageerror', error => errors.push(error))
      await page.route('**/*', async route => {
        const request = route.request()
        const url = new URL(request.url())
        if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<body><div id="root"></div></body>' })
        if (url.pathname === '/api/reviews/rev-1/confirmations/conf-1' && request.method() === 'GET') {
          calls.push(`${request.method()} ${url.pathname}`)
          return route.fulfill({ json: { data: dto() } })
        }
        if (url.pathname === '/api/reviews/rev-1/confirmations/conf-1/approve' && request.method() === 'POST') {
          calls.push(`${request.method()} ${url.pathname}`)
          await new Promise(resolve => setTimeout(resolve, 600))
          return route.fulfill({ json: { data: withoutBoundState({ status: 'APPROVED', approvedAt: '2026-12-24T12:05:00.000Z' }) } })
        }
        if (url.pathname === '/api/reviews/rev-1/confirmations/conf-1/reject' && request.method() === 'POST') {
          calls.push(`${request.method()} ${url.pathname}`)
          return route.fulfill({ json: { data: withoutBoundState({ status: 'REJECTED' }) } })
        }
        return route.fulfill({ json: { data: null } })
      })
      await openCard(page, js)
      await page.getByRole('button', { name: 'Approve' }).waitFor()
      // Mount/GET alone must not approve: no POST has fired yet.
      expect(calls.filter(call => call.startsWith('POST'))).toEqual([])
      // Rapid double-click while the POST is in flight: the synchronous
      // submittingRef guard must let only the first click through.
      await page.getByRole('button', { name: 'Approve' }).dblclick()
      await page.getByRole('status').filter({ hasText: /assistant can now apply this exact decision/ }).waitFor()
      expect(calls.filter(call => call === 'POST /api/reviews/rev-1/confirmations/conf-1/approve')).toHaveLength(1)
      expect(errors).toEqual([])
    } finally { await browser.close() }
  })
})
