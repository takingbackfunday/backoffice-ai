import { auth } from '@clerk/nextjs/server'
import { prisma } from '@/lib/prisma'
import { ok, badRequest, unauthorized, notFound, serverError } from '@/lib/api-response'
import { projectFilter, withOwnedProjectSummary } from '@/lib/project-fields'
import { logger } from '@/lib/log'

export async function GET(request: Request) {
  try {
    const { userId } = await auth()
    if (!userId) return unauthorized()

    const { searchParams } = new URL(request.url)
    const filter = projectFilter(searchParams)
    if (!filter.ok) return badRequest(filter.error)
    const projectId = filter.projectId

    // Exact receipt navigation (D4): a supplied transactionId/receiptId is
    // owner-validated and scopes the query strictly. Repeated or empty keys
    // are a visible 400, and a missing/foreign (or mismatched-pair) target is
    // a 404 — never a silent fall back to the unfiltered list.
    const singleParam = (key: 'transactionId' | 'receiptId') => {
      const values = searchParams.getAll(key)
      if (values.length > 1) return { ok: false } as const
      const value = values[0]
      if (value !== undefined && (!value.trim() || value.length > 128)) return { ok: false } as const
      return { ok: true, value } as const
    }
    const txParam = singleParam('transactionId')
    if (!txParam.ok) return badRequest('Invalid transaction filter.')
    const transactionId = txParam.value
    const receiptParam = singleParam('receiptId')
    if (!receiptParam.ok) return badRequest('Invalid receipt filter.')
    const receiptId = receiptParam.value

    if (transactionId) {
      const transaction = await prisma.transaction.findFirst({
        where: { id: transactionId, account: { userId } },
        select: { id: true },
      })
      if (!transaction) return notFound('Transaction not found.')
    }
    if (receiptId) {
      const receipt = await prisma.receipt.findFirst({
        where: { id: receiptId, userId },
        select: { id: true, transactionId: true },
      })
      // When both targets are supplied they must describe the same link:
      // a receipt attached to a different (or no) transaction matches nothing.
      if (!receipt || (transactionId !== undefined && receipt.transactionId !== transactionId)) {
        return notFound('Receipt not found.')
      }
    }

    const receipts = await prisma.receipt.findMany({
      // A project filter must only match the caller's own project: receipts
      // carrying a foreign project link must not match (or disclose a count
      // through) a filter on that foreign project.
      where: {
        userId,
        ...(projectId ? { projectId, project: { is: { id: projectId, userId } } } : {}),
        ...(transactionId ? { transactionId } : {}),
        ...(receiptId ? { id: receiptId } : {}),
      },
      include: {
        transaction: {
          select: {
            id: true,
            date: true,
            amount: true,
            description: true,
            category: true,
          },
        },
        project: {
          select: { id: true, name: true, userId: true },
        },
      },
      orderBy: { createdAt: 'desc' },
    })

    return ok(receipts.map(r => withOwnedProjectSummary(userId, r)))
  } catch (err) {
    logger.error('receipts', 'GET error', { message: err instanceof Error ? err.message : String(err) })
    return serverError()
  }
}
