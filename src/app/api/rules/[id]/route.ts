import { auth } from '@clerk/nextjs/server'
import { z } from 'zod'
import { prisma } from '@/lib/prisma'
import { ok, badRequest, unauthorized, notFound, serverError, businessTypeErrorResponse } from '@/lib/api-response'
import { resolveRulePayee, conflictsForSavedRule } from '@/lib/rules/rule-write'
import { assignmentSelect, assertAssignmentAllowed, getUserBusinessType } from '@/lib/business-type'

const ConditionDefSchema = z.object({
  field: z.enum([
    'description', 'payeeName', 'rawDescription', 'amount', 'currency',
    'accountName', 'notes', 'tag', 'date', 'month', 'dayOfWeek',
  ]),
  operator: z.enum([
    'contains', 'not_contains', 'equals', 'not_equals',
    'starts_with', 'ends_with', 'regex',
    'gt', 'lt', 'gte', 'lte', 'between',
    'in', 'oneOf', 'includes', 'excludes',
  ]),
  value: z.union([z.string(), z.number(), z.array(z.string()), z.tuple([z.number(), z.number()])]),
})

const ConditionGroupSchema = z.object({
  all: z.array(ConditionDefSchema).optional(),
  any: z.array(ConditionDefSchema).optional(),
}).refine((g) => (g.all ?? g.any ?? []).length > 0, { message: 'conditions must have at least one rule' })

const UpdateRuleSchema = z.object({
  name: z.string().min(1).optional(),
  priority: z.number().int().min(1).max(99).optional(),
  conditions: ConditionGroupSchema.optional(),
  categoryName: z.string().optional(),
  categoryId: z.string().nullable().optional(),
  payeeId: z.string().nullable().optional(),
  payeeName: z.string().nullable().optional(),
  workspaceId: z.string().nullable().optional(),
  setNotes: z.string().nullable().optional(),
  addTags: z.array(z.string()).optional(),
  isActive: z.boolean().optional(),
})

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { userId } = await auth()
    if (!userId) return unauthorized()

    const { id } = await params
    const existing = await prisma.categorizationRule.findFirst({ where: { id, userId } })
    if (!existing) return notFound('Rule not found')

    const body = await request.json()
    const parsed = UpdateRuleSchema.safeParse(body)
    if (!parsed.success) return badRequest(parsed.error.errors.map((e) => e.message).join(', '))

    const { payeeName, payeeId: rawPayeeId, ...rest } = parsed.data

    if (rest.workspaceId) {
      const project = await prisma.workspace.findFirst({
        where: { id: rest.workspaceId, userId },
        select: assignmentSelect,
      })
      if (!project) return badRequest('Project not found or does not belong to you')
      assertAssignmentAllowed(await getUserBusinessType(userId), project)
    }

    // Payees are never created implicitly — resolve an existing one or reject.
    // Tri-state: payeeId/payeeName both absent → untouched; resolves → set;
    // explicit null with no name → clear.
    let payeeId: string | null | undefined = undefined
    if (rawPayeeId !== undefined || payeeName !== undefined) {
      const resolved = await resolveRulePayee(userId, { payeeId: rawPayeeId, payeeName })
      if ('error' in resolved) return badRequest(resolved.error)
      payeeId = resolved.payeeId
    }

    const rule = await prisma.categorizationRule.update({
      where: { id },
      data: { ...rest, ...(payeeId !== undefined ? { payeeId } : {}) },
      include: {
        workspace: { select: { id: true, name: true } },
        categoryRef: { include: { group: true } },
        payee: true,
      },
    })
    const conflicts = await conflictsForSavedRule(userId, rule)
    return ok(rule, { conflicts })
  } catch (err) {
    const mapped = businessTypeErrorResponse(err)
    if (mapped) return mapped
    return serverError('Failed to update rule')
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
    const existing = await prisma.categorizationRule.findFirst({ where: { id, userId } })
    if (!existing) return notFound('Rule not found')

    await prisma.categorizationRule.delete({ where: { id } })
    return ok({ deleted: true })
  } catch {
    return serverError('Failed to delete rule')
  }
}
