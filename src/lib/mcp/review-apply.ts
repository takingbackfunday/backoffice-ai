/**
 * Monthly Review act (SDD: sdd-m4-review-act) — MCP handlers for
 * `request_review_confirmation` and `apply_review_decision`.
 *
 * Both handlers fail closed before any database work: the H+R+P+A gate is
 * rechecked first, then the Clerk-verified OAuth client id is taken from the
 * registrar-built `ToolContext` (`requireVerifiedOAuthClientId` — never the
 * self-declared `clientInfo`). All confirmation binding, transaction and
 * receipt logic lives in `domain/review-apply.ts`; this module supplies the
 * enriched snapshot builder adapter (`buildReviewApplySnapshot`) that the
 * domain consumes. The builder mirrors the M3 preview handler's enrichment
 * (same snapshot, target resolution, rules and pure simulation) but always
 * enriches rows — including for `SET_DISPOSITION` — and additionally returns
 * the parallel per-row version facts (`updatedAt`/`splitRevision` merged by
 * row ID from `prepareReview` records) that the `review-apply-v1` binding
 * hash consumes. Request handoffs carry `&confirm={confirmationId}` so the
 * owner lands on the approval card; the id locates a PENDING row and
 * authorizes nothing by itself.
 */
import type { z } from 'zod/v4'
import { prisma } from '@/lib/prisma'
import { DomainError } from '@/lib/domain/errors'
import { FinanceInputError } from './finance-data'
import { reviewReadSnapshot } from '@/lib/domain/review-service'
import { assignmentUndecided, prepareReview } from '@/lib/domain/review-grouping'
import { resolveTarget } from '@/lib/domain/broad-batch'
import { checkReviewRules } from '@/lib/domain/review-rules'
import { reviewPilotEnabled, reviewRulesEnabled } from '@/lib/domain/review-pilot'
import { reviewPath } from '@/lib/domain/review-links'
import { getUserBusinessType } from '@/lib/business-type'
import { isBusiness } from '@/lib/assignments'
import {
  simulateReviewDecision, type PrepareRow, type ReviewPrepareSnapshot,
} from '@/lib/domain/review-prepare'
import {
  applyReviewDecision as applyReviewDecisionDomain,
  requestReviewConfirmation as requestReviewConfirmationDomain,
  type ReviewApplyBuild,
  type ReviewApplyDecisionInput,
} from '@/lib/domain/review-apply'
import type { Tx } from '@/lib/domain/scope'
import { reviewHandoff } from './review-handoff'
import { withAppUrl } from './app-url'
import { requireVerifiedOAuthClientId, type ToolContext } from './tool-context'
import type { applyReviewDecisionSchema, requestReviewConfirmationSchema } from './review-apply-schemas'

const DISABLED_MESSAGE = 'Monthly Review apply is disabled.'

/**
 * The registration predicate, rechecked per call (SDD §1/§2): A requires
 * H, R and P. Toggling any switch off makes direct handler calls fail here
 * before any read, replay lookup or write.
 */
export function mcpReviewApplyEnabled() {
  return process.env.MCP_REVIEW_HANDOFF_ENABLED === '1' &&
    process.env.MCP_REVIEW_READS_ENABLED === '1' &&
    process.env.MCP_REVIEW_PREPARE_ENABLED === '1' &&
    process.env.MCP_REVIEW_APPLY_ENABLED === '1'
}

function requireActEnabled() {
  if (!mcpReviewApplyEnabled()) throw new FinanceInputError(DISABLED_MESSAGE)
}

function asFinanceError(cause: unknown): Error {
  if (cause instanceof FinanceInputError) return cause
  if (cause instanceof DomainError) return new FinanceInputError(cause.message)
  return cause as Error
}

type PreparedReview = Awaited<ReturnType<typeof prepareReview>>
type SnapshotItem = Awaited<ReturnType<typeof reviewReadSnapshot>>['items'][number]

