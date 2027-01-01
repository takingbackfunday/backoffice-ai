import { build } from 'esbuild'
import { chromium } from 'playwright-core'
import { describe, expect, it } from 'vitest'

const accounts = [
  { id: 'acc-1', name: 'Checking', currency: 'USD' },
  { id: 'acc-2', name: 'Savings', currency: 'EUR' },
]

type HealthMock = { status: number; body: unknown }
type SeenRequest = { method: string; url: string }

function exampleItems(prefix: string, count: number) {
  return Array.from({ length: count }, (_, i) => ({
    transactionId: `tx-${prefix}-${i + 1}`,
    date: '2026-12-01',
    description: `${prefix} ${i + 1}`,
    amount: -10 - i,
    currency: 'USD',
    accountName: 'Checking',
  }))
}

function examplesPage(prefix: string, total: number, truncated = false) {
  return { items: exampleItems(prefix, truncated ? 20 : total), total, truncated }
}

const emptyResult = {
  scope: { accountIds: ['acc-1', 'acc-2'], dateFrom: '2026-10-03', dateTo: '2026-12-31' },
  checkedCount: 42,
  activeRuleCount: 3,
  evaluatedAtLabel: 'if imported today',
  overlap: { distinctTransactionCount: 0, ruleStats: [] },
  redundancy: [],
  ineffective: { zeroMatches: [], zeroWins: [] },
  missingAutomation: [],
  broadMatches: [],
}

const lostTo = [
  {
    winningRuleId: 'rule-winner',
    winningRuleName: 'Winner Rule',
    winningRulePriority: 10,
    count: 9,
    differingFields: ['category', 'project'],
    examples: examplesPage('Overlap example', 9),
  },
]

const findingsResult = {
  ...emptyResult,
  checkedCount: 30,
  activeRuleCount: 4,
  overlap: {
    distinctTransactionCount: 7,
    ruleStats: [
      {
        ruleId: 'rule-loser',
        name: 'Loser Rule',
        priority: 20,
        matches: 9,
        wins: 0,
        losses: 9,
        lostTo,
      },
    ],
  },
  redundancy: [
    {
      earlierRuleId: 'rule-winner',
      earlierRuleName: 'Winner Rule',
      earlierRulePriority: 10,
      laterRuleId: 'rule-duplicate',
      laterRuleName: 'Duplicate Rule',
      laterRulePriority: 15,
      matchCount: 25,
      examples: examplesPage('Redundant example', 25, true),
    },
  ],
  ineffective: {
    zeroMatches: [
      {
        ruleId: 'rule-payee-only',
        name: 'Payee-only Rule',
        priority: 30,
        matches: 0,
        wins: 0,
        losses: 0,
        unavailableImportFields: ['payeeName', 'tags'],
        allConditionsUnavailable: true,
      },
    ],
    zeroWins: [
      {
        ruleId: 'rule-loser',
        name: 'Loser Rule',
        priority: 20,
        matches: 9,
        wins: 0,
        losses: 9,
        lostTo,
      },
    ],
  },
  missingAutomation: [
    {
      payeeId: 'payee-acme',
      payeeName: 'Acme Ltd',
      kind: 'absent',
      count: 4,
      examples: examplesPage('Absent automation example', 4),
    },
    {
      payeeId: 'payee-globex',
      payeeName: 'Globex',
      kind: 'conflicting',
      count: 2,
      examples: examplesPage('Conflicting automation example', 2),
    },
  ],
  broadMatches: [
    {
      ruleId: 'rule-broad',
      name: 'Broad Rule',
      priority: 5,
      distinctPayees: [
        { payeeId: 'payee-acme', payeeName: 'Acme Ltd', count: 3 },
        { payeeId: 'payee-globex', payeeName: 'Globex', count: 2 },
      ],
      matchCount: 5,
      examples: examplesPage('Broad example', 5),
    },
  ],
}

