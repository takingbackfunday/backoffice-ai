import { z } from 'zod'
import { NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { authedRoute } from '@/lib/api-handler'
import { badRequest, notFound, ok, periodLockResponse } from '@/lib/api-response'
import { assertWorkspaceAssignmentAllowed } from '@/lib/business-type'
import { ledgerSplitsEnabled } from '@/lib/ledger/splits-config'
import {
  SplitServiceError,
  getTransactionSplits,
  setTransactionSplits,
  unsplitTransaction,
} from '@/lib/ledger/splits-service'
import { TaxCloseError } from '@/lib/tax-close/types'

const ParamsSchema = z.object({ id: z.string() })

const SplitLineSchema = z.object({
  amountCents: z.number().int(),
  categoryId: z.string().min(1).nullable().optional(),
  workspaceId: z.string().min(1).nullable().optional(),
  debtId: z.string().min(1).nullable().optional(),
  notes: z.string().max(2000).nullable().optional(),
})

const PutSchema = z.object({
  expectedSplitRevision: z.number().int().min(0),
  idempotencyKey: z.string().min(1).max(200).optional(),
  lines: z.array(SplitLineSchema).max(50),
})

const DeleteQuerySchema = z.object({
  expectedSplitRevision: z.coerce.number().int().min(0),
  keepLineId: z.string().min(1).optional(),
})

function splitError(err: unknown): NextResponse | null {
  const locked = periodLockResponse(err)
  if (locked) return locked
  if (err instanceof SplitServiceError) {
    return NextResponse.json(
      { data: null, error: err.message, ...(err.code ? { meta: { code: err.code } } : {}) },
      { status: err.status },
    )
  }
  if (err instanceof TaxCloseError) return badRequest(err.message)
  return null
}

/** Owner-scoped split state (SDD §3.9). Reads never depend on the flag. */
export const GET = authedRoute<{ id: string }>({
  paramsSchema: ParamsSchema,
  handler: async ({ userId, params }) => {
    try {
      return ok(await getTransactionSplits(userId, params.id))
    } catch (err) {
      const mapped = splitError(err)
      if (mapped) return mapped
      throw err
    }
  },
})

/** Write API — gated by `LEDGER_SPLITS_ENABLED` (default off). */
export const PUT = authedRoute<{ id: string }, z.infer<typeof PutSchema>>({
  paramsSchema: ParamsSchema,
  bodySchema: PutSchema,
  handler: async ({ userId, params, body }) => {
    if (!ledgerSplitsEnabled()) return notFound()
    try {
      const workspaceIds = [...new Set(body.lines.flatMap(line => line.workspaceId ? [line.workspaceId] : []))]
      if (workspaceIds.length > 0) {
        const workspaces = await prisma.workspace.findMany({
          where: { userId, id: { in: workspaceIds } },
          select: { id: true, type: true },
        })
        const byId = new Map(workspaces.map(w => [w.id, w.type]))
        for (const workspaceId of workspaceIds) {
          const workspaceType = byId.get(workspaceId)
          if (workspaceType) await assertWorkspaceAssignmentAllowed(userId, workspaceType)
        }
      }
      return ok(await setTransactionSplits(userId, params.id, {
        lines: body.lines,
        expectedSplitRevision: body.expectedSplitRevision,
        ...(body.idempotencyKey ? { idempotencyKey: body.idempotencyKey } : {}),
      }))
    } catch (err) {
      const mapped = splitError(err)
      if (mapped) return mapped
      throw err
    }
  },
})

/**
 * Unsplit: the surviving line (the only line, or `keepLineId`) is promoted to
 * the parent and must equal the parent amount. Write API — gated by
 * `LEDGER_SPLITS_ENABLED`.
 */
export const DELETE = authedRoute<{ id: string }>({
  paramsSchema: ParamsSchema,
  handler: async ({ userId, params, request }) => {
    if (!ledgerSplitsEnabled()) return notFound()
    const query = DeleteQuerySchema.safeParse(Object.fromEntries(new URL(request.url).searchParams))
    if (!query.success) return badRequest('expectedSplitRevision is required and must be a non-negative integer.')
    try {
      return ok(await unsplitTransaction(userId, params.id, query.data))
    } catch (err) {
      const mapped = splitError(err)
      if (mapped) return mapped
      throw err
    }
  },
})
