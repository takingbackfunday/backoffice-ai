import { auth } from '@clerk/nextjs/server'
import { prisma } from '@/lib/prisma'
import { ok, badRequest, businessTypeErrorResponse, unauthorized, notFound, serverError } from '@/lib/api-response'
import { assignmentSelect, assertAssignmentAllowed, getUserBusinessType } from '@/lib/business-type'
import { withProjectAlias, withOwnedProjectSummary } from '@/lib/project-fields'
import { z } from 'zod'
import { resolveRulePayee } from '@/lib/rules/rule-write'

// Accept a suggestion → create the real CategorizationRule.
// Canonical `projectId`, with the legacy `workspaceId` alias dual-accepted
// (conflicting values are rejected by withProjectAlias).
const AssignmentOverride = withProjectAlias(z.object({ projectId: z.string().min(1).nullish() }), 'canonical')
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { userId } = await auth()
    if (!userId) return unauthorized()

    const { id } = await params
    const suggestion = await prisma.ruleSuggestion.findFirst({
      where: { id, userId, status: 'PENDING' },
    })
    if (!suggestion) return notFound('Suggestion not found')

    // Allow caller to override any fields (user may have edited the suggestion)
    const raw = await request.text()
    let overrides: Record<string, unknown>
    try {
      overrides = raw.trim() ? JSON.parse(raw) : {}
    } catch {
      return badRequest('Invalid suggestion overrides')
    }
    const assignment = AssignmentOverride.safeParse(overrides)
    if (!assignment.success) return badRequest(assignment.error.issues[0].message)

    const conditions = (overrides.conditions ?? suggestion.conditions) as object
    const categoryName = (overrides.categoryName as string | undefined) ?? suggestion.categoryName
    const categoryId = (overrides.categoryId as string | null | undefined) ?? suggestion.categoryId ?? null
    const { projectId = suggestion.projectId } = assignment.data
    let projectName: string | null = null
    if (projectId) {
      const project = await prisma.project.findFirst({
        where: { id: projectId, userId },
        select: assignmentSelect,
      })
      if (!project) return badRequest('Project not found or does not belong to you')
      assertAssignmentAllowed(await getUserBusinessType(userId), project)
      projectName = project.name
    }
    // Stored RuleSuggestion.workspaceName is never rewritten on accept; the
    // name above (from the live project) only shapes the new rule's title.
    const workspaceName = projectName

    // Payee: explicit overrides resolve-or-reject (never create implicitly);
    // no override → keep the suggestion's own payee (validated when created).
    const rawPayeeId = overrides.payeeId as string | null | undefined
    const rawPayeeName = overrides.payeeName as string | null | undefined
    let payeeId: string | null
    let payeeName: string | null
    if (rawPayeeId !== undefined || rawPayeeName !== undefined) {
      const resolved = await resolveRulePayee(userId, { payeeId: rawPayeeId, payeeName: rawPayeeName })
      if ('error' in resolved) return badRequest(resolved.error)
      payeeId = resolved.payeeId
      payeeName = resolved.payeeName
    } else {
      payeeId = suggestion.payeeId ?? null
      payeeName = suggestion.payeeName
    }

    const ruleName = `${categoryName}${payeeName ? ` — ${payeeName}` : ''}${workspaceName ? ` [${workspaceName}]` : ''} (suggested)`

    const [rule] = await prisma.$transaction([
      prisma.categorizationRule.create({
        data: {
          userId,
          name: ruleName,
          priority: 50,
          conditions,
          categoryName,
          categoryId,
          payeeId,
          projectId,
          isActive: true,
        },
        include: {
          project: { select: { id: true, name: true, userId: true } },
          categoryRef: { include: { group: true } },
          payee: true,
        },
      }),
      prisma.ruleSuggestion.update({
        where: { id, userId, status: 'PENDING' },
        data: { status: 'ACCEPTED' },
      }),
    ])

    // Dual output: canonical project/projectId beside legacy workspace/workspaceId.
    return ok(withOwnedProjectSummary(userId, rule))
  } catch (err) {
    return businessTypeErrorResponse(err) ?? serverError('Failed to accept suggestion')
  }
}

// Ignore a single suggestion
export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { userId } = await auth()
    if (!userId) return unauthorized()

    const { id } = await params
    const suggestion = await prisma.ruleSuggestion.findFirst({
      where: { id, userId, status: 'PENDING' },
    })
    if (!suggestion) return notFound('Suggestion not found')

    await prisma.ruleSuggestion.update({ where: { id }, data: { status: 'IGNORED' } })
    return ok({ ignored: true })
  } catch {
    return serverError('Failed to ignore suggestion')
  }
}
