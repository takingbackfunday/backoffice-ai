import type { Prisma } from '@/generated/prisma/client'

/** A split parent has no assignment of its own. SSR and pagination must
 * therefore check the lines, including for the unassigned filter. */
export function transactionProjectScope(projectId: string): Prisma.TransactionWhereInput {
  const assignment = projectId === 'unassigned'
    ? { OR: [{ projectId: null }, { project: { is: { accountingRole: 'UNATTRIBUTED' as const } } }] }
    : { projectId }
  return { OR: [
    { ...assignment, splits: { none: {} } },
    { splits: { some: assignment } },
  ] }
}
