import { build } from 'esbuild'
import { chromium } from 'playwright-core'
import { describe, expect, it } from 'vitest'

const invoices = [{
  id: 'inv-1', invoiceNumber: 'INV-0042', status: 'OVERDUE', currency: 'USD', balance: '750.00',
  dueDate: '2026-11-30', clientName: 'Acme Ltd', projectId: 'proj-1',
}]
const preview = {
  invoice: {
    id: 'inv-1', invoiceNumber: 'INV-0042', status: 'OVERDUE', currency: 'USD', total: '1000.00',
    paid: '250.00', balance: '750.00', dueDate: '2026-11-30', issued: true, canDraft: true,
    reason: null, clientName: 'Acme Ltd', recipientEmail: 'jane@example.com', overdue: true,
  },
  candidates: [{
    id: 'tx-1', date: '2026-12-12', description: 'Bank credit', amount: '750.00', currency: 'USD',
    account: 'Checking', accountId: 'acc-1', assignment: 'AMBIGUOUS_UNASSIGNED',
    exactBalanceMatch: true, referencesInvoice: false, possibleDuplicate: false,
  }],
  ambiguousCount: 1,
  excluded: { linked: 0, split: 0, currency: 0, personalOrOverhead: 0, otherProject: 0, unassigned: 0, total: 0 },
  truncated: false,
  scope: { accountIds: ['acc-1'], periodStart: '2026-12-01', periodEnd: '2026-12-31' },
}
const draft = {
  status: 'DRAFT_NOT_SENT', invoice: preview.invoice, candidateCredits: preview.candidates,
  recipientEmail: 'jane@example.com', recipientName: 'Acme Ltd',
  subject: 'Reminder: invoice INV-0042 for 750.00 USD',
  body: 'Hello Acme Ltd,\n\nDraft — not sent.',
}

describe('C3 invoice follow-up drawer in Chrome', () => {
  it('offers draft-only actions with an editable draft and a per-row ambiguous question', { timeout: 30_000 }, async () => {
    const js = await build({ write: false, bundle: true, jsx: 'automatic', platform: 'browser',
      define: { 'process.env.NODE_ENV': '"production"' },
      banner: { js: 'var process = { env: { NODE_ENV: "production" } };' },
      stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
        import { useState } from 'react'
        import { createRoot } from 'react-dom/client'
        import { InvoiceFollowupDrawer } from '@/components/review/invoice-followup-drawer'
        function Harness() {
          const [open, setOpen] = useState(true)
          return open
            ? <InvoiceFollowupDrawer reviewId="r1" onClose={() => setOpen(false)} />
            : <button id="reopen" onClick={() => setOpen(true)}>Reopen harness</button>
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
        const request = route.request()
        const path = new URL(request.url()).pathname
        if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<body><div id="root"></div></body>' })
        if (path === '/api/reviews/r1/invoice-followup/invoices') return route.fulfill({ json: { data: { invoices } } })
        if (path === '/api/reviews/r1/invoice-followup/preview') return route.fulfill({ json: { data: preview } })
        if (path === '/api/reviews/r1/invoice-followup/draft') return route.fulfill({ json: { data: draft } })
        return route.fulfill({ json: { data: null } })
      })
      await page.goto('http://localhost/')
      await page.addStyleTag({ content: '[role="dialog"]{position:fixed!important;z-index:100!important;inset:0;margin:auto;width:min(32rem,calc(100% - 2rem));max-height:90vh;overflow:auto;background:white;padding:1rem}' })
      await page.addScriptTag({ content: js.outputFiles[0].text })
      await page.getByRole('heading', { name: 'Invoice follow-up draft' }).waitFor()
      await page.getByText('Draft — not sent').first().waitFor()

      await page.getByLabel('Issued invoice').selectOption('inv-1')
      await page.getByLabel('Subject').waitFor()
      expect(await page.getByLabel('Subject').inputValue()).toBe('Reminder: invoice INV-0042 for 750.00 USD')
      await page.getByLabel('Subject').fill('Custom subject')
      expect(await page.getByLabel('Subject').inputValue()).toBe('Custom subject')
      await page.getByText('Unassigned credit — could this be the payment?').waitFor()
      expect(await page.getByRole('button', { name: 'Copy draft' }).isEnabled()).toBe(true)
      expect(await page.getByRole('button', { name: 'Save draft (.txt)' }).isEnabled()).toBe(true)
      // No send/email affordance anywhere in the draft flow.
      expect(await page.getByRole('button', { name: /send/i }).count()).toBe(0)
      expect(await page.getByRole('button', { name: /email/i }).count()).toBe(0)
      expect(errors).toEqual([])
    } finally { await browser.close() }
  })
})
