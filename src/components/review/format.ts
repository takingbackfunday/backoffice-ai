import type { ReceiptData } from '@/lib/domain/review-schemas'

const CONFLICTS: Record<string, string> = {
  NEEDS_ASSIGNMENT: 'Assign this credit to a property first.',
  MEMO_SUGGESTS_DEPOSIT: 'The bank memo mentions a deposit.',
  CURRENCY_MISMATCH: 'The currency does not match.',
  AMOUNT_MISMATCH: 'The amount does not match the outstanding rent.',
  MULTIPLE_EQUAL_CREDITS: 'Another credit has the same amount. Check carefully.',
  PERIOD_LOCKED: 'The period is locked.',
  INVOICE_LOCKED: 'The invoice date is locked.',
  OUTSIDE_LEASE: 'The bank date is outside this lease.',
  MIXED_CHARGE_LINES: 'This invoice includes other charges.',
  ADVANCE_RENT_REQUIRED: 'Review last month’s rent as advance rent.',
  ADVANCE_RENT_AS_DEPOSIT: 'This looks like advance rent. Confirm it is intended as a refundable deposit.',
}

export function conflictText(code: string) {
  return CONFLICTS[code] ?? code.replaceAll('_', ' ').toLowerCase()
}

export function conflictList(codes: string[]) {
  return codes.map(conflictText).join(' ')
}

export const dispositionLabels: Record<string, string> = {
  OPEN: 'Open',
  DEFERRED: 'Deferred',
  DISMISSED: 'Dismissed',
  RESOLVED: 'Resolved',
}

export const actionLabels: Record<string, string> = {
  ASSIGNMENT_SET: 'Assignment changed',
  ASSIGNMENT_REVERSE: 'Assignment corrected',
  ASSIGNMENT_BATCH_APPLY: 'Assignment batch applied',
  ASSIGNMENT_BATCH_REVERSE: 'Assignment batch corrected',
  CATEGORY_BATCH_APPLY: 'Category applied',
  CATEGORY_BATCH_REVERSE: 'Category corrected',
  RENT_PAYMENT_RECORD: 'Rent payment recorded',
  RENT_PAYMENT_REVERSE: 'Rent payment corrected',
  DEPOSIT_HELD_RECORD: 'Refundable deposit recorded',
  DEPOSIT_HELD_REVERSE: 'Refundable deposit corrected',
}

export function moneyText(currency: string, amount: string) {
  return `${currency} ${amount}`
}

export function receiptStamp(iso: string) {
  return `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`
}

export function receiptNeedsCorrection(receipt: Pick<ReceiptData, 'reversesReceiptId' | 'reversedByReceipt'>) {
  return !receipt.reversesReceiptId && !receipt.reversedByReceipt
}