let cachedJs: Promise<string> | undefined
function bundleJs(): Promise<string> {
  cachedJs ??= build({
    write: false,
    bundle: true,
    jsx: 'automatic',
    platform: 'browser',
    define: { 'process.env.NODE_ENV': '"production"' },
    banner: { js: 'var process = { env: { NODE_ENV: "production" } };' },
    stdin: {
      resolveDir: process.cwd(),
      loader: 'tsx',
      contents: `
        import { createRoot } from 'react-dom/client'
        import { RulesHealthPanel } from '@/components/rules/rules-health-panel'
        createRoot(document.getElementById('root')).render(
          <RulesHealthPanel accounts={${JSON.stringify(accounts)}} />
        )
      `,
    },
  }).then((result) => result.outputFiles?.[0]?.text ?? '')
  return cachedJs
}

async function launchPanel(mock: HealthMock, requests: SeenRequest[]) {
  const js = await bundleJs()
  const browser = await chromium.launch({ channel: 'chrome' })
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } })
  page.setDefaultTimeout(8000)
  const errors: Error[] = []
  page.on('pageerror', (error) => errors.push(error))
  await page.route('**/*', async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.pathname === '/') {
      return route.fulfill({ contentType: 'text/html', body: '<body><div id="root"></div></body>' })
    }
    if (url.pathname === '/api/rules/health') {
      requests.push({ method: request.method(), url: request.url() })
      return route.fulfill({ status: mock.status, json: mock.body })
    }
    return route.fulfill({ status: 404, json: { data: null, error: 'Not mocked' } })
  })
  await page.goto('http://localhost/')
  await page.addScriptTag({ content: js })
  return { browser, page, errors }
}

async function expectNoWriteButtons(page: Awaited<ReturnType<typeof launchPanel>>['page']) {
  const labels = await page.getByRole('button').allTextContents()
  for (const label of labels) {
    expect(label).not.toMatch(/\b(delete|pause|merge|apply|remove|disable)\b/i)
  }
}

