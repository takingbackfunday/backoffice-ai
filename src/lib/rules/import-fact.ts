import { toDisplay, type Money } from '@/lib/money'
import type { TransactionFact } from './categorization'

export interface FactRow {
  description: string
  notes?: string | null
  amount: Money | number
  date: Date
  account: { name: string; currency: string }
}

/** Facts available before categorization. Never infer a payee or tags from
 * later ledger edits. For a replay the current description and notes are
 * proxies, not a reconstruction of the original bank file. */
export function importFact(row: FactRow): TransactionFact {
  return {
    description: row.description,
    payeeName: null,
    amount: typeof row.amount === 'number' ? row.amount : toDisplay(row.amount),
    currency: row.account.currency,
    date: row.date,
    rawDescription: row.description,
    accountName: row.account.name,
    notes: row.notes ?? null,
    tags: [],
  }
}
