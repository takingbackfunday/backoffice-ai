import { build } from 'esbuild'
import { chromium } from 'playwright-core'
import { describe, expect, it } from 'vitest'

const total = {
  currency: 'EUR', transactionCount: 2, truncated: false,
  grossInflow: '0.00', grossOutflow: '100.00',
  spendingInflow: '0.00', spendingOutflow: '100.00',
  transferInflow: '0.00', transferOutflow: '0.00',
  cardSettlementInflow: '0.00', cardSettlementOutflow: '0.00',
  loanPrincipalInflow: '0.00', loanPrincipalOutflow: '0.00',
  loanProceedsInflow: '0.00', loanProceedsOutflow: '0.00',
  loanInterestOutflow: '0.00',
  otherNonSpendingInflow: '0.00', otherNonSpendingOutflow: '0.00',
  otherNonSpendingLines: 0, personalNet: '0.00', overheadNet: '0.00',
  undecidedLines: 0, undecidedInflow: '0.00', undecidedOutflow: '0.00',
  fx: null, converted: null, missingFx: false,
}
const plain = {
  truncated: false, targetCurrency: null, rateMonth: null, rateSource: null,
  totals: [total], missingCurrencies: [],
}
const converted = {
  ...plain, targetCurrency: 'USD', rateMonth: '2026-12', rateSource: 'ECB/Frankfurter',
  totals: [{
    ...total,
    fx: { rate: 1.2, rateSource: 'ECB/Frankfurter', rateMonth: '2026-12' },
    converted: {
      spendingInflow: '0.00', spendingOutflow: '120.00',
      transferInflow: '0.00', transferOutflow: '0.00',
      cardSettlementInflow: '0.00', cardSettlementOutflow: '0.00',
      loanPrincipalInflow: '0.00', loanPrincipalOutflow: '0.00',
      loanInterestOutflow: '0.00',
    },
    missingFx: false,
  }],
  missingCurrencies: [],
}
const missing = {
  ...converted, totals: [{ ...total, missingFx: true, converted: {
    spendingInflow: null, spendingOutflow: null, transferInflow: null, transferOutflow: null,
    cardSettlementInflow: null, cardSettlementOutflow: null,
    loanPrincipalInflow: null, loanPrincipalOutflow: null, loanInterestOutflow: null,
  } }],
  missingCurrencies: ['EUR'],
}

describe('C4 spending panel in Chrome', () => {
  it('shows original currencies by default and explicit ECB conversion without 1:1', { timeout: 30_000 }, async () => {
    const js = await build({ write: false, bundle: true, jsx: 'automatic', platform: 'browser',
      define: { 'process.env.NODE_ENV': '"production"' },
      banner: { js: 'var process = { env: { NODE_ENV: "production" } };' },
      stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
        import { createRoot } from 'react-dom/client'
        import { SpendingFxPanel } from '@/components/review/spending-fx-panel'
        createRoot(document.getElementById('root')).render(<SpendingFxPanel reviewId="r1" />)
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
        if (path === '/api/reviews/r1/spending/preview') {
          const body = request.postDataJSON() as { targetCurrency?: string | null }
          const data = body.targetCurrency === 'GBP' ? missing : body.targetCurrency === 'USD' ? converted : plain
          return route.fulfill({ json: { data } })
        }
        return route.fulfill({ json: { data: null } })
      })
      await page.goto('http://localhost/')
      await page.addScriptTag({ content: js.outputFiles[0].text })
      await page.getByRole('heading', { name: 'Spending by currency' }).waitFor()
      await page.getByText('EUR · 2 bank records').waitFor()
      // Default has no converted total and no cross-currency merge.
      expect(await page.getByText(/converted/i).count()).toBe(0)

      await page.getByLabel('Convert to (optional)').selectOption('USD')
      await page.getByText(/Rate 1\.2/).waitFor()
      await page.getByText(/USD 120\.00/).waitFor()
      await page.getByText(/One monthly rate/).first().waitFor()

      await page.getByLabel('Convert to (optional)').selectOption('GBP')
      await page.getByText(/No ECB rate/).first().waitFor()
      // Missing rates render as dashes, never the original amount as converted.
      expect(await page.getByText(/GBP 100\.00/).count()).toBe(0)
      expect(errors).toEqual([])
    } finally { await browser.close() }
  })
})
