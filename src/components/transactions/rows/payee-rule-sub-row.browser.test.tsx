import { build } from 'esbuild'
import { chromium, type Browser } from 'playwright-core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { MakeRuleSnapType } from '../hooks/make-rule-snap'

const futureExpiry = new Date(Date.now() + 10 * 60_000).toISOString()

const previewPayload = (over: Record<string, unknown> = {}) => ({
  previewHash: 'hash-1',
  expiresAt: futureExpiry,
  ruleName: 'Payee: Acme Corp',
  payeeName: 'Acme Corp',
  categoryName: 'Software',
  impact: {
    evaluatedCount: 20,
    matches: 6,
    wins: 4,
    shadowed: 2,
    actionChanges: 3,
    actionChangeByField: { category: 2, payee: 3 },
    competingRules: [{ ruleId: 'r-old', ruleName: 'Old software rule', priority: 10, count: 2 }],
    competingRulesTruncated: false,
  },
  ...over,
})

async function bundleSubRow() {
  const result = await build({
    write: false, bundle: true, jsx: 'automatic', platform: 'browser',
    define: { 'process.env.NODE_ENV': '"production"' },
    banner: { js: 'var process = { env: { NODE_ENV: "production" } };' },
    stdin: {
      resolveDir: process.cwd(), loader: 'tsx',
      contents: `
        import { createRoot } from 'react-dom/client'
        import { RuleEditorSubRow } from '@/components/transactions/rows/rule-editor-sub-row'
        import { AssignmentLabelProvider } from '@/components/assignment-label'
        const root = createRoot(document.getElementById('root'))
        window.__closeCount = 0
        window.__appliedCount = 0
        window.__render = (props) => {
          window.__closeCount = 0
          window.__appliedCount = 0
          root.render(
            <AssignmentLabelProvider value="Assigned to" businessType="freelance">
              <table><tbody>
                <RuleEditorSubRow
                  projects={[]}
                  categoryGroups={[{ id: 'g1', name: 'Expenses', categories: [{ id: 'cat-1', name: 'Software' }] }]}
                  payees={[{ id: 'payee-1', name: 'Acme Corp' }]}
                  accounts={[{ id: 'acct-1', name: 'Checking' }, { id: 'acct-2', name: 'Savings' }]}
                  onClose={() => { window.__closeCount += 1 }}
                  onApplyComplete={() => { window.__appliedCount += 1 }}
                  {...props}
                />
              </tbody></table>
            </AssignmentLabelProvider>
          )
        }
      `,
    },
  })
  return result.outputFiles?.[0]?.text ?? ''
}

const payeeSnap = {
  description: 'ACME*9982 BERLIN',
  payeeId: 'payee-1',
  payeeName: 'Acme Corp',
  categoryId: 'cat-1',
  categoryName: 'Software',
}

async function openRow(page: import('playwright-core').Page, snap: MakeRuleSnapType = payeeSnap, extra: Record<string, unknown> = {}) {
  await page.route('**/*', async route => {
    const url = new URL(route.request().url())
    if (url.pathname === '/api/rules/payee') return route.fallback()
    if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<body><div id="root"></div></body>' })
    return route.fulfill({ json: { data: null } })
  })
  await page.goto('http://localhost/')
  await page.addScriptTag({ content: js })
  await page.evaluate(props => (window as unknown as { __render: (p: unknown) => void }).__render(props), {
    makeRuleSnap: snap, accountId: 'acct-1', date: '2026-12-15T00:00:00.000Z', ...extra,
  })
}

let js = ''
let browser: Browser

