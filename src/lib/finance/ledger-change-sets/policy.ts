import { createHash } from 'node:crypto'
import { z } from 'zod/v4'
import { id } from '@/lib/mcp/finance-scope'
import { toCanonicalProjectFields, toLegacyProjectFields } from '@/lib/project-fields-v4'

export const VERSION = 1
export const ATTRIBUTION_VERSION = 2
export const RULE_VERSION = 3
export const SAVED_RULE_VERSION = 4
export const MAX_ROWS = 200
export const MAX_ATTRIBUTION_ROWS = 200
export const MAX_PAYLOAD_BYTES = 256 * 1024
export const LIFETIME_MS = 30 * 60_000
export const QUOTA_WINDOW_MS = 24 * 60 * 60_000
export const QUOTA = 30

export const proposalId = z.uuid().toLowerCase()
const digest = z.string().regex(/^[0-9a-f]{64}$/)
export const actionBody = z.strictObject({ reviewVersion: digest })
export const proposalInput = z.strictObject({
  requestId: proposalId.describe('Caller-generated UUID. Reuse for retries of this exact request.'),
  transactionIds: z.array(id).min(1).max(MAX_ROWS)
    .refine(ids => new Set(ids).size === ids.length, 'Provide distinct transaction IDs.'),
  changes: z.strictObject({
    categoryId: id.nullable().optional(),
    projectId: id.nullable().optional(),
    workspaceId: id.nullable().optional().describe('Deprecated alias for projectId.'),
  }).transform(toCanonicalProjectFields)
    .refine(patch => patch.categoryId !== undefined || patch.projectId !== undefined, 'Provide at least one change.'),
})
export type ProposalInput = z.output<typeof proposalInput>

export const attributionProposalInput = z.strictObject({
  requestId: proposalId.describe('Caller-generated UUID. Reuse for retries of this exact request.'),
  year: z.number().int().min(2000).max(2100),
  assignments: z.array(z.strictObject({
    transactionId: id,
    targetProjectId: id.optional().describe('Required destination project.'),
    targetWorkspaceId: id.optional().describe('Deprecated alias for targetProjectId.'),
  }).transform(toLegacyProjectFields).pipe(z.strictObject({ transactionId: id, targetWorkspaceId: id })))
    .min(1).max(MAX_ATTRIBUTION_ROWS)
    .refine(items => new Set(items.map(item => item.transactionId)).size === items.length, 'Provide distinct transaction IDs.'),
})
export type AttributionProposalInput = z.output<typeof attributionProposalInput>

export class LedgerChangeSetError extends Error {
  constructor(readonly status: 400 | 404 | 409 | 410 | 503, message: string) { super(message) }
}
export const notFound = () => new LedgerChangeSetError(404, 'Record not found.')
export const stale = () => new LedgerChangeSetError(409, 'The reviewed transactions or destinations changed. Nothing was applied. Review a new proposal.')
const invalidSnapshot = () => new LedgerChangeSetError(409, 'This proposal cannot be verified.')

const sha = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')

export function normalizeRequest({ requestId, transactionIds, changes }: ProposalInput) {
  const sortedIds = [...transactionIds].sort()
  // [] is omitted; [null] is an explicit clear. Field order is part of v1.
  const field = (value: string | null | undefined) => value === undefined ? [] : [value]
  return {
    requestId, sortedIds, changes,
    requestHash: sha([VERSION, sortedIds, field(changes.categoryId), field(changes.projectId)]),
  }
}

export function normalizeAttributionRequest({ requestId, year, assignments }: AttributionProposalInput) {
  const sorted = [...assignments].sort((a, b) => a.transactionId < b.transactionId ? -1 : 1)
  return { requestId, year, sorted, requestHash: sha([ATTRIBUTION_VERSION, year, sorted.map(item => [item.transactionId, item.targetWorkspaceId])]) }
}

/** Structural shape of the rule change-set input (schema lives with the rule preview). */
export type RuleCategorizationRequestInput = {
  requestId: string
  dateFrom: string
  dateTo: string
  accountIds: string[]
  projectId?: string | null
  currency?: string
  amountMin?: string
  amountMax?: string
  categoryState?: string
  conditions: { op: string; defs: readonly unknown[] }
  targetCategoryId: string
}

