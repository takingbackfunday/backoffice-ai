/**
 * Saved-rule preview/apply service (docs/specs/sdd-mcp-saved-rules.md).
 *
 * This module owns the confirmation protocol for MCP saved-rule changes:
 * `previewRuleChange` normalizes a create/update/delete against the owner's
 * current rules, runs the optional scoped simulation, reports static
 * conflicts, and returns a versioned HMAC `previewHash` with a 15-minute
 * expiry. `applyRuleChange` re-checks that exact preview inside a
 * Serializable transaction, applies the single rule write, and stores the
 * `SavedRuleChangeReceipt` idempotency record in the same transaction.
 *
 * Domain normalization (`prepareChange`/`ruleRevision`) and scoped
 * simulation (`simulateChange`) live in their own modules; this service only
 * orchestrates reload-verify-write and the receipt check. Feature-flag and
 * tool-scope enforcement stay with the Finance tool wrapper.
 */
import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import type { z } from 'zod/v4'
import { Prisma, type CategorizationRule } from '@/generated/prisma/client'
import { isSerializationConflict } from '@/lib/db-conflicts'
import { prisma } from '@/lib/prisma'
import { ownedProjectIdSet } from '@/lib/owned-projects'
import { detectRuleConflicts, type RuleConflict, type UserRuleLike } from '@/lib/rules/rule-conflicts'
import { FinanceInputError } from './finance-data'
import { prepareChange, ruleRevision, type applyInput, type previewInput } from './saved-rule-domain'
import { simulateChange } from './saved-rule-simulation'

export type PreviewInput = z.output<typeof previewInput>
export type ApplyInput = z.output<typeof applyInput>

export interface ApplyRuleChangePreconditionContext {
  ruleId: string
  operation: string
}

/**
 * Internal fence hook (not part of the MCP contract): runs inside the
 * Serializable apply transaction AFTER the preview hash is verified and
 * BEFORE the rule write, so a callback that locks and re-checks external
 * state (e.g. a Review receipt's claim ownership and reversal status)
 * linearizes with the rule write + saved-rule receipt. Throwing aborts the
 * whole transaction — no rule and no receipt are written. Never invoked on
 * idempotent replay.
 */
export type ApplyRuleChangePrecondition = (
  tx: Prisma.TransactionClient,
  context: ApplyRuleChangePreconditionContext,
) => Promise<void>

export interface ApplyRuleChangeOptions {
  applyPrecondition?: ApplyRuleChangePrecondition
}
type Change = PreviewInput['change']
type Scope = NonNullable<PreviewInput['scope']>

const PREVIEW_TTL_MS = 15 * 60_000
const MAX_APPLY_ATTEMPTS = 4
const APPROVAL_CHANNEL = 'mcp_direct'
// Digest bound into the preview hash when no scope was supplied, so an
// unscoped preview can never be replayed as if it had been simulated.
const NO_SCOPE_DIGEST = createHash('sha256').update('saved-rule-preview:no-scope:v1').digest('hex')

export interface SerializedRule {
  id: string
  name: string
  priority: number
  isActive: boolean
  conditions: unknown
  categoryId: string | null
  categoryName: string
  payeeId: string | null
  projectId: string | null
  setNotes: string | null
  addTags: string[]
  revision: string
  createdAt: string
  updatedAt: string
}

export interface SavedRulePreview {
  operation: string
  ruleId: string
  before: SerializedRule | null
  after: Omit<SerializedRule, 'createdAt' | 'updatedAt' | 'revision'> | null
  beforeRevision: string | null
  targets: unknown
  conflicts: RuleConflict[]
  simulation: unknown
  scope: unknown
  previewHash: string
  expiresAt: string
  historicalRowsChanged: 0
  warning: string
}

export interface SavedRuleChangeReceiptResult {
  id: string
  requestId: string
  operation: string
  ruleId: string
  beforeRevision: string | null
  afterRevision: string | null
  resultingRevision: string | null
  deleted: boolean
  approvalChannel: string
  historicalRowsChanged: 0
  createdAt: string
  replayed: boolean
  rule: SerializedRule | null
}

// ── Canonical hashing ─────────────────────────────────────────────────────

/** Deterministic JSON: sorted object keys, Dates as ISO, `undefined` dropped. */
function stableStringify(value: unknown): string {
  if (value === null || value === undefined) return 'null'
  if (value instanceof Date) return JSON.stringify(value.toISOString())
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return JSON.stringify(value)
  }
  if (typeof value === 'bigint') return JSON.stringify(value.toString())
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
  if (typeof value === 'object') {
    const toJSON = (value as { toJSON?: unknown }).toJSON
    if (typeof toJSON === 'function') return stableStringify(toJSON.call(value))
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, entry]) => entry !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${stableStringify(entry)}`).join(',')}}`
  }
  return JSON.stringify(String(value))
}

