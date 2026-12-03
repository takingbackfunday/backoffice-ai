/**
 * Assisted suggestions (PRD §6 "Assisted" tier): seed category name →
 * suggested `StatementRole`, and capital-purchase rows → suggested
 * `IMPROVEMENTS` items. Nothing here writes; the owner applies suggestions
 * through an explicit action.
 *
 * Pure, integer cents, no I/O.
 */

import { Cents, ClassifiedLine, StatementRole, sumCents } from './types'

/** Seed names mapped case-insensitively (SDD §3.3). */
export const SEED_ROLE_SUGGESTIONS: { categoryName: string; role: StatementRole }[] = [
  { categoryName: 'Account transfer', role: 'TRANSFER' },
  { categoryName: 'Credit card payment', role: 'CARD_PAYMENT' },
  { categoryName: "Owner's draw / distribution", role: 'OWNER_DRAW' },
  { categoryName: 'Personal expenses (non-deductible)', role: 'OWNER_DRAW' },
  { categoryName: 'Loan principal repayment', role: 'LOAN_PRINCIPAL' },
  { categoryName: 'Security deposit held', role: 'DEPOSIT_HELD' },
  { categoryName: 'Security deposit returned', role: 'DEPOSIT_RETURNED' },
]

export function suggestedRoleFor(categoryName: string): StatementRole | null {
  const normalized = categoryName.trim().toLowerCase()
  return SEED_ROLE_SUGGESTIONS.find(entry => entry.categoryName.toLowerCase() === normalized)?.role ?? null
}

export type RoleSuggestion = {
  categoryId: string
  categoryName: string
  suggestedRole: StatementRole
  rowCount: number
  amountCents: Cents
}

/**
 * Suggestions for categories without a role, with the row count and net signed
 * activity that would move, so the owner can see the dollar impact first.
 */
export function suggestStatementRoles(
  categories: { id: string; name: string; statementRole: StatementRole | null }[],
  rows: { categoryId: string | null; amountCents: Cents }[],
): RoleSuggestion[] {
  const suggestions: RoleSuggestion[] = []
  for (const category of categories) {
    if (category.statementRole) continue
    const role = suggestedRoleFor(category.name)
    if (!role) continue
    const matching = rows.filter(row => row.categoryId === category.id)
    if (matching.length === 0) continue
    suggestions.push({
      categoryId: category.id,
      categoryName: category.name,
      suggestedRole: role,
      rowCount: matching.length,
      amountCents: sumCents(matching.map(row => row.amountCents)),
    })
  }
  return suggestions.sort((a, b) =>
    Math.abs(b.amountCents) - Math.abs(a.amountCents) || a.categoryName.localeCompare(b.categoryName))
}

export type ImprovementSuggestion = {
  workspaceId: string
  /** Positive magnitude, for a new `IMPROVEMENTS` BalanceItem. */
  amountCents: Cents
  transactionIds: string[]
}

/**
 * "Suggest improvements": propose one `IMPROVEMENTS` item per property from
 * `CAPITAL_PURCHASE` rows. The owner confirms before anything is written.
 */
export function suggestImprovements(lines: ClassifiedLine[]): ImprovementSuggestion[] {
  const byWorkspace = new Map<string, { signedCents: Cents; ids: string[] }>()
  for (const line of lines) {
    if (line.bucket !== 'CAPITAL_PURCHASE' || line.workspaceId === null) continue
    const entry = byWorkspace.get(line.workspaceId) ?? { signedCents: 0, ids: [] }
    entry.signedCents += line.amountCents
    entry.ids.push(line.transactionId)
    byWorkspace.set(line.workspaceId, entry)
  }
  return [...byWorkspace.entries()]
    .map(([workspaceId, entry]) => ({
      workspaceId,
      amountCents: -entry.signedCents,
      transactionIds: [...new Set(entry.ids)].sort(),
    }))
    .filter(suggestion => suggestion.amountCents !== 0)
    .sort((a, b) => b.amountCents - a.amountCents || a.workspaceId.localeCompare(b.workspaceId))
}
