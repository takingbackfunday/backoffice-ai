import { auth } from '@clerk/nextjs/server'
import { z } from 'zod'
import { prisma } from '@/lib/prisma'
import { ok, badRequest, unauthorized, notFound, serverError, periodLockResponse } from '@/lib/api-response'
import { requireLockedImpactConfirmation } from '@/lib/period-locks/guard'
import { checkAttendedRequest } from '@/lib/attended-request'
import { logger } from '@/lib/log'

const UpdateCategorySchema = z.object({
  name: z.string().min(1).optional(),
  groupId: z.string().optional(),
  sortOrder: z.number().int().optional(),
  // Owner-tagged 1099 candidate category (Checkpoint E gap close).
  is1099Trackable: z.boolean().optional(),
  expectedLockedRowCount: z.number().int().nonnegative().optional(),
  statementRole: z.enum([
    'TRANSFER', 'CARD_PAYMENT', 'OWNER_DRAW', 'OWNER_CONTRIBUTION', 'LOAN_PROCEEDS',
    'LOAN_PRINCIPAL', 'DEPOSIT_HELD', 'DEPOSIT_RETURNED', 'CAPITAL_PURCHASE',
  ]).nullable().optional(),
})

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { userId, sessionId } = await auth()
    if (!userId) return unauthorized()

    const { id } = await params
    const existing = await prisma.category.findFirst({ where: { id, userId } })
    if (!existing) return notFound('Category not found')

    const body = await request.json()
    const parsed = UpdateCategorySchema.safeParse(body)
    if (!parsed.success) return badRequest(parsed.error.errors.map((e) => e.message).join(', '))

    // Verify new groupId belongs to user if provided
    if (parsed.data.groupId) {
      const group = await prisma.categoryGroup.findFirst({
        where: { id: parsed.data.groupId, userId },
      })
      if (!group) return badRequest('Target group not found or does not belong to you')
    }

    const { expectedLockedRowCount, ...data } = parsed.data
    if (expectedLockedRowCount !== undefined) {
      const refused = checkAttendedRequest(request, sessionId)
      if (refused) return refused
    }
    const category = await prisma.$transaction(async tx => {
      if (data.statementRole !== undefined || data.groupId !== undefined || data.name !== undefined) {
        await requireLockedImpactConfirmation(tx, userId, { categoryId: id }, expectedLockedRowCount)
      }
      return tx.category.update({ where: { id, userId }, data })
    })

    return ok(category)
  } catch (err) {
    const locked = periodLockResponse(err)
    if (locked) return locked
    logger.error('categories-id', 'PATCH error', { message: err instanceof Error ? err.message : String(err) })
    return serverError('Failed to update category')
  }
}

export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { userId } = await auth()
    if (!userId) return unauthorized()

    const { id } = await params
    const existing = await prisma.category.findFirst({
      where: { id, userId },
      include: { _count: { select: { transactions: true, splits: true } } },
    })
    if (!existing) return notFound('Category not found')

    if (existing._count.transactions > 0) {
      return badRequest('Cannot delete category: it has transactions')
    }
    if (existing._count.splits > 0) {
      return badRequest('Cannot delete category: it is used by transaction splits')
    }

    await prisma.category.delete({ where: { id } })
    return ok({ deleted: true })
  } catch (err) {
    const locked = periodLockResponse(err)
    if (locked) return locked
    logger.error('categories-id', 'DELETE error', { message: err instanceof Error ? err.message : String(err) })
    return serverError('Failed to delete category')
  }
}
