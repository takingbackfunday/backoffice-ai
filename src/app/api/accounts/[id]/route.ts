import { z } from 'zod'
import { authedRoute } from '@/lib/api-handler'
import { NextResponse } from 'next/server'
import { badRequest, ok } from '@/lib/api-response'
import { accountImpact, changeAccount, deleteAccount, PendingImportError } from '@/lib/accounts'
import { prisma } from '@/lib/prisma'
import { DomainError } from '@/lib/domain/errors'
import { logger } from '@/lib/log'

const paramsSchema = z.object({ id: z.string().min(1) }).strict()
type Params = z.infer<typeof paramsSchema>
const expectedUpdatedAt = z.string().datetime({ precision: 3 })
const bodySchema = z.union([
  z.object({ name: z.string().trim().min(1).max(200), expectedUpdatedAt }).strict(),
  z.object({ archived: z.boolean(), expectedUpdatedAt }).strict(),
])

async function logged<T>(action: string, userId: string, id: string, run: () => Promise<T>) {
  const context = { action, userId, id }
  try {
    const result = await run()
    logger.info('accounts', 'Account request', { ...context, outcome: 'success' })
    return result
  } catch (error) {
    logger.warn('accounts', 'Account request', { ...context, outcome: error instanceof DomainError ? error.code : 'failed' })
    if (error instanceof DomainError) throw error
    throw new DomainError('Could not complete the account request. Try again.', 500, 'ACCOUNT_ERROR')
  }
}

export const PATCH = authedRoute<Params, z.infer<typeof bodySchema>>({
  paramsSchema, bodySchema,
  handler: async ({ userId, params: { id }, body }) => {
    const action = 'name' in body ? 'rename' : body.archived ? 'archive' : 'restore'
    try {
      return ok(await logged(action, userId, id, () => changeAccount(prisma, userId, id, body, body.expectedUpdatedAt)))
    } catch (error) {
      if (!(error instanceof PendingImportError)) throw error
      return NextResponse.json({ data: null, error: error.message, code: error.code, captureId: error.captureId }, { status: 409 })
    }
  },
})

export const GET = authedRoute<Params>({
  paramsSchema,
  handler: async ({ userId, params: { id } }) =>
    ok(await logged('review', userId, id, () => accountImpact(prisma, userId, id))),
})

export const DELETE = authedRoute<Params>({
  paramsSchema,
  handler: async ({ userId, params: { id }, request }) => {
    const query = new URL(request.url).searchParams
    const version = expectedUpdatedAt.safeParse(query.get('expectedUpdatedAt'))
    if (query.size !== 1 || !version.success) return badRequest('Provide the reviewed account version.')
    await logged('delete', userId, id, () => deleteAccount(prisma, userId, id, version.data))
    return new NextResponse(null, { status: 204 })
  },
})
