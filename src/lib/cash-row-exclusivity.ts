import type { Prisma } from '@/generated/prisma/client'

export const CASH_ROW_ALREADY_LINKED = 'CASH_ROW_ALREADY_LINKED' as const

const MESSAGE = 'This transaction is already linked to an invoice payment, security deposit event, or bill.'

/**
 * One bank transaction can be linked to at most one cash-obligation row:
 * an active (non-voided) InvoicePayment, a SecurityDepositEvent, or a Bill.
 * Must be called with the active transaction client so the check and the
 * subsequent write share the same Serializable transaction.
 */
export class CashRowConflictError extends Error {
  readonly status = 409
  readonly code = CASH_ROW_ALREADY_LINKED
  constructor(message: string = MESSAGE) {
    super(message)
    this.name = 'CashRowConflictError'
  }
}

export async function assertCashRowUnlinked(tx: Prisma.TransactionClient, transactionId: string): Promise<void> {
  const [payment, deposit, bill] = await Promise.all([
    tx.invoicePayment.findFirst({
      where: { transactionId, voidedAt: null },
      select: { id: true },
    }),
    tx.securityDepositEvent.findFirst({
      where: { transactionId },
      select: { id: true },
    }),
    tx.bill.findFirst({
      where: { transactionId },
      select: { id: true },
    }),
  ])
  if (payment || deposit || bill) {
    throw new CashRowConflictError()
  }
}