function signingSecret(): string {
  const secret = process.env.ENCRYPTION_SECRET
  if (!secret) throw new Error('ENCRYPTION_SECRET is required')
  return secret
}

function hmacHex(payload: unknown): string {
  return createHmac('sha256', signingSecret()).update(stableStringify(payload)).digest('hex')
}

/** Plain digest for the idempotency record: replay must survive secret rotation. */
function sha256Hex(payload: unknown): string {
  return createHash('sha256').update(stableStringify(payload)).digest('hex')
}

function hashesEqual(expected: string, actual: string): boolean {
  if (!/^[0-9a-f]{64}$/.test(actual)) return false
  const expectedBuf = Buffer.from(expected, 'hex')
  const actualBuf = Buffer.from(actual, 'hex')
  return expectedBuf.length === actualBuf.length && timingSafeEqual(expectedBuf, actualBuf)
}

function normalizeExpiry(value: unknown): { iso: string; time: number } {
  const time = value instanceof Date ? value.getTime() : typeof value === 'string' ? Date.parse(value) : Number.NaN
  if (!Number.isFinite(time)) {
    throw new FinanceInputError('Invalid preview expiry. Run preview_rule_change again.')
  }
  return { iso: new Date(time).toISOString(), time }
}

function stalePreview(detail: string): FinanceInputError {
  return new FinanceInputError(
    `stale_preview: ${detail} Run preview_rule_change again and confirm the revised rule before applying.`,
  )
}

// ── Rule helpers ──────────────────────────────────────────────────────────

function compareRules(a: CategorizationRule, b: CategorizationRule): number {
  return a.priority - b.priority || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
}

function isoString(value: Date): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString()
}

function definition(row: CategorizationRule, ownedProjectIds: ReadonlySet<string>) {
  return {
    id: row.id,
    name: row.name,
    priority: row.priority,
    isActive: row.isActive,
    conditions: row.conditions,
    categoryId: row.categoryId,
    categoryName: row.categoryName,
    payeeId: row.payeeId,
    // DTO only: an assignment the caller cannot verify is nulled here;
    // stored rows, revisions and preview hashes keep the raw value.
    projectId: row.projectId && ownedProjectIds.has(row.projectId) ? row.projectId : null,
    setNotes: row.setNotes,
    addTags: [...row.addTags],
  }
}

function serializeRule(row: CategorizationRule, ownedProjectIds: ReadonlySet<string>): SerializedRule {
  return {
    ...definition(row, ownedProjectIds),
    revision: ruleRevision(row),
    createdAt: isoString(row.createdAt),
    updatedAt: isoString(row.updatedAt),
  }
}

/**
 * Public projection of resolved targets for preview output only. The raw
 * targets stay bound into `computePreviewHash` exactly as prepared.
 */
function projectedTargets(targets: unknown, ownedProjectIds: ReadonlySet<string>): unknown {
  if (!targets || typeof targets !== 'object' || Array.isArray(targets)) return targets
  const record = targets as Record<string, unknown>
  if (!('project' in record)) return targets
  const project = record.project as { id?: unknown } | null
  const verified = project != null && typeof project === 'object'
    && typeof project.id === 'string' && ownedProjectIds.has(project.id)
  return { ...record, project: verified ? project : null }
}

function expectedRevision(change: Change): string | undefined {
  return 'expectedRevision' in change && typeof change.expectedRevision === 'string'
    ? change.expectedRevision
    : undefined
}

interface PreparedState {
  rows: CategorizationRule[]
  before: CategorizationRule | null
  after: CategorizationRule | null
  targets: unknown
  simulation: unknown
  simulationDigest: string
  businessType: string | null
  ownedProjectIds: Set<string>
}

function assertPrepared(change: Change, rows: CategorizationRule[], before: CategorizationRule | null, after: CategorizationRule | null) {
  if (change.op === 'create') {
    if (!after) throw new Error('Saved-rule preparation returned no proposed rule for a create.')
    if (before || rows.some(row => row.id === after.id)) {
      throw stalePreview('A rule with the proposed ID already exists.')
    }
    return
  }
  if (!before) throw new FinanceInputError('Record not found.')
  const expected = expectedRevision(change)
  if (expected !== undefined && ruleRevision(before) !== expected) {
    throw stalePreview('The rule changed since it was previewed.')
  }
  if (change.op === 'update' && !after) throw new Error('Saved-rule preparation returned no proposed rule for an update.')
  if (change.op === 'delete' && after) throw new Error('Saved-rule preparation returned a proposed rule for a delete.')
}

