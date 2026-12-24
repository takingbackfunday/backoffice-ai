/**
 * Pure Monthly Review prepare simulation (SDD: sdd-m3-review-prepare).
 *
 * `simulateReviewDecision` is deterministic and side-effect free: no
 * database, React or MCP imports, no clock. The handler supplies every fact
 * in the snapshot; this helper only derives blockers, warnings, before/after
 * counts and the preview hash. Money sums go through `money()` (decimal.js)
 * so fixed-two-decimal inputs stay exact.
 */
import { money } from '@/lib/money'
import { fingerprint } from './scope'
import { reviewDecisionCounts, type ReviewDisposition, type ReviewItemType } from './review-queue'
import type { RuleWinner } from './review-schemas'

export type ReviewDecisionAction =
  | { kind: 'SET_DISPOSITION'; disposition: 'OPEN' | 'DEFERRED' | 'DISMISSED' }
  | { kind: 'CATEGORIZE'; targetCategoryId: string; projectId?: string }

export interface PrepareRow {
  id: string; date: string; amount: string; currency: string
  categoryId: string | null; categoryName: string | null
  projectId: string | null; projectRole: string | null
  assignmentUndecided: boolean; personalLines: number
  locked: boolean; split: boolean; linked: boolean; hasPendingSuggestion: boolean
  accountId: string
}

export interface ReviewPrepareSnapshot {
  reviewId: string
  preparedVersion: string; readVersion: string
  truncated: boolean; warning: string | null
  storedStatus: 'IN_PROGRESS' | 'COMPLETED' | 'COMPLETED_WITH_OPEN_ITEMS'
  liveStatus: 'IN_PROGRESS' | 'COMPLETED' | 'COMPLETED_WITH_OPEN_ITEMS'
  canComplete: boolean; gapCount: number; mismatchCount: number
  decisionCounts: { open: number; deferred: number; dismissed: number; unresolved: number }
  item: {
    itemType: ReviewItemType; itemKey: string; itemVersion: string
    disposition: 'OPEN' | 'DEFERRED' | 'DISMISSED'
    entryCount: number; totalAmount: string; currency: string
    rows: PrepareRow[]
  }
  // Handler-resolved owned targets. Preconditions: CATEGORIZE => category
  // non-null; action.projectId present => project non-null. The helper
  // throws a generic Error (a programming error, never client-visible)
  // if a precondition is violated; masking happens in the handler first.
  targets: {
    category: { id: string; name: string } | null
    project: { projectId: string; name: string; role: 'STANDARD' | 'PERSONAL' | 'SHARED_OVERHEAD' } | null
  }
  businessType: 'personal' | 'freelance' | 'property'
  activeAllocationRowIds: string[]
  closes: { closeId: string; taxYear: number; accountIds: string[]; status: string }[]
  ruleWinners: RuleWinner[] | null
  activeRuleCount: number | null
}

export type BlockerCode =
  | 'TRUNCATED' | 'NO_DISPOSITION_CHANGE' | 'NO_CATEGORY_CHANGE'
  | 'ITEM_TYPE_NOT_CATEGORIZABLE' | 'ENTRY_COUNT_OVER_LIMIT'
  | 'MIXED_CURRENCY' | 'BLOCKED_ROWS'
export type WarningCode = 'RULE_CONFLICTS_PRESENT' | 'RULE_CHECK_DISABLED' | 'RULE_CHECK_SKIPPED_TOO_LARGE'

export interface SimulateBlocker { code: BlockerCode; message: string }
export interface SimulateWarning { code: WarningCode; message: string }
export interface SimulateCounts { open: number; deferred: number; dismissed: number; unresolved: number }

type BlockedRowReason =
  | 'Locked period' | 'Split transaction' | 'Linked transaction' | 'Personal entry'
  | 'Active tax allocation' | 'Review the closed period before changing this assignment.'
export interface SimulateBlockedRow { id: string; reason: BlockedRowReason }

export interface SimulateBeforeCategory {
  categoryId: string | null; categoryName: string | null; count: number
}

export type SimulateAssignment =
  | { mode: 'unchanged' }
  | {
      mode: 'set'; projectId: string; projectName: string
      projectRole: 'STANDARD' | 'PERSONAL' | 'SHARED_OVERHEAD'
      reassignCount: number; pendingSuggestionCount: number
      closeImpact: { closeId: string; taxYear: number }[]
    }

