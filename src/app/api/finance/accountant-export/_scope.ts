import { z } from 'zod/v4'
import { ACCOUNTANT_EXPORT_MAX_ACCOUNTS, FinanceExportInputError } from '@/lib/mcp/finance-report'
import { assignmentConflict, normalizeProjectFields } from '@/lib/project-aliases'

const id = z.string().trim().min(1).max(128)

/**
 * JSON body shape for a saved-handoff scope (preview body, and the `scope`
 * of a save). Only the canonical project field is declared here; the
 * deprecated alias is canonicalized before parsing by
 * `normalizeAccountantExportScopeInput` below. The GET-style `unassigned`
 * sugar is accepted here; date-range and `businessOnly` combination rules
 * stay in `parseFinanceExportScope` inside the service.
 */
export const accountantExportScopeSchema = z.strictObject({
  dateFrom: z.iso.date(),
  dateTo: z.iso.date(),
  accountIds: z.array(id).min(1).max(ACCOUNTANT_EXPORT_MAX_ACCOUNTS),
  projectId: id.nullable().optional(),
  unassigned: z.boolean().optional(),
  businessOnly: z.boolean().optional(),
})

export type AccountantExportScopeBody = z.infer<typeof accountantExportScopeSchema>

/**
 * Canonicalize the deprecated project alias before `safeParse`. Accepts
 * either a bare scope object (preview body) or a save body carrying the
 * scope under `scope`; non-objects pass through untouched so the schema
 * reports the validation error. Conflicting canonical/alias values throw
 * a 400 `FinanceExportInputError` (mapped by the route error handler).
 */
export function normalizeAccountantExportScopeInput(input: unknown): unknown {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return input
  const record = input as Record<string, unknown>
  const nested = record.scope
  if (nested && typeof nested === 'object' && !Array.isArray(nested)) {
    const normalizedScope = normalizeProjectFields(nested, 'canonical')
    if (!normalizedScope) throw new FinanceExportInputError(assignmentConflict, 400)
    return { ...record, scope: normalizedScope }
  }
  const normalized = normalizeProjectFields(record, 'canonical')
  if (!normalized) throw new FinanceExportInputError(assignmentConflict, 400)
  return normalized
}

/**
 * Convert a validated body to the scope handed to the snapshot service:
 * `unassigned: true` becomes `projectId: null`; explicit non-null project
 * fields combined with it are rejected like the live GET route.
 */
export function toAccountantExportScopeInput(body: AccountantExportScopeBody) {
  const { unassigned, ...scope } = body
  if (unassigned === false) {
    throw new FinanceExportInputError('unassigned must be true when supplied.', 400)
  }
  if (!unassigned) return scope
  if (scope.projectId != null) {
    throw new FinanceExportInputError('projectId and unassigned cannot be combined.', 400)
  }
  return { ...scope, projectId: null }
}
