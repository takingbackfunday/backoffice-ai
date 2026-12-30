export interface MakeRuleSnapType {
  description: string
  payeeId: string | null
  payeeName: string | null
  categoryId: string | null
  categoryName: string | null
}

/**
 * Merge make-rule snapshots within an edit session:
 * - Omitted / `undefined` fields are untouched and inherit from `prev`.
 * - Explicit `null` is an intentional clear and never resurrects `prev`.
 * `description` is the rule condition seed and always comes from the latest edit.
 */
export function mergeSnap(
  prev: Partial<MakeRuleSnapType> | null | undefined,
  next: Partial<MakeRuleSnapType> & { description: string },
): MakeRuleSnapType {
  const payeeEdited = next.payeeId !== undefined || next.payeeName !== undefined
  const categoryEdited = next.categoryId !== undefined || next.categoryName !== undefined

  const payeeId = payeeEdited ? (next.payeeId ?? null) : (prev?.payeeId ?? null)
  const payeeName = !payeeEdited
    ? (prev?.payeeName ?? null)
    : payeeId == null
    ? null
    : (next.payeeName ?? (payeeId === prev?.payeeId ? prev?.payeeName ?? null : null))

  const categoryId = categoryEdited ? (next.categoryId ?? null) : (prev?.categoryId ?? null)
  const categoryName = categoryEdited ? (next.categoryName ?? null) : (prev?.categoryName ?? null)

  return { description: next.description, payeeId, payeeName, categoryId, categoryName }
}

/** A Make-rule offer needs at least an explicitly edited payee or category; description alone is empty. */
export function hasMakeRuleOffer(snap: MakeRuleSnapType | null | undefined): snap is MakeRuleSnapType {
  if (!snap) return false
  return Boolean(snap.payeeId?.trim() || snap.categoryId?.trim() || snap.categoryName?.trim())
}
