import { createHash } from 'node:crypto'
import { z } from 'zod/v4'
import { id } from '@/lib/mcp/finance-scope'
import { toCanonicalProjectFields } from '@/lib/project-fields-v4'
import { MAX_PAYLOAD_BYTES, QUOTA, QUOTA_WINDOW_MS } from '@/lib/finance/ledger-change-sets/policy'

export const VERSION = 1
export const LIFETIME_MS = 10 * 60_000
export { MAX_PAYLOAD_BYTES, QUOTA, QUOTA_WINDOW_MS }

export const intentIdSchema = z.uuid().toLowerCase()
export const actionBody = z.strictObject({ reviewVersion: z.string().regex(/^[0-9a-f]{64}$/) })

export const previewInput = z.strictObject({
  transactionId: id,
  // Always present: a project ID to set/change, or null to clear.
  projectId: id.nullable().optional().describe('Required project ID, or null to clear.'),
  workspaceId: id.nullable().optional().describe('Deprecated alias for projectId.'),
}).transform(toCanonicalProjectFields).pipe(z.strictObject({ transactionId: id, projectId: id.nullable() }))
export type PreviewInput = z.output<typeof previewInput>

export const applyInput = z.strictObject({
  // Only the preview's ID. The patch comes only from the stored intent.
  intentId: intentIdSchema,
})
export type ApplyInput = z.output<typeof applyInput>

export class PropertyChangeError extends Error {
  constructor(readonly status: 400 | 404 | 409 | 410 | 503, message: string) { super(message) }
}
export const notFound = () => new PropertyChangeError(404, 'Record not found.')
export const stale = () => new PropertyChangeError(409, 'The reviewed transaction or destination changed. Nothing was applied. Preview a new change.')
const invalidIntent = () => new PropertyChangeError(409, 'This property change cannot be verified.')

const sha = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')

const storedId = z.string().min(1)
const project = z.strictObject({ projectId: storedId.nullable(), projectName: z.string().nullable() })
  .refine(tuple => (tuple.projectId === null) === (tuple.projectName === null))
export type ProjectSide = z.output<typeof project>

const closeImpactEntry = z.strictObject({
  closeId: storedId,
  taxYear: z.number().int().min(2000).max(2100),
  allocationProjects: z.array(z.strictObject({
    projectId: storedId, projectName: z.string().nullable(),
  })).max(25),
})
export type CloseImpactEntry = z.output<typeof closeImpactEntry>

const payloadSchema = z.strictObject({
  version: z.literal(VERSION),
  transactionId: storedId,
  accountId: storedId,
  accountName: z.string(),
  currency: z.string(),
  date: z.iso.datetime({ precision: 3 }),
  amount: z.string().regex(/^-?\d+\.\d{2}$/),
  before: project,
  after: project,
  sideEffects: z.literal('none: invoice matching is not run'),
  closeImpact: z.array(closeImpactEntry).max(100),
})
export type Payload = z.output<typeof payloadSchema>

export function sameProject(left: ProjectSide, right: ProjectSide) {
  return left.projectId === right.projectId && left.projectName === right.projectName
}

export function fingerprint(row: {
  id: string
  accountId: string
  accountName: string
  currency: string
  date: string
  amount: string
  before: ProjectSide
}, updatedAt: Date, description: string) {
  return sha([VERSION, row.id, row.accountId, updatedAt.toISOString(), row.date, row.amount, description,
    row.before.projectId, row.before.projectName, row.accountName, row.currency])
}

export function sealPayload(intent: string, payload: Payload) {
  return sha([intent, payload.version, payload.transactionId,
    payload.before.projectId, payload.before.projectName,
    payload.after.projectId, payload.after.projectName,
    payload.accountId, payload.accountName, payload.currency, payload.date, payload.amount])
}

export function payloadFits(payload: unknown) {
  const json = JSON.stringify(payload)
  return json !== undefined && Buffer.byteLength(json) <= MAX_PAYLOAD_BYTES
}

export function readPayload(record: {
  id: string
  transactionId: string
  payload: unknown
  payloadVersion: number
  reviewVersion: string
}) {
  if (record.payloadVersion !== VERSION || !payloadFits(record.payload)) throw invalidIntent()
  const parsed = payloadSchema.safeParse(record.payload)
  if (!parsed.success) throw invalidIntent()
  const payload = parsed.data
  if (payload.transactionId !== record.transactionId
    || sameProject(payload.before, payload.after)
    || sealPayload(record.id, payload) !== record.reviewVersion) throw invalidIntent()
  return payload
}