async function buildState(
  db: Prisma.TransactionClient,
  userId: string,
  change: Change,
  scope: Scope | undefined,
): Promise<PreparedState> {
  const rows = await db.categorizationRule.findMany({
    where: { userId },
    orderBy: [{ priority: 'asc' }, { id: 'asc' }],
  })
  const prepared = await prepareChange(db, userId, change, rows)
  assertPrepared(change, rows, prepared.before, prepared.after)
  const ownedProjectIds = await ownedProjectIdSet(db, userId, [
    ...rows.map(row => row.projectId),
    prepared.after?.projectId,
    scope?.projectId,
  ])
  const simulation = scope
    ? await simulateChange(db, userId, scope, rows, prepared.before, prepared.after, ownedProjectIds)
    : null
  const preference = await db.userPreference.findUnique({ where: { userId }, select: { businessType: true } })
  return {
    rows,
    before: prepared.before,
    after: prepared.after,
    targets: prepared.targets,
    simulation: simulation?.summary ?? null,
    simulationDigest: simulation?.digest ?? NO_SCOPE_DIGEST,
    businessType: preference?.businessType ?? null,
    ownedProjectIds,
  }
}

function proposedRuleId(state: PreparedState): string {
  const id = state.after?.id ?? state.before?.id
  if (!id) throw new Error('Saved-rule preparation returned no rule ID.')
  return id
}

function computePreviewHash(
  userId: string,
  change: Change,
  scope: Scope | undefined,
  state: PreparedState,
  expiresAtIso: string,
): string {
  return hmacHex({
    version: 1,
    userId,
    change,
    proposedRuleId: proposedRuleId(state),
    rules: state.rows.map(row => [row.id, ruleRevision(row)]),
    targets: state.targets,
    businessType: state.businessType,
    scope: scope ?? null,
    simulationDigest: state.simulationDigest,
    expiresAt: expiresAtIso,
  })
}

function toConflictRule(row: CategorizationRule): UserRuleLike {
  return {
    id: row.id,
    name: row.name,
    priority: row.priority,
    isActive: row.isActive,
    conditions: row.conditions as unknown as UserRuleLike['conditions'],
    categoryId: row.categoryId,
    categoryName: row.categoryName,
    payeeId: row.payeeId,
    workspaceId: row.projectId,
    setNotes: row.setNotes,
  }
}

function conflictsFor(state: PreparedState): RuleConflict[] {
  const targetId = proposedRuleId(state)
  let proposed: CategorizationRule[]
  if (state.after && state.before) {
    proposed = state.rows.map(row => (row.id === state.after!.id ? state.after! : row))
  } else if (state.after) {
    proposed = [...state.rows, state.after].sort(compareRules)
  } else if (state.before) {
    proposed = state.rows.filter(row => row.id !== state.before!.id)
  } else {
    proposed = state.rows
  }
  return detectRuleConflicts(proposed.map(toConflictRule))
    .filter(conflict => conflict.ruleId === targetId || conflict.otherRuleId === targetId)
}

// ── Preview ───────────────────────────────────────────────────────────────

export async function previewRuleChange(userId: string, input: PreviewInput): Promise<SavedRulePreview> {
  signingSecret()
  const expiresAt = new Date(Date.now() + PREVIEW_TTL_MS).toISOString()
  const scope = input.scope ?? undefined
  return prisma.$transaction(async tx => {
    const state = await buildState(tx, userId, input.change, scope)
    return {
      operation: input.change.op,
      ruleId: proposedRuleId(state),
      before: state.before ? serializeRule(state.before, state.ownedProjectIds) : null,
      after: state.after ? definition(state.after, state.ownedProjectIds) : null,
      beforeRevision: state.before ? ruleRevision(state.before) : null,
      targets: projectedTargets(state.targets, state.ownedProjectIds),
      conflicts: conflictsFor(state),
      simulation: scope ? state.simulation : null,
      scope: scope ?? null,
      previewHash: computePreviewHash(userId, input.change, scope, state, expiresAt),
      expiresAt,
      historicalRowsChanged: 0,
      warning: 'Preview only: nothing was saved and no existing transaction was changed. '
        + (scope ? 'Ledger results use current entries. The import comparison uses current descriptions and notes, without linked payees or tags. It cannot recover original bank text or predict future transactions. ' : '')
        + 'Saving a rule affects future evaluations only; changing past transactions requires a separate proposal. '
        + 'Simulation filters do not limit future evaluations. Confirm the exact change before saving via apply_rule_change or /rules.',
    }
  }, { isolationLevel: 'RepeatableRead' })
}

// ── Apply ─────────────────────────────────────────────────────────────────

function requestDigestFor(userId: string, input: ApplyInput, expiresAtIso: string): string {
  return sha256Hex({
    version: 1,
    userId,
    requestId: input.requestId,
    change: input.change,
    scope: input.scope ?? null,
    previewHash: input.previewHash,
    expiresAt: expiresAtIso,
  })
}

