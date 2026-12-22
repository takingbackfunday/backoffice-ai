import { z } from 'zod'
import { badRequest, notFound, ok } from '@/lib/api-response'
import {
  deletePolicy, getPolicy, previewProration, propertyAccountingEnabled, savePolicy,
} from '@/lib/tax-close/proration-service'
import { withProjectAlias } from '@/lib/project-fields'
import { readJsonBody, taxCloseRoute, withPolicyProjectIds, withProrationProjectIds } from '../../_lib'

const workpaceId = z.string().trim().min(1).max(200)
// Legacy service target: canonical `targetProjectIds` normalizes to
// `targetWorkspaceIds` (arrays included); `customWeights` keys stay untouched.
const BodySchema = withProjectAlias(z.object({
  method: z.enum(['EQUAL', 'UNIT_COUNT', 'SQUARE_FOOTAGE', 'GROSS_RENT_SHARE', 'CUSTOM_WEIGHTS']),
  targetWorkspaceIds: z.array(workpaceId).min(1).max(200),
  customWeights: z.record(z.string(), z.number().int().positive()).optional(),
  timeWeighted: z.boolean().optional(),
  includeLand: z.boolean().optional(),
  expectedRevision: z.number().int().min(0).optional(),
}))

function disabled() {
  return notFound('Shared-overhead proration is not enabled for this deployment.')
}

/** Saved policy (if any) plus its live preview against the current books. */
export const GET = taxCloseRoute(async ({ userId, params }) => {
  if (!propertyAccountingEnabled()) return disabled()
  const policy = await getPolicy(userId, params.closeId)
  const preview = policy ? await previewProration(userId, params.closeId) : null
  const response = ok({
    policy: withPolicyProjectIds(policy),
    preview: preview ? { result: withProrationProjectIds(preview.result), error: preview.error } : null,
  })
  response.headers.set('Cache-Control', 'private, no-store')
  return response
})

/** Save/replace the policy. Attended only: no MCP or bearer-token writes. */
export const PUT = taxCloseRoute(async ({ userId, params, request }) => {
  if (!propertyAccountingEnabled()) return disabled()
  const parsed = BodySchema.safeParse(await readJsonBody(request))
  if (!parsed.success) {
    return badRequest(parsed.error.issues.map(i => i.message).join('; '))
  }
  const policy = await savePolicy(userId, params.closeId, parsed.data, userId)
  return ok({ policy: withPolicyProjectIds(policy) })
}, { attended: true })

/** Remove the saved policy. Attended only. */
export const DELETE = taxCloseRoute(async ({ userId, params }) => {
  if (!propertyAccountingEnabled()) return disabled()
  const deleted = await deletePolicy(userId, params.closeId)
  return ok({ deleted })
}, { attended: true })
