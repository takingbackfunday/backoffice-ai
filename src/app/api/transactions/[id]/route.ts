import { z } from 'zod'
import { prisma } from '@/lib/prisma'
import { ok, badRequest, conflict } from '@/lib/api-response'
import { authedRoute } from '@/lib/api-handler'
import { hasSplitsRefusal } from '@/lib/ledger/splits'
import { transactionHasSplits } from '@/lib/ledger/splits-service'
import { commitAssignment, previewAssignment } from '@/lib/domain/assignment'
import { AssignmentCommitBodySchema } from '@/lib/domain/review-schemas'
import { requireReviewPilot } from '@/lib/domain/review-pilot'
import { DomainError } from '@/lib/domain/errors'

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
const UpdateTransactionSchema = z.preprocess(value => {
  if (!value || typeof value !== 'object' || !('workspaceId' in value)) return value
  const { workspaceId, ...rest } = value
  if ('projectId' in rest && rest.projectId !== workspaceId) return value
  return { ...rest, projectId: workspaceId }
}, z.union([AssignmentCommitBodySchema, ordinaryEdit]))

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
    const updated = await prisma.transaction.update({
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
      if (error?.code === 'P2025') return null
      throw error
    })
    if (!updated) return conflict('This transaction changed or is linked. Refresh before editing.')

    return ok({ ...updated, workspace: updated.project, workspaceId: updated.projectId })
  },
})

export const DELETE = authedRoute<{ id: string }>({
  paramsSchema: ParamsSchema,
  handler: async ({ userId, params }) => {
    const existing = await prisma.transaction.findFirst({
      where: { id: params.id, account: { userId } },
    })
    if (!existing) return badRequest('Transaction not found')

    await prisma.$transaction([
      prisma.invoicePaymentSuggestion.deleteMany({ where: { transactionId: params.id } }),
      prisma.transaction.delete({ where: { id: params.id, account: { userId }, invoicePayment: null, securityDepositEvent: null, bill: null } }),
    ]).catch(error => {
      if (error?.code === 'P2025') throw new DomainError('Correct the linked record before deleting this transaction.')
      throw error
    })
    return ok({ deleted: true })
  },
})
