/**
 * Monthly Review prepare (SDD: sdd-m3-review-prepare) — the read-only
 * `preview_review_decision` handler.
 *
 * One RepeatableRead snapshot per call (15 s timeout, as in the M2 reads):
 * the shared `reviewReadSnapshot`, target resolution, enrichment merged by
 * row ID from `prepareReview` on the same transaction client, an optional
 * winners-only rule check, and the pure `simulateReviewDecision` helper.
 * Row eligibility mirrors `previewCategoryGroup` exactly without calling
 * it (that function throws on truncation and is shaped for explicit ID
 * selections; parity is proven by test). This handler issues no writes.
 */
import type { z } from 'zod/v4'
import { prisma } from '@/lib/prisma'
import { DomainError } from '@/lib/domain/errors'
import { FinanceInputError } from './finance-data'
import { reviewReadSnapshot } from '@/lib/domain/review-service'
import { assignmentUndecided, prepareReview } from '@/lib/domain/review-grouping'
import { resolveTarget } from '@/lib/domain/broad-batch'
import { checkReviewRules } from '@/lib/domain/review-rules'
import { reviewRulesEnabled } from '@/lib/domain/review-pilot'
import { getUserBusinessType } from '@/lib/business-type'
import { isBusiness } from '@/lib/assignments'
import { simulateReviewDecision, type PrepareRow, type ReviewPrepareSnapshot } from '@/lib/domain/review-prepare'
import { reviewHandoff } from './review-handoff'
import type { previewReviewDecisionSchema } from './review-prepare-schemas'

function asFinanceError(cause: unknown): Error {
  if (cause instanceof FinanceInputError) return cause
  if (cause instanceof DomainError) return new FinanceInputError(cause.message)
  return cause as Error
}

export async function previewReviewDecisionTool(
  userId: string,
  input: z.output<typeof previewReviewDecisionSchema>,
) {
  try {
    const evaluatedAt = new Date().toISOString()
    return await prisma.$transaction(async tx => {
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
        // Disposition has no row eligibility or rule surface (mirroring
        // setReviewItem); enrichment fields below are inert on this branch.
        const businessType = await getUserBusinessType(userId, tx)
        if (!businessType) {
          throw new DomainError('Choose how you use Backoffice before starting review.')
        }
        const rows: PrepareRow[] = snapItem.rows.map(row => ({
          id: row.id,
          date: row.date,
          amount: row.amount,
          currency: row.currency,
          categoryId: null,
          categoryName: row.category,
          projectId: null,
          projectRole: null,
          assignmentUndecided: false,
          personalLines: 0,
          locked: row.locked,
          split: row.split,
          linked: row.linked,
          hasPendingSuggestion: false,
          accountId: row.accountId,
        }))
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
          businessType,
          activeAllocationRowIds: [],
          closes: [],
          ruleWinners: null,
          activeRuleCount: null,
        }
        const result = simulateReviewDecision(prepareSnapshot, action)
        return { ...view, ...result, item: decision }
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

      // Enrichment on the same transaction client, merged by row ID.
      const prepared = await prepareReview(tx, userId, input.reviewId)
      const recordsById = new Map(prepared.rows.map(record => [record.id, record]))
      const domainItem = [...prepared.queue.groups, ...prepared.queue.exceptions, ...prepared.queue.undecided]
        .find(candidate => candidate.itemType === input.itemType && candidate.itemKey === input.itemKey)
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
      return { ...view, ...result, item: decision }
    }, { isolationLevel: 'RepeatableRead', timeout: 15_000 })
  } catch (cause) {
    throw asFinanceError(cause)
  }
}
