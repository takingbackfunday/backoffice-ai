import Decimal from 'decimal.js'
import type { Prisma, InvoiceStatus } from '@/generated/prisma/client'
import { computeInvoiceTotals } from '@/lib/money'

export { computeInvoiceTotals } from '@/lib/money'

interface InvoiceWithLineItemsAndPayments {
  lineItems: { quantity: Decimal.Value | null | undefined; unitPrice: Decimal.Value; forgivenAt?: Date | null }[]
  payments: { amount: Decimal.Value; voidedAt?: Date | null }[]
  status?: InvoiceStatus
  dueDate?: Date | string | null
}

export function deriveInvoiceStatus(
  invoice: InvoiceWithLineItemsAndPayments,
  now: Date = new Date(),
): InvoiceStatus {
  const stored = invoice.status
  if (stored === 'VOID' || stored === 'DRAFT') return stored

  const { total, paid } = computeInvoiceTotals(invoice)

  if (total.lte(0)) return 'VOID'
  if (paid.gte(total)) return 'PAID'
  if (paid.gt(0)) return 'PARTIAL'

  // Use date-only comparison to avoid timezone issues per CLAUDE.md gotcha
  const dueStr =
    typeof invoice.dueDate === 'string'
      ? invoice.dueDate.slice(0, 10)
      : invoice.dueDate
        ? invoice.dueDate.toISOString().slice(0, 10)
        : null
  const nowStr = now.toISOString().slice(0, 10)

  if (dueStr && dueStr < nowStr) return 'OVERDUE'
  return 'SENT'
}

/**
 * Recalculate and persist an invoice's derived status using the active
 * transaction client (never the global prisma client, so callers stay inside
 * their Serializable transaction). Uses UTC calendar-day comparison through
 * deriveInvoiceStatus.
 *
 * DRAFT and VOID invoices keep their stored status unless `activateDraft` is
 * set (used when a human records/accepts a payment on a draft invoice).
 */
export async function recalcInvoiceStatus(
  db: Prisma.TransactionClient,
  invoiceId: string,
  options: { activateDraft?: boolean } = {},
): Promise<void> {
  const invoice = await db.invoice.findUniqueOrThrow({
    where: { id: invoiceId },
    include: { lineItems: true, payments: true },
  })

  if (invoice.status === 'VOID') return
  if (invoice.status === 'DRAFT' && !options.activateDraft) return

  const newStatus: InvoiceStatus = deriveInvoiceStatus(
    invoice.status === 'DRAFT' && options.activateDraft
      ? { lineItems: invoice.lineItems, payments: invoice.payments, status: 'SENT', dueDate: invoice.dueDate }
      : invoice,
  )

  if (newStatus !== invoice.status) {
    await db.invoice.update({ where: { id: invoiceId }, data: { status: newStatus } })
  }
}
