import { createHash } from 'node:crypto'
import { z } from 'zod/v4'
import { id } from '@/lib/mcp/finance-scope'

export const VERSION = 1
export const MAX_ROWS = 25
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
  }).refine(patch => patch.categoryId !== undefined || patch.projectId !== undefined, 'Provide at least one change.'),
})
export type ProposalInput = z.output<typeof proposalInput>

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
export type Payload = z.output<typeof payloadSchema>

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

export function fingerprint(row: Omit<SnapshotRow, 'after' | 'fingerprint'>, updatedAt: Date, description: string) {
  return sha([VERSION, row.id, row.accountId, updatedAt.toISOString(), row.date, row.amount, description,
    tuple(row.before), row.accountName, row.currency])
}

export function sealPayload(proposal: string, payload: Payload) {
  const field = (value: Targets['category']) => value === undefined ? [] : value === null ? [null] : [value.id, value.name]
  // PostgreSQL JSONB may reorder keys. Only the explicit v1 projection is hashed.
  return sha([proposal, payload.version, payload.selectedCount, field(payload.targets.category), field(payload.targets.project),
    payload.rows.map(row => [row.id, row.accountId, row.accountName, row.currency, row.date, row.amount,
      tuple(row.before), tuple(row.after), row.fingerprint])])
}

export function payloadFits(payload: unknown) {
  const json = JSON.stringify(payload)
  return json !== undefined && Buffer.byteLength(json) <= MAX_PAYLOAD_BYTES
}

export function readPayload(record: {
  id: string; payload: unknown; payloadVersion: number; reviewVersion: string; selectedCount: number; changedCount: number
}) {
  if (record.payloadVersion !== VERSION || !payloadFits(record.payload)) throw invalidSnapshot()
  const parsed = payloadSchema.safeParse(record.payload)
  if (!parsed.success) throw invalidSnapshot()
  const payload = parsed.data
  if (payload.selectedCount !== record.selectedCount || payload.rows.length !== record.changedCount
    || payload.rows.length > payload.selectedCount || payload.rows.some((row, index) =>
      (index > 0 && payload.rows[index - 1].id >= row.id) || sameValues(row.before, row.after)
      || !sameValues(afterValues(row.before, payload.targets), row.after))
    || sealPayload(record.id, payload) !== record.reviewVersion) throw invalidSnapshot()
  return payload
}
