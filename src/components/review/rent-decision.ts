import type { RentPreview, ReviewItem } from '@/lib/domain/review-schemas'
import { conflictList } from './format'

export type RentOption = NonNullable<ReviewItem['candidate']>['options'][number]
export type RentCharge = RentOption['charges'][number]
export type RentPurpose = 'RENT' | 'REFUNDABLE_DEPOSIT'
export type RentSelection = { optionKey: string | null; purpose: RentPurpose | null; invoiceId: string | null }

export const optionKey = (option: Pick<RentOption, 'leaseId' | 'projectId'>) => `${option.leaseId}:${option.projectId}`
export const emptyRentSelection = (): RentSelection => ({ optionKey: null, purpose: null, invoiceId: null })

export function selectRentOption(selection: RentSelection, key: string): RentSelection {
  if (selection.optionKey === key) return selection
  return { optionKey: key, purpose: null, invoiceId: null }
}

export function selectRentPurpose(selection: RentSelection, purpose: RentPurpose, invoiceId: string | null = null): RentSelection {
  return { ...selection, purpose, invoiceId: purpose === 'RENT' ? invoiceId : null }
}

export function rentPreviewBody(transactionId: string, option: RentOption, purpose: RentPurpose, invoiceId: string | null) {
  return purpose === 'RENT'
    ? { purpose: 'RENT' as const, transactionId, invoiceId: invoiceId ?? '' }
    : { purpose: 'REFUNDABLE_DEPOSIT' as const, transactionId, leaseId: option.leaseId }
}

/** Client-side readiness only; the server rechecks every fact on preview and commit. */
export function rentSelectionIssue(option: RentOption, selection: RentSelection): string | null {
  if (!selection.purpose) return 'Choose what this credit paid.'
  if (selection.purpose === 'RENT') {
    const charge = option.charges.find(c => c.invoiceId === selection.invoiceId)
    if (!charge) return 'Choose an open rent charge.'
    if (!charge.eligibleForRent) return conflictList(charge.conflicts) || 'This credit cannot be recorded as rent.'
    return null
  }
  if (!option.eligibleForDeposit) return conflictList(option.conflicts) || 'This credit cannot be recorded as a refundable deposit.'
  return null
}

export function rentCommitBody(preview: RentPreview, purpose: RentPurpose, itemKey: string, idempotencyKey: string) {
  const common = {
    transactionId: preview.transactionId, expectedVersion: preview.expectedVersion,
    previewVersion: preview.previewVersion, itemKey, idempotencyKey,
  }
  return purpose === 'RENT'
    ? { ...common, purpose: 'RENT' as const, invoiceId: preview.invoiceId ?? '' }
    : { ...common, purpose: 'REFUNDABLE_DEPOSIT' as const, leaseId: preview.leaseId, confirmedRefundable: true as const }
}

export const chargeStatusLabels: Record<string, string> = {
  OPEN: 'Open', PARTIAL: 'Partially paid', PAID: 'Paid', OVERDUE: 'Overdue',
  MIXED_CHARGE_LINES: 'Mixed charges', NO_CHARGE_RECORDED: 'No charge recorded',
}

export function chargeStatusLine(charge: Pick<RentCharge, 'status' | 'dueDate' | 'overdue' | 'manualPayment'>) {
  const statusLabel = chargeStatusLabels[charge.status] ?? charge.status
  const parts = [statusLabel, `Due ${charge.dueDate}`]
  if (charge.overdue && statusLabel !== 'Overdue') parts.push('Overdue')
  if (charge.manualPayment) parts.push('Includes a manual payment')
  return parts.join(' · ')
}
