import { auth } from '@clerk/nextjs/server'
import { prisma } from '@/lib/prisma'
import { ok, badRequest, unauthorized, serverError } from '@/lib/api-response'
import { projectFilter } from '@/lib/project-fields'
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
      where: { userId, ...(projectId ? { projectId } : {}) },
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
          select: { id: true, name: true },
        },
      },
      orderBy: { createdAt: 'desc' },
    })

    return ok(receipts.map((r) => ({ ...r, workspace: r.project ?? null, workspaceId: r.projectId })))
  } catch (err) {
    logger.error('receipts', 'GET error', { message: err instanceof Error ? err.message : String(err) })
    return serverError()
  }
}
