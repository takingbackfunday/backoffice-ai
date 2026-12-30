import { evaluateRules } from './engine'
import { importFact } from './import-fact'
import type { TransactionFact, CategorizationResult } from './categorization'
import type { Rule } from './engine'

export interface CategorizedRow {
  duplicateHash: string
  suggestion: CategorizationResult | null
}

export async function categorizeBatch(
  rows: TransactionFact[],
  userRules: Rule<TransactionFact, CategorizationResult>[] = []
): Promise<Map<string, CategorizationResult | null>> {
  const allRules = [...userRules]

  const results = new Map<string, CategorizationResult | null>()

  for (const row of rows) {
    const matches = evaluateRules(row, allRules, 'first')
    results.set(row.rawDescription + '|' + row.amount + '|' + row.date.toISOString(), matches[0] ?? null)
  }

  return results
}

// Convenience: categorize an array of PreviewRow-shaped objects and return
// the suggestion alongside the original row (keyed by duplicateHash)
export interface CategorizableRow {
  description: string
  payeeName?: string | null
  amount: number
  currency?: string
  accountName?: string
  notes?: string | null
  date: string // ISO string
  duplicateHash: string
}

export function categorizeRows(
  rows: CategorizableRow[],
  userRules: Rule<TransactionFact, CategorizationResult>[] = []
) {
  const allRules = [...userRules]

  return rows.map((row) => {
    const fact = importFact({
      ...row,
      date: new Date(row.date),
      account: { name: row.accountName ?? '', currency: row.currency ?? 'USD' },
    })
    // Explicit input only. Upload and import do not supply a linked ledger payee.
    if (row.payeeName != null) fact.payeeName = row.payeeName

    const matches = evaluateRules(fact, allRules, 'first')
    const match = matches[0] ?? null

    return {
      ...row,
      suggestedCategory: match?.categoryName ?? null,
      suggestedCategoryId: match?.categoryId ?? null,
      suggestedPayeeId: match?.payeeId ?? null,
      suggestedProjectId: match?.workspaceId ?? null,
      suggestionConfidence: match?.confidence ?? null,
      matchedRuleId: match?.ruleId ?? null,
    }
  })
}