describe('simplified future Payee rule sub-row in Chrome', () => {
  beforeAll(async () => {
    js = await bundleSubRow()
    browser = await chromium.launch({ channel: 'chrome' })
  }, 60_000)

  afterAll(async () => {
    await browser?.close()
  })

  it('defaults to simplified preview for a real Payee, scopes sample to row account/date, and saves with exact payload + auto-close feedback', { timeout: 45_000 }, async () => {
    const page = await browser.newPage()
    try {
      page.setDefaultTimeout(8000)
      const sent: { raw: string; body: Record<string, unknown> }[] = []
      await page.route('**/api/rules/payee', async route => {
        const raw = route.request().postData() ?? ''
        sent.push({ raw, body: JSON.parse(raw) })
        if (sent.length === 1) return route.fulfill({ json: previewPayload() })
        return route.fulfill({ json: { ruleId: 'rule-1', replayed: false, historicalRowsChanged: 0 } })
      })
      await openRow(page)

      const v1 = page.getByLabel('Description variant 1')
      await v1.waitFor()
      expect(await v1.inputValue()).toBe('ACME*9982 BERLIN')
      expect(await page.getByLabel('Preview sample account').inputValue()).toBe('acct-1')
      expect(await page.getByLabel('Sample from').inputValue()).toBe('2026-11-15')
      expect(await page.getByLabel('Sample to').inputValue()).toBe('2027-01-14')
      await expect(page.getByText(/Scope filters below only select the preview sample/i).count()).resolves.toBe(1)
      expect(sent).toHaveLength(0) // explicit preview — nothing sent yet

      await page.getByLabel('Description variant 1').fill('  ACME*  ')
      await page.getByRole('button', { name: '+ Add variant' }).click()
      await page.getByLabel('Description variant 2').fill('Acme GmbH')
      await page.getByLabel('Priority (1–99)').fill('7')
      await page.getByRole('button', { name: 'Preview rule' }).click()

      await page.getByRole('region', { name: 'Rule preview impact' }).waitFor()
      expect(sent).toHaveLength(1)
      expect(sent[0].body).toMatchObject({
        action: 'preview', payeeId: 'payee-1', categoryId: 'cat-1',
        variants: ['ACME*', 'Acme GmbH'], priority: 7,
        scope: { accountIds: ['acct-1'], dateFrom: '2026-11-15', dateTo: '2027-01-14' },
      })
      expect(String(sent[0].body.draftId)).toMatch(/^[0-9a-f-]{36}$/)
      await page.getByText('Old software rule').waitFor()
      await page.getByText(/Shadowed/i).first().waitFor()
      await page.getByText(/actions are not merged/i).waitFor()
      await page.getByText(/future imports on all accounts/i).first().waitFor()

      await page.getByRole('button', { name: 'Confirm & save rule' }).click()
      await page.getByRole('status').filter({ hasText: 'Payee rule saved' }).waitFor()
      expect(sent).toHaveLength(2)
      expect(sent[1].body).toMatchObject({
        action: 'save', draftId: sent[0].body.draftId, payeeId: 'payee-1', categoryId: 'cat-1',
        variants: ['ACME*', 'Acme GmbH'], priority: 7, previewHash: 'hash-1', expiresAt: futureExpiry,
        scope: { accountIds: ['acct-1'], dateFrom: '2026-11-15', dateTo: '2027-01-14' },
      })
      expect(String(sent[1].body.requestId)).toMatch(/^[0-9a-f-]{36}$/)

      // Auto-close after success feedback and parent refresh callback.
      await page.waitForFunction(() => (window as unknown as { __closeCount: number }).__closeCount === 1, undefined, { timeout: 5000 })
      expect(await page.evaluate(() => (window as unknown as { __appliedCount: number }).__appliedCount)).toBe(1)
    } finally {
      await page.close()
    }
  })

  it('invalidates preview on edits and rejects invalid or duplicate case-insensitive variants', { timeout: 30_000 }, async () => {
    const page = await browser.newPage()
    try {
      page.setDefaultTimeout(8000)
      await page.route('**/api/rules/payee', route => route.fulfill({ json: previewPayload() }))
      const prefix = 'A'.repeat(199)
      await openRow(page, { ...payeeSnap, description: `${prefix}💳 POS` })
      expect(await page.getByLabel('Description variant 1').inputValue()).toBe(prefix)
      await page.getByText(/first variant was shortened/i).waitFor()

      await page.getByRole('button', { name: 'Preview rule' }).click()
      await page.getByRole('region', { name: 'Rule preview impact' }).waitFor()

      // Any form edit immediately invalidates displayed results.
      await page.getByLabel('Sample from').fill('2026-12-01')
      expect(await page.getByRole('region', { name: 'Rule preview impact' }).count()).toBe(0)

      await page.getByLabel('Description variant 1').fill(payeeSnap.description)
      await page.getByRole('button', { name: '+ Add variant' }).click()
      await page.getByLabel('Description variant 2').fill('  acme*9982 berlin ')
      await page.getByText(/must be distinct/i).waitFor()
      expect(await page.getByRole('button', { name: 'Preview rule' }).isDisabled()).toBe(true)

      await page.getByLabel('Description variant 2').fill('Acme Coffee')
      await page.getByLabel('Priority (1–99)').fill('100')
      expect(await page.getByRole('button', { name: 'Preview rule' }).isDisabled()).toBe(true)
      await page.getByLabel('Priority (1–99)').fill('99')
      expect(await page.getByRole('button', { name: 'Preview rule' }).isEnabled()).toBe(true)
    } finally {
      await page.close()
    }
  })

  it('ignores stale async preview responses after the user edits the form', { timeout: 30_000 }, async () => {
    const page = await browser.newPage()
    try {
      page.setDefaultTimeout(8000)
      let release!: () => void
      const gate = new Promise<void>(r => { release = r })
      let started!: () => void
      const pending = new Promise<void>(r => { started = r })
      await page.route('**/api/rules/payee', async route => {
        started()
        await gate
        try {
          await route.fulfill({ json: previewPayload({ ruleName: 'STALE preview rule' }) })
        } catch {
          // Request was aborted by the client edit — expected.
        }
      })
      await openRow(page)
      await page.getByRole('button', { name: 'Preview rule' }).click()
      await pending
      await page.getByLabel('Description variant 1').fill('changed while previewing')
      release()
      expect(await page.getByRole('button', { name: 'Preview rule' }).isEnabled()).toBe(true)
      expect(await page.getByText('STALE preview rule').count()).toBe(0)
      expect(await page.getByRole('button', { name: 'Confirm & save rule' }).count()).toBe(0)
    } finally {
      await page.close()
    }
  })

  it('handles 409 by requiring a refreshed preview before saving again', { timeout: 30_000 }, async () => {
    const page = await browser.newPage()
    try {
      page.setDefaultTimeout(8000)
      const bodies: Record<string, unknown>[] = []
      await page.route('**/api/rules/payee', async route => {
        const body = route.request().postDataJSON()
        bodies.push(body)
        if (body.action === 'preview') {
          return route.fulfill({ json: previewPayload({ previewHash: bodies.filter(b => b.action === 'preview').length === 1 ? 'hash-old' : 'hash-fresh' }) })
        }
        if (bodies.filter(b => b.action === 'save').length === 1) {
          return route.fulfill({ status: 409, json: { error: 'Rules changed since preview' } })
        }
        return route.fulfill({ json: { ruleId: 'rule-2', replayed: false, historicalRowsChanged: 0 } })
      })
      await openRow(page)

      await page.getByRole('button', { name: 'Preview rule' }).click()
      await page.getByRole('button', { name: 'Confirm & save rule' }).click()
      await page.getByRole('alert').filter({ hasText: 'Rules changed since preview' }).waitFor()
      expect(await page.getByRole('button', { name: 'Confirm & save rule' }).count()).toBe(0)

      await page.getByRole('button', { name: 'Refresh preview with current form' }).click()
      await page.getByRole('region', { name: 'Rule preview impact' }).waitFor()
      await page.getByRole('button', { name: 'Confirm & save rule' }).click()
      await page.getByRole('status').filter({ hasText: 'Payee rule saved' }).waitFor()

      const saves = bodies.filter(b => b.action === 'save')
      expect(saves).toHaveLength(2)
      expect(saves[0].previewHash).toBe('hash-old')
      expect(saves[1].previewHash).toBe('hash-fresh')
      expect(saves[0].requestId).not.toBe(saves[1].requestId)
    } finally {
      await page.close()
    }
  })

  it('retries failed network saves with the byte-for-byte identical request including requestId', { timeout: 30_000 }, async () => {
    const page = await browser.newPage()
    try {
      page.setDefaultTimeout(8000)
      const rawBodies: string[] = []
      let saves = 0
      await page.route('**/api/rules/payee', async route => {
        const body = route.request().postDataJSON()
        if (body.action === 'preview') return route.fulfill({ json: previewPayload() })
        saves += 1
        rawBodies.push(route.request().postData() ?? '')
        if (saves === 1) return route.abort('failed')
        return route.fulfill({ json: { ruleId: 'rule-1', replayed: true, historicalRowsChanged: 0 } })
      })
      await openRow(page)

      await page.getByRole('button', { name: 'Preview rule' }).click()
      await page.getByRole('button', { name: 'Confirm & save rule' }).click()
      await page.getByRole('button', { name: 'Retry exact save' }).waitFor()
      await page.getByRole('button', { name: 'Retry exact save' }).click()

      await page.getByRole('status').filter({ hasText: 'no duplicate created' }).waitFor()
      expect(rawBodies).toHaveLength(2)
      expect(rawBodies[0]).toBe(rawBodies[1])
      expect(JSON.parse(rawBodies[1]).requestId).toBeTruthy()
    } finally {
      await page.close()
    }
  })

  it('preserves category-only advanced flow and allows explicit switch to/from advanced editor for Payee edits', { timeout: 30_000 }, async () => {
    const page = await browser.newPage()
    try {
      page.setDefaultTimeout(8000)
      await openRow(page, { ...payeeSnap, payeeId: null, payeeName: null })
      await page.getByRole('button', { name: 'Save rule', exact: true }).waitFor()
      expect(await page.getByLabel('Description variant 1').count()).toBe(0)
      expect(await page.getByRole('button', { name: 'Switch to advanced editor' }).count()).toBe(0)

      // Switch to payee mode by remounting with a Payee edit, then toggle advanced on and off.
      await openRow(page, payeeSnap)
      await page.getByLabel('Description variant 1').waitFor()
      await page.getByRole('button', { name: 'Switch to advanced editor' }).click()
      await page.getByRole('button', { name: 'Save & apply', exact: true }).waitFor()
      expect(await page.getByLabel('Description variant 1').count()).toBe(0)

      await page.getByRole('button', { name: 'Back to simplified payee rule' }).click()
      await page.getByLabel('Description variant 1').waitFor()
      await expect(page.getByRole('button', { name: 'Preview rule' }).count()).resolves.toBe(1)
    } finally {
      await page.close()
    }
  })
})
