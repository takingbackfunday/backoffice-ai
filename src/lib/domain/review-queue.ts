/**
 * Pure Monthly Review queue and next-step policy.
 *
 * This module is the single home for the queue comparator, the plain-English
 * label builder and the "what needs attention next" rules shared by the web
 * workspace and the MCP review reads. It deliberately has no Node, database
 * or React imports so client components can use it without pulling server
 * code into the browser bundle. UI modules re-export from here; keep the
 * ordering and label wording identical to the original UI implementations so
 * stored fingerprints (which hash queue rows, not labels) stay stable.
 */

export type ReviewItemType =
  | 'CATEGORY_GROUP'
  | 'RENT_CREDIT_EXCEPTION'
  | 'OUTLIER_TX'
  | 'OVERLAP_AMBIGUOUS'
  | 'UNDECIDED_ASSIGNMENT'

export type ReviewDisposition = 'OPEN' | 'DEFERRED' | 'DISMISSED'

/** Structural minimum ordering needs from a review item. */
export interface QueueOrderItemLike {
  itemType: ReviewItemType
  itemKey: string
  disposition: ReviewDisposition
  rows: readonly { date: string }[]
}

/** Structural minimum the queue policy needs from a full review item. */
export interface QueueItemLike extends QueueOrderItemLike {
  rowCount: number
  rows: readonly { date: string; description: string }[]
  reason?: string
}

const TYPE_RANK: Record<ReviewItemType, number> = {
  OVERLAP_AMBIGUOUS: 0,
  RENT_CREDIT_EXCEPTION: 1,
  CATEGORY_GROUP: 2,
  OUTLIER_TX: 3,
  UNDECIDED_ASSIGNMENT: 4,
}

export function oldestRowDate(item: Pick<QueueOrderItemLike, 'rows'>) {
  return item.rows.reduce((oldest, row) => (oldest === '' || row.date < oldest ? row.date : oldest), '')
}

/** Queue order: type rank, oldest row date, item key, item type. */
export function compareQueueItems(a: QueueOrderItemLike, b: QueueOrderItemLike) {
  const rank = TYPE_RANK[a.itemType] - TYPE_RANK[b.itemType]
  if (rank !== 0) return rank
  const byDate = oldestRowDate(a).localeCompare(oldestRowDate(b))
  if (byDate !== 0) return byDate
  const byKey = a.itemKey.localeCompare(b.itemKey)
  return byKey !== 0 ? byKey : a.itemType.localeCompare(b.itemType)
}

export function orderedQueueItems<T extends QueueOrderItemLike>(items: readonly T[]): T[] {
  return [...items].sort(compareQueueItems)
}

export const sortQueueItems = orderedQueueItems

export interface QueueCounts {
  open: number
  deferred: number
  dismissed: number
}

