import { build } from 'esbuild'
import { chromium, type Browser } from 'playwright-core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const statement = {
  from: '2026-01-01', to: '2026-12-31', label: 'Income statement 2026',
  revenue: [{ groupId: 'rent', groupName: 'Rent', amountCents: 200000, categories: [
    { categoryId: 'rev-rent', categoryName: 'Rent', amountCents: 200000 },
  ] }],
  operatingExpenses: [
    {
      groupId: 'opex:property', groupName: 'Property expenses', amountCents: 130000,
      categories: [
        { categoryId: 'cat-repairs', categoryName: 'Repairs', amountCents: 90000 },
        { categoryId: 'cat-cleaning', categoryName: 'Cleaning', amountCents: 5000 },
        { categoryId: null, categoryName: 'Cleaning', amountCents: 3000 },
      ],
    },
    {
      groupId: 'opex:admin', groupName: 'Admin', amountCents: 2000,
      categories: [
        { categoryId: 'cat-insurance', categoryName: 'Insurance', amountCents: 2000 },
      ],
    },
  ],
  netOperatingIncomeCents: 68000,
  interest: [],
  depreciationCents: 0,
  netIncomeCents: 68000,
  unclassified: { netCents: 0, count: 0 },
  memo: { ebitdaCents: 68000, annualDebtServiceCents: null, dscr: null },
  warnings: [],
}

const line = (overrides: Record<string, unknown> = {}) => ({
  date: '2026-03-04',
  contributionCents: 70000,
  bankAmountCents: 100000,
  description: 'Split boiler repair',
  payee: 'Plumber Ltd',
  state: 'available',
  links: [{ label: 'Receipt #44', href: '/receipts/rcpt-1' }, { label: 'Bill #9', href: '/bills/bill-9' }],
  note: 'Split across personal and business',
  ...overrides,
})

const expenseDetails = {
  context: 'Draft statement · 2026-01-01 to 2026-12-31 · Scope: business accounts only · Revision rev-7',
  categories: [
    {
      groupId: 'opex:property', categoryId: 'cat-repairs', categoryName: 'Repairs', amountCents: 90000,
      lines: [
        line(),
        line({ date: '2026-04-01', contributionCents: 20000, bankAmountCents: 20000, description: 'Pipe fix', note: undefined }),
      ],
    },
    {
      groupId: 'opex:property', categoryId: 'cat-cleaning', categoryName: 'Cleaning', amountCents: 5000,
      lines: [line({ contributionCents: 5000, bankAmountCents: 5000, payee: 'Current Cleaners', description: 'Current category line', links: [] })],
    },
    {
      groupId: 'opex:property', categoryId: null, categoryName: 'Cleaning', amountCents: 3000,
      lines: [line({ contributionCents: 3000, bankAmountCents: 3000, payee: 'Legacy Cleaner', description: 'Legacy label line', links: [] })],
    },
    {
      groupId: 'opex:admin', categoryId: 'cat-insurance', categoryName: 'Insurance', amountCents: 2000,
      lines: [
        line({ contributionCents: 500, bankAmountCents: 900, state: 'withheld', description: 'PRIVATE-HIDDEN', payee: 'Private Insurer', links: [{ label: 'Hidden link', href: '/private' }], note: 'Hidden note' }),
        line({ contributionCents: 1500, bankAmountCents: null, state: 'unavailable', description: null, payee: null, links: [] }),
      ],
    },
  ],
}

let js = ''
let browser: Browser