function recordUpdatedAt(record: PreparedReview['rows'][number] | undefined, fallback: string) {
  const updatedAt = record?.updatedAt as unknown
  if (updatedAt instanceof Date) return updatedAt.toISOString()
  if (typeof updatedAt === 'string' && updatedAt) return updatedAt
  return fallback
}

/**
 * Merge `prepareReview` records onto the snapshot rows by ID (snapshot order:
 * date, then ID), producing the enriched pure-helper rows plus the parallel
 * binding row facts. Facts absent from the prepared records fall back to the
 * snapshot row's own version/category fields, exactly as the M3 preview did.
 */
function enrichRows(snapItem: SnapshotItem, prepared: PreparedReview) {
  const recordsById = new Map(prepared.rows.map(record => [record.id, record]))
  const domainItem = [...prepared.queue.groups, ...prepared.queue.exceptions, ...prepared.queue.undecided]
    .find(candidate => candidate.itemType === snapItem.itemType && candidate.itemKey === snapItem.itemKey)
  const displayById = new Map((domainItem?.rows ?? []).map(row => [row.id, row]))
  const rows: PrepareRow[] = snapItem.rows.map(row => {
    const record = recordsById.get(row.id)
    const display = displayById.get(row.id)
    return {
      id: row.id,
      date: row.date,
      amount: row.amount,
      currency: row.currency,
      categoryId: record?.categoryId ?? null,
      categoryName: record?.categoryRef?.name ?? record?.category ?? row.category,
      projectId: record?.projectId ?? null,
      projectRole: record?.project?.accountingRole ?? null,
      assignmentUndecided: record ? assignmentUndecided(record, prepared.businessType) : false,
      personalLines: display?.personalLines ?? 0,
      locked: row.locked,
      split: row.split,
      linked: row.linked,
      hasPendingSuggestion: record ? record.invoicePaymentSuggestions.length > 0 : false,
      accountId: record?.accountId ?? row.accountId,
    }
  })
  const rowFacts = snapItem.rows.map((row, index) => {
    const record = recordsById.get(row.id)
    const enriched = rows[index]
    const splitRevision = record?.splitRevision as unknown
    return {
      id: row.id,
      updatedAt: recordUpdatedAt(record, row.version.updatedAt),
      splitRevision: typeof splitRevision === 'number' ? splitRevision : row.version.splitRevision,
      amount: row.amount,
      currency: row.currency,
      categoryId: enriched.categoryId,
      projectId: enriched.projectId,
      accountId: enriched.accountId,
      locked: row.locked,
      split: row.split,
      linked: row.linked,
      personalLines: enriched.personalLines,
    }
  })
  return { rows, rowFacts }
}

/**
 * Snapshot builder adapter for the domain act service: one enriched build on
 * the caller's transaction (the domain owns the serializable transaction).
 * Masking and staleness mirror M3 exactly — foreign review/item/category/
 * project → `Record not found.`; stale `itemVersion` → the M3 stale message.
 */
