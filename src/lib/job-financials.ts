import type { Money } from './money'
import { computeInvoiceTotals, money } from './money'
import type { InvoiceStatus } from '@/generated/prisma/client'
import type Decimal from 'decimal.js'

interface JobInvoice {
  status: InvoiceStatus
  currency: string
  lineItems: { quantity: Decimal.Value; unitPrice: Decimal.Value; isTaxLine: boolean; forgivenAt: Date | null }[]
  payments: { amount: Decimal.Value; voidedAt: Date | null }[]
}

interface JobTotals {
  invoiced: Money
  recorded: Money
  outstanding: Money
  credit: Money
}

export function jobInvoiceTotals(invoices: JobInvoice[]) {
  const totals = new Map<string, JobTotals>()
  for (const invoice of invoices) {
    if (invoice.status === 'DRAFT' || invoice.status === 'VOID') continue

    const { paid, balance } = computeInvoiceTotals(invoice)
    const sales = computeInvoiceTotals({
      lineItems: invoice.lineItems.filter(line => !line.isTaxLine), payments: [],
    }).total
    const group = totals.get(invoice.currency) ?? {
      invoiced: money(0), recorded: money(0), outstanding: money(0), credit: money(0),
    }
    group.invoiced = group.invoiced.plus(sales)
    group.recorded = group.recorded.plus(paid)
    if (balance.isNegative()) group.credit = group.credit.minus(balance)
    else group.outstanding = group.outstanding.plus(balance)
    totals.set(invoice.currency, group)
  }
  return totals
}

// Bills have no recorded currency. Count recognized bills instead of adding unlike amounts.
export function workOrderBillCounts(bills: { status: string }[]) {
  return {
    approved: bills.filter(b => b.status === 'APPROVED').length,
    paid: bills.filter(b => b.status === 'PAID').length,
  }
}