export interface SimulateRuleConflict {
  ruleId: string; ruleName: string; priority: number
  categoryId: string | null; categoryName: string | null
  setsProject: boolean; projectId: string | null; projectName: string | null
  setsPayee: boolean; count: number
  conflictKinds: ('category' | 'project' | 'payee')[]
}

export interface SimulateRuleCheck {
  status: 'checked'
  activeRuleCount: number; evaluatedCount: number; matchedCount: number
  alignedCount: number; conflictCount: number
  conflicts: SimulateRuleConflict[]; conflictsTruncated: boolean
}

interface SimulationTail {
  ready: boolean
  blockers: SimulateBlocker[]
  warnings: SimulateWarning[]
  decisionCountsBefore: SimulateCounts
  decisionCountsAfter: SimulateCounts
  liveStatusBefore: ReviewPrepareSnapshot['liveStatus']
  liveStatusAfter: ReviewPrepareSnapshot['liveStatus']
  canCompleteBefore: boolean
  canCompleteAfter: boolean
  previewHash: string
}

export type SimulateDispositionResult = SimulationTail & {
  action: { kind: 'SET_DISPOSITION'; disposition: 'OPEN' | 'DEFERRED' | 'DISMISSED' }
  before: { disposition: 'OPEN' | 'DEFERRED' | 'DISMISSED' }
  after: { disposition: 'OPEN' | 'DEFERRED' | 'DISMISSED' }
}

export type SimulateCategorizeResult = SimulationTail & {
  action: {
    kind: 'CATEGORIZE'; targetCategoryId: string; targetCategoryName: string
    projectId: string | null; targetProjectName: string | null
  }
  entryCount: number; eligibleCount: number; blockedCount: number; excludedCount: 0
  currency: string; totalAmount: string; eligibleTotalAmount: string
  blockedRows: SimulateBlockedRow[]; blockedRowsTruncated: boolean
  beforeCategories: SimulateBeforeCategory[]
  assignment: SimulateAssignment
  undecidedAssignmentCount: number
  ruleCheck: SimulateRuleCheck | null
}

export type SimulateResult = SimulateDispositionResult | SimulateCategorizeResult

const TRUNCATED_DEFAULT = 'Only the first 10,000 bank records are shown. Narrow the period or accounts.'
const CATEGORIZABLE: readonly ReviewItemType[] = ['CATEGORY_GROUP', 'OUTLIER_TX']

function normalizeCounts(counts: ReviewPrepareSnapshot['decisionCounts']): SimulateCounts {
  return {
    open: counts.open, deferred: counts.deferred, dismissed: counts.dismissed,
    unresolved: counts.open + counts.deferred,
  }
}

/** Move (or, with `to` null, remove) one decision between count buckets. */
function countsAfterMove(
  before: SimulateCounts,
  from: ReviewDisposition,
  to: ReviewDisposition | null,
): SimulateCounts {
  const list: ReviewDisposition[] = [
    ...Array.from({ length: before.open }, () => 'OPEN' as const),
    ...Array.from({ length: before.deferred }, () => 'DEFERRED' as const),
    ...Array.from({ length: before.dismissed }, () => 'DISMISSED' as const),
  ]
  const index = list.indexOf(from)
  if (index >= 0) {
    if (to) list[index] = to
    else list.splice(index, 1)
  }
  return reviewDecisionCounts(list.map(disposition => ({ disposition })))
}

function rowYear(date: string): number {
  return Number(date.slice(0, 4))
}

function closeCovers(close: ReviewPrepareSnapshot['closes'][number], row: PrepareRow): boolean {
  return close.accountIds.includes(row.accountId) && close.taxYear === rowYear(row.date)
}

