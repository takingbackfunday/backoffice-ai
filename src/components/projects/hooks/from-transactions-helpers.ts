import { money } from '@/lib/money'
import { parseDecimalValue } from './invoice-math'
import type { LineItemInput } from './use-invoice-form'

export interface TxSplitForPicker {
  id: string
  amount: string
  project: { id: string; name: string } | null
  categoryId: string | null
  category: { name: string } | null
  notes: string | null
}

export interface TxForPicker {
  id: string
  date: string
  /** Decimal string (never float) — convert only at display/serialization edges. */
  amount: string
  description: string
  notes: string | null
  category: string | null
  categoryId: string | null
  project: { id: string; name: string } | null
  categoryRef: { name: string; group: { name: string } } | null
  payee: { name: string } | null
  account: { id: string | null; name: string; currency: string }
  receipts: { id: string }[]
  splits: TxSplitForPicker[]
}

export type SelectionCache = Map<string, TxForPicker>

function amountString(value: unknown): string {
  if (value === null || value === undefined || value === '') return '0.00'
  const s = String(value).trim()
  if (!/^-?(?:\d+\.?\d*|\.\d+)$/.test(s)) return '0.00'
  return money(s).toDecimalPlaces(2).toFixed(2)
}

function strOrNull(v: unknown): string | null {
  return v === null || v === undefined || v === '' ? null : String(v)
}

/**
 * Canonical `project` relation, falling back to legacy `workspace` only when
 * the canonical key is absent (`undefined`). An explicit canonical `null`
 * wins over a legacy value — the tx is unassigned, not tagged to the legacy id.
 */
function projectRelation(record: Record<string, unknown>): Record<string, unknown> | null | undefined {
  return (record.project !== undefined ? record.project : record.workspace) as Record<string, unknown> | null | undefined
}

function toProjectRef(value: Record<string, unknown> | null | undefined): { id: string; name: string } | null {
  return value ? { id: String(value.id), name: String(value.name) } : null
}

export function normalizeTx(raw: unknown): TxForPicker {
  const t = raw as Record<string, unknown>
  const account = t.account as Record<string, unknown> | undefined
  const project = projectRelation(t)
  const categoryRef = t.categoryRef as Record<string, unknown> | null | undefined
  const group = categoryRef?.group as Record<string, unknown> | undefined
  const payee = t.payee as Record<string, unknown> | null | undefined
  const receiptsRaw = Array.isArray(t.receipts) ? (t.receipts as Record<string, unknown>[]) : []
  const splitsRaw = Array.isArray(t.splits) ? (t.splits as Record<string, unknown>[]) : []

  return {
    id: String(t.id),
    date: String(t.date),
    amount: amountString(t.amount),
    description: String(t.description ?? ''),
    notes: strOrNull(t.notes),
    category: strOrNull(t.category),
    categoryId: strOrNull(t.categoryId),
    project: toProjectRef(project),
    categoryRef: categoryRef ? { name: String(categoryRef.name), group: { name: String(group?.name ?? '') } } : null,
    payee: payee ? { name: String(payee.name) } : null,
    account: {
      id: strOrNull(account?.id),
      name: String(account?.name ?? ''),
      currency: String(account?.currency ?? 'USD'),
    },
    receipts: receiptsRaw.map(r => ({ id: String(r.id) })),
    splits: splitsRaw.map(s => {
      const sp = projectRelation(s)
      const sc = s.category as Record<string, unknown> | null | undefined
      return {
        id: String(s.id),
        amount: amountString(s.amount),
        project: toProjectRef(sp),
        categoryId: strOrNull(s.categoryId),
        category: sc ? { name: String(sc.name) } : null,
        notes: strOrNull(s.notes),
      }
    }),
  }
}

/** The split line belonging to `projectId`, if this tx is split toward it. */
export function matchingSplit(tx: TxForPicker, projectId: string): TxSplitForPicker | null {
  if (!projectId) return null
  return tx.splits.find(s => s.project?.id === projectId) ?? null
}

/** Amount to bill for this project: the matching split portion, else the parent amount. */
export function displayAmountString(tx: TxForPicker, projectId: string): string {
  return matchingSplit(tx, projectId)?.amount ?? tx.amount
}

