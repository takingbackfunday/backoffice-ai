import { auth } from '@clerk/nextjs/server'
import { z } from 'zod'
import { prisma } from '@/lib/prisma'
import { ok, badRequest, unauthorized, notFound, serverError, periodLockResponse, cashRowConflictResponse } from '@/lib/api-response'
import { recalcInvoiceStatus } from '@/lib/invoice-status'
import { computeInvoiceTotals, money } from '@/lib/money'

interface RouteParams { params: Promise<{ id: string; invoiceId: string; paymentId: string }> }

// Shared ownership check — returns invoice with lineItems+payments, or null
async function getOwnedInvoice(userId: string, projectId: string, invoiceId: string) {
  return prisma.invoice.findFirst({
    where: {
      id: invoiceId,
      OR: [
        { clientProfile: { workspace: { id: projectId, userId } } },
        { lease: { unit: { propertyProfile: { workspace: { id: projectId, userId } } } } },
        { tenant: { userId, leases: { some: { unit: { propertyProfile: { workspace: { id: projectId, userId } } } } } } },
        { applicant: { propertyProfile: { workspace: { id: projectId, userId } } } },
      ],
    },
    include: { lineItems: true, payments: true },
  })
}

// ── DELETE — remove a payment (refund) ────────────────────────────────────────
export async function DELETE(_req: Request, { params }: RouteParams) {
  try {
    const { userId } = await auth()
    if (!userId) return unauthorized()
    const { id, invoiceId, paymentId } = await params
    if (await prisma.reviewReceipt.findFirst({ where: { userId, actionType: 'RENT_PAYMENT_RECORD', targetIds: { has: paymentId } } })) {
      return badRequest('Correct this payment from its review receipt.')
    }

    const invoice = await getOwnedInvoice(userId, id, invoiceId)
    if (!invoice) return notFound('Invoice not found')
    if (invoice.status === 'VOID') return badRequest('Cannot modify payments on a voided invoice')
    const payment = invoice.payments.find(p => p.id === paymentId)
    if (!payment) return notFound('Payment not found')

    await prisma.$transaction(async tx => {
      await tx.invoicePayment.delete({ where: { id: paymentId } })
      await recalcInvoiceStatus(tx, invoiceId)
    })

    return ok({ id: paymentId })
  } catch (err) {
    return periodLockResponse(err) ?? cashRowConflictResponse(err) ?? serverError('Failed to remove payment')
  }
}

// ── PATCH — void/restore OR move payment to a different invoice ───────────────
const VoidSchema = z.object({ action: z.literal('void'), reason: z.string().max(500).optional() })
const RestoreSchema = z.object({ action: z.literal('restore') })
const MoveSchema = z.object({ action: z.literal('move'), targetInvoiceId: z.string().min(1) })
const PatchSchema = z.discriminatedUnion('action', [VoidSchema, RestoreSchema, MoveSchema])

