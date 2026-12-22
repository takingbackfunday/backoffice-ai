import { auth } from '@clerk/nextjs/server'
import { prisma } from '@/lib/prisma'
import { ok, badRequest, unauthorized, serverError } from '@/lib/api-response'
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

    const receipts = await prisma.receipt.findMany({
      // A project filter must only match the caller's own project: receipts
      // carrying a foreign project link must not match (or disclose a count
      // through) a filter on that foreign project.
      where: { userId, ...(projectId ? { projectId, project: { is: { id: projectId, userId } } } : {}) },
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
