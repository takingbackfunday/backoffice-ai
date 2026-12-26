import { describe, expect, it } from 'vitest'
import { jobInvoiceTotals, workOrderBillCounts } from '@/lib/job-financials'

type JobInvoice = Parameters<typeof jobInvoiceTotals>[0][number]

const line = (unitPrice: number, o: { tax?: boolean; forgiven?: boolean } = {}) => ({
  quantity: 1, unitPrice, isTaxLine: o.tax ?? false, forgivenAt: o.forgiven ? new Date('2026-01-01') : null,
})
const pay = (amount: number, voided = false) => ({ amount, voidedAt: voided ? new Date('2026-01-01') : null })
const inv = (
  lineItems: JobInvoice['lineItems'], payments: JobInvoice['payments'] = [],
  status: JobInvoice['status'] = 'SENT', currency = 'USD',
): JobInvoice => ({ status, currency, lineItems, payments })

describe('jobInvoiceTotals', () => {
  it('invoiced excludes $100 tax on $1000, outstanding includes it ($1100)', () => {
    const t = jobInvoiceTotals([inv([line(1000), line(100, { tax: true })])]).get('USD')
    expect(t?.invoiced.toNumber()).toBe(1000)
    expect(t?.outstanding.toNumber()).toBe(1100)
    expect(t?.recorded.toNumber()).toBe(0)
  })

  it('records $400 valid payment, ignores $50 void payment', () => {
    const t = jobInvoiceTotals([
      inv([line(1000), line(100, { tax: true })], [pay(400), pay(50, true)]),
    ]).get('USD')
    expect(t?.recorded.toNumber()).toBe(400)
    expect(t?.outstanding.toNumber()).toBe(700)
  })

  it('excludes a $5000 draft invoice', () => {
    expect(jobInvoiceTotals([inv([line(5000)], [], 'DRAFT')]).size).toBe(0)
  })

  it('excludes a void invoice', () => {
    expect(jobInvoiceTotals([inv([line(900)], [], 'VOID')]).size).toBe(0)
  })

  it('excludes forgiven lines from sales and balance', () => {
    const t = jobInvoiceTotals([inv([
      line(1000), line(200, { forgiven: true }),
      line(100, { tax: true }), line(50, { tax: true, forgiven: true }),
    ])]).get('USD')
    expect(t?.invoiced.toNumber()).toBe(1000)
    expect(t?.outstanding.toNumber()).toBe(1100)
  })

  it('overpayment credit does not erase another invoice outstanding', () => {
    const t = jobInvoiceTotals([inv([line(100)], [pay(150)]), inv([line(300)])]).get('USD')
    expect(t?.invoiced.toNumber()).toBe(400)
    expect(t?.recorded.toNumber()).toBe(150)
    expect(t?.credit.toNumber()).toBe(50)
    expect(t?.outstanding.toNumber()).toBe(300)
  })

  it('keeps a valid payment visible after all issued lines are forgiven', () => {
    const totals = jobInvoiceTotals([inv([line(100, { forgiven: true })], [pay(50)])]).get('USD')
    expect(totals?.recorded.toNumber()).toBe(50)
    expect(totals?.credit.toNumber()).toBe(50)
  })

  it('keeps currencies separate', () => {
    const totals = jobInvoiceTotals([
      inv([line(100)]),
      inv([line(200)], [pay(50)], 'SENT', 'EUR'),
    ])
    expect(totals.size).toBe(2)
    expect(totals.get('USD')?.outstanding.toNumber()).toBe(100)
    expect(totals.get('EUR')?.recorded.toNumber()).toBe(50)
    expect(totals.get('EUR')?.outstanding.toNumber()).toBe(150)
  })
})

describe('workOrderBillCounts', () => {
  it('counts APPROVED and PAID only, not VOID or RECEIVED', () => {
    const bills = ['APPROVED', 'APPROVED', 'PAID', 'VOID', 'RECEIVED'].map(status => ({ status }))
    expect(workOrderBillCounts(bills)).toEqual({ approved: 2, paid: 1 })
  })
})