export async function PATCH(req: Request, { params }: RouteParams) {
  try {
    const { userId } = await auth()
    if (!userId) return unauthorized()
    const { id, invoiceId, paymentId } = await params
    if (await prisma.reviewReceipt.findFirst({ where: { userId, actionType: 'RENT_PAYMENT_RECORD', targetIds: { has: paymentId } } })) {
      return badRequest('Correct this payment from its review receipt.')
    }

    const body = await req.json()
    const parsed = PatchSchema.safeParse(body)
    if (!parsed.success) return badRequest(parsed.error.errors.map(e => e.message).join(', '))

    // Handle legacy move (no action field) for backwards compat
    if ('targetInvoiceId' in body && !('action' in body)) {
      return handleMove(userId, id, invoiceId, paymentId, body.targetInvoiceId)
    }

    const data = parsed.data

    if (data.action === 'void') {
      const invoice = await getOwnedInvoice(userId, id, invoiceId)
      if (!invoice) return notFound('Invoice not found')
      if (invoice.status === 'VOID') return badRequest('Cannot void payment on a voided invoice')
      const payment = invoice.payments.find(p => p.id === paymentId)
      if (!payment) return notFound('Payment not found')
      if (payment.voidedAt) return badRequest('Payment is already voided')

      await prisma.$transaction(async tx => {
        await tx.invoicePayment.update({
          where: { id: paymentId },
          data: { voidedAt: new Date(), voidedBy: userId, voidReason: data.reason ?? null },
        })
        await recalcInvoiceStatus(tx, invoiceId)
      })
      return ok({ id: paymentId, action: 'void' })
    }

    if (data.action === 'restore') {
      const invoice = await getOwnedInvoice(userId, id, invoiceId)
      if (!invoice) return notFound('Invoice not found')
      const payment = invoice.payments.find(p => p.id === paymentId)
      if (!payment) return notFound('Payment not found')
      if (!payment.voidedAt) return badRequest('Payment is not voided')

      await prisma.$transaction(async tx => {
        await tx.invoicePayment.update({
          where: { id: paymentId },
          data: { voidedAt: null, voidedBy: null, voidReason: null },
        })
        await recalcInvoiceStatus(tx, invoiceId)
      })
      return ok({ id: paymentId, action: 'restore' })
    }

    if (data.action === 'move') {
      return handleMove(userId, id, invoiceId, paymentId, data.targetInvoiceId)
    }

    return badRequest('Invalid action')
  } catch (err) {
    return periodLockResponse(err) ?? cashRowConflictResponse(err) ?? serverError('Failed to update payment')
  }
}

async function handleMove(
  userId: string,
  projectId: string,
  invoiceId: string,
  paymentId: string,
  targetInvoiceId: string,
) {
  if (targetInvoiceId === invoiceId) return badRequest('Target invoice is the same as the current invoice')

  const [sourceInvoice, targetInvoice] = await Promise.all([
    prisma.invoice.findFirst({
      where: {
        id: invoiceId,
        OR: [
          { clientProfile: { workspace: { id: projectId, userId } } },
          { lease: { unit: { propertyProfile: { workspace: { id: projectId, userId } } } } },
          { tenant: { userId, leases: { some: { unit: { propertyProfile: { workspace: { id: projectId, userId } } } } } } },
          { applicant: { propertyProfile: { workspace: { id: projectId, userId } } } },
        ],
      },
      include: { lineItems: true, payments: true },
    }),
    prisma.invoice.findFirst({
      where: {
        id: targetInvoiceId,
        OR: [
          { clientProfile: { workspace: { id: projectId, userId } } },
          { lease: { unit: { propertyProfile: { workspace: { id: projectId, userId } } } } },
          { tenant: { userId, leases: { some: { unit: { propertyProfile: { workspace: { id: projectId, userId } } } } } } },
          { applicant: { propertyProfile: { workspace: { id: projectId, userId } } } },
        ],
      },
      include: { lineItems: true, payments: true },
    }),
  ])

  if (!sourceInvoice) return notFound('Source invoice not found')
  if (!targetInvoice) return notFound('Target invoice not found')
  if (sourceInvoice.status === 'VOID') return badRequest('Cannot move payments from a voided invoice')
  if (targetInvoice.status === 'VOID') return badRequest('Cannot move payment to a voided invoice')
  if (targetInvoice.status === 'PAID') return badRequest('Target invoice is already fully paid')

  const payment = sourceInvoice.payments.find(p => p.id === paymentId)
  if (!payment) return notFound('Payment not found')

  const { total: targetTotal, paid: targetPaid } = computeInvoiceTotals(targetInvoice)
  const targetRemaining = targetTotal.minus(targetPaid)

  if (money(payment.amount).gt(targetRemaining.plus(money('0.001')))) {
    return badRequest(
      `Payment amount (${money(payment.amount).toFixed(2)}) exceeds remaining balance on target invoice (${targetRemaining.toFixed(2)})`
    )
  }

  await prisma.$transaction(async tx => {
    await tx.invoicePayment.update({ where: { id: paymentId }, data: { invoiceId: targetInvoiceId } })
    await recalcInvoiceStatus(tx, invoiceId)
    await recalcInvoiceStatus(tx, targetInvoiceId)
  })

  return ok({ id: paymentId, targetInvoiceId })
}
