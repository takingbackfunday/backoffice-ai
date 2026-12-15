import { auth } from '@clerk/nextjs/server'
import { z } from 'zod'
import { badRequest, unauthorized, forbidden, notFound, serverError, periodLockResponse, depositEvidenceResponse, cashRowConflictResponse, businessTypeErrorResponse } from '@/lib/api-response'
import { NotFoundError } from '@/lib/not-found-error'
import { resolveIsTenantRole } from '@/lib/role-guard'
import { NextResponse } from 'next/server'
import { DomainError } from '@/lib/domain/errors'

type HandlerCtx<P = void, B = void> = {
  userId: string
  params: P
  body: B
  request: Request
}

type HandlerFn<P, B> = (ctx: HandlerCtx<P, B>) => Promise<import('next/server').NextResponse>

type NextRouteCtx = { params: Promise<unknown> }

/**
 * Wraps a Next.js App Router handler with auth, Zod validation, and error handling.
 *
 * Eliminates per-route boilerplate:
 *   - Auth extraction (Clerk) + tenant-role rejection
 *   - Params awaiting
 *   - Body parsing + Zod validation
 *   - Try/catch → error responses
 *   - NotFoundError → 404
 *
 * @example
 * // POST /api/projects (no dynamic params)
 * export const POST = authedRoute({
 *   bodySchema: CreateProjectSchema,
 *   handler: async ({ userId, body }) => { ... },
 * })
 *
 * @example
 * // GET /api/projects/[id]/invoices/[invoiceId]
 * export const GET = authedRoute<{ id: string; invoiceId: string }>({
 *   handler: async ({ userId, params }) => { ... },
 * })
 */
export function authedRoute<P = void, B = void>(opts: {
  paramsSchema?: z.ZodType<P>
  bodySchema?: z.ZodType<unknown>
  /** Routes that tenants are allowed to call (e.g. shared portal endpoints). Default false. */
  allowTenant?: boolean
  enabled?: () => boolean
  handler: HandlerFn<P, B>
}) {
  return async (request: Request, route?: NextRouteCtx) => {
    try {
      const { userId, sessionClaims } = await auth()
      if (!userId) return unauthorized()
      if (opts.allowTenant !== true && await resolveIsTenantRole(userId, sessionClaims)) return forbidden()
      if (opts.enabled && !opts.enabled()) return notFound()

      const rawParams = route ? await route.params : {}
      let params: P
      if (opts.paramsSchema) {
        const parsedParams = opts.paramsSchema.safeParse(rawParams)
        if (!parsedParams.success) {
          return badRequest(parsedParams.error.issues.map(i => `${i.path.join('.') || 'params'}: ${i.message}`).join('; '))
        }
        params = parsedParams.data as P
      } else {
        params = rawParams as P
      }

      let body = undefined as B
      if (opts.bodySchema) {
        let raw: unknown
        try {
          raw = await request.json()
        } catch {
          return badRequest('Invalid JSON body')
        }
        const parsed = opts.bodySchema.safeParse(raw)
        if (!parsed.success) {
          return badRequest(parsed.error.issues.map(i => i.message).join('; '))
        }
        body = parsed.data as B
      }

      return await opts.handler({ userId, params, body, request })
    } catch (err) {
      if (err instanceof DomainError) {
        return NextResponse.json({ data: null, error: err.message, code: err.code }, { status: err.status })
      }
      const mapped = periodLockResponse(err) ?? depositEvidenceResponse(err) ?? cashRowConflictResponse(err) ?? businessTypeErrorResponse(err)
      if (mapped) return mapped
      if (err instanceof NotFoundError) {
        return notFound(err.message)
      }
      console.error(err)
      return serverError()
    }
  }
}
