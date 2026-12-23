export const BATCH_LIMIT = 500

export function chunkBatches<T>(items: readonly T[], size: number = BATCH_LIMIT): T[][] {
  const limit = Math.max(1, Math.floor(size))
  const batches: T[][] = []
  for (let index = 0; index < items.length; index += limit) {
    batches.push(items.slice(index, index + limit))
  }
  return batches
}

export function batchCount(itemCount: number, size: number = BATCH_LIMIT) {
  return itemCount <= 0 ? 0 : Math.ceil(itemCount / size)
}
