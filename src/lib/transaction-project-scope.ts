import type { Prisma } from '@/generated/prisma/client'

/** The line-level (same-line) filter predicates shared by SSR and the list API. */
export interface LineFilterPredicates {
  projectId?: string
  categoryId?: string
  categoryGroupId?: string
}

function projectPredicate(userId: string, projectId: string): Prisma.TransactionWhereInput & Prisma.TransactionSplitWhereInput {
  // Owner-scoped in both shapes: a foreign project id (or a foreign
  // `UNATTRIBUTED` project for the sentinel) can never match. See below.
  return projectId === 'unassigned'
    ? { OR: [{ projectId: null }, { project: { is: { userId, accountingRole: 'UNATTRIBUTED' as const } } }] }
    : { projectId, project: { is: { id: projectId, userId } } }
}

/**
 * Parent-line predicates for an unsplit transaction row: `projectId`
 * (including the `unassigned` sentinel), `categoryId` (scalar plus the owned
 * `categoryRef`), and `categoryGroupId` (owned `categoryRef.groupId`).
 * Category id and group stay one intersection on the same category row.
 */
export function buildParentLinePredicate(
  userId: string,
  predicates: LineFilterPredicates,
): Prisma.TransactionWhereInput {
  return {
    ...(predicates.projectId !== undefined
      ? projectPredicate(userId, predicates.projectId)
      : {}),
    ...(predicates.categoryId !== undefined ? { categoryId: predicates.categoryId } : {}),
    ...(predicates.categoryId !== undefined || predicates.categoryGroupId !== undefined
      ? {
        categoryRef: {
          is: {
            userId,
            ...(predicates.categoryId !== undefined ? { id: predicates.categoryId } : {}),
            ...(predicates.categoryGroupId !== undefined ? { groupId: predicates.categoryGroupId } : {}),
          },
        },
      }
      : {}),
  }
}

/**
 * Split-line predicates for one `TransactionSplit` row: the caller (`userId`)
 * plus the same project/category/group rules as the parent line, applied to
 * the split's own rows (`category` rather than `categoryRef`).
 */
export function buildSplitLinePredicate(
  userId: string,
  predicates: LineFilterPredicates,
): Prisma.TransactionSplitWhereInput {
  return {
    userId,
    ...(predicates.projectId !== undefined
      ? projectPredicate(userId, predicates.projectId)
      : {}),
    ...(predicates.categoryId !== undefined ? { categoryId: predicates.categoryId } : {}),
    ...(predicates.categoryId !== undefined || predicates.categoryGroupId !== undefined
      ? {
        category: {
          is: {
            userId,
            ...(predicates.categoryId !== undefined ? { id: predicates.categoryId } : {}),
            ...(predicates.categoryGroupId !== undefined ? { groupId: predicates.categoryGroupId } : {}),
          },
        },
      }
      : {}),
  }
}

/**
 * One same-line clause: an unsplit parent matches on its own fields, a split
 * parent matches when ONE of its lines satisfies every predicate. Parent
 * fields of a split row are ignored even if legacy rows carry stale values.
 */
export function buildLineScopeWhere(
  userId: string,
  predicates: LineFilterPredicates,
): Prisma.TransactionWhereInput {
  return {
    OR: [
      { splits: { none: {} }, ...buildParentLinePredicate(userId, predicates) },
      { splits: { some: buildSplitLinePredicate(userId, predicates) } },
    ],
  }
}

/** A split parent has no assignment of its own. SSR and pagination must
 * therefore check the lines, including for the unassigned filter.
 *
 * The caller (`userId`) is part of every project match: a transaction or
 * split line whose project belongs to another user must never match a
 * project-id filter, and a foreign `UNATTRIBUTED` project must never count
 * as this user's unassigned rows (REVIEW follow-up #2). Physically
 * unassigned rows (`projectId: null`, on the parent or a split line) still
 * match the `unassigned` filter. */
export function transactionProjectScope(userId: string, projectId: string): Prisma.TransactionWhereInput {
  return buildLineScopeWhere(userId, { projectId })
}
