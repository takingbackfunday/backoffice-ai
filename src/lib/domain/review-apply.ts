/**
 * Monthly Review act (SDD: sdd-m4-review-act) — domain service for the
 * attended-approval round trip.
 *
 * A confirmation is a persisted, server-verifiable artifact: at request time
 * the caller (the MCP handler) supplies a freshly built enriched prepare
 * snapshot plus its simulation via `buildSnapshot`; this module binds the
 * resolved targets and every row's version facts into `review-apply-v1`,
 * stores a PENDING row (10-minute expiry), and later revalidates the exact
 * same facts at approval and at apply. Apply runs in one serializable
 * transaction: idempotency replay -> confirmation row lock -> period gate ->
 * rebuild/re-simulate/binding compare -> consume -> the web domain Tx cores
 * (`setReviewItemTx` / `commitCategoryGroupTx`, never with `offerRule`) ->
 * `createReceiptTx`, with the confirmation's `receiptId` bound in the same
 * commit. The binding hash is unkeyed and server-recomputed; possession of a
 * confirmation id alone authorizes nothing.
 */
import type { Prisma, PrismaClient, ReviewConfirmation } from '@/generated/prisma/client'
import { acquirePeriodLockGate } from '@/lib/period-locks/guard'
import { commitCategoryGroupTx, previewCategoryGroup } from './category-batch'
import { DomainError, missing } from './errors'
import type {
  ReviewDecisionAction, ReviewPrepareSnapshot, SimulateCategorizeResult,
  SimulateDispositionResult, SimulateResult,
} from './review-prepare'
import { reviewPilotEnabled } from './review-pilot'
import type { ReviewItemType } from './review-queue'
import { createReceiptTx, serializable, type Change } from './receipts'
import { fingerprint, type Tx } from './scope'
import { setReviewItemTx } from './review-service'

export const REVIEW_CONFIRMATION_TTL_MS = 10 * 60 * 1000
export const REVIEW_APPLY_POLICY = 'review-apply-v1'
export const REVIEW_APPLY_REQUEST_POLICY = 'review-apply-request-v1'

const CHANGED_SINCE_APPROVED = 'This decision changed since you approved it. Preview and request it again.'
const EXPIRED_MESSAGE = 'This confirmation expired. Preview and request it again.'
const DECLINED_MESSAGE = 'This confirmation was declined in Backoffice.'
const USED_MESSAGE = 'This confirmation has already been used.'
const NOT_APPROVED_MESSAGE = 'This confirmation has not been approved in Backoffice.'
const OTHER_CLIENT_MESSAGE = 'This confirmation was issued to a different client. Request it again from this client.'
const MISMATCH_MESSAGE = 'This confirmation does not match the requested change. Preview and request it again.'
const KEY_CONFLICT_MESSAGE = 'This idempotency key was already used for a different change.'
const DISABLED_MESSAGE = 'Monthly Review apply is disabled.'
const PILOT_MESSAGE = 'Backoffice Monthly Review approval is unavailable.'
const UNVERIFIED_CLIENT_MESSAGE = 'Could not verify the connecting client. Reconnect and try again.'

const json = (value: unknown): Prisma.InputJsonValue => JSON.parse(JSON.stringify(value))

export function reviewApplyEnabled() {
  return process.env.MCP_REVIEW_APPLY_ENABLED === '1'
}

// ── Shared shapes ───────────────────────────────────────────────────────────

export interface ReviewApplyDecisionInput {
  reviewId: string
  itemType: ReviewItemType
  itemKey: string
  itemVersion: string
  action: ReviewDecisionAction
}

export interface ReviewApplyRowFact {
  id: string
  updatedAt: string
  splitRevision: number
  amount: string
  currency: string
  categoryId: string | null
  projectId: string | null
  accountId: string
  locked: boolean
  split: boolean
  linked: boolean
  personalLines: number
}

