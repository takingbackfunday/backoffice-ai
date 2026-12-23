import { build } from 'esbuild'
import { chromium } from 'playwright-core'
import { describe, expect, it } from 'vitest'
import { chargeStatusLine, optionKey, rentCommitBody, rentSelectionIssue, selectRentOption, selectRentPurpose, type RentOption } from '../rent-decision'

const option: RentOption = {
  leaseId: 'lease-1', projectId: 'proj-1', propertyName: 'Oak', unitLabel: 'Apartment 2', currency: 'USD',
  conflicts: [], eligibleForDeposit: true,
  charges: [{
    invoiceId: 'inv-1', invoiceNumber: 'RENT-1', period: '2026-12', currency: 'USD', charged: '1200.00',
    paid: '0.00', outstanding: '1200.00', status: 'OPEN', manualPayment: false, overdue: false,
    dueDate: '2026-12-01', exactRentMatch: true, eligibleForRent: true, conflicts: [],
  }],
}

describe('T07 rent decision pure selection rules', () => {
  it('shows Overdue once when the charge status is already Overdue', () => {
    expect(chargeStatusLine({ status: 'OVERDUE', dueDate: '2026-11-01', overdue: true, manualPayment: false }))
      .toBe('Overdue · Due 2026-11-01')
    expect(chargeStatusLine({ status: 'OPEN', dueDate: '2026-11-01', overdue: true, manualPayment: false }))
      .toBe('Open · Due 2026-11-01 · Overdue')
    expect(chargeStatusLine({ status: 'OPEN', dueDate: '2026-12-01', overdue: false, manualPayment: true }))
      .toBe('Open · Due 2026-12-01 · Includes a manual payment')
  })

  it('changes selection without creating any commit payload or mutating the previous state', () => {
    const initial = { optionKey: optionKey(option), purpose: 'RENT' as const, invoiceId: 'inv-1' }
    const changed = selectRentPurpose(initial, 'REFUNDABLE_DEPOSIT')
    expect(changed).toEqual({ optionKey: optionKey(option), purpose: 'REFUNDABLE_DEPOSIT', invoiceId: null })
    expect(selectRentOption(changed, 'lease-2:proj-2')).toEqual({ optionKey: 'lease-2:proj-2', purpose: null, invoiceId: null })
    expect(rentSelectionIssue(option, changed)).toBeNull()
    expect(rentSelectionIssue(option, { ...changed, purpose: 'RENT', invoiceId: 'missing' })).toBe('Choose an open rent charge.')
  })

  it('builds the explicit rent and deposit commit contracts with the confirmed deposit flag', () => {
    const preview = {
      transactionId: 'tx-1', leaseId: 'lease-1', projectId: 'proj-1', propertyName: 'Oak', unitLabel: 'Apartment 2',
      currency: 'USD', date: '2026-12-10', description: 'Rent', amount: '1200.00', account: 'Checking',
      itemKey: 'rent_credit:tx-1', expectedVersion: { updatedAt: '2026-12-10T00:00:00.000Z', splitRevision: 0 },
      previewVersion: 'pv-1', invoiceId: 'inv-1', charges: [], beforeBalance: '0.00', afterBalance: '0.00',
      rentBefore: '1200.00', rentAfter: '0.00', conflicts: [], warnings: [], effect: 'Record one payment.',
    }
    expect(rentCommitBody(preview, 'RENT', 'rent_credit:tx-1', 'key-1')).toEqual({
      transactionId: 'tx-1', expectedVersion: preview.expectedVersion, previewVersion: 'pv-1',
      itemKey: 'rent_credit:tx-1', idempotencyKey: 'key-1', purpose: 'RENT', invoiceId: 'inv-1',
    })
    expect(rentCommitBody(preview, 'REFUNDABLE_DEPOSIT', 'rent_credit:tx-1', 'key-1')).toMatchObject({
      purpose: 'REFUNDABLE_DEPOSIT', leaseId: 'lease-1', confirmedRefundable: true,
    })
  })
})

