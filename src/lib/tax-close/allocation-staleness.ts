export const STALE_ALLOCATION_REASON = 'allocation derived from a category/project that changed'

export function isStaleDerivedAllocation(
  set: { derivedCategoryId: string | null; derivedWorkspaceId: string | null },
  row: { categoryId: string | null; workspaceId: string | null },
) {
  // Every derived line has a category. Manual and legacy sets have no
  // derivation; a null project on a derived set is itself a reviewed value.
  return set.derivedCategoryId != null &&
    (set.derivedCategoryId !== row.categoryId || set.derivedWorkspaceId !== row.workspaceId)
}