export function normalizeRuleRequest(input: RuleCategorizationRequestInput) {
  const field = (value: string | null | undefined) => value === undefined ? [] : [value]
  return {
    requestId: input.requestId,
    requestHash: sha([RULE_VERSION, input.dateFrom, input.dateTo, [...input.accountIds].sort(),
      field(input.projectId), field(input.currency), field(input.amountMin), field(input.amountMax),
      field(input.categoryState), input.conditions.op, input.conditions.defs, input.targetCategoryId]),
  }
}

/** Structural shape of the saved-rule run input (schema lives in saved-rule-domain). */
export type SavedRuleRunRequestInput = {
  requestId: string
  ruleId: string
  expectedRevision: string
  scope: {
    dateFrom: string
    dateTo: string
    accountIds: string[]
    projectId?: string | null
    currency?: string
    amountMin?: string
    amountMax?: string
    categoryState?: string
  }
}

export function normalizeSavedRuleRunRequest(input: SavedRuleRunRequestInput) {
  const field = (value: string | null | undefined) => value === undefined ? [] : [value]
  const { scope } = input
  return {
    requestId: input.requestId,
    requestHash: sha([SAVED_RULE_VERSION, scope.dateFrom, scope.dateTo, [...scope.accountIds].sort(),
      field(scope.projectId), field(scope.currency), field(scope.amountMin), field(scope.amountMax),
      field(scope.categoryState), input.ruleId, input.expectedRevision]),
  }
}

// Stored IDs are DB values, not caller input. Never trim or rewrite them.
const storedId = z.string().min(1)
const values = z.strictObject({
  categoryId: storedId.nullable(), legacyCategory: z.string().nullable(), workspaceId: storedId.nullable(),
  categoryName: z.string().nullable(), projectName: z.string().nullable(),
}).refine(tuple => (tuple.categoryId === null) === (tuple.categoryName === null)
  && (tuple.workspaceId === null) === (tuple.projectName === null))
export type Values = z.output<typeof values>

const destination = z.strictObject({ id: storedId, name: z.string() }).nullable().optional()
const targets = z.strictObject({ category: destination, project: destination })
  .refine(patch => patch.category !== undefined || patch.project !== undefined)
export type Targets = z.output<typeof targets>

const row = z.strictObject({
  id: storedId, accountId: storedId, accountName: z.string(), currency: z.string(), date: z.iso.datetime({ precision: 3 }),
  amount: z.string().regex(/^-?\d+\.\d{2}$/), before: values, after: values, fingerprint: digest,
})
export type SnapshotRow = z.output<typeof row>

const payloadSchema = z.strictObject({
  version: z.literal(VERSION), selectedCount: z.number().int().min(1).max(MAX_ROWS),
  targets, rows: z.array(row).min(1).max(MAX_ROWS),
})
const categoryTarget = z.strictObject({ category: z.strictObject({ id: storedId, name: z.string() }) })
const rulePayloadSchema = z.strictObject({
  version: z.literal(RULE_VERSION), selectedCount: z.number().int().min(1).max(MAX_ROWS),
  targets: categoryTarget,
  rows: z.array(row).min(1).max(MAX_ROWS),
})
// A saved-rule run freezes the same category-only edits as v3, plus the rule
// that won them. Approval resolves the frozen rows/target only; the rule is
// never re-evaluated, so a later rule edit cannot add or drop rows.
const savedRulePayloadSchema = z.strictObject({
  version: z.literal(SAVED_RULE_VERSION), selectedCount: z.number().int().min(1).max(MAX_ROWS),
  targets: categoryTarget, ruleId: storedId,
  rows: z.array(row).min(1).max(MAX_ROWS),
})
const attributionPayloadSchema = z.strictObject({
  version: z.literal(ATTRIBUTION_VERSION), selectedCount: z.number().int().min(1).max(MAX_ATTRIBUTION_ROWS),
  groups: z.array(z.strictObject({
    project: z.strictObject({ id: storedId, name: z.string() }),
    rows: z.array(row.extend({ confidence: z.enum(['HIGH', 'MEDIUM']), evidence: z.array(z.string()).min(1) })).min(1).max(MAX_ATTRIBUTION_ROWS),
  })).min(1).max(MAX_ATTRIBUTION_ROWS),
})
export type Payload = z.output<typeof payloadSchema> | z.output<typeof attributionPayloadSchema>
  | z.output<typeof rulePayloadSchema> | z.output<typeof savedRulePayloadSchema>
export type AttributionGroup = z.output<typeof attributionPayloadSchema>['groups'][number]