const item = {
  itemKey: 'rent_credit:tx-1', itemType: 'RENT_CREDIT_EXCEPTION', disposition: 'OPEN', version: 'v1', note: null,
  rows: [{
    id: 'tx-1', date: '2026-12-10', description: 'Rent December', amount: '1200.00', account: 'Checking', currency: 'USD',
    personalLines: 0, assignment: 'Oak', projectId: 'proj-1', category: null, legacy: false, split: false,
    linked: false, locked: false, version: { updatedAt: '2026-12-10T00:00:00.000Z', splitRevision: 0 },
  }],
  reason: 'Possible repeat. Compare rent and refundable deposit.', rowCount: 1, totalAmount: '1200.00', currency: 'USD',
  candidate: { status: 'COMPARE', transactionId: 'tx-1', options: [option] },
}

const previewFor = (purpose: string) => ({
  transactionId: 'tx-1', leaseId: 'lease-1', projectId: 'proj-1', propertyName: 'Oak', unitLabel: 'Apartment 2',
  currency: 'USD', date: '2026-12-10', description: 'Rent December', amount: '1200.00', account: 'Checking',
  itemKey: 'rent_credit:tx-1', expectedVersion: { updatedAt: '2026-12-10T00:00:00.000Z', splitRevision: 0 },
  previewVersion: `pv-${purpose}`, invoiceId: purpose === 'RENT' ? 'inv-1' : null,
  charges: option.charges, beforeBalance: '0.00',
  afterBalance: purpose === 'RENT' ? '0.00' : '1200.00',
  rentBefore: '1200.00', rentAfter: purpose === 'RENT' ? '0.00' : '1200.00',
  conflicts: [], warnings: [],
  effect: purpose === 'RENT' ? 'Record one payment. Deposit unchanged. No message.' : 'Record a refundable deposit. Rent unchanged. No message.',
})

const receipt = {
  id: 'rcpt-1', actionType: 'RENT_PAYMENT_RECORD', summary: 'Oak · Apartment 2: USD 1200.00 rent paid. No one was contacted.',
  createdAt: '2026-12-15T10:00:00.000Z', idempotencyKey: 'key-1', targetIds: ['tx-1', 'payment-1'],
  reversesReceiptId: null, reversedByReceipt: null, beforeState: {}, afterState: {},
}

