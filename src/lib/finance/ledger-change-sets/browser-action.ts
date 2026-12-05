import { auth, clerkClient } from '@clerk/nextjs/server'
import { canUseFinance, FINANCE_READ } from '@/lib/mcp/finance-access'
import { closeVelocityEnabled } from '@/lib/workspaces/close-velocity-config'
import { periodLockResponse } from '@/lib/api-response'
import { changeSetOrigin } from './config'
import { actionBody, attributionProposalInput, LedgerChangeSetError, proposalId } from './policy'
import { changeSets } from './server'

function failure(error: string, status: number) {
  return Response.json({ data: null, error }, { status, headers: { 'Cache-Control': 'no-store' } })
}

function changeSetMutation<Context>(run: (request: Request, context: Context, userId: string) => Promise<unknown>) {
  return async (request: Request, context: Context) => {
    if (request.headers.has('authorization') || !request.headers.has('cookie')) return failure('Unauthorized.', 401)

    let userId: string
    try {
      const session = await auth({ acceptsToken: 'session_token' })
      if (!session.userId || !session.sessionId) return failure('Unauthorized.', 401)
      userId = session.userId
    } catch {
      return failure('Sign-in is temporarily unavailable.', 503)
    }

    const origin = changeSetOrigin()
    if (!origin) return failure('Record not found.', 404)
    if (request.headers.get('origin') !== origin) return failure('Forbidden.', 403)

    try {
      const user = await (await clerkClient()).users.getUser(userId)
      if (!canUseFinance([FINANCE_READ], false, user.publicMetadata.role)) return failure('Forbidden.', 403)
    } catch {
      return failure('Sign-in is temporarily unavailable.', 503)
    }

    try {
      const data = await run(request, context, userId)
      return Response.json({ data, error: null }, { headers: { 'Cache-Control': 'private, no-store' } })
    } catch (error) {
      const locked = periodLockResponse(error)
      if (locked) return locked
      if (error instanceof LedgerChangeSetError) return failure(error.message, error.status)
      console.error('[ledger-change-sets] browser mutation failed')
      return failure('Backoffice could not complete the operation.', 500)
    }
  }
}

async function json(request: Request) {
  if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') return undefined
  return request.json().catch(() => undefined)
}

export function changeSetAction(action: 'apply' | 'discard') {
  return changeSetMutation(async (request, context: { params: Promise<{ id: string }> }, userId) => {
    const parsedId = proposalId.safeParse((await context.params).id)
    if (!parsedId.success) throw new LedgerChangeSetError(404, 'Record not found.')
    const body = actionBody.safeParse(await json(request))
    if (!body.success) throw new LedgerChangeSetError(400, 'Expected a JSON review version.')
    return changeSets.resolve(userId, parsedId.data, body.data.reviewVersion, action)
  })
}

export const proposeAttributionBatch = changeSetMutation(async (request, _context, userId) => {
  if (!closeVelocityEnabled()) throw new LedgerChangeSetError(404, 'Record not found.')
  const body = attributionProposalInput.safeParse(await json(request))
  if (!body.success) throw new LedgerChangeSetError(400, 'Provide a valid request ID, year and 1–200 distinct suggested assignments.')
  return changeSets.proposeAttribution(userId, body.data)
})