export async function buildReviewApplySnapshot(
  tx: Tx, userId: string, input: ReviewApplyDecisionInput,
): Promise<ReviewApplyBuild> {
  const evaluatedAt = new Date().toISOString()
  const snapshot = await reviewReadSnapshot(tx, userId, input.reviewId, evaluatedAt)
  const snapItem = snapshot.items.find(
    candidate => candidate.itemType === input.itemType && candidate.itemKey === input.itemKey,
  )
  if (!snapItem) throw new FinanceInputError('Record not found.')
  if (snapItem.itemVersion !== input.itemVersion) {
    throw new FinanceInputError('This decision changed. Call list_review_items again.')
  }
  const view = {
    reviewId: snapshot.reviewId,
    preparedVersion: snapshot.preparedVersion,
    readVersion: snapshot.readVersion,
    evaluatedAt: snapshot.evaluatedAt,
    truncated: snapshot.truncated,
    warning: snapshot.warning,
  }
  const decision = {
    itemType: snapItem.itemType,
    itemKey: snapItem.itemKey,
    itemVersion: snapItem.itemVersion,
    label: snapItem.label,
    reason: snapItem.reason,
    disposition: snapItem.disposition,
    entryCount: snapItem.entryCount,
    totalAmount: snapItem.totalAmount,
    currency: snapItem.currency,
    handoff: reviewHandoff(snapshot.reviewId, snapItem.itemKey),
  }
  const action = input.action

  if (action.kind === 'SET_DISPOSITION') {
    // Always enriched (unlike the M3 preview shortcut): the binding needs
    // every row's real category/project/version even though disposition
    // eligibility ignores them.
    const prepared = await prepareReview(tx, userId, input.reviewId)
    const { rows, rowFacts } = enrichRows(snapItem, prepared)
    const prepareSnapshot: ReviewPrepareSnapshot = {
      reviewId: snapshot.reviewId,
      preparedVersion: snapshot.preparedVersion,
      readVersion: snapshot.readVersion,
      truncated: snapshot.truncated,
      warning: snapshot.warning,
      storedStatus: snapshot.storedStatus,
      liveStatus: snapshot.liveStatus,
      canComplete: snapshot.canComplete,
      gapCount: snapshot.gapCount,
      mismatchCount: snapshot.mismatchCount,
      decisionCounts: snapshot.decisionCounts,
      item: {
        itemType: snapItem.itemType,
        itemKey: snapItem.itemKey,
        itemVersion: snapItem.itemVersion,
        disposition: snapItem.disposition,
        entryCount: snapItem.entryCount,
        totalAmount: snapItem.totalAmount,
        currency: snapItem.currency,
        rows,
      },
      targets: { category: null, project: null },
      businessType: prepared.businessType,
      activeAllocationRowIds: [],
      closes: [],
      ruleWinners: null,
      activeRuleCount: null,
    }
    const result = simulateReviewDecision(prepareSnapshot, action)
    return { view, item: decision, snapshot: prepareSnapshot, result, rowFacts }
  }

  // CATEGORIZE: resolve owned targets before any enrichment query, so a
  // foreign or ineligible target never reaches the pure helper.
  const category = await tx.category.findFirst({
    where: { id: action.targetCategoryId, userId },
    select: { id: true, name: true },
  })
  if (!category) throw new FinanceInputError('Record not found.')
  const businessTypeEarly = await getUserBusinessType(userId, tx)
  if (!businessTypeEarly) {
    throw new DomainError('Choose how you use Backoffice before starting review.')
  }
  let targetProject: ReviewPrepareSnapshot['targets']['project'] = null
  if (action.projectId !== undefined) {
    if (!isBusiness(businessTypeEarly)) {
      throw new FinanceInputError('Only property and freelance accounts can assign a project with a category.')
    }
    const target = await resolveTarget(tx, userId, businessTypeEarly, action.projectId)
    targetProject = {
      projectId: target.projectId!,
      name: target.name,
      role: target.role as 'STANDARD' | 'PERSONAL' | 'SHARED_OVERHEAD',
    }
  }

  const prepared = await prepareReview(tx, userId, input.reviewId)
  const { rows, rowFacts } = enrichRows(snapItem, prepared)
  const allocations = await tx.allocationSet.findMany({
    where: { userId, transactionId: { in: rows.map(row => row.id) }, isActive: true },
    select: { transactionId: true },
  })
  const allCloses = await tx.taxClose.findMany({
    where: { userId },
    select: { id: true, taxYear: true, accountIds: true, status: true },
  })
  const closes = allCloses
    .filter(close => rows.some(row =>
      close.accountIds.includes(row.accountId) && close.taxYear === Number(row.date.slice(0, 4))))
    .map(close => ({
      closeId: close.id, taxYear: close.taxYear, accountIds: close.accountIds, status: close.status,
    }))

  // Winners-only rule check; never called for ineligible, truncated or
  // over-limit items, and never when rules are disabled.
  let ruleWinners: ReviewPrepareSnapshot['ruleWinners'] = null
  let activeRuleCount: number | null = null
  const categorizable = input.itemType === 'CATEGORY_GROUP' || input.itemType === 'OUTLIER_TX'
  if (reviewRulesEnabled() && categorizable && !snapshot.truncated &&
      snapItem.entryCount >= 1 && snapItem.entryCount <= 500) {
    const check = await checkReviewRules(tx, userId, input.reviewId, rows.map(row => row.id))
    ruleWinners = check.winners
    activeRuleCount = check.activeRuleCount
  }

  const prepareSnapshot: ReviewPrepareSnapshot = {
    reviewId: snapshot.reviewId,
    preparedVersion: snapshot.preparedVersion,
    readVersion: snapshot.readVersion,
    truncated: snapshot.truncated,
    warning: snapshot.warning,
    storedStatus: snapshot.storedStatus,
    liveStatus: snapshot.liveStatus,
    canComplete: snapshot.canComplete,
    gapCount: snapshot.gapCount,
    mismatchCount: snapshot.mismatchCount,
    decisionCounts: snapshot.decisionCounts,
    item: {
      itemType: snapItem.itemType,
      itemKey: snapItem.itemKey,
      itemVersion: snapItem.itemVersion,
      disposition: snapItem.disposition,
      entryCount: snapItem.entryCount,
      totalAmount: snapItem.totalAmount,
      currency: snapItem.currency,
      rows,
    },
    targets: { category: { id: category.id, name: category.name }, project: targetProject },
    businessType: prepared.businessType,
    activeAllocationRowIds: allocations.map(allocation => allocation.transactionId),
    closes,
    ruleWinners,
    activeRuleCount,
  }
  const result = simulateReviewDecision(prepareSnapshot, action)
  return { view, item: decision, snapshot: prepareSnapshot, result, rowFacts }
}