export interface ReviewApplyView {
  reviewId: string
  preparedVersion: string
  readVersion: string
  evaluatedAt: string
  truncated: boolean
  warning: string | null
}

export interface ReviewApplyItem {
  itemType: ReviewItemType
  itemKey: string
  itemVersion: string
  label: string
  reason: string
  disposition: 'OPEN' | 'DEFERRED' | 'DISMISSED'
  entryCount: number
  totalAmount: string
  currency: string
  handoff: {
    available: boolean
    reviewPath?: string
    appUrl?: string
    reason?: string
  }
}

/** One enriched prepare build on a caller transaction: the M3 snapshot and
 * simulation plus the parallel per-row version facts the binding consumes.
 * The MCP handler adapts its `buildReviewPrepareSnapshot` extraction to this
 * shape; the domain never imports the MCP layer. */
export interface ReviewApplyBuild {
  view: ReviewApplyView
  item: ReviewApplyItem
  snapshot: ReviewPrepareSnapshot
  result: SimulateResult
  rowFacts: ReviewApplyRowFact[]
}

export type ReviewApplySnapshotBuilder = (
  tx: Tx, userId: string, input: ReviewApplyDecisionInput,
) => Promise<ReviewApplyBuild>

export interface ReviewApplyOptions {
  oauthClientId?: string
  clientName?: string | null
  buildSnapshot: ReviewApplySnapshotBuilder
  now?: Date
  applyEnabled?: boolean
  pilotEnabled?: boolean
}

// ── Binding + request hashes (pure) ─────────────────────────────────────────

export interface ReviewApplyBindingInput {
  userId: string
  oauthClientId: string
  snapshot: ReviewPrepareSnapshot
  result: SimulateResult
  rowFacts: ReviewApplyRowFact[]
}

function isCategorizeResult(result: SimulateResult): result is SimulateCategorizeResult {
  return result.action.kind === 'CATEGORIZE'
}

function ruleCheckSummary(result: SimulateResult) {
  if (!isCategorizeResult(result) || !result.ruleCheck) return null
  return {
    activeRuleCount: result.ruleCheck.activeRuleCount,
    matchedCount: result.ruleCheck.matchedCount,
    alignedCount: result.ruleCheck.alignedCount,
    conflictCount: result.ruleCheck.conflictCount,
    conflicts: result.ruleCheck.conflicts.map(conflict => ({
      ruleId: conflict.ruleId, count: conflict.count, conflictKinds: conflict.conflictKinds,
    })),
  }
}

/** The `review-apply-v1` confirmation binding: owner, verified OAuth client,
 * review + Ref, the server-recomputed M3 preview hash, the resolved action
 * (target ids and names, or the disposition), every row's version/category/
 * project/account/flag facts in snapshot order, before/after counts and live
 * statuses, `canCompleteAfter`, business type, and the rule summary. */
export function computeReviewApplyBindingHash(input: ReviewApplyBindingInput): string {
  const { snapshot, result } = input
  return fingerprint({
    v: 1,
    policy: REVIEW_APPLY_POLICY,
    userId: input.userId,
    oauthClientId: input.oauthClientId,
    reviewId: snapshot.reviewId,
    ref: {
      itemType: snapshot.item.itemType,
      itemKey: snapshot.item.itemKey,
      itemVersion: snapshot.item.itemVersion,
    },
    preparedVersion: snapshot.preparedVersion,
    readVersion: snapshot.readVersion,
    previewHash: result.previewHash,
    action: result.action,
    rows: input.rowFacts.map(row => ({
      id: row.id, updatedAt: row.updatedAt, splitRevision: row.splitRevision,
      amount: row.amount, currency: row.currency, categoryId: row.categoryId,
      projectId: row.projectId, accountId: row.accountId, locked: row.locked,
      split: row.split, linked: row.linked, personalLines: row.personalLines,
    })),
    countsBefore: result.decisionCountsBefore,
    countsAfter: result.decisionCountsAfter,
    liveStatusBefore: result.liveStatusBefore,
    liveStatusAfter: result.liveStatusAfter,
    canCompleteAfter: result.canCompleteAfter,
    businessType: snapshot.businessType,
    truncated: false,
    ruleCheck: ruleCheckSummary(result),
  })
}