export function formatTxDate(dateStr: string): string {
  const day = dateStr.slice(0, 10)
  if (/^\d{4}-\d{2}-\d{2}$/.test(day)) {
    const d = new Date(`${day}T00:00:00.000Z`)
    if (!Number.isNaN(d.getTime())) {
      return new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'numeric', day: 'numeric', year: 'numeric' }).format(d)
    }
  }
  const d = new Date(dateStr)
  return Number.isNaN(d.getTime()) ? day : d.toLocaleDateString('en-US', { timeZone: 'UTC' })
}

export function descriptionForTx(tx: TxForPicker, projectId: string): string {
  const split = matchingSplit(tx, projectId)
  const categoryName = split?.category?.name ?? tx.categoryRef?.name ?? tx.category
  const parts = [tx.description]
  const extras: string[] = []
  if (categoryName) extras.push(categoryName)
  if (tx.payee?.name && !tx.description.toLowerCase().includes(tx.payee.name.toLowerCase())) extras.push(tx.payee.name)
  if (extras.length) parts.push(`(${extras.join(' · ')})`)
  return `${formatTxDate(tx.date)} — ${parts.join(' ')}`
}

export interface TxToLineItemOptions {
  markupPercent?: string | number
  id?: string
}

export function txToLineItem(tx: TxForPicker, projectId: string, opts: TxToLineItemOptions = {}): LineItemInput {
  const split = matchingSplit(tx, projectId)
  const base = money(displayAmountString(tx, projectId)).abs()
  const markup = parseDecimalValue(opts.markupPercent ?? 0)
  const unitPrice = base.times(money(1).plus(markup.dividedBy(100))).toDecimalPlaces(2).toFixed(2)
  return {
    id: opts.id ?? Math.random().toString(36).slice(2, 10),
    description: descriptionForTx(tx, projectId),
    quantity: '1',
    qtyUnit: 'flat fee',
    unitPrice,
    isTaxLine: false,
    transactionId: split ? `${tx.id}:${split.id}` : tx.id,
  }
}

export interface CurrencyCheck {
  currencies: string[]
  warning: string | null
  blocked: boolean
}

export function checkCurrencies(txs: TxForPicker[], invoiceCurrency?: string | null): CurrencyCheck {
  const currencies = [...new Set(txs.map(t => (t.account.currency || 'USD').toUpperCase()))]
  if (currencies.length > 1) {
    return {
      currencies,
      blocked: true,
      warning: `Selected transactions use multiple currencies (${currencies.join(', ')}). Deselect some — totals can’t be mixed without conversion.`,
    }
  }
  if (invoiceCurrency && currencies.length === 1 && currencies[0] !== invoiceCurrency.toUpperCase()) {
    return {
      currencies,
      blocked: false,
      warning: `These transactions are in ${currencies[0]} but the invoice currency is ${invoiceCurrency.toUpperCase()}. Amounts will be copied as-is — change the invoice currency if that’s wrong.`,
    }
  }
  return { currencies, warning: null, blocked: false }
}

/** Badge label is always the project’s own name — never a contact/display name. */
export function projectBadgeLabel(tx: TxForPicker): string | null {
  return tx.project?.name ?? null
}

/* --- Selection cache (survives tab/search/page changes) --- */

export function toggleCachedSelection(cache: SelectionCache, tx: TxForPicker): SelectionCache {
  const next = new Map(cache)
  if (next.has(tx.id)) next.delete(tx.id)
  else next.set(tx.id, tx)
  return next
}

export function addAllToCache(cache: SelectionCache, txs: TxForPicker[]): SelectionCache {
  const next = new Map(cache)
  for (const tx of txs) next.set(tx.id, tx)
  return next
}

export function removeAllFromCache(cache: SelectionCache, txs: TxForPicker[]): SelectionCache {
  const next = new Map(cache)
  for (const tx of txs) next.delete(tx.id)
  return next
}

export function cacheToList(cache: SelectionCache): TxForPicker[] {
  return [...cache.values()]
}

export function visibleSelectedCount(cache: SelectionCache, visible: TxForPicker[]): number {
  return visible.filter(t => cache.has(t.id)).length
}
