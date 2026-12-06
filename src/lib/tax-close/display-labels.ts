import { prisma } from '@/lib/prisma'

export type AllocationDisplayIds = {
  accountIds?: readonly string[]
  categoryIds?: readonly string[]
  projectIds?: readonly string[]
  transactionIds?: readonly string[]
}

/**
 * Resolve internal IDs to owner-facing names for the allocation review screens.
 * Every lookup is scoped to the authenticated owner; unresolved IDs simply drop
 * out of the maps. Raw IDs stay with callers for verification and support.
 */
export async function allocationDisplayLabels(userId: string, ids: AllocationDisplayIds) {
  const [accounts, categories, projects, transactions] = await Promise.all([
    prisma.account.findMany({ where: { userId, id: { in: [...(ids.accountIds ?? [])] } }, select: { id: true, name: true } }),
    prisma.category.findMany({ where: { userId, id: { in: [...(ids.categoryIds ?? [])] } }, select: { id: true, name: true } }),
    prisma.workspace.findMany({ where: { userId, id: { in: [...(ids.projectIds ?? [])] } }, select: { id: true, name: true } }),
    prisma.transaction.findMany({ where: { id: { in: [...(ids.transactionIds ?? [])] }, account: { userId } }, select: { id: true, description: true } }),
  ])
  return {
    account: new Map(accounts.map(row => [row.id, row.name])),
    category: new Map(categories.map(row => [row.id, row.name])),
    project: new Map(projects.map(row => [row.id, row.name])),
    transaction: new Map(transactions.map(row => [row.id, row.description])),
  }
}