export function payloadEntries(payload: Payload) {
  return payload.version === VERSION || payload.version === RULE_VERSION || payload.version === SAVED_RULE_VERSION
    ? payload.rows.map(row => ({ row, targets: payload.targets as Targets }))
    : payload.groups.flatMap(group => group.rows.map(row => ({ row, targets: { project: group.project } as Targets })))
      .sort((a, b) => a.row.id < b.row.id ? -1 : 1)
}

function tuple(value: Values) {
  return [value.categoryId, value.legacyCategory, value.workspaceId, value.categoryName, value.projectName]
}

export function afterValues(before: Values, { category, project }: Targets): Values {
  return {
    categoryId: category === undefined ? before.categoryId : category?.id ?? null,
    legacyCategory: category === undefined ? before.legacyCategory : null,
    workspaceId: project === undefined ? before.workspaceId : project?.id ?? null,
    categoryName: category === undefined ? before.categoryName : category?.name ?? null,
    projectName: project === undefined ? before.projectName : project?.name ?? null,
  }
}

export const sameValues = (left: Values, right: Values) => JSON.stringify(tuple(left)) === JSON.stringify(tuple(right))

export function fingerprint(row: Omit<SnapshotRow, 'after' | 'fingerprint'>, updatedAt: Date, description: string,
  sourceRole?: readonly [string, string] | null) {
  return sha([sourceRole === undefined ? VERSION : ATTRIBUTION_VERSION, row.id, row.accountId, updatedAt.toISOString(), row.date, row.amount, description,
    tuple(row.before), row.accountName, row.currency, ...(sourceRole === undefined ? [] : [sourceRole])])
}

export function sealPayload(proposal: string, payload: Payload) {
  const rowFields = (row: SnapshotRow) => [row.id, row.accountId, row.accountName, row.currency, row.date, row.amount,
    tuple(row.before), tuple(row.after), row.fingerprint]
  if (payload.version === ATTRIBUTION_VERSION) return sha([proposal, payload.version, payload.selectedCount,
    payload.groups.map(({ project, rows }) => [project.id, project.name, rows.map(row => [...rowFields(row), row.confidence, row.evidence])])])
  const field = (value: Targets['category']) => value === undefined ? [] : value === null ? [null] : [value.id, value.name]
  if (payload.version === RULE_VERSION || payload.version === SAVED_RULE_VERSION) return sha([proposal, payload.version,
    payload.selectedCount, field(payload.targets.category), payload.version === SAVED_RULE_VERSION ? [payload.ruleId] : [],
    payload.rows.map(rowFields)])
  // PostgreSQL JSONB may reorder keys. Only the explicit v1 projection is hashed.
  return sha([proposal, payload.version, payload.selectedCount, field(payload.targets.category), field(payload.targets.project),
    payload.rows.map(rowFields)])
}

export function payloadFits(payload: unknown) {
  const json = JSON.stringify(payload)
  return json !== undefined && Buffer.byteLength(json) <= MAX_PAYLOAD_BYTES
}

export function readPayload(record: {
  id: string; payload: unknown; payloadVersion: number; reviewVersion: string; selectedCount: number; changedCount: number
}) {
  if (!payloadFits(record.payload)) throw invalidSnapshot()
  const parsed = (record.payloadVersion === VERSION ? payloadSchema
    : record.payloadVersion === RULE_VERSION ? rulePayloadSchema
    : record.payloadVersion === SAVED_RULE_VERSION ? savedRulePayloadSchema : attributionPayloadSchema).safeParse(record.payload)
  if (!parsed.success) throw invalidSnapshot()
  const payload = parsed.data
  const entries = payloadEntries(payload)
  if (payload.version !== record.payloadVersion || payload.selectedCount !== record.selectedCount || entries.length !== record.changedCount
    || entries.length > payload.selectedCount || (payload.version === ATTRIBUTION_VERSION && (
      entries.length !== payload.selectedCount || payload.groups.some((group, i) =>
        (i > 0 && payload.groups[i - 1].project.id >= group.project.id) || group.rows.some((row, j) =>
          row.before.workspaceId === group.project.id || (j > 0 && group.rows[j - 1].id >= row.id)))))
    || entries.some(({ row, targets }, index) =>
      (index > 0 && entries[index - 1].row.id >= row.id) || sameValues(row.before, row.after)
      || !sameValues(afterValues(row.before, targets), row.after))
    || sealPayload(record.id, payload) !== record.reviewVersion) throw invalidSnapshot()
  return payload
}