function normalisedRequestAction(action: ReviewDecisionAction) {
  if (action.kind === 'SET_DISPOSITION') {
    return { kind: 'SET_DISPOSITION', disposition: action.disposition }
  }
  return {
    kind: 'CATEGORIZE',
    targetCategoryId: action.targetCategoryId,
    projectId: action.projectId !== undefined
      ? { mode: 'set', projectId: action.projectId }
      : { mode: 'unchanged' },
  }
}

/** The idempotency request hash (`review-apply-request-v1`): identical
 * logical inputs hash identically regardless of caller key order, and the
 * confirmation id and verified client are bound alongside the change. */
export function computeReviewApplyRequestHash(input: {
  userId: string
  oauthClientId: string
  reviewId: string
  itemType: ReviewItemType
  itemKey: string
  itemVersion: string
  action: ReviewDecisionAction
  confirmationId: string
}): string {
  return fingerprint({
    v: 1,
    policy: REVIEW_APPLY_REQUEST_POLICY,
    userId: input.userId,
    oauthClientId: input.oauthClientId,
    reviewId: input.reviewId,
    ref: { itemType: input.itemType, itemKey: input.itemKey, itemVersion: input.itemVersion },
    action: normalisedRequestAction(input.action),
    confirmationId: input.confirmationId,
  })
}

/** Display/audit facts stored on the confirmation for the approval card.
 * Approval and apply never trust this — they recompute and compare hashes. */
export function buildReviewConfirmationBoundState(build: ReviewApplyBuild) {
  const { snapshot, result } = build
  const categorize = isCategorizeResult(result) ? result : null
  return {
    action: result.action,
    ...(categorize
      ? { beforeCategories: categorize.beforeCategories, assignment: categorize.assignment }
      : {
        before: (result as SimulateDispositionResult).before,
        after: (result as SimulateDispositionResult).after,
      }),
    entryCount: snapshot.item.entryCount,
    currency: snapshot.item.currency,
    totalAmount: snapshot.item.totalAmount,
    countsBefore: result.decisionCountsBefore,
    countsAfter: result.decisionCountsAfter,
    liveStatusBefore: result.liveStatusBefore,
    liveStatusAfter: result.liveStatusAfter,
    canCompleteAfter: result.canCompleteAfter,
    warnings: result.warnings,
    ruleCheck: categorize ? categorize.ruleCheck : null,
    undecidedAssignmentCount: categorize ? categorize.undecidedAssignmentCount : null,
    rowFacts: build.rowFacts,
  }
}

// ── Confirmation predicates (pure) ──────────────────────────────────────────

/**
 * Why a stored confirmation cannot be consumed at `now` by this client, in
 * the SDD step order (rejected, consumed, expired, pending, other client);
 * `null` means an APPROVED, unexpired confirmation for this client.
 */
export function reviewConfirmationApplyRefusal(
  confirmation: Pick<ReviewConfirmation, 'status' | 'expiresAt' | 'clientId'>,
  oauthClientId: string,
  now: Date,
): string | null {
  if (confirmation.status === 'REJECTED') return DECLINED_MESSAGE
  if (confirmation.status === 'CONSUMED') return USED_MESSAGE
  if (confirmation.status === 'EXPIRED' || confirmation.expiresAt.getTime() <= now.getTime()) {
    return EXPIRED_MESSAGE
  }
  if (confirmation.status === 'PENDING') return NOT_APPROVED_MESSAGE
  if (confirmation.clientId !== oauthClientId) return OTHER_CLIENT_MESSAGE
  return null
}

