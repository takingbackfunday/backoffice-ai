import { auth } from '@clerk/nextjs/server'
import { z } from 'zod'
import { prisma } from '@/lib/prisma'
import { ok, badRequest, unauthorized, notFound, serverError, periodLockResponse } from '@/lib/api-response'
import { logger } from '@/lib/log'

const UpdatePayeeSchema = z.object({
  name: z.string().min(1).optional(),
  defaultCategoryId: z.string().nullable().optional(),
  // 1099 vendor link (Checkpoint E); null unlinks.
  vendorId: z.string().nullable().optional(),
  // Per-payee 1099 payment-method override (Checkpoint E gap close); null = infer.
  networkDisposition: z.enum(['REPORTABLE', 'NETWORK']).nullable().optional(),
})

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { userId } = await auth()
    if (!userId) return unauthorized()

    const { id } = await params
    const existing = await prisma.payee.findFirst({ where: { id, userId } })
    if (!existing) return notFound('Payee not found')

    const body = await request.json()
    const parsed = UpdatePayeeSchema.safeParse(body)
    if (!parsed.success) return badRequest(parsed.error.errors.map((e) => e.message).join(', '))

    // Verify defaultCategoryId belongs to this user
    if (parsed.data.defaultCategoryId) {
      const cat = await prisma.category.findFirst({ where: { id: parsed.data.defaultCategoryId, userId } })
      if (!cat) return badRequest('Category not found or does not belong to you')
    }

    // Verify vendorId belongs to this user (null unlinks)
    if (parsed.data.vendorId) {
      const vendor = await prisma.vendor.findFirst({ where: { id: parsed.data.vendorId, userId } })
      if (!vendor) return badRequest('Vendor not found or does not belong to you')
    }

    const payee = await prisma.payee.update({
      where: { id },
      data: parsed.data,
      include: { defaultCategory: { include: { group: true } } },
    })

    return ok(payee)
  } catch (err) {
    logger.error('payees-id', 'PATCH error', { message: err instanceof Error ? err.message : String(err) })
    return serverError('Failed to update payee')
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
    const existing = await prisma.payee.findFirst({ where: { id, userId } })
    if (!existing) return notFound('Payee not found')

    // Nullify payeeId on related transactions (scoped to this user's accounts)
    await prisma.transaction.updateMany({
      where: { payeeId: id, account: { userId } },
      data: { payeeId: null },
    })

    await prisma.payee.delete({ where: { id } })
    return ok({ deleted: true })
  } catch (err) {
    const locked = periodLockResponse(err)
    if (locked) return locked
    logger.error('payees-id', 'DELETE error', { message: err instanceof Error ? err.message : String(err) })
    return serverError('Failed to delete payee')
  }
}