export function simulateReviewDecision(
  snapshot: ReviewPrepareSnapshot,
  action: Extract<ReviewDecisionAction, { kind: 'SET_DISPOSITION' }>,
): SimulateDispositionResult
export function simulateReviewDecision(
  snapshot: ReviewPrepareSnapshot,
  action: Extract<ReviewDecisionAction, { kind: 'CATEGORIZE' }>,
): SimulateCategorizeResult
export function simulateReviewDecision(
  snapshot: ReviewPrepareSnapshot,
  action: ReviewDecisionAction,
): SimulateResult {
  const item = snapshot.item
  const rows = item.rows
  const blockers: SimulateBlocker[] = []
  const warnings: SimulateWarning[] = []
  const countsBefore = normalizeCounts(snapshot.decisionCounts)

  // 1. Truncation always blocks a ready claim.
  if (snapshot.truncated) {
    blockers.push({ code: 'TRUNCATED', message: snapshot.warning ?? TRUNCATED_DEFAULT })
  }

  const finishTail = (
    countsAfter: SimulateCounts,
    canonical: Record<string, unknown>,
  ): Omit<SimulationTail, 'previewHash'> & { previewHash: string } => {
    const ready = blockers.length === 0
    const liveStatusAfter = ready && snapshot.storedStatus !== 'IN_PROGRESS'
      ? 'IN_PROGRESS' as const
      : snapshot.liveStatus
    return {
      ready,
      blockers,
      warnings,
      decisionCountsBefore: countsBefore,
      decisionCountsAfter: ready ? countsAfter : countsBefore,
      liveStatusBefore: snapshot.liveStatus,
      liveStatusAfter,
      canCompleteBefore: snapshot.canComplete,
      canCompleteAfter: !snapshot.truncated && countsAfter.unresolved === 0 &&
        snapshot.gapCount === 0 && snapshot.mismatchCount === 0,
      previewHash: fingerprint(canonical),
    }
  }

  // 2. SET_DISPOSITION branch: no row eligibility, item-type or rule surface.
  if (action.kind === 'SET_DISPOSITION') {
    if (action.disposition === item.disposition) {
      blockers.push({
        code: 'NO_DISPOSITION_CHANGE',
        message: `This decision is already ${action.disposition}.`,
      })
    }
    const ready = blockers.length === 0
    const countsAfter = ready
      ? countsAfterMove(countsBefore, item.disposition, action.disposition)
      : countsBefore
    const canonical = {
      v: 1,
      policy: 'review-prepare-v1',
      reviewId: snapshot.reviewId,
      ref: { itemType: item.itemType, itemKey: item.itemKey, itemVersion: item.itemVersion },
      preparedVersion: snapshot.preparedVersion,
      readVersion: snapshot.readVersion,
      action: { kind: 'SET_DISPOSITION', disposition: action.disposition },
      rows: rows.map(row => row.id),
      before: { disposition: item.disposition, categories: [] as SimulateBeforeCategory[] },
      after: { disposition: action.disposition },
      countsBefore,
      countsAfter: ready ? countsAfter : countsBefore,
      liveStatusAfter: ready && snapshot.storedStatus !== 'IN_PROGRESS' ? 'IN_PROGRESS' : snapshot.liveStatus,
      eligibleIds: [] as string[],
      blocked: [] as SimulateBlockedRow[],
      ruleCheck: null,
    }
    return {
      action: { kind: 'SET_DISPOSITION', disposition: action.disposition },
      before: { disposition: item.disposition },
      after: { disposition: action.disposition },
      ...finishTail(countsAfter, canonical),
    }
  }

  // CATEGORIZE branch. Target preconditions are handler guarantees.
  const targetCategory = snapshot.targets.category
  if (!targetCategory) {
    throw new Error('simulateReviewDecision: categorize requires a resolved target category')
  }
  const modeSet = action.projectId !== undefined
  let targetProject: NonNullable<ReviewPrepareSnapshot['targets']['project']> | null = null
  if (modeSet) {
    targetProject = snapshot.targets.project
    if (!targetProject || targetProject.projectId !== action.projectId) {
      throw new Error('simulateReviewDecision: categorize with a project requires the resolved target project')
    }
  }

  const categorizable = CATEGORIZABLE.includes(item.itemType)
  const eligibleRows: PrepareRow[] = []
  const blocked: SimulateBlockedRow[] = []

  if (!categorizable) {
    blockers.push({
      code: 'ITEM_TYPE_NOT_CATEGORIZABLE',
      message: 'Choose a category in Backoffice for this type of decision.',
    })
  } else {
    // 3. Row eligibility, first-match reason in previewCategoryGroup order.
    const allocatedIds = new Set(snapshot.activeAllocationRowIds)
    for (const row of rows) {
      const reason: BlockedRowReason | null = row.locked ? 'Locked period'
        : row.split ? 'Split transaction'
        : row.linked ? 'Linked transaction'
        : row.personalLines > 0 ? 'Personal entry'
        : allocatedIds.has(row.id) ? 'Active tax allocation'
        : modeSet && snapshot.closes.some(close => close.status !== 'DRAFT' && closeCovers(close, row))
          ? 'Review the closed period before changing this assignment.'
          : null
      if (reason) blocked.push({ id: row.id, reason })
      else eligibleRows.push(row)
    }
    if (blocked.length) {
      const reasons = [...new Set(blocked.map(row => row.reason))].join(', ')
      blockers.push({
        code: 'BLOCKED_ROWS',
        message: `${blocked.length} of ${item.entryCount} entries cannot be categorized: ${reasons}.`,
      })
    }
    // 4. Whole-item guards.
    if (item.entryCount > 500) {
      blockers.push({
        code: 'ENTRY_COUNT_OVER_LIMIT',
        message: `${item.entryCount} entries exceed the 500-entry limit for categorizing the whole item.`,
      })
    }
    if (rows.some(row => row.currency !== item.currency)) {
      blockers.push({
        code: 'MIXED_CURRENCY',
        message: 'Entries in this decision use more than one currency.',
      })
    }
    if (eligibleRows.length > 0 && eligibleRows.every(row =>
      row.categoryId === targetCategory.id &&
      (!modeSet || row.projectId === targetProject!.projectId))) {
      blockers.push({
        code: 'NO_CATEGORY_CHANGE',
        message: modeSet
          ? 'Every eligible entry is already in this category and project.'
          : 'Every eligible entry is already in this category.',
      })
    }
  }

  const ready = blockers.length === 0

  // 6. Before categories over all item rows, first-appearance order.
  const beforeCategoryMap = new Map<string, SimulateBeforeCategory>()
  for (const row of rows) {
    const key = JSON.stringify([row.categoryId, row.categoryName])
    const existing = beforeCategoryMap.get(key)
    if (existing) existing.count += 1
    else {
      beforeCategoryMap.set(key, {
        categoryId: row.categoryId, categoryName: row.categoryName, count: 1,
      })
    }
  }
  const beforeCategories = [...beforeCategoryMap.values()]

  const assignment: SimulateAssignment = modeSet ? {
    mode: 'set',
    projectId: targetProject!.projectId,
    projectName: targetProject!.name,
    projectRole: targetProject!.role,
    reassignCount: eligibleRows.filter(row =>
      row.projectId != null && row.projectId !== targetProject!.projectId &&
      row.projectRole !== 'UNATTRIBUTED').length,
    pendingSuggestionCount: eligibleRows.filter(row => row.hasPendingSuggestion).length,
    closeImpact: [...new Map(
      snapshot.closes
        .filter(close => close.status === 'DRAFT' && eligibleRows.some(row => closeCovers(close, row)))
        .map(close => [close.closeId, { closeId: close.closeId, taxYear: close.taxYear }]),
    ).values()].sort((a, b) => a.closeId.localeCompare(b.closeId)),
  } : { mode: 'unchanged' }

  const undecidedAssignmentCount = modeSet
    ? 0
    : eligibleRows.filter(row => row.assignmentUndecided).length

  // 5. Rule summary (categorizable types only; conflicts never block).
  let ruleCheck: SimulateRuleCheck | null = null
  const fullConflicts: SimulateRuleConflict[] = []
  if (categorizable) {
    if (snapshot.ruleWinners === null) {
      if (snapshot.truncated) {
        // The TRUNCATED blocker already explains the missing check.
      } else if (item.entryCount > 500) {
        warnings.push({
          code: 'RULE_CHECK_SKIPPED_TOO_LARGE',
          message: `Existing-rule check was skipped because this decision has ${item.entryCount} entries (limit 500).`,
        })
      } else {
        warnings.push({
          code: 'RULE_CHECK_DISABLED',
          message: 'Existing-rule check is unavailable, so a conflicting rule cannot be ruled out.',
        })
      }
    } else {
      const rowIds = new Set(rows.map(row => row.id))
      const matchedIds = new Set<string>()
      const conflictRowIds = new Set<string>()
      for (const winner of snapshot.ruleWinners) {
        const ids = [...new Set(winner.transactionIds.filter(id => rowIds.has(id)))]
        if (!ids.length) continue
        ids.forEach(id => matchedIds.add(id))
        const kinds: SimulateRuleConflict['conflictKinds'] = []
        if ((winner.categoryId ?? null) !== targetCategory.id) kinds.push('category')
        if (modeSet && winner.setsProject && (winner.projectId ?? null) !== targetProject!.projectId) {
          kinds.push('project')
        }
        if (winner.setsPayee) kinds.push('payee')
        if (kinds.length) {
          ids.forEach(id => conflictRowIds.add(id))
          fullConflicts.push({
            ruleId: winner.ruleId, ruleName: winner.ruleName, priority: winner.priority,
            categoryId: winner.categoryId ?? null, categoryName: winner.categoryName ?? null,
            setsProject: winner.setsProject, projectId: winner.projectId ?? null,
            projectName: winner.projectName ?? null, setsPayee: winner.setsPayee,
            count: ids.length, conflictKinds: kinds,
          })
        }
      }
      fullConflicts.sort((a, b) => a.priority - b.priority || a.ruleId.localeCompare(b.ruleId))
      const matchedCount = matchedIds.size
      const conflictCount = conflictRowIds.size
      const conflicts = fullConflicts.slice(0, 50)
      ruleCheck = {
        status: 'checked',
        activeRuleCount: snapshot.activeRuleCount ?? snapshot.ruleWinners.length,
        evaluatedCount: item.entryCount,
        matchedCount,
        alignedCount: matchedCount - conflictCount,
        conflictCount,
        conflicts,
        conflictsTruncated: conflicts.reduce((sum, conflict) => sum + conflict.count, 0) < conflictCount,
      }
      if (conflictCount > 0) {
        const names = conflicts.map(conflict => conflict.ruleName).join(', ')
        warnings.push({
          code: 'RULE_CONFLICTS_PRESENT',
          message: `${conflictCount} of ${matchedCount} matched ${matchedCount === 1 ? 'entry' : 'entries'} ` +
            `would match an existing rule differently (${names}). ` +
            'This preview changes just these entries; future imports may still match the rule.',
        })
      }
    }
  }

  const countsAfter = ready ? countsAfterMove(countsBefore, item.disposition, null) : countsBefore
  const eligibleTotalAmount = eligibleRows
    .reduce((sum, row) => sum.plus(money(row.amount)), money(0))
    .toFixed(2)
  const blockedRows = blocked.slice(0, 50)

  // 7. Hash binds the full (uncapped) blocked and conflict lists.
  const canonical = {
    v: 1,
    policy: 'review-prepare-v1',
    reviewId: snapshot.reviewId,
    ref: { itemType: item.itemType, itemKey: item.itemKey, itemVersion: item.itemVersion },
    preparedVersion: snapshot.preparedVersion,
    readVersion: snapshot.readVersion,
    action: {
      kind: 'CATEGORIZE',
      targetCategoryId: targetCategory.id,
      targetCategoryName: targetCategory.name,
      projectId: modeSet ? targetProject!.projectId : null,
      targetProjectName: modeSet ? targetProject!.name : null,
    },
    rows: rows.map(row => row.id),
    before: { disposition: item.disposition, categories: beforeCategories },
    after: {
      categoryId: targetCategory.id,
      assignmentMode: modeSet ? 'set' : 'unchanged',
      projectId: modeSet ? targetProject!.projectId : null,
    },
    countsBefore,
    countsAfter: ready ? countsAfter : countsBefore,
    liveStatusAfter: ready && snapshot.storedStatus !== 'IN_PROGRESS' ? 'IN_PROGRESS' : snapshot.liveStatus,
    eligibleIds: eligibleRows.map(row => row.id).sort(),
    blocked,
    ruleCheck: ruleCheck ? {
      activeRuleCount: ruleCheck.activeRuleCount,
      matchedCount: ruleCheck.matchedCount,
      alignedCount: ruleCheck.alignedCount,
      conflictCount: ruleCheck.conflictCount,
      conflicts: fullConflicts.map(conflict => ({
        ruleId: conflict.ruleId, count: conflict.count, conflictKinds: conflict.conflictKinds,
      })),
    } : null,
  }

  return {
    action: {
      kind: 'CATEGORIZE',
      targetCategoryId: targetCategory.id,
      targetCategoryName: targetCategory.name,
      projectId: modeSet ? targetProject!.projectId : null,
      targetProjectName: modeSet ? targetProject!.name : null,
    },
    entryCount: item.entryCount,
    eligibleCount: eligibleRows.length,
    blockedCount: blocked.length,
    excludedCount: 0,
    currency: item.currency,
    totalAmount: item.totalAmount,
    eligibleTotalAmount,
    blockedRows,
    blockedRowsTruncated: blocked.length > blockedRows.length,
    beforeCategories,
    assignment,
    undecidedAssignmentCount,
    ruleCheck,
    ...finishTail(countsAfter, canonical),
  }
}
