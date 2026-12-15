import { auth } from '@clerk/nextjs/server'
import { z } from 'zod'
import { prisma } from '@/lib/prisma'
import { ok, badRequest, unauthorized, notFound, serverError, periodLockResponse, cashRowConflictResponse } from '@/lib/api-response'
import { recalcInvoiceStatus } from '@/lib/invoice-status'
import { assertCashRowUnlinked, CashRowConflictError } from '@/lib/cash-row-exclusivity'
import { liveSuggestions } from '@/lib/invoice-matching'
import { lockRows } from '@/lib/domain/scope'

const ReviewSchema = z.object({
  suggestionId: z.string().min(1),
  action: z.enum(['accept', 'dismiss']),
})

// GET — list pending suggestions; supports optional ?invoiceId=X filter
export async function GET(request: Request) {
  try {
    const { userId } = await auth()
    if (!userId) return unauthorized()

    const { searchParams } = new URL(request.url)
    const invoiceId = searchParams.get('invoiceId') ?? undefined

    const suggestions = await liveSuggestions(prisma, userId, { invoiceId })

    return ok(suggestions, { count: suggestions.length })
  } catch {
    return serverError('Failed to fetch suggestions')
  }
}

// POST — accept or dismiss a suggestion
export async function POST(request: Request) {
  try {
    const { userId } = await auth()
    if (!userId) return unauthorized()

    const body = await request.json()
    const parsed = ReviewSchema.safeParse(body)
    if (!parsed.success) return badRequest(parsed.error.errors.map(e => e.message).join(', '))

    const { suggestionId, action } = parsed.data

    const suggestion = await prisma.invoicePaymentSuggestion.findFirst({
      where: { id: suggestionId, userId, status: 'PENDING' },
    })
    if (!suggestion) return notFound('Suggestion not found')

    if (action === 'dismiss') {
      await prisma.invoicePaymentSuggestion.update({
        where: { id: suggestionId },
        data: { status: 'DISMISSED' },
      })
      return ok({ status: 'DISMISSED' })
    }

    await prisma.$transaction(async tx => {
      await lockRows(tx, userId, [suggestion.transactionId])
      const [current] = await liveSuggestions(tx, userId, { id: suggestionId })
      if (!current || current.transactionId !== suggestion.transactionId || current.invoiceId !== suggestion.invoiceId) {
        throw new CashRowConflictError('Review the current assignment, currency and invoice balance.')
      }
      await assertCashRowUnlinked(tx, suggestion.transactionId)

      await tx.invoicePayment.create({
        data: {
          invoiceId: current.invoiceId,
          amount: current.transaction.amount,
          paidDate: current.transaction.date,
          transactionId: suggestion.transactionId,
          notes: `Matched via suggestion (${suggestion.confidence} confidence)`,
        },
      })

      // DRAFT invoices are implicitly activated when a payment is accepted.
      await recalcInvoiceStatus(tx, current.invoiceId, { activateDraft: true })

      await tx.invoicePaymentSuggestion.update({
        where: { id: suggestionId },
        data: { status: 'ACCEPTED' },
      })

      // Dismiss any other pending suggestions for this same transaction
      await tx.invoicePaymentSuggestion.updateMany({
        where: { userId, transactionId: suggestion.transactionId, status: 'PENDING', id: { not: suggestionId } },
        data: { status: 'DISMISSED' },
      })
    }, { isolationLevel: 'Serializable' })

    return ok({ status: 'ACCEPTED' })
  } catch (err) {
    return periodLockResponse(err) ?? cashRowConflictResponse(err) ?? serverError('Failed to review suggestion')
  }
}
