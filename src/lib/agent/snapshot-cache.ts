export const snapshotCache = new Map<string, { data: string; expiresAt: number }>()

export function invalidateSnapshotCache(userId: string) {
  snapshotCache.delete(userId)
}