/** Request handoff: the plain M3 decision link plus `&confirm={id}` (encoded
 * keys) so the owner lands on the approval card. Carries no action, target,
 * hash or consent — the id only locates a PENDING row. */
function confirmationHandoff(reviewId: string, itemKey: string, confirmationId: string) {
  if (!reviewPilotEnabled()) {
    return { available: false as const, reason: 'Monthly Review is disabled in Backoffice.' }
  }
  const base = reviewPath(reviewId, itemKey)
  const separator = base.includes('?') ? '&' : '?'
  const path = `${base}${separator}confirm=${encodeURIComponent(confirmationId)}`
  const appUrl = withAppUrl(path)
  return { available: true as const, reviewPath: path, ...(appUrl ? { appUrl } : {}) }
}

export async function requestReviewConfirmationTool(
  userId: string,
  input: z.output<typeof requestReviewConfirmationSchema>,
  toolContext: ToolContext,
) {
  try {
    requireActEnabled()
    const oauthClientId = requireVerifiedOAuthClientId(toolContext)
    const created = await requestReviewConfirmationDomain(prisma, userId, input, {
      oauthClientId,
      clientName: toolContext.clientName ?? null,
      buildSnapshot: buildReviewApplySnapshot,
      applyEnabled: true,
    })
    const { view, item, result, confirmation } = created
    return {
      ...view,
      ...result,
      item: {
        ...item,
        handoff: confirmationHandoff(view.reviewId, item.itemKey, confirmation.confirmationId),
      },
      confirmation,
    }
  } catch (cause) {
    throw asFinanceError(cause)
  }
}

export async function applyReviewDecisionTool(
  userId: string,
  input: z.output<typeof applyReviewDecisionSchema>,
  toolContext: ToolContext,
) {
  try {
    requireActEnabled()
    const oauthClientId = requireVerifiedOAuthClientId(toolContext)
    return await applyReviewDecisionDomain(prisma, userId, input, {
      oauthClientId,
      clientName: toolContext.clientName ?? null,
      buildSnapshot: buildReviewApplySnapshot,
      applyEnabled: true,
    })
  } catch (cause) {
    throw asFinanceError(cause)
  }
}