function confirmationMatchesInput(confirmation: ReviewConfirmation, input: ReviewApplyDecisionInput): boolean {
  if (confirmation.reviewId !== input.reviewId || confirmation.itemType !== input.itemType ||
    confirmation.itemKey !== input.itemKey || confirmation.itemVersion !== input.itemVersion) {
    return false
  }
  const { action } = input
  if (action.kind === 'SET_DISPOSITION') {
    return confirmation.actionKind === 'SET_DISPOSITION' && confirmation.disposition === action.disposition
  }
  return confirmation.actionKind === 'CATEGORIZE' &&
    confirmation.targetCategoryId === action.targetCategoryId &&
    (confirmation.projectId ?? undefined) === action.projectId
}

function storedAction(confirmation: ReviewConfirmation): ReviewDecisionAction | null {
  if (confirmation.actionKind === 'SET_DISPOSITION') {
    return confirmation.disposition === 'OPEN' || confirmation.disposition === 'DEFERRED' ||
      confirmation.disposition === 'DISMISSED'
      ? { kind: 'SET_DISPOSITION', disposition: confirmation.disposition }
      : null
  }
  if (confirmation.actionKind === 'CATEGORIZE' && confirmation.targetCategoryId) {
    return {
      kind: 'CATEGORIZE',
      targetCategoryId: confirmation.targetCategoryId,
      ...(confirmation.projectId ? { projectId: confirmation.projectId } : {}),
    }
  }
  return null
}

// ── Shared helpers ──────────────────────────────────────────────────────────

function requireApplyEnabled(opts: ReviewApplyOptions) {
  if (!(opts.applyEnabled ?? reviewApplyEnabled())) throw new DomainError(DISABLED_MESSAGE)
}

function requirePilot(opts: ReviewApplyOptions) {
  if (!(opts.pilotEnabled ?? reviewPilotEnabled())) throw new DomainError(PILOT_MESSAGE)
}

function requireOauthClientId(opts: ReviewApplyOptions): string {
  const clientId = opts.oauthClientId?.trim()
  if (!clientId) throw new DomainError(UNVERIFIED_CLIENT_MESSAGE)
  return clientId
}

