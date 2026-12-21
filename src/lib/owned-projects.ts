import type { Prisma } from '@/generated/prisma/client'

/** Resolve live project references in one owner-scoped query, without changing stored IDs. */
export async function ownedProjectIdSet(
  db: Pick<Prisma.TransactionClient, 'project'>,
  userId: string,
  candidates: Iterable<string | null | undefined>,
): Promise<Set<string>> {
  const ids = [...new Set([...candidates].filter((id): id is string => id != null))]
  if (!ids.length) return new Set()
  const rows = await db.project.findMany({ where: { userId, id: { in: ids } }, select: { id: true } })
  return new Set(rows.map(row => row.id))
}
