/**
 * Split validation and write-intent semantics (SDD §3.9) — pure.
 *
 * A valid split is 2–50 non-zero lines in integer cents, mixed signs allowed,
 * with `Σ lines === transaction.amount` exactly. The category, workspace and
 * debt on each line must be owned by the caller (ownership inputs — foreign ids
 * are reported, not thrown, so routes can answer 404 without leakage).
 *
 * Pinned semantics for what the SDD leaves implicit:
 * - Saving a split clears the parent's `categoryId`, legacy `category` label
 *   and `workspaceId`; the lines are canonical. Other writers that would touch
 *   a split parent's category/project refuse with `409 HAS_SPLITS`.
 * - Unsplit/delete: a write never removes the last line. Exactly one remaining
 *   line is the UNSLIT promotion — it must equal the parent amount
 *   (`Transaction.amount` is immutable), and only then do its category and
 *   workspace move up to the parent. The legacy `category` label is never
 *   restored: a split line stores no label, and no text is invented.
 * - Remaining line count ≥ 2 => the row stays split; the parent stays cleared.
 *   Remaining count 0 => INVALID; the caller must promote or keep a line.
 * - `sortOrder` is the UI order persisted as 0..n-1; readers order by
 *   `(sortOrder, id)`.
 * - CAS intent: split writes carry `expectedSplitRevision` and compare it to
 *   `Transaction.splitRevision` in one conditional update
 *   (`updateMany({ where: { id, splitRevision: expected }, data: { splitRevision: { increment: 1 }, ...clearedParent } })`
 *   must update exactly one row). A mismatch is `409 SPLIT_REVISION_CONFLICT`.
 */

import { assertCents, sumCents, TaxCloseError, type Cents } from '@/lib/tax-close/types'

export const SPLIT_LINE_MIN = 2
export const SPLIT_LINE_MAX = 50

export const HAS_SPLITS = 'HAS_SPLITS'
export const SPLIT_REVISION_CONFLICT = 'SPLIT_REVISION_CONFLICT'

export type SplitRefusalCode = typeof HAS_SPLITS | typeof SPLIT_REVISION_CONFLICT

export type SplitRefusal = {
  code: SplitRefusalCode
  message: string
}

export type SplitLineInput = {
  /** Signed integer cents; never zero. */
  amountCents: Cents
  categoryId?: string | null
  workspaceId?: string | null
  debtId?: string | null
  sortOrder?: number
  notes?: string | null
}

/** The owned ids a write may reference; `null` is always allowed. */
export type SplitOwnership = {
  categoryIds: ReadonlySet<string>
  workspaceIds: ReadonlySet<string>
  debtIds: ReadonlySet<string>
}

export type SplitValidation = {
  ok: boolean
  /** `parentAmountCents - Σ lines`, in cents (0 when the invariant holds). */
  differenceCents: Cents
  errors: string[]
  /** Referenced ids absent from the ownership inputs (callers map these to 404). */
  unownedIds: string[]
}

export type SplitSaveIntent =
  | { kind: 'UNSPLIT' }
  | { kind: 'SPLIT' }
  | { kind: 'INVALID'; reason: string }

/** The parent-row patch applied whenever the lines are canonical. */
export type SplitParentPatch = {
  categoryId: string | null
  /** Legacy label: always cleared, never restored from a split line. */
  category: null
  workspaceId: string | null
}

/**
 * Classify a split write by its line count. `UNSPLIT` still requires
 * `validateUnsplitLine` (the line must equal the parent amount).
 */
export function splitSaveIntent(lineCount: number): SplitSaveIntent {
  if (!Number.isInteger(lineCount) || lineCount < 0) {
    throw new TaxCloseError(`line count must be a non-negative integer, got ${lineCount}`)
  }
  if (lineCount === 1) return { kind: 'UNSPLIT' }
  if (lineCount >= SPLIT_LINE_MIN && lineCount <= SPLIT_LINE_MAX) return { kind: 'SPLIT' }
  return {
    kind: 'INVALID',
    reason: lineCount === 0
      ? 'a split write must keep at least one line; removing the last line requires promoting it to the transaction'
      : `a split must contain between ${SPLIT_LINE_MIN} and ${SPLIT_LINE_MAX} lines`,
  }
}

/**
 * The split payload invariant: 2–50 non-zero lines, `Σ lines === parent`,
 * owned references, and no matched movement leg (SDD §3.9).
 */
