import { auth } from '@clerk/nextjs/server'
import { notFound, unauthorized, serverError, periodLockResponse } from '@/lib/api-response'
import { checkAttendedRequest, isBrowserSessionRequest } from '@/lib/attended-request'
import { ledgerSplitsEnabled } from '@/lib/ledger/splits-config'
import { debtEscrowEnabled } from '@/lib/debts/escrow-config'
import { EscrowServiceError } from '@/lib/debts/escrow-service'
import { DebtSplitError } from '@/lib/debts/policy'

type Handler = (ctx: { userId: string; request: Request; params: Record<string, string> }) => Promise<Response>

/**
 * Shared wrapper for the PITI escrow routes (R3): Clerk session auth, the
 * LEDGER_SPLITS + DEBT_ESCROW flags (404 when off), and service-error →
 * status mapping. Writes are attended (cookie session + same-origin, no
 * bearer token) so escrow entries stay app-only; reads use plain session auth.
 */
export function debtEscrowRoute(handler: Handler, options: { attended?: boolean } = {}) {
  return async (request: Request, route?: { params: Promise<Record<string, string>> }) => {
    try {
      if (options.attended && !isBrowserSessionRequest(request)) return unauthorized()
      const { userId, sessionId } = await auth({ acceptsToken: 'session_token' })
      if (!userId || (options.attended && !sessionId)) return unauthorized()
      if (!ledgerSplitsEnabled() || !debtEscrowEnabled()) return notFound('Record not found.')
      if (options.attended) {
        const refusal = checkAttendedRequest(request, sessionId)
        if (refusal) return refusal
      }
      const params = route ? await route.params : {}

      return await handler({ userId, request, params })
    } catch (error) {
      const locked = periodLockResponse(error)
      if (locked) return locked
      if (error instanceof EscrowServiceError || error instanceof DebtSplitError) {
        return Response.json(
          { data: null, error: error.message, ...(error.code ? { meta: { code: error.code } } : {}) },
          { status: error.status },
        )
      }
      console.error('[debt-escrow] route failed')
      return serverError()
    }
  }
}

export async function readJsonBody(request: Request): Promise<unknown> {
  return request.json().catch(() => null)
}
