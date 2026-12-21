import type { Prisma } from '@/generated/prisma/client'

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
  const assignment = projectId === 'unassigned'
    ? { OR: [{ projectId: null }, { project: { is: { userId, accountingRole: 'UNATTRIBUTED' as const } } }] }
    : { projectId, project: { is: { id: projectId, userId } } }
  return { OR: [
    { ...assignment, splits: { none: {} } },
    { splits: { some: assignment } },
  ] }
}