export function validateSplits(input: {
  parentAmountCents: Cents
  lines: readonly SplitLineInput[]
  ownership?: SplitOwnership
  /** True when the transaction is a matched movement leg — it cannot be split. */
  matchedMovement?: boolean
}): SplitValidation {
  assertCents(input.parentAmountCents, 'transaction amount')
  const { errors, unownedIds } = validateLineContent(input.lines, input.ownership)
  if (input.lines.length < SPLIT_LINE_MIN || input.lines.length > SPLIT_LINE_MAX) {
    errors.push(`a split must contain between ${SPLIT_LINE_MIN} and ${SPLIT_LINE_MAX} lines`)
  }
  if (input.matchedMovement) errors.push('a matched movement leg cannot be split')
  const differenceCents = input.parentAmountCents - sumCents(input.lines.map((line) => line.amountCents))
  if (differenceCents !== 0) {
    errors.push(`split lines must sum to the transaction amount (off by ${differenceCents} cents)`)
  }
  return { ok: errors.length === 0 && unownedIds.length === 0, differenceCents, errors, unownedIds }
}

/**
 * The UNSLIT promotion check for the single surviving line: non-zero, owned,
 * and exactly equal to the parent amount (the raw `Transaction.amount` never
 * changes, so a line that does not match cannot be promoted).
 */
export function validateUnsplitLine(input: {
  parentAmountCents: Cents
  line: SplitLineInput
  ownership?: SplitOwnership
}): SplitValidation {
  assertCents(input.parentAmountCents, 'transaction amount')
  const { errors, unownedIds } = validateLineContent([input.line], input.ownership)
  const differenceCents = input.parentAmountCents - input.line.amountCents
  if (differenceCents !== 0) {
    errors.push(`the single remaining line must equal the transaction amount to unsplit (off by ${differenceCents} cents)`)
  }
  return { ok: errors.length === 0 && unownedIds.length === 0, differenceCents, errors, unownedIds }
}

/** Parent cleared while the row is split — the lines are canonical. */
export function splitParentClearPatch(): SplitParentPatch {
  return { categoryId: null, category: null, workspaceId: null }
}

/** Parent promoted from the validated single remaining line (unsplit). */
export function unsplitParentPatch(line: SplitLineInput): SplitParentPatch {
  return { categoryId: line.categoryId ?? null, category: null, workspaceId: line.workspaceId ?? null }
}

/** Writers editing a split parent's category/project must stop at `409 HAS_SPLITS`. */
export function hasSplitsRefusal(hasSplitRows: boolean): SplitRefusal | null {
  return hasSplitRows
    ? { code: HAS_SPLITS, message: 'This transaction has splits; edit its category or project through the split editor instead.' }
    : null
}

/** Split writes compare `expectedSplitRevision` to `Transaction.splitRevision` (CAS). */
export function splitRevisionRefusal(expected: number, actual: number): SplitRefusal | null {
  if (!Number.isInteger(expected) || expected < 0) {
    throw new TaxCloseError(`expectedSplitRevision must be a non-negative integer, got ${expected}`)
  }
  if (expected === actual) return null
  return {
    code: SPLIT_REVISION_CONFLICT,
    message: `Splits changed since revision ${expected}; the current revision is ${actual}. Reload and try again.`,
  }
}

/** The revision a successful split write persists: exactly one increment. */
export function nextSplitRevision(current: number): number {
  if (!Number.isInteger(current) || current < 0) {
    throw new TaxCloseError(`splitRevision must be a non-negative integer, got ${current}`)
  }
  return current + 1
}

/**
 * Write order = array order: persist the UI order as `sortOrder` 0..n-1.
 * Readers order by `(sortOrder, id)` (`orderSplitLines` in ledger-lines.ts).
 */
export function assignSplitSortOrder<T extends { sortOrder?: number }>(lines: readonly T[]): (T & { sortOrder: number })[] {
  return lines.map((line, index) => ({ ...line, sortOrder: index }))
}

function validateLineContent(
  lines: readonly SplitLineInput[],
  ownership?: SplitOwnership,
): { errors: string[]; unownedIds: string[] } {
  const errors: string[] = []
  const unownedIds: string[] = []
  lines.forEach((line, index) => {
    assertCents(line.amountCents, `split line ${index + 1} amount`)
    if (line.amountCents === 0) errors.push(`split line ${index + 1} must be non-zero`)
    if (!ownership) return
    if (line.categoryId && !ownership.categoryIds.has(line.categoryId)) unownedIds.push(line.categoryId)
    if (line.workspaceId && !ownership.workspaceIds.has(line.workspaceId)) unownedIds.push(line.workspaceId)
    if (line.debtId && !ownership.debtIds.has(line.debtId)) unownedIds.push(line.debtId)
  })
  return { errors, unownedIds }
}
