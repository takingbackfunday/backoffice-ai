import { auth } from '@clerk/nextjs/server'
import { prisma } from '@/lib/prisma'
import { withWorkspaceId } from '@/lib/project-fields'
import { ok, unauthorized, serverError } from '@/lib/api-response'

export async function GET() {
  try {
    const { userId } = await auth()
    if (!userId) return unauthorized()

    const suggestions = await prisma.ruleSuggestion.findMany({
      where: { userId, status: 'PENDING' },
      include: {
        categoryRef: { include: { group: true } },
        payee: true,
        project: { select: { id: true, userId: true } },
      },
      orderBy: { createdAt: 'desc' },
    })

    // Dual output on a live DTO only: a non-null stored assignment that is
    // not verifiably the caller's is nulled (id and name) without rewriting
    // the stored suggestion. A null assignment keeps its stored label.
    return ok(suggestions.map((s) => {
      const { project, ...rest } = s
      const foreign = rest.projectId != null && !(project?.userId === userId && project.id === rest.projectId)
      const row = foreign ? { ...rest, projectId: null, workspaceName: null } : rest
      return { ...withWorkspaceId(row), projectName: row.workspaceName }
    }))
  } catch {
    return serverError('Failed to fetch suggestions')
  }
}

// Bulk ignore all pending suggestions
export async function DELETE() {
  try {
    const { userId } = await auth()
    if (!userId) return unauthorized()

    const { count } = await prisma.ruleSuggestion.updateMany({
      where: { userId, status: 'PENDING' },
      data: { status: 'IGNORED' },
    })

    return ok({ ignored: count })
  } catch {
    return serverError('Failed to ignore suggestions')
  }
}
