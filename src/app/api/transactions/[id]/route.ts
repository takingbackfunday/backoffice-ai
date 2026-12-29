import { z } from 'zod'
import type { Prisma } from '@/generated/prisma/client'
import { prisma } from '@/lib/prisma'
import { ok, badRequest, conflict } from '@/lib/api-response'
import { authedRoute } from '@/lib/api-handler'
import { DomainError } from '@/lib/domain/errors'
import { hasSplitsRefusal } from '@/lib/ledger/splits'
import { transactionHasSplits } from '@/lib/ledger/splits-service'
import { commitAssignment, previewAssignment } from '@/lib/domain/assignment'
import { AssignmentCommitBodySchema } from '@/lib/domain/review-schemas'
import { requireReviewPilot } from '@/lib/domain/review-pilot'
import { withProjectAlias, withOwnedProjectRelation } from '@/lib/project-fields'
import { deleteConflictFromError, deleteOwnedTransactions } from '@/lib/transactions/delete-transactions'
import { MatchedMovementEditError, runMatchedLegShapeEdit } from '@/lib/transactions/movement-edit-guard'

const ParamsSchema = z.object({ id: z.string() })

export const GET = authedRoute<{ id: string }>({
  paramsSchema: ParamsSchema,
  handler: async ({ userId, params, request }) => {
    const reviewId = new URL(request.url).searchParams.get('reviewId')
    if (reviewId !== null) {
      requireReviewPilot()
      if (!reviewId) return badRequest('Choose a review.')
    }
    return ok(await previewAssignment(prisma, userId, params.id, reviewId ?? undefined))
  },
})

const ordinaryEdit = z.object({
  description: z.string().min(1).optional(),
  amount: z.number().optional(),
  date: z.string().datetime().optional().transform((v) => v ? new Date(v) : undefined),
  category: z.string().nullable().optional(),
  categoryId: z.string().nullable().optional(),
  payeeId: z.string().nullable().optional(),
  notes: z.string().nullable().optional(),
  tags: z.array(z.string()).optional(),
}).strict()
const UpdateTransactionSchema = withProjectAlias(z.union([AssignmentCommitBodySchema, ordinaryEdit]), 'canonical')

export const PATCH = authedRoute<{ id: string }, z.infer<typeof UpdateTransactionSchema>>({
  paramsSchema: ParamsSchema,
  bodySchema: UpdateTransactionSchema,
  handler: async ({ userId, params, body }) => {
    if ('projectId' in body) {
      if (body.reviewId) requireReviewPilot()
      return ok(await commitAssignment(prisma, userId, params.id, body))
    }
    const existing = await prisma.transaction.findFirst({
      where: { id: params.id, account: { userId } },
    })
    if (!existing) return badRequest('Transaction not found')

    // Splits are canonical for category, project and amount: other writers
    // must refuse with 409 HAS_SPLITS (SDD §3.9).
    const touchesLedgerShape = body.category !== undefined || body.categoryId !== undefined ||
      body.amount !== undefined
    if (touchesLedgerShape && await transactionHasSplits(prisma, params.id)) {
      const refusal = hasSplitsRefusal(true)!
      return conflict(refusal.message, { meta: { code: refusal.code } })
    }

    if (body.categoryId) {
      const cat = await prisma.category.findFirst({ where: { id: body.categoryId, userId } })
      if (!cat) return badRequest('Category not found or does not belong to you')
    }
    if (body.payeeId) {
      const payee = await prisma.payee.findFirst({ where: { id: body.payeeId, userId } })
      if (!payee) return badRequest('Payee not found or does not belong to you')
    }

    const write = (db: Pick<Prisma.TransactionClient, 'transaction'>) => db.transaction.update({
      where: {
        id: params.id, account: { userId },
        ...(touchesLedgerShape ? { splits: { none: {} } } : {}),
        ...(body.date || body.amount !== undefined ? { invoicePayment: null, securityDepositEvent: null, bill: null } : {}),
      },
      data: body,
      include: {
        account: true,
        project: true,
        categoryRef: { include: { group: true } },
        payee: true,
      },
    }).catch(error => {
      if ((error as { code?: string } | null)?.code === 'P2025') return null
      throw error
    })

    let updated
    try {
      updated = body.amount !== undefined || body.date !== undefined
        ? await runMatchedLegShapeEdit(userId, params.id, write)
        : await write(prisma)
    } catch (error) {
      if (error instanceof MatchedMovementEditError) {
        return conflict(error.message, { meta: { code: error.code } })
      }
      if (error instanceof DomainError) {
        if (error.code === 'NOT_FOUND') return badRequest('Transaction not found')
        return conflict(error.message, { meta: { code: error.code } })
      }
      throw error
    }
    if (!updated) return conflict('This transaction changed or is linked. Refresh before editing.')

    return ok(withOwnedProjectRelation(userId, updated))
  },
})

export const DELETE = authedRoute<{ id: string }>({
  paramsSchema: ParamsSchema,
  handler: async ({ userId, params }) => {
    // Shared atomic core (SDD Slice B): cascade confirmation is skipped for
    // single-row backwards compatibility (`false`), while period-lock,
    // linked-record blockers, voided-payment unlink and ownership are
    // identical to bulk delete.
    let result
    try {
      result = await deleteOwnedTransactions(prisma, userId, [params.id], false)
    } catch (error) {
      const mapped = deleteConflictFromError(error, [params.id])
      if (!mapped) throw error
      const first = mapped.blockers[0]
      return first
        ? conflict(first.message, { data: { blockers: mapped.blockers }, meta: { code: first.code } })
        : conflict(mapped.message, { data: { blockers: mapped.blockers }, meta: { code: mapped.code } })
    }

    if (result.ok) return ok({ deleted: true })

    const first = result.blockers[0]
    if (first?.code === 'NOT_FOUND') return badRequest('Transaction not found')
    if (first) return conflict(first.message, { data: { blockers: result.blockers }, meta: { code: first.code } })
    return conflict('Transactions changed while deleting. Refresh and try again.', {
      data: { blockers: result.blockers },
      meta: { code: result.code },
    })
  },
})
