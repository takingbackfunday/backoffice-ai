import { auth } from '@clerk/nextjs/server'
import { z } from 'zod'
import { prisma } from '@/lib/prisma'
import { ok, badRequest, unauthorized, notFound, serverError, periodLockResponse } from '@/lib/api-response'
import { periodLocksEnabled, requireLockedImpactConfirmation } from '@/lib/period-locks/guard'
import { checkAttendedRequest } from '@/lib/attended-request'
import { logger } from '@/lib/log'

const UpdateGroupSchema = z.object({
  name: z.string().min(1).optional(),
  sortOrder: z.number().int().optional(),
  taxType: z.enum(['income', 'expense', 'non_deductible']).nullable().optional(),
  expectedLockedRowCount: z.number().int().nonnegative().optional(),
})

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { userId, sessionId } = await auth()
    if (!userId) return unauthorized()

    const { id } = await params
    const existing = await prisma.categoryGroup.findFirst({ where: { id, userId } })
    if (!existing) return notFound('Category group not found')

    const body = await request.json()
    const parsed = UpdateGroupSchema.safeParse(body)
    if (!parsed.success) return badRequest(parsed.error.errors.map((e) => e.message).join(', '))

    const { expectedLockedRowCount, ...data } = parsed.data
    if (data.taxType !== undefined && !periodLocksEnabled()) return notFound()
    if (expectedLockedRowCount !== undefined) {
      const refused = checkAttendedRequest(request, sessionId)
      if (refused) return refused
    }
    const group = await prisma.$transaction(async tx => {
      if (data.name !== undefined || data.taxType !== undefined) await requireLockedImpactConfirmation(tx, userId,
        { categoryRef: { groupId: id, userId } }, expectedLockedRowCount)
      return tx.categoryGroup.update({ where: { id, userId }, data, include: { categories: { orderBy: { sortOrder: 'asc' } } } })
    })

    return ok(group)
  } catch (err) {
    const locked = periodLockResponse(err)
    if (locked) return locked
    logger.error('category-groups-id', 'PATCH error', { message: err instanceof Error ? err.message : String(err) })
    return serverError('Failed to update category group')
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
    const existing = await prisma.categoryGroup.findFirst({
      where: { id, userId },
      include: { categories: { include: { _count: { select: { transactions: true } } } } },
    })
    if (!existing) return notFound('Category group not found')

    // Refuse if any category has transactions
    const hasTransactions = existing.categories.some((c) => c._count.transactions > 0)
    if (hasTransactions) {
      return badRequest('Cannot delete group: one or more categories have transactions')
    }

    await prisma.categoryGroup.delete({ where: { id } })
    return ok({ deleted: true })
  } catch (err) {
    const locked = periodLockResponse(err)
    if (locked) return locked
    logger.error('category-groups-id', 'DELETE error', { message: err instanceof Error ? err.message : String(err) })
    return serverError('Failed to delete category group')
  }
}
