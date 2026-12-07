/**
 * In-memory category predicates for the dashboard widgets (SDD §3.9).
 *
 * The widgets used to filter categories in Prisma; split rows carry their
 * categories on the lines, so the same semantics are applied per ledger line
 * after expansion. These predicates mirror the Prisma filters they replace.
 */

/** Include/exclude semantics identical to the previous Prisma filters. */
export function categoryValueMatch(name: string | null, values: readonly string[], operator: 'include' | 'exclude'): boolean {
  if (values.length === 0) return true
  const includesUncategorized = values.includes('Uncategorized')
  const named = new Set(values.filter(value => value !== 'Uncategorized'))
  if (operator === 'include') return (name !== null && named.has(name)) || (name === null && includesUncategorized)
  if (includesUncategorized) return name !== null && !named.has(name)
  return name === null || !named.has(name)
}

/** Non-deductible groups are excluded unless an explicit category filter is applied. */
export function isDeductible(groupTaxType: string | null | undefined): boolean {
  return groupTaxType !== 'non_deductible'
}
