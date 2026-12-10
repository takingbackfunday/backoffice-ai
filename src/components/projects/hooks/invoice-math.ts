import Decimal from 'decimal.js'
import { money, sum, lineTotal, toDisplay } from '@/lib/money'

export interface LineItemLike {
  description: string
  quantity: string
  unitPrice: string
  isTaxLine: boolean
  transactionId?: string | null
}

export interface TaxStateLike {
  taxEnabled: boolean
  taxMode: 'percent' | 'flat'
  taxRate: string
}

/** Decimal-safe parse for user/editable string amounts; invalid input is 0. */
export function parseDecimalValue(value: string | number | null | undefined): Decimal {
  if (value === null || value === undefined) return money(0)
  const s = String(value).trim()
  if (!/^-?(?:\d+\.?\d*|\.\d+)$/.test(s)) return money(0)
  return money(s)
}

export function decimalNumber(value: string | number | null | undefined): number {
  return parseDecimalValue(value).toNumber()
}

export function calcSubtotal(items: LineItemLike[]): number {
  const lines = items
    .filter(i => !i.isTaxLine && i.description.trim())
    .map(i => lineTotal(parseDecimalValue(i.quantity), parseDecimalValue(i.unitPrice)))
  return toDisplay(sum(lines))
}

export function calcTaxAmount(state: TaxStateLike, subtotal: number): number {
  if (!state.taxEnabled) return 0
  const rate = parseDecimalValue(state.taxRate)
  if (state.taxMode === 'percent') return toDisplay(money(subtotal).times(rate).dividedBy(100))
  return toDisplay(rate)
}

/** Drop incoming items whose transactionId is already present or repeated. */
export function dedupeLineItems<T extends LineItemLike>(existing: T[], incoming: T[]): T[] {
  const seen = new Set(existing.map(i => i.transactionId).filter(Boolean) as string[])
  return incoming.filter(item => {
    if (!item.transactionId) return true
    if (seen.has(item.transactionId)) return false
    seen.add(item.transactionId)
    return true
  })
}
