import type { ReviewItem } from '@/lib/domain/review-schemas'

export type QueueItemLike = Pick<ReviewItem, 'itemType' | 'itemKey' | 'disposition' | 'rowCount'> & {
  rows: Pick<ReviewItem['rows'][number], 'date' | 'description'>[]
  reason?: string
}

const TYPE_RANK: Record<ReviewItem['itemType'], number> = {
  OVERLAP_AMBIGUOUS: 0,
  RENT_CREDIT_EXCEPTION: 1,
  CATEGORY_GROUP: 2,
  OUTLIER_TX: 3,
  UNDECIDED_ASSIGNMENT: 4,
}

export function oldestRowDate(item: Pick<QueueItemLike, 'rows'>) {
  return item.rows.reduce((oldest, row) => (oldest === '' || row.date < oldest ? row.date : oldest), '')
}

export function compareQueueItems(a: QueueItemLike, b: QueueItemLike) {
  const rank = TYPE_RANK[a.itemType] - TYPE_RANK[b.itemType]
  if (rank !== 0) return rank
  const byDate = oldestRowDate(a).localeCompare(oldestRowDate(b))
  if (byDate !== 0) return byDate
  const byKey = a.itemKey.localeCompare(b.itemKey)
  return byKey !== 0 ? byKey : a.itemType.localeCompare(b.itemType)
}

export function orderedQueueItems<T extends QueueItemLike>(items: readonly T[]): T[] {
  return [...items].sort(compareQueueItems)
}

export const sortQueueItems = orderedQueueItems

export interface QueueCounts {
  open: number
  deferred: number
  dismissed: number
}

export function queueCounts(
  items: readonly QueueItemLike[],
  fallback?: QueueCounts,
): QueueCounts {
  if (items.length === 0 && fallback) return fallback
  const counts: QueueCounts = { open: 0, deferred: 0, dismissed: 0 }
  for (const item of items) {
    if (item.disposition === 'OPEN') counts.open++
    else if (item.disposition === 'DEFERRED') counts.deferred++
    else if (item.disposition === 'DISMISSED') counts.dismissed++
  }
  return counts
}

export const countQueueItems = queueCounts

const sameItem = (a: Pick<QueueItemLike, 'itemType' | 'itemKey'>, b: Pick<QueueItemLike, 'itemType' | 'itemKey'>) =>
  a.itemKey === b.itemKey && a.itemType === b.itemType

/**
 * The next OPEN item after `current` in the full ordered list captured before
 * the mutation, resolved against fresh items; wraps to the first OPEN item
 * only when none follows. Never returns `current` itself.
 */
export function nextOpenAfterPosition<T extends QueueItemLike>(
  before: readonly T[],
  current: Pick<QueueItemLike, 'itemType' | 'itemKey'>,
  fresh: readonly T[],
): T | null {
  const freshByKey = new Map(fresh.map(item => [`${item.itemType}:${item.itemKey}`, item]))
  const orderedBefore = orderedQueueItems(before)
  const position = orderedBefore.findIndex(item => sameItem(item, current))
  const sequence = position >= 0
    ? [...orderedBefore.slice(position + 1), ...orderedBefore.slice(0, position)]
    : orderedBefore
  for (const candidate of sequence) {
    if (sameItem(candidate, current)) continue
    const live = freshByKey.get(`${candidate.itemType}:${candidate.itemKey}`)
    if (live && live.disposition === 'OPEN') return live
  }
  return null
}

export function nextOpenAfter<T extends QueueItemLike>(
  items: readonly T[],
  current: Pick<QueueItemLike, 'itemType' | 'itemKey'>,
): T | null {
  return nextOpenAfterPosition(items, current, items)
}

export function queueItemDescription(item: QueueItemLike) {
  const description = item.rows[0]?.description ?? item.reason ?? 'entry'
  switch (item.itemType) {
    case 'OVERLAP_AMBIGUOUS':
      return `possible duplicate · ${description}`
    case 'RENT_CREDIT_EXCEPTION':
      return `rent or deposit · ${description}`
    case 'CATEGORY_GROUP':
      return `category group · ${description} · ${item.rowCount} ${item.rowCount === 1 ? 'entry' : 'entries'}`
    case 'UNDECIDED_ASSIGNMENT':
      return item.rowCount > 1
        ? `project assignment · ${description} · ${item.rowCount} entries`
        : `project assignment · ${description}`
    default:
      return description
  }
}

export const queueItemPlainDescription = queueItemDescription