async function lockConfirmationRow(tx: Tx, userId: string, confirmationId: string) {
  const locked = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM "ReviewConfirmation" WHERE id = ${confirmationId} AND "userId" = ${userId} FOR UPDATE`
  if (!locked.length) throw missing()
  const confirmation = await tx.reviewConfirmation.findFirst({ where: { id: confirmationId, userId } })
  if (!confirmation) throw missing()
  return confirmation
}

function requireReady(build: ReviewApplyBuild) {
  if (!build.result.ready) {
    throw new DomainError(build.result.blockers[0]?.message ?? CHANGED_SINCE_APPROVED)
  }
}

function requireBinding(build: ReviewApplyBuild, userId: string, oauthClientId: string, confirmation: ReviewConfirmation) {
  const bindingHash = computeReviewApplyBindingHash({
    userId, oauthClientId, snapshot: build.snapshot, result: build.result, rowFacts: build.rowFacts,
  })
  if (bindingHash !== confirmation.bindingHash || build.result.previewHash !== confirmation.previewHash) {
    throw new DomainError(CHANGED_SINCE_APPROVED)
  }
}

// ── Request ─────────────────────────────────────────────────────────────────

export async function requestReviewConfirmation(
  db: PrismaClient, userId: string, input: ReviewApplyDecisionInput, opts: ReviewApplyOptions,
) {
  requireApplyEnabled(opts)
  const oauthClientId = requireOauthClientId(opts)
  requirePilot(opts)
  const now = opts.now ?? new Date()
  return serializable(db, async tx => {
    const build = await opts.buildSnapshot(tx, userId, input)
    requireReady(build)
    const bindingHash = computeReviewApplyBindingHash({
      userId, oauthClientId, snapshot: build.snapshot, result: build.result, rowFacts: build.rowFacts,
    })
    const { action } = input
    const confirmation = await tx.reviewConfirmation.create({ data: {
      userId,
      reviewId: input.reviewId,
      clientId: oauthClientId,
      clientName: opts.clientName ?? null,
      status: 'PENDING',
      itemType: input.itemType,
      itemKey: input.itemKey,
      itemVersion: input.itemVersion,
      actionKind: action.kind,
      disposition: action.kind === 'SET_DISPOSITION' ? action.disposition : null,
      targetCategoryId: action.kind === 'CATEGORIZE' ? action.targetCategoryId : null,
      projectId: action.kind === 'CATEGORIZE' && action.projectId !== undefined ? action.projectId : null,
      bindingHash,
      previewHash: build.result.previewHash,
      boundState: json(buildReviewConfirmationBoundState(build)),
      expiresAt: new Date(now.getTime() + REVIEW_CONFIRMATION_TTL_MS),
    } })
    return {
      ...build,
      confirmation: {
        confirmationId: confirmation.id,
        status: 'PENDING' as const,
        expiresAt: confirmation.expiresAt.toISOString(),
      },
    }
  })
}

// ── Attended approval (app) ─────────────────────────────────────────────────

export async function approveReviewConfirmation(
  db: PrismaClient, userId: string, confirmationId: string, opts: ReviewApplyOptions,
) {
  requireApplyEnabled(opts)
  requirePilot(opts)
  const now = opts.now ?? new Date()
  return serializable(db, async tx => {
    const confirmation = await lockConfirmationRow(tx, userId, confirmationId)
    if (confirmation.status === 'APPROVED') throw new DomainError('This confirmation has already been approved.')
    if (confirmation.status === 'REJECTED') throw new DomainError(DECLINED_MESSAGE)
    if (confirmation.status === 'CONSUMED') throw new DomainError(USED_MESSAGE)
    if (confirmation.status === 'EXPIRED' || confirmation.expiresAt.getTime() <= now.getTime()) {
      throw new DomainError(EXPIRED_MESSAGE)
    }
    const action = storedAction(confirmation)
    if (!action) throw new DomainError(CHANGED_SINCE_APPROVED)
    const build = await opts.buildSnapshot(tx, userId, {
      reviewId: confirmation.reviewId,
      itemType: confirmation.itemType as ReviewItemType,
      itemKey: confirmation.itemKey,
      itemVersion: confirmation.itemVersion,
      action,
    })
    requireReady(build)
    requireBinding(build, userId, confirmation.clientId, confirmation)
    return tx.reviewConfirmation.update({
      where: { id: confirmation.id, userId },
      data: { status: 'APPROVED', approvedAt: now },
    })
  })
}

export async function rejectReviewConfirmation(
  db: PrismaClient, userId: string, confirmationId: string, opts?: { now?: Date },
) {
  void opts
  return serializable(db, async tx => {
    const confirmation = await lockConfirmationRow(tx, userId, confirmationId)
    if (confirmation.status === 'CONSUMED') throw new DomainError(USED_MESSAGE)
    if (confirmation.status === 'REJECTED' || confirmation.status === 'EXPIRED') return confirmation
    return tx.reviewConfirmation.update({
      where: { id: confirmation.id, userId },
      data: { status: 'REJECTED' },
    })
  })
}

// ── Apply ───────────────────────────────────────────────────────────────────

export interface ReviewApplyReceiptBlock {
  receiptId: string
  confirmationId: string
  idempotencyKey: string
  actionType: 'DISPOSITION_SET' | 'CATEGORY_BATCH_APPLY'
  summary: string
  appliedAt: string
  replayed: boolean
}

interface ReviewApplyCommonPayload {
  affectedEntryCount: number
  currency: string
  totalAmount: string
  decisionCountsBefore: SimulateResult['decisionCountsBefore']
  decisionCountsAfter: SimulateResult['decisionCountsAfter']
  liveStatusBefore: SimulateResult['liveStatusBefore']
  liveStatusAfter: SimulateResult['liveStatusAfter']
  canCompleteBefore: boolean
  canCompleteAfter: boolean
  receipt: ReviewApplyReceiptBlock
}

export type ReviewApplyDispositionPayload = ReviewApplyView & ReviewApplyCommonPayload & {
  action: SimulateDispositionResult['action']
  item: ReviewApplyItem
  before: SimulateDispositionResult['before']
  after: SimulateDispositionResult['after']
}

export type ReviewApplyCategorizePayload = ReviewApplyView & ReviewApplyCommonPayload & {
  action: SimulateCategorizeResult['action']
  item: ReviewApplyItem
  entryCount: number
  beforeCategories: SimulateCategorizeResult['beforeCategories']
  assignment: SimulateCategorizeResult['assignment']
  undecidedAssignmentCount: number
  warnings: SimulateCategorizeResult['warnings']
}

export type ReviewApplyPayload = ReviewApplyDispositionPayload | ReviewApplyCategorizePayload

export interface ReviewApplyInput extends ReviewApplyDecisionInput {
  confirmationId: string
  idempotencyKey: string
}

export async function applyReviewDecision(
  db: PrismaClient, userId: string, input: ReviewApplyInput, opts: ReviewApplyOptions,
): Promise<ReviewApplyPayload> {
  requireApplyEnabled(opts)
  const oauthClientId = requireOauthClientId(opts)
  const now = opts.now ?? new Date()

  return serializable(db, async tx => {
    const requestHash = computeReviewApplyRequestHash({
      userId, oauthClientId, reviewId: input.reviewId, itemType: input.itemType,
      itemKey: input.itemKey, itemVersion: input.itemVersion, action: input.action,
      confirmationId: input.confirmationId,
    })

    // 1. Replay check (the gate + client recheck above already passed).
    const prior = await tx.reviewReceipt.findUnique({
      where: { userId_idempotencyKey: { userId, idempotencyKey: input.idempotencyKey } },
    })
    if (prior) {
      const after = prior.afterState as { requestHash?: string; mcpReceipt?: ReviewApplyPayload }
      if (after.requestHash !== requestHash || !after.mcpReceipt) {
        throw new DomainError(KEY_CONFLICT_MESSAGE)
      }
      const stored = after.mcpReceipt
      return { ...stored, receipt: { ...stored.receipt, replayed: true } }
    }

    // 2. Lock + load the confirmation; status/client/input checks write nothing.
    const confirmation = await lockConfirmationRow(tx, userId, input.confirmationId)
    const refusal = reviewConfirmationApplyRefusal(confirmation, oauthClientId, now)
    if (refusal) throw new DomainError(refusal)
    if (!confirmationMatchesInput(confirmation, input)) throw new DomainError(MISMATCH_MESSAGE)

    // 3. Period gate, after the confirmation row lock.
    await acquirePeriodLockGate(tx, userId, false)

    // 4. Rebuild + revalidate against current facts.
    const build = await opts.buildSnapshot(tx, userId, input)
    requireReady(build)
    requireBinding(build, userId, oauthClientId, confirmation)

    // 5. Consume the approval (the row lock is already held).
    const consumed = await tx.reviewConfirmation.updateMany({
      where: { id: confirmation.id, userId, status: 'APPROVED' },
      data: { status: 'CONSUMED', consumedAt: now },
    })
    if (consumed.count !== 1) throw new DomainError(USED_MESSAGE)

    // 6. Apply through the Tx cores.
    const { snapshot, result } = build
    let change: Change
    if (input.action.kind === 'SET_DISPOSITION') {
      const current = await tx.reviewItemState.findUnique({
        where: { reviewId_itemKey: { reviewId: input.reviewId, itemKey: input.itemKey } },
        select: { note: true },
      })
      const saved = await setReviewItemTx(tx, userId, input.reviewId, {
        itemKey: input.itemKey,
        itemType: input.itemType,
        disposition: input.action.disposition,
        version: snapshot.item.itemVersion,
        // MCP disposition preserves the existing note exactly as the web
        // drawer would have sent it explicitly.
        note: current?.note ?? undefined,
      })
      const count = snapshot.item.rows.length
      change = {
        actionType: 'DISPOSITION_SET',
        reviewId: input.reviewId,
        targetIds: snapshot.item.rows.map(row => row.id),
        summary: `Disposition set to ${input.action.disposition} for ${count} ${count === 1 ? 'entry' : 'entries'}.`,
        before: { disposition: (result as SimulateDispositionResult).before.disposition, note: current?.note ?? null },
        after: { disposition: input.action.disposition, factsVersion: saved.factsVersion },
      }
    } else {
      const ids = snapshot.item.rows.map(row => row.id)
      const projectInput = input.action.projectId !== undefined ? { projectId: input.action.projectId } : {}
      const preview = await previewCategoryGroup(tx, userId, input.reviewId, {
        transactionIds: ids, targetCategoryId: input.action.targetCategoryId, ...projectInput,
      })
      if (preview.blockedRows.length || preview.excludedCount !== 0) {
        throw new DomainError(CHANGED_SINCE_APPROVED)
      }
      // `offerRule` is omitted unconditionally: M4 never saves a rule.
      change = await commitCategoryGroupTx(tx, userId, input.reviewId, {
        transactionIds: ids,
        targetCategoryId: input.action.targetCategoryId,
        ...projectInput,
        previewVersion: preview.previewVersion,
        expectedVersions: preview.expectedVersions,
        idempotencyKey: input.idempotencyKey,
      })
    }

    // 7. Receipt + bind. The receipt id/appliedAt exist only after create,
    // so the payload is embedded with placeholders and the stored afterState
    // is rewritten with the final payload inside this same transaction.
    const common = {
      affectedEntryCount: snapshot.item.entryCount,
      currency: snapshot.item.currency,
      totalAmount: snapshot.item.totalAmount,
      decisionCountsBefore: result.decisionCountsBefore,
      decisionCountsAfter: result.decisionCountsAfter,
      liveStatusBefore: result.liveStatusBefore,
      liveStatusAfter: result.liveStatusAfter,
      canCompleteBefore: result.canCompleteBefore,
      canCompleteAfter: result.canCompleteAfter,
    }
    const branch = isCategorizeResult(result)
      ? {
        entryCount: result.entryCount,
        beforeCategories: result.beforeCategories,
        assignment: result.assignment,
        undecidedAssignmentCount: result.undecidedAssignmentCount,
        warnings: result.warnings,
      }
      : { before: result.before, after: result.after }
    const preliminary = {
      ...build.view,
      action: result.action,
      item: build.item,
      ...branch,
      ...common,
      receipt: {
        receiptId: '',
        confirmationId: input.confirmationId,
        idempotencyKey: input.idempotencyKey,
        actionType: change.actionType,
        summary: change.summary,
        appliedAt: now.toISOString(),
        replayed: false,
      } as ReviewApplyReceiptBlock,
    }
    const created = await createReceiptTx(tx, userId, input.idempotencyKey, requestHash, {
      ...change,
      after: { ...change.after, mcpReceipt: preliminary },
    })
    const payload = {
      ...preliminary,
      receipt: {
        ...preliminary.receipt,
        // The branch above guarantees DISPOSITION_SET or CATEGORY_BATCH_APPLY.
        actionType: change.actionType as ReviewApplyReceiptBlock['actionType'],
        receiptId: created.id,
        summary: created.summary,
        appliedAt: created.createdAt.toISOString(),
      },
    } as ReviewApplyPayload
    await tx.reviewReceipt.update({
      where: { id: created.id },
      data: { afterState: json({ ...change.after, mcpReceipt: payload, requestHash }) },
    })
    await tx.reviewConfirmation.update({
      where: { id: confirmation.id, userId },
      data: { receiptId: created.id },
    })
    return payload
  })
}
