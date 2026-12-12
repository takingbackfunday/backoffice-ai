import { DEPOSIT_INCOME_LABEL, depositIncome, type DepositEvent } from '@/lib/deposits/rollforward'
import { disposalGainLossCents } from './balance-sheet'
import type { FixedAssetInput } from './types'

export type NonCashItem =
  | { kind: 'DEPOSIT_INCOME'; id: string; date: string; workspaceId: string; amountCents: number; label: string }
  | { kind: 'DISPOSAL_GAIN_LOSS'; id: string; date: string; workspaceId: string | null; amountCents: number; label: string }

export const DISPOSAL_GAIN_LOSS_LABEL = 'Gain (loss) on disposal of fixed assets'

export function depositNonCashItems(events: readonly DepositEvent[], from: string, through: string): NonCashItem[] {
  return depositIncome(events, from, through).map(event => ({ kind: 'DEPOSIT_INCOME', id: event.id, date: event.date,
    workspaceId: event.workspaceId, amountCents: event.amountCents, label: DEPOSIT_INCOME_LABEL }))
}

/** Signed disposal gain/loss per register asset disposed within `[from, through]`. */
export function disposalNonCashItems(assets: readonly FixedAssetInput[], from: string, through: string): NonCashItem[] {
  return assets
    .filter(asset => asset.disposedDate !== null && asset.disposedDate >= from && asset.disposedDate <= through)
    .map(asset => ({ kind: 'DISPOSAL_GAIN_LOSS' as const, id: asset.id, date: asset.disposedDate!,
      workspaceId: asset.workspaceId, amountCents: disposalGainLossCents(asset), label: DISPOSAL_GAIN_LOSS_LABEL }))
}
