import type { Prisma } from '@/generated/prisma/client'
import { z } from 'zod/v4'

export const id = z.string().trim().min(1).max(128)

/** Read scope: every transaction in an account owned by the caller. */
export function financeTransactionWhere(userId: string): Prisma.TransactionWhereInput {
  return { account: { userId } }
}

/** Any invoice payment, invoice payment suggestion, or bill link blocks edits. */
export function editableTransactionWhere(userId: string): Prisma.TransactionWhereInput {
  return { ...financeTransactionWhere(userId), invoicePayment: null, invoicePaymentSuggestions: { none: {} }, bill: null }
}
