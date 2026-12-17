import type { Prisma } from '@/generated/prisma/client'
import { assignmentSelect } from '@/lib/business-type'
import { scopedRows, type Scope, type Tx } from './scope'
import { DomainError } from './errors'

const category = { select: { id: true, name: true, userId: true, statementRole: true } }
const workspace = { select: { ...assignmentSelect, userId: true } }
export const rowSelect = {
  id: true, date: true, amount: true, updatedAt: true, splitRevision: true, description: true, payeeId: true, importOverlap: true,
  accountId: true, account: { select: { name: true, currency: true } },
  category: true, categoryId: true, categoryRef: category, workspaceId: true, workspace,
  splits: { orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }], select: {
    id: true, userId: true, amount: true, categoryId: true, category, workspace, workspaceId: true, sortOrder: true,
    debtId: true, // Stage C C4: debt-split principal lines carry the debtId. Additive.
  } },
  invoicePayment: { select: { id: true, voidedAt: true } },
  securityDepositEvent: { select: { id: true, reversedAt: true } }, bill: { select: { id: true } },
  invoicePaymentSuggestions: { where: { status: 'PENDING' }, orderBy: { id: 'asc' }, select: { id: true } },
} satisfies Prisma.TransactionSelect
export type BankRecord = Prisma.TransactionGetPayload<{ select: typeof rowSelect }>
export function linked(row: BankRecord) {
  return !!((row.invoicePayment && !row.invoicePayment.voidedAt) ||
    (row.securityDepositEvent && !row.securityDepositEvent.reversedAt) || row.bill)
}
export async function loadRows(db: Tx, userId: string, scope?: Scope, ids?: string[]) {
  const rows = await db.transaction.findMany({
    where: { ...scopedRows(userId, scope), ...(ids && { id: { in: ids } }) },
    select: rowSelect, orderBy: [{ date: 'asc' }, { id: 'asc' }], take: 10001,
  })
  if (rows.some(r => (r.workspace && r.workspace.userId !== userId) || (r.categoryRef && r.categoryRef.userId !== userId) ||
    r.splits.some(s => s.userId !== userId || (s.workspace && s.workspace.userId !== userId) || (s.category && s.category.userId !== userId)))) {
    throw new DomainError('A ledger reference could not be verified.', 409, 'INVALID_REFERENCE')
  }
  return { rows: rows.slice(0, 10000), truncated: rows.length > 10000 }
}
