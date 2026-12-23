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

/**
 * Label for a chunk of the still-pending rows: `completedBatches` original
 * batches have been fully applied, and the pending rows re-chunk into
 * `pendingBatchCount` batches. The current chunk is numbered after the
 * completed ones and the total counts completed + pending chunks, so labels
 * strictly increase across chunks and never exceed the total — including
 * after a partial apply, where no original batch is complete and the
 * remaining chunks are simply numbered 1..pendingBatchCount over what is
 * left. E.g. fully applying batch 1 of a 520-entry group leaves its
 * remainder labelled 2 of 2; applying 1 of the first 500 in a 1000-entry
 * group leaves the 999 pending rows labelled 1 of 2 and 2 of 2.
 */
export function batchPosition(
  currentIndex: number,
  completedBatches: number,
  pendingBatchCount: number,
) {
  const total = completedBatches + pendingBatchCount
  const current = Math.min(
    completedBatches + Math.max(0, currentIndex) + 1,
    Math.max(1, total),
  )
  return { current, total }
}
