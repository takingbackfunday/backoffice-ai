import { DEPOSIT_INCOME_LABEL, depositIncome, type DepositEvent } from '@/lib/deposits/rollforward'

export type NonCashItem = { kind: 'DEPOSIT_INCOME'; id: string; date: string; workspaceId: string; amountCents: number; label: string }

export function depositNonCashItems(events: readonly DepositEvent[], from: string, through: string): NonCashItem[] {
  return depositIncome(events, from, through).map(event => ({ kind: 'DEPOSIT_INCOME', id: event.id, date: event.date,
    workspaceId: event.workspaceId, amountCents: event.amountCents, label: DEPOSIT_INCOME_LABEL }))
}