describe('T07 rent decision drawer in Chrome', () => {
  it('declines, changes selection and defers with zero financial writes, then confirms preview to receipt', { timeout: 30_000 }, async () => {
    const js = await build({ write: false, bundle: true, jsx: 'automatic', platform: 'browser',
      define: { 'process.env.NODE_ENV': '"production"' },
      banner: { js: 'var process = { env: { NODE_ENV: "production" } };' },
      stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
        import { useState } from 'react'
        import { createRoot } from 'react-dom/client'
        import { RentDecisionDrawer } from '@/components/review/rent-decision-drawer'
        const initialItem = ${JSON.stringify(item)}
        const receipt = ${JSON.stringify(receipt)}
        window.__calls = []
        function Harness() {
          const [item, setItem] = useState(initialItem)
          const [open, setOpen] = useState(true)
          const actions = {
            base: '/api/reviews/r1', busy: false,
            approve: async approval => {
              window.__calls.push({ kind: 'approve', url: approval.url, body: approval.body })
              return { ...receipt, idempotencyKey: approval.body.idempotencyKey, actionType: approval.body.purpose === 'RENT' ? 'RENT_PAYMENT_RECORD' : 'DEPOSIT_HELD_RECORD' }
            },
            patch: async (body, path) => {
              window.__calls.push({ kind: 'patch', body, path })
              if (path === '/items' && body.disposition === 'DEFERRED') setItem(prev => ({ ...prev, disposition: 'DEFERRED', version: 'v2' }))
              return true
            },
          }
          return open
            ? <RentDecisionDrawer reviewId="r1" item={item} businessType="property" actions={actions} error="" onChanged={() => {}} onClose={() => { window.__calls.push({ kind: 'close' }); setOpen(false) }} />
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
      const previewBodies: Array<Record<string, unknown>> = []
      await page.route('**/*', async route => {
        const request = route.request()
        const path = new URL(request.url()).pathname
        if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<body><div id="root"></div></body>' })
        if (path === '/api/reviews/r1/rent-decision/preview') {
          const body = request.postDataJSON() as Record<string, unknown>
          previewBodies.push(body)
          return route.fulfill({ json: { data: previewFor(String(body.purpose)) } })
        }
        return route.fulfill({ json: { data: null } })
      })
      await page.goto('http://localhost/')
      await page.addStyleTag({ content: '[role="dialog"]{position:fixed!important;z-index:100!important;inset:0;margin:auto;width:min(32rem,calc(100% - 2rem));max-height:90vh;overflow:auto;background:white;padding:1rem}' })
      await page.addScriptTag({ content: js.outputFiles[0].text })
      await page.getByRole('heading', { name: 'Rent or refundable deposit?' }).waitFor()
      await page.getByText(/Possible repeat: this credit may repeat/).waitFor()
      await page.getByText(/Assigned to Oak/).waitFor()
      expect(await page.evaluate(() => (window as unknown as { __calls: unknown[] }).__calls)).toEqual([])

      await page.getByLabel(/Oak · Apartment 2/).check()
      await page.getByLabel('Record rent payment · USD 1200.00').check()
      await page.getByRole('button', { name: 'Preview', exact: true }).click()
      await page.getByText('3. Confirm').waitFor()
      expect(previewBodies.at(-1)).toEqual({ purpose: 'RENT', transactionId: 'tx-1', invoiceId: 'inv-1' })
      expect(await page.evaluate(() => (window as unknown as { __calls: { kind: string }[] }).__calls.filter(call => call.kind === 'approve'))).toEqual([])

      // Change selection: preview disappears, nothing is approved.
      await page.getByLabel('Record refundable deposit · rent unchanged').check()
      expect(await page.getByText('3. Confirm').count()).toBe(0)
      expect(await page.evaluate(() => (window as unknown as { __calls: { kind: string }[] }).__calls.filter(call => call.kind === 'approve'))).toEqual([])
      await page.getByRole('button', { name: 'Preview', exact: true }).click()
      await page.getByText('3. Confirm').waitFor()
      expect(previewBodies.at(-1)).toEqual({ purpose: 'REFUNDABLE_DEPOSIT', transactionId: 'tx-1', leaseId: 'lease-1' })
      const depositConfirm = page.getByRole('button', { name: 'Confirm refundable deposit' })
      expect(await depositConfirm.isDisabled()).toBe(true)
      await page.getByLabel('I confirm this is a refundable deposit, not rent.').check()
      expect(await depositConfirm.isEnabled()).toBe(true)

      // Decline / defer are non-financial actions.
      await page.getByRole('button', { name: 'Skip for now' }).click()
      await page.getByText('This item is deferred.').waitFor()
      expect(await page.evaluate(() => (window as unknown as { __calls: { kind: string }[] }).__calls.filter(call => call.kind === 'approve'))).toEqual([])
      const calls = await page.evaluate(() => (window as unknown as { __calls: { kind: string; path?: string; body?: { disposition?: string } }[] }).__calls)
      expect(calls.find(call => call.kind === 'patch')).toMatchObject({ path: '/items', body: { disposition: 'DEFERRED' } })
      await page.getByRole('button', { name: 'Back' }).click()
      expect(await page.evaluate(() => (window as unknown as { __calls: { kind: string }[] }).__calls.some(call => call.kind === 'close'))).toBe(true)

      // Reopen a fresh drawer to verify preview -> confirm -> receipt.
      await page.getByRole('button', { name: 'Reopen harness' }).click()
      await page.getByLabel(/Oak · Apartment 2/).check()
      await page.getByLabel('Record rent payment · USD 1200.00').check()
      await page.getByRole('button', { name: 'Preview', exact: true }).click()
      await page.getByRole('button', { name: 'Confirm rent payment' }).click()
      await page.getByRole('heading', { name: 'Decision receipt' }).waitFor()
      expect(await page.getByText(/rent paid\. No one was contacted\./).count()).toBe(1)
      const approvals = await page.evaluate(() => (window as unknown as { __calls: { kind: string; url?: string; body?: { purpose?: string; confirmedRefundable?: boolean; idempotencyKey?: string } }[] }).__calls.filter(call => call.kind === 'approve'))
      expect(approvals).toHaveLength(1)
      expect(approvals[0]).toMatchObject({
        url: '/api/reviews/r1/rent-decision/commit',
        body: { purpose: 'RENT', transactionId: 'tx-1', invoiceId: 'inv-1', itemKey: 'rent_credit:tx-1', previewVersion: 'pv-RENT' },
      })
      expect(typeof approvals[0].body?.idempotencyKey).toBe('string')
      expect(errors).toEqual([])
    } finally { await browser.close() }
  })

  it('ignores a late preview response for a purpose the owner already changed away from', { timeout: 30_000 }, async () => {
    const js = await build({ write: false, bundle: true, jsx: 'automatic', platform: 'browser',
      define: { 'process.env.NODE_ENV': '"production"' },
      banner: { js: 'var process = { env: { NODE_ENV: "production" } };' },
      stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
        import { createRoot } from 'react-dom/client'
        import { RentDecisionDrawer } from '@/components/review/rent-decision-drawer'
        const item = ${JSON.stringify(item)}
        window.__calls = []
        const actions = {
          base: '/api/reviews/r1', busy: false,
          approve: async approval => {
            window.__calls.push({ kind: 'approve', url: approval.url, body: approval.body })
            return { ...${JSON.stringify(receipt)}, idempotencyKey: approval.body.idempotencyKey }
          },
          patch: async () => true,
        }
        createRoot(document.getElementById('root')).render(
          <RentDecisionDrawer reviewId="r1" item={item} businessType="property" actions={actions} error="" onChanged={() => {}} onClose={() => {}} />
        )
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
        if (path === '/api/reviews/r1/rent-decision/preview') {
          const body = request.postDataJSON() as Record<string, unknown>
          if (body.purpose === 'RENT') await new Promise(resolve => setTimeout(resolve, 1200))
          return route.fulfill({ json: { data: previewFor(String(body.purpose)) } })
        }
        return route.fulfill({ json: { data: null } })
      })
      await page.goto('http://localhost/')
      await page.addStyleTag({ content: '[role="dialog"]{position:fixed!important;z-index:100!important;inset:0;margin:auto;width:min(32rem,calc(100% - 2rem));max-height:90vh;overflow:auto;background:white;padding:1rem}' })
      await page.addScriptTag({ content: js.outputFiles[0].text })
      await page.getByRole('heading', { name: 'Rent or refundable deposit?' }).waitFor()

      await page.getByLabel(/Oak · Apartment 2/).check()
      await page.getByLabel('Record rent payment · USD 1200.00').check()
      await page.getByRole('button', { name: 'Preview', exact: true }).click()
      // Change the purpose while the rent preview is still in flight.
      await page.getByLabel('Record refundable deposit · rent unchanged').check()
      await page.waitForTimeout(1800)
      expect(await page.getByText('3. Confirm').count()).toBe(0)

      await page.getByRole('button', { name: 'Preview', exact: true }).click()
      await page.getByText('3. Confirm').waitFor()
      expect(await page.getByRole('button', { name: 'Confirm rent payment' }).count()).toBe(0)
      expect(await page.getByRole('button', { name: 'Confirm refundable deposit' }).isVisible()).toBe(true)
      expect(await page.evaluate(() => (window as unknown as { __calls: unknown[] }).__calls)).toEqual([])
      expect(errors).toEqual([])
    } finally { await browser.close() }
  })
})