beforeAll(async () => {
  const result = await build({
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
        import { createElement } from 'react'
        import { createRoot } from 'react-dom/client'
        import { IncomeStatementTable } from '@/components/financial-statements/income-statement-table'
        let root = null
        window.__mount = props => {
          if (!root) root = createRoot(document.getElementById('root'))
          root.render(createElement(IncomeStatementTable, props))
        }
      `,
    },
  })
  js = result.outputFiles[0].text
  browser = await chromium.launch({ channel: 'chrome' })
}, 60_000)

afterAll(async () => {
  await browser?.close()
})

async function openTable(props: Record<string, unknown>, viewport = { width: 1200, height: 900 }) {
  const page = await browser.newPage({ viewport })
  page.setDefaultTimeout(8000)
  const errors: Error[] = []
  page.on('pageerror', error => errors.push(error))
  await page.route('**/*', route => route.fulfill({ contentType: 'text/html', body: '<body><div id="root"></div></body>' }))
  await page.goto('http://localhost/')
  await page.addScriptTag({ content: js })
  await page.evaluate(value => (window as unknown as { __mount: (p: unknown) => void }).__mount(value), props)
  return { page, errors }
}

describe('income statement expense drill-down', () => {
  it('preserves plain category rows when expenseDetails is absent and supports keyboard drill-down with portions, links and context', { timeout: 30_000 }, async () => {
    const { page, errors } = await openTable({ statement, currency: 'EUR' })
    try {
      await page.getByText('Property expenses', { exact: true }).click()
      expect(await page.locator('button', { hasText: 'Repairs' }).count()).toBe(0)

      await page.evaluate(value => (window as unknown as { __mount: (p: unknown) => void }).__mount(value), { statement, currency: 'EUR', expenseDetails })
      const repairsButton = page.getByRole('button', { name: /Repairs/ })
      await repairsButton.focus()
      await page.keyboard.press('Enter')
      await expect.poll(() => repairsButton.getAttribute('aria-expanded')).toBe('true')

      const region = page.getByRole('region', { name: /Repairs/ })
      await region.getByText('Total: 900.00 EUR').waitFor()
      await region.getByText(/Cash basis · amounts in EUR/).waitFor()
      await region.getByText(/Revision rev-7/).waitFor()
      await region.getByText('Contribution to category').first().waitFor()
      await region.getByText('700.00 EUR').waitFor()
      await region.getByText('1,000.00 EUR').waitFor()
      await region.getByText('Partial portion of entry').first().waitFor()
      await region.getByText('Full bank entry').first().waitFor()

      const receiptLink = region.getByRole('link', { name: 'Receipt #44' })
      expect(await receiptLink.first().getAttribute('href')).toBe('/receipts/rcpt-1')
      expect(await region.getByRole('link', { name: 'Bill #9' }).count()).toBe(2)
      expect(errors).toEqual([])

      await page.keyboard.press('Space')
      await expect.poll(() => repairsButton.getAttribute('aria-expanded')).toBe('false')
      expect(await page.getByRole('region', { name: /Repairs/ }).count()).toBe(0)
      expect(errors).toEqual([])
    } finally {
      await page.close()
    }
  })

  it('distinguishes legacy labels from category IDs and fails closed on missing or mismatched details', { timeout: 30_000 }, async () => {
    const { page, errors } = await openTable({ statement, currency: 'EUR', expenseDetails }, { width: 375, height: 812 })
    try {
      await page.getByText('Property expenses', { exact: true }).click()
      const buttons = page.locator('ul button')
      await buttons.nth(2).click() // legacy Cleaning (categoryId null)
      const legacyRegion = page.getByRole('region', { name: /Cleaning/ })
      await legacyRegion.getByText('(legacy label)').waitFor()
      await legacyRegion.getByText('Legacy label line').waitFor()
      expect(await legacyRegion.getByText('Current category line').count()).toBe(0)

      await buttons.nth(1).click() // current Cleaning (categoryId cat-cleaning)
      const currentRegion = page.getByRole('region', { name: /Cleaning/ })
      await currentRegion.getByText('Current category line').waitFor()
      expect(await currentRegion.getByText('Legacy label line').count()).toBe(0)
      expect(await currentRegion.getByText('(legacy label)').count()).toBe(0)

      // Category ID must never fall back to a name match from another group/category.
      const fallbackDetails = {
        context: expenseDetails.context,
        categories: [{ groupId: 'opex:property', categoryId: null, categoryName: 'Repairs', amountCents: 90000, lines: [line()] }],
      }
      await page.evaluate(value => (window as unknown as { __mount: (p: unknown) => void }).__mount(value), { statement, currency: 'EUR', expenseDetails: fallbackDetails })
      await buttons.nth(0).click()
      const missingRegion = page.getByRole('region', { name: /Repairs/ })
      await missingRegion.getByRole('alert').waitFor()
      expect(await missingRegion.getByText(/No live data or other category has been substituted/).count()).toBe(1)
      expect(await missingRegion.getByText('Split boiler repair').count()).toBe(0)

      // Mismatch between detail total and statement figure fails closed.
      const mismatchDetails = {
        context: expenseDetails.context,
        categories: [{ ...expenseDetails.categories[0], amountCents: 89000 }],
      }
      await page.evaluate(value => (window as unknown as { __mount: (p: unknown) => void }).__mount(value), { statement, currency: 'EUR', expenseDetails: mismatchDetails })
      const mismatchRegion = page.getByRole('region', { name: /Repairs/ })
      await mismatchRegion.getByText(/Expense details total does not match/).waitFor()
      expect(await mismatchRegion.getByText('Split boiler repair').count()).toBe(0)
      expect(errors).toEqual([])
    } finally {
      await page.close()
    }
  })

  it('shows withheld and unavailable states without leaking withheld details or links', { timeout: 30_000 }, async () => {
    const { page, errors } = await openTable({ statement, currency: 'EUR', expenseDetails })
    try {
      await page.getByText('Admin', { exact: true }).click()
      await page.getByRole('button', { name: /Insurance/ }).click()
      const region = page.getByRole('region', { name: /Insurance/ })
      await region.getByText('Withheld', { exact: true }).waitFor()
      await region.getByText('Unavailable').waitFor()
      await region.getByText(/live data is not substituted/).waitFor()
      expect(await page.getByText('PRIVATE-HIDDEN').count()).toBe(0)
      expect(await page.getByText('Private Insurer').count()).toBe(0)
      expect(await page.getByText('Hidden note').count()).toBe(0)
      expect(await page.getByRole('link', { name: 'Hidden link' }).count()).toBe(0)
      expect(await region.getByRole('link').count()).toBe(0)
      expect(errors).toEqual([])
    } finally {
      await page.close()
    }
  })
})