export function queueCounts(
  items: readonly Pick<QueueOrderItemLike, 'disposition'>[],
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

/** MCP decision counts: `open` is what is left, `unresolved` includes deferred. */
export interface ReviewDecisionCounts extends QueueCounts {
  unresolved: number
}

export function reviewDecisionCounts(items: readonly Pick<QueueOrderItemLike, 'disposition'>[]): ReviewDecisionCounts {
  const counts = queueCounts(items)
  return { ...counts, unresolved: counts.open + counts.deferred }
}

const sameItem = (a: Pick<QueueItemLike, 'itemType' | 'itemKey'>, b: Pick<QueueItemLike, 'itemType' | 'itemKey'>) =>
  a.itemKey === b.itemKey && a.itemType === b.itemType

/**
 * The next OPEN item after `current` in the full ordered list captured before
 * the mutation, resolved against fresh items; wraps to the first OPEN item
 * only when none follows. Never returns `current` itself.
 */
export function nextOpenAfterPosition<T extends QueueOrderItemLike>(
  before: readonly T[],
  current: Pick<QueueOrderItemLike, 'itemType' | 'itemKey'>,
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

export function nextOpenAfter<T extends QueueOrderItemLike>(
  items: readonly T[],
  current: Pick<QueueOrderItemLike, 'itemType' | 'itemKey'>,
): T | null {
  return nextOpenAfterPosition(items, current, items)
}

/**
 * The next decision to present, following the web workspace: the first OPEN
 * item in queue order, otherwise the first DEFERRED one, otherwise null.
 * Callers pass items in any order; ordering is applied here.
 */
export function nextDecisionItem<T extends QueueOrderItemLike>(items: readonly T[]): T | null {
  const ordered = orderedQueueItems(items)
  return ordered.find(item => item.disposition === 'OPEN')
    ?? ordered.find(item => item.disposition === 'DEFERRED')
    ?? null
}

export const nextQueuedDecision = nextDecisionItem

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

/** Display label for a decision: the web description, whitespace-collapsed and capped at 80 characters. */
export function decisionLabel(item: QueueItemLike): string {
  return queueItemDescription(item).replace(/\s+/g, ' ').trim().slice(0, 80)
}

export const shortenedDecisionLabel = decisionLabel

// ── Summary / coverage helpers (shared with the web summary panel) ─────────

export type StatementEvidence = 'full' | 'unverified' | 'mismatched'

export interface ReviewCoverageLike {
  evidence?: StatementEvidence
  statementIntervalTier?: string
}

export interface ReviewSummaryLike {
  openItems: number
  deferred: number
  dismissed?: number
  gapCount: number
  statementMismatchCount?: number
  coverage: readonly ReviewCoverageLike[]
  /** When true only the first 10,000 records were checked — never claim all-clear. */
  queue?: { truncated?: boolean }
}

/** Decisions still needing action: unresolved (`openItems`) minus deferred. */
export function transactionsLeft(review: Pick<ReviewSummaryLike, 'openItems' | 'deferred'>) {
  return Math.max(0, review.openItems - review.deferred)
}

export function statementSummary(review: ReviewSummaryLike) {
  const total = review.coverage.length
  let covered = 0
  let unverified = 0
  let mismatched = 0
  if (review.coverage.some(a => a.evidence)) {
    for (const a of review.coverage) {
      if (a.evidence === 'full') covered++
      else if (a.evidence === 'mismatched') mismatched++
      else unverified++
    }
  } else {
    covered = review.coverage.filter(a => a.statementIntervalTier === 'source-declared' || a.statementIntervalTier === 'reconciled').length
    mismatched = review.statementMismatchCount ?? review.coverage.filter(a => a.statementIntervalTier === 'mismatched').length
    unverified = Math.max(0, review.gapCount)
  }
  const parts = [`${covered} of ${total} ${total === 1 ? 'account' : 'accounts'} covered`]
  if (unverified > 0) parts.push(`${unverified} coverage unverified`)
  if (mismatched > 0) parts.push(`${mismatched} mismatched`)
  return { covered, total, unverified, mismatched, line: parts.join(' · ') }
}

export function statementSummaryLine(review: ReviewSummaryLike) {
  return statementSummary(review).line
}

export function transactionSummaryLine(review: ReviewSummaryLike) {
  const parts: string[] = []
  const left = transactionsLeft(review)
  if (left > 0) parts.push(`${left} left`)
  if (review.deferred > 0) parts.push(`${review.deferred} later`)
  if ((review.dismissed ?? 0) > 0) parts.push(`${review.dismissed} dismissed`)
  if (review.queue?.truncated) {
    // Only the first 10,000 records were checked: an empty queue in that slice
    // says nothing about the rest, so never report everything as handled.
    return parts.length
      ? `${parts.join(' · ')} · partial (first 10,000 records only)`
      : 'Handled in first 10,000 records — partial check'
  }
  return parts.length ? parts.join(' · ') : 'Imported entries handled'
}

// ── MCP next step ──────────────────────────────────────────────────────────

export type ReviewNextActionKind =
  | 'NARROW_SCOPE'
  | 'COVERAGE_UNAVAILABLE'
  | 'RESOLVE_STATEMENT_MISMATCH'
  | 'ADD_EVIDENCE'
  | 'OPEN_DECISION'
  | 'FINISH_IN_APP'
  | 'FINISH_WITH_OPEN_ITEMS'
  | 'REVIEW_REMAINING'
  | 'DONE'

export interface ReviewNextAction {
  kind: ReviewNextActionKind
  message: string
}

export interface ReviewNextActionInput {
  /** Partial source check: only a prefix of the records was evaluated. */
  truncated: boolean
  /** False when statement-interval coverage checks are disabled. */
  intervalCoverageEnabled: boolean
  /** Accounts whose coverage evidence is mismatched. */
  mismatchCount: number
  /** Accounts whose coverage evidence is unverified. */
  gapCount: number
  /** OPEN decisions left (deferred items are not counted here). */
  open: number
  /** Live snapshot status: IN_PROGRESS, COMPLETED or COMPLETED_WITH_OPEN_ITEMS. */
  liveStatus: string
  canComplete: boolean
}

const accountWord = (count: number) => (count === 1 ? 'account' : 'accounts')
const decisionWord = (count: number) => (count === 1 ? 'decision' : 'decisions')

/**
 * "What needs attention?" following the web summary panel's priority, with a
 * disabled interval check distinguished from an evidence request and a
 * finish-with-open-items distinguished from a clean finish. First match wins.
 */
export function reviewNextAction(input: ReviewNextActionInput): ReviewNextAction {
  if (input.truncated) {
    return {
      kind: 'NARROW_SCOPE',
      message: 'Only the first 10,000 bank records were checked. Narrow the period or accounts to check the rest.',
    }
  }
  if (!input.intervalCoverageEnabled) {
    return {
      kind: 'COVERAGE_UNAVAILABLE',
      message: 'Statement interval checks are unavailable, so coverage is unverified; missing evidence has not been established.',
    }
  }
  if (input.mismatchCount > 0) {
    return {
      kind: 'RESOLVE_STATEMENT_MISMATCH',
      message: `Resolve the statement mismatch for ${input.mismatchCount} ${accountWord(input.mismatchCount)} in Tax Close first.`,
    }
  }
  if (input.gapCount > 0) {
    return {
      kind: 'ADD_EVIDENCE',
      message: `Add statement evidence for ${input.gapCount} unverified ${accountWord(input.gapCount)} before relying on this review.`,
    }
  }
  if (input.open > 0) {
    return {
      kind: 'OPEN_DECISION',
      message: `${input.open} open ${decisionWord(input.open)} left. Open the next decision in Backoffice to continue.`,
    }
  }
  if (input.liveStatus === 'IN_PROGRESS') {
    return input.canComplete
      ? {
          kind: 'FINISH_IN_APP',
          message: 'No decisions are left and coverage is complete. Finish the review in Backoffice when ready.',
        }
      : {
          kind: 'FINISH_WITH_OPEN_ITEMS',
          message: 'Finish this review with open items in Backoffice when ready.',
        }
  }
  if (input.liveStatus === 'COMPLETED_WITH_OPEN_ITEMS') {
    return {
      kind: 'REVIEW_REMAINING',
      message: 'This review was finished with open items. Reopen it in Backoffice to review what remains.',
    }
  }
  return { kind: 'DONE', message: 'This review is finished.' }
}

export interface ReviewCoverageNoteInput {
  coverage: readonly ReviewCoverageLike[]
  /** False when statement-interval coverage checks are disabled. */
  intervalCoverageEnabled: boolean
  /** Bank records checked in the period; reported explicitly when zero. */
  queueTotal?: number
}

/**
 * Short owner-visible coverage note. Never claims bank reconciliation from a
 * bare `full` tier: only an explicit RECONCILED period in Tax Close is bank
 * reconciliation, and the reconciled coverage tier can include owner
 * attestation.
 */
export function reviewCoverageNote(input: ReviewCoverageNoteInput): string {
  let note: string
  if (!input.intervalCoverageEnabled) {
    note = 'Statement interval checks are unavailable, so coverage is unverified; missing evidence has not been established.'
  } else if (input.coverage.length === 0) {
    note = 'No accounts are in scope for this review.'
  } else {
    const { total, unverified, mismatched } = statementSummary({
      openItems: 0,
      deferred: 0,
      gapCount: 0,
      coverage: input.coverage,
    })
    if (mismatched > 0) {
      note = `${mismatched} ${accountWord(mismatched)} ${mismatched === 1 ? 'has' : 'have'} a statement mismatch in this period; resolve it in Tax Close before relying on this review.`
      if (unverified > 0) {
        note += ` Coverage is also unverified for ${unverified} of ${total} ${accountWord(total)}.`
      }
    } else if (unverified > 0) {
      note = `Coverage is unverified for ${unverified} of ${total} ${accountWord(total)}; observed bank records alone do not prove complete statement coverage.`
    } else {
      note = 'Coverage is full in this period. Full can reflect a source-declared statement interval or Tax Close reconciliation or owner attestation; only an explicit RECONCILED period in Tax Close is bank reconciliation.'
    }
  }
  if (input.queueTotal === 0) note += ' No bank records were found in this period.'
  return note
}
