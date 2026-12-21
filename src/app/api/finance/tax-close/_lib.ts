import { auth } from '@clerk/nextjs/server'
import { unauthorized, forbidden, serverError, periodLockResponse } from '@/lib/api-response'
import { resolveIsTenantRole } from '@/lib/role-guard'
import { TaxCloseServiceError } from '@/lib/tax-close/service'
import { checkAttendedRequest, isBrowserSessionRequest } from '@/lib/attended-request'
import { withProjectId } from '@/lib/project-fields'

type Handler = (ctx: { userId: string; request: Request; params: Record<string, string> }) => Promise<Response>

/**
 * Shared wrapper for the app-facing tax-close routes: Clerk session auth plus
 * `TaxCloseServiceError` → status mapping. The API contract mirrors the MCP
 * tools, but a 409 stale-revision conflict stays a 409 (never folded into a
 * generic 500) so the UI can offer a refresh.
 */
export function taxCloseRoute(handler: Handler, options: { attended?: boolean } = {}) {
  return async (request: Request, route?: { params: Promise<Record<string, string>> }) => {
    try {
      if (options.attended && !isBrowserSessionRequest(request)) return unauthorized()
      const { userId, sessionId, sessionClaims } = await auth({ acceptsToken: 'session_token' })
      if (!userId) return unauthorized()
      if (await resolveIsTenantRole(userId, sessionClaims)) return forbidden()
      if (options.attended) {
        const refusal = checkAttendedRequest(request, sessionId)
        if (refusal) return refusal
      }
      const params = route ? await route.params : {}

      return await handler({ userId, request, params })
    } catch (error) {
      const locked = periodLockResponse(error)
      if (locked) return locked
      if (error instanceof TaxCloseServiceError) {
        return Response.json(
          { data: null, error: error.message, ...(error.code ? { meta: { code: error.code } } : {}) },
          { status: error.status },
        )
      }
      console.error('[tax-close] route failed')
      return serverError()
    }
  }
}

export async function readJsonBody(request: Request): Promise<unknown> {
  return request.json().catch(() => null)
}

/**
 * Additive canonical aliases for live tax-close DTOs (SDD Task 4.2, step A):
 * every row keeps its legacy `workspaceId`/`targetWorkspaceIds` and gains the
 * matching `projectId`/`targetProjectIds`. Schema-directed only — call these
 * at declared sites on freshly built service results. Never apply to stored
 * snapshots, sealed batch payloads/receipts, fingerprints/hashes, review
 * progress state, or dynamic-key records (`propertyOwners`, `customWeights`,
 * `ownerMap`, `allocationVersions`, labels), which pass through by reference.
 */
type ProjectRow = { workspaceId?: string | null }

export function withProjectRows<T extends ProjectRow>(rows: readonly T[] | null | undefined) {
  if (!rows) return rows
  return rows.map(row => withProjectId(row))
}

type ScheduleELike = {
  properties: Array<ProjectRow & { line19Detail?: ProjectRow[] }>
  sharedOverhead?: (ProjectRow & { line19Detail?: ProjectRow[] }) | null
}

export function withScheduleEProjectIds<T extends ScheduleELike>(scheduleE: T) {
  const property = (row: ScheduleELike['properties'][number]) => ({
    ...withProjectId(row),
    ...(row.line19Detail ? { line19Detail: row.line19Detail.map(detail => withProjectId(detail)) } : {}),
  })
  return {
    ...scheduleE,
    properties: scheduleE.properties.map(property),
    sharedOverhead: scheduleE.sharedOverhead ? property(scheduleE.sharedOverhead) : scheduleE.sharedOverhead,
  }
}

type ProrationLike = { weights?: ProjectRow[]; allocations?: ProjectRow[] }

/** Maps a proration result/schedule; error-only schedules pass through untouched. */
export function withProrationProjectIds<T extends object>(schedule: T | null | undefined) {
  if (!schedule) return schedule
  const like = schedule as ProrationLike
  return {
    ...schedule,
    ...('weights' in like && like.weights ? { weights: like.weights.map(row => withProjectId(row)) } : {}),
    ...('allocations' in like && like.allocations ? { allocations: like.allocations.map(row => withProjectId(row)) } : {}),
  }
}

export function withPolicyProjectIds<T extends { targetWorkspaceIds?: readonly string[]; targetProjectIds?: readonly string[] }>(
  policy: T | null | undefined,
) {
  if (!policy || policy.targetProjectIds != null || !policy.targetWorkspaceIds) return policy
  return { ...policy, targetProjectIds: [...policy.targetWorkspaceIds] }
}
