/** Both Transactions and Review save the same OR predicate for future imports. */
export function descriptionConditions(variants: string[]) {
  return {
    op: 'or' as const,
    defs: variants.map(value => ({
      field: 'description' as const, operator: 'contains' as const, value,
    })),
  }
}

export function distinctVariants(variants: string[]) {
  return new Set(variants.map(value => value.trim().toLowerCase())).size === variants.length
}
