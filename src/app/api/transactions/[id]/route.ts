import { z } from 'zod'
import { prisma } from '@/lib/prisma'
import { ok, badRequest, conflict } from '@/lib/api-response'
import { authedRoute } from '@/lib/api-handler'
import { hasSplitsRefusal } from '@/lib/ledger/splits'
import { transactionHasSplits } from '@/lib/ledger/splits-service'
import { editableTransactionWhere } from '@/lib/mcp/finance-scope'
import { assignmentSelect, assertAssignmentAllowed, getUserBusinessType } from '@/lib/business-type'

const ParamsSchema = z.object({ id: z.string() })

const UpdateTransactionSchema = z.object({
  description: z.string().min(1).optional(),
  amount: z.number().optional(),
  date: z.string().datetime().optional().transform((v) => v ? new Date(v) : undefined),
  category: z.string().nullable().optional(),
  categoryId: z.string().nullable().optional(),
  payeeId: z.string().nullable().optional(),
  notes: z.string().nullable().optional(),
  workspaceId: z.string().min(1).nullable().optional(),
  projectId: z.string().min(1).nullable().optional(),
  tags: z.array(z.string()).optional(),
}).refine(data => data.projectId === undefined || data.workspaceId === undefined || data.projectId === data.workspaceId,
  'Conflicting assignment fields.').transform(({ projectId, ...rest }) =>
  projectId === undefined ? rest : { ...rest, workspaceId: projectId })

export const PATCH = authedRoute<{ id: string }, z.infer<typeof UpdateTransactionSchema>>({
  paramsSchema: ParamsSchema,
  bodySchema: UpdateTransactionSchema,
  handler: async ({ userId, params, body }) => {
    const existing = await prisma.transaction.findFirst({
      where: { id: params.id, account: { userId } },
    })
    if (!existing) return badRequest('Transaction not found')

    // Splits are canonical for category, project and amount: other writers
    // must refuse with 409 HAS_SPLITS (SDD §3.9).
    const touchesLedgerShape = body.category !== undefined || body.categoryId !== undefined ||
      body.workspaceId !== undefined || body.amount !== undefined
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
    if (body.workspaceId) {
      const project = await prisma.workspace.findFirst({
        where: { id: body.workspaceId, userId },
        select: assignmentSelect,
      })
      if (!project) return badRequest('Project not found or does not belong to you')
      assertAssignmentAllowed(await getUserBusinessType(userId), project)
    }

    const assigning = body.workspaceId !== undefined && body.workspaceId !== existing.workspaceId
    const updated = await prisma.transaction.update({
      where: {
        id: params.id,
        ...(assigning ? {
          updatedAt: existing.updatedAt, splits: { none: {} }, securityDepositEvent: null,
          AND: [editableTransactionWhere(userId)],
        } : {}),
      },
      data: body,
      include: {
        account: true,
        workspace: true,
        categoryRef: { include: { group: true } },
        payee: true,
      },
    }).catch(error => {
      if (assigning && error?.code === 'P2025') return null
      throw error
    })
    if (!updated) return conflict('This transaction changed or is linked. Refresh before changing its assignment.')

    return ok(updated)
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
      prisma.invoicePayment.updateMany({
        where: { transactionId: params.id },
        data: { transactionId: null, sourceDeleted: true },
      }),
      prisma.invoicePaymentSuggestion.deleteMany({ where: { transactionId: params.id } }),
      prisma.transaction.delete({ where: { id: params.id } }),
    ])
    return ok({ deleted: true })
  },
})
