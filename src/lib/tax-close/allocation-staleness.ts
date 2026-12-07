export const STALE_ALLOCATION_REASON = 'allocation derived from a category/project that changed'

/**
 * A derived allocation set is stale when the category/project it was derived
 * from no longer matches the row (legacy derivation), or — Phase 2, SDD §3.2 —
 * when the transaction's split revision moved past the one recorded at
 * derivation (`sourceSplitRevision`).
 */
export function isStaleDerivedAllocation(
  set: { derivedCategoryId: string | null; derivedWorkspaceId: string | null; sourceSplitRevision?: number | null },
  row: { categoryId: string | null; workspaceId: string | null; splitRevision?: number },
) {
  // Every derived line has a category. Manual and legacy sets have no
  // derivation; a null project on a derived set is itself a reviewed value.
  if (set.derivedCategoryId != null &&
    (set.derivedCategoryId !== row.categoryId || set.derivedWorkspaceId !== row.workspaceId)) return true
  return set.sourceSplitRevision != null && set.sourceSplitRevision !== (row.splitRevision ?? 0)
}