describe('rules health panel in Chrome', () => {
  it('renders scope controls and the if-imported-today label, then a no-findings result', { timeout: 30_000 }, async () => {
    const requests: SeenRequest[] = []
    const { browser, page, errors } = await launchPanel({ status: 200, body: emptyResult }, requests)
    try {
      await page.getByRole('button', { name: /Rules Health/ }).waitFor()
      await page.getByText('if imported today', { exact: true }).waitFor()
      await page.getByText(/does not show which rule ran historically/).waitFor()
      await page.getByText('Choose a scope and click Check rules.').waitFor()

      const checking = page.getByLabel('Checking (USD)')
      const savings = page.getByLabel('Savings (EUR)')
      expect(await checking.isChecked()).toBe(true)
      expect(await savings.isChecked()).toBe(true)

      const from = new Date(await page.getByLabel('From').inputValue())
      const to = new Date(await page.getByLabel('To').inputValue())
      expect((to.getTime() - from.getTime()) / 86_400_000).toBe(89)

      await page.getByRole('button', { name: 'Check rules', exact: true }).click()
      await page.getByText('Checked 42 entries across 3 active rules — no findings in this scope.').waitFor()

      expect(requests).toHaveLength(1)
      expect(requests[0].method).toBe('GET')
      expect(requests[0].url).toContain('/api/rules/health?')
      expect(requests[0].url).toContain('accountIds=acc-1%2Cacc-2')
      expect(requests[0].url).toContain('dateFrom=')
      expect(requests[0].url).toContain('dateTo=')
      await expectNoWriteButtons(page)
      expect(errors).toEqual([])
    } finally {
      await browser.close()
    }
  })

  it('shows a 400 unevaluable-rule error as unavailable, never as no findings', { timeout: 30_000 }, async () => {
    const requests: SeenRequest[] = []
    const mock: HealthMock = {
      status: 400,
      body: { data: null, error: 'An active rule cannot be safely evaluated: conditions are required.' },
    }
    const { browser, page, errors } = await launchPanel(mock, requests)
    try {
      await page.getByRole('button', { name: /Rules Health/ }).waitFor()
      await page.getByRole('button', { name: 'Check rules', exact: true }).click()
      await page.getByRole('alert').getByText('Evaluation unavailable').waitFor()
      await page.getByText('An active rule cannot be safely evaluated: conditions are required.').waitFor()
      expect(await page.getByText(/no findings in this scope/).count()).toBe(0)
      expect(await page.getByText(/Checked \d+ entries/).count()).toBe(0)
      expect(requests.every((r) => r.method === 'GET')).toBe(true)
      await expectNoWriteButtons(page)
      expect(errors).toEqual([])
    } finally {
      await browser.close()
    }
  })

  it('renders all five finding sections, separates kinds, and expands truncated examples', { timeout: 30_000 }, async () => {
    const requests: SeenRequest[] = []
    const { browser, page, errors } = await launchPanel({ status: 200, body: findingsResult }, requests)
    try {
      await page.getByRole('button', { name: /Rules Health/ }).waitFor()
      await page.getByRole('button', { name: 'Check rules', exact: true }).click()

      await page.getByText(/Checked 30 entries across 4 active rules/).waitFor()
      expect(await page.getByText(/no findings in this scope/).count()).toBe(0)

      // 1. Overlaps — distinct count + non-additive note.
      const overlaps = page.locator('section', { hasText: 'Overlaps' })
      await overlaps.getByText('7 distinct entries matched more than one active rule').waitFor()
      expect(await page.getByText(/Counts across sections are not additive/).count()).toBeGreaterThan(0)

      // 2. Possible redundancies.
      await page.getByText('Possible redundancies').waitFor()
      await page.getByText(/Duplicate Rule/).first().waitFor()

      // 3. Ineffective — No matches (with unavailable import fields) vs Matched N, won 0.
      const ineffective = page.locator('section', { hasText: 'Ineffective in this sample' })
      await ineffective.getByRole('heading', { name: 'No matches' }).waitFor()
      await ineffective.getByText(/Payee-only Rule/).waitFor()
      await ineffective.getByText(/Not available on import: payeeName, tags/).waitFor()
      await ineffective.getByText(/aren't available on import/).waitFor()
      await ineffective.getByText(/All conditions in the effective group are unavailable on import/).waitFor()
      await ineffective.getByText('Matched, won 0', { exact: true }).waitFor()
      await ineffective.getByText(/Matched 9, won 0/).waitFor()

      // 4. Missing automation — Absent vs Conflicting, grouped by owned Payee.
      const missing = page.locator('section', { hasText: 'Missing automation' })
      await missing.getByRole('heading', { name: 'Absent', exact: true }).waitFor()
      await missing.getByRole('heading', { name: 'Conflicting', exact: true }).waitFor()
      await missing.getByText('Acme Ltd', { exact: true }).waitFor()
      await missing.getByText('Globex', { exact: true }).waitFor()
      await missing.getByText(/Absent, 4 entries/).waitFor()
      await missing.getByText(/Conflicting, 2 entries/).waitFor()

      // 5. Possibly too broad — distinct owned Payees with counts.
      const broad = page.locator('section', { hasText: 'Possibly too broad' })
      await broad.getByText(/Distinct owned Payees: Acme Ltd \(3\), Globex \(2\)/).waitFor()

      // Examples stay collapsed until clicked, then disclose truncation.
      expect(await page.getByText('Redundant example 1', { exact: true }).count()).toBe(0)
      await page.getByRole('button', { name: /Show examples for Winner Rule and Duplicate Rule/ }).click()
      await page.getByText('Redundant example 1', { exact: true }).waitFor()
      await page.getByText('Showing 20 of 25 examples. List truncated at 20 examples.').waitFor()

      expect(requests).toHaveLength(1)
      expect(requests.every((r) => r.method === 'GET')).toBe(true)
      await expectNoWriteButtons(page)
      expect(errors).toEqual([])
    } finally {
      await browser.close()
    }
  })
})