function ruleWriteData(row: CategorizationRule) {
  return {
    name: row.name,
    priority: row.priority,
    conditions: row.conditions as Prisma.InputJsonValue,
    categoryName: row.categoryName,
    categoryId: row.categoryId,
    payeeId: row.payeeId,
    projectId: row.projectId,
    setNotes: row.setNotes,
    addTags: [...row.addTags],
    isActive: row.isActive,
  }
}

function serializeReceipt(receipt: {
  id: string
  requestId: string
  operation: string
  ruleId: string
  beforeRevision: string | null
  afterRevision: string | null
  approvalChannel: string
  createdAt: Date
}, replayed: boolean): SavedRuleChangeReceiptResult {
  return {
    id: receipt.id,
    requestId: receipt.requestId,
    operation: receipt.operation,
    ruleId: receipt.ruleId,
    beforeRevision: receipt.beforeRevision,
    afterRevision: receipt.afterRevision,
    resultingRevision: receipt.afterRevision,
    deleted: receipt.operation === 'delete',
    approvalChannel: receipt.approvalChannel,
    historicalRowsChanged: 0,
    createdAt: isoString(receipt.createdAt),
    replayed,
    rule: null,
  }
}

function isUniqueConflict(error: unknown): boolean {
  return !!error && typeof error === 'object' && (error as { code?: string }).code === 'P2002'
}

async function withSerializableRetry<T>(operation: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await prisma.$transaction(operation, { isolationLevel: 'Serializable' })
    } catch (error) {
      const retryable = isSerializationConflict(error) || isUniqueConflict(error)
      if (!retryable || attempt >= MAX_APPLY_ATTEMPTS) throw error
    }
  }
}

export async function applyRuleChange(userId: string, input: ApplyInput,
  // The MCP tool wrapper passes its ToolContext as a third argument; only a
  // string selects a non-default channel (Review passes 'review').
  approvalChannel: string | object = APPROVAL_CHANNEL,
  options: ApplyRuleChangeOptions = {}): Promise<SavedRuleChangeReceiptResult> {
  const resolvedApprovalChannel = typeof approvalChannel === 'string' ? approvalChannel : APPROVAL_CHANNEL
  const expiry = normalizeExpiry(input.expiresAt)
  const scope = input.scope ?? undefined
  const requestDigest = requestDigestFor(userId, input, expiry.iso)

  return withSerializableRetry(async tx => {
    // Idempotent replay FIRST, before expiry or rule-state checks: a retry of
    // an already-committed request returns its original receipt even after
    // the preview expired or the rule was later deleted.
    const existing = await tx.savedRuleChangeReceipt.findUnique({
      where: { userId_requestId: { userId, requestId: input.requestId } },
    })
    if (existing) {
      if (existing.requestDigest !== requestDigest) {
        throw new FinanceInputError('request_conflict: This requestId was already used for a different saved-rule change.')
      }
      return serializeReceipt(existing, true)
    }

    if (Date.now() >= expiry.time) {
      throw new FinanceInputError('preview_expired: This preview has expired. Run preview_rule_change again and confirm the revised rule before applying.')
    }

    const state = await buildState(tx, userId, input.change, scope)
    const expectedHash = computePreviewHash(userId, input.change, scope, state, expiry.iso)
    if (!hashesEqual(expectedHash, input.previewHash)) {
      throw stalePreview('The rules, resolved targets, scope, or simulation changed since the preview.')
    }

    const ruleId = proposedRuleId(state)
    // Internal fence (Review rule offers): lock + verify external claim /
    // reversal state inside this transaction, before any write lands.
    if (options.applyPrecondition) {
      await options.applyPrecondition(tx, { ruleId, operation: input.change.op })
    }
    let committed: CategorizationRule | null = null
    if (input.change.op === 'create') {
      committed = await tx.categorizationRule.create({
        data: { id: state.after!.id, userId, ...ruleWriteData(state.after!) },
      })
    } else if (input.change.op === 'update') {
      // Ownership and revision were verified against the rows loaded by this
      // owner above, inside the same Serializable transaction.
      committed = await tx.categorizationRule.update({
        where: { id: state.after!.id, userId },
        data: ruleWriteData(state.after!),
      })
    } else {
      await tx.categorizationRule.delete({ where: { id: state.before!.id, userId } })
    }

    // Receipt in the SAME transaction as the rule write: either both commit
    // or neither does, so a retry can never observe a half-applied change.
    const receipt = await tx.savedRuleChangeReceipt.create({
      data: {
        userId,
        requestId: input.requestId,
        requestDigest,
        operation: input.change.op,
        ruleId,
        beforeRevision: state.before ? ruleRevision(state.before) : null,
        afterRevision: committed ? ruleRevision(committed) : null,
        approvalChannel: resolvedApprovalChannel,
      },
    })
    return { ...serializeReceipt(receipt, false), rule: committed ? serializeRule(committed, state.ownedProjectIds) : null }
  })
}
