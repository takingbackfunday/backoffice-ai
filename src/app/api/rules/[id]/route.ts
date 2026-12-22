import { auth } from '@clerk/nextjs/server'
import { z } from 'zod'
import type { Prisma } from '@/generated/prisma/client'
import { withProjectAlias, withOwnedProjectSummary } from '@/lib/project-fields'
import { prisma } from '@/lib/prisma'
import { ok, badRequest, unauthorized, notFound, serverError, businessTypeErrorResponse, conflict } from '@/lib/api-response'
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

// Canonical `projectId`, with the legacy `workspaceId` alias dual-accepted
// (conflicting values are rejected by withProjectAlias).
const UpdateRuleSchema = withProjectAlias(z.object({
  name: z.string().min(1).optional(),
  priority: z.number().int().min(1).max(99).optional(),
  conditions: ConditionGroupSchema.optional(),
  categoryName: z.string().optional(),
  categoryId: z.string().nullable().optional(),
  payeeId: z.string().nullable().optional(),
  payeeName: z.string().nullable().optional(),
  projectId: z.string().min(1).nullish(),
  setNotes: z.string().nullable().optional(),
  addTags: z.array(z.string()).optional(),
  isActive: z.boolean().optional(),
  // Optimistic-concurrency revision (the rule's updatedAt when the editor was
  // opened). Optional for compatibility with non-manager callers; when sent,
  // the write only applies if the stored rule is still at that revision.
  expectedUpdatedAt: z.string().optional(),
}), 'canonical')


const RULE_INCLUDE = {
  project: { select: { id: true, name: true, userId: true } },
  categoryRef: { include: { group: true } },
  payee: true,
} as const

function parseExpectedUpdatedAt(value: string): Date | null {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? null : date
}

type RuleWithRelations = Prisma.CategorizationRuleGetPayload<{ include: typeof RULE_INCLUDE }>

/** 409 carrying the current rule so callers can offer a reload of the latest version. */
function staleRuleResponse(userId: string, current: RuleWithRelations) {
  return conflict('This rule was changed elsewhere. Reload the latest version before saving.', {
    meta: { code: 'STALE_RULE', currentUpdatedAt: current.updatedAt.toISOString() },
    // Live DTO only: an unverifiable stored project relation is nulled in
    // both mirrors; the stored row and its revision are untouched.
    data: withOwnedProjectSummary(userId, current),
  })
}

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { userId } = await auth()
    if (!userId) return unauthorized()

    const { id } = await params
    const existing = await prisma.categorizationRule.findFirst({ where: { id, userId }, include: RULE_INCLUDE })
    if (!existing) return notFound('Rule not found')

    const body = await request.json()
    const parsed = UpdateRuleSchema.safeParse(body)
    if (!parsed.success) return badRequest(parsed.error.errors.map((e) => e.message).join(', '))

    const { payeeName, payeeId: rawPayeeId, expectedUpdatedAt, projectId, ...rest } = parsed.data

    // Stale-editor guard: reject before touching anything when the caller
    // based this edit on an older revision of the rule.
    let expectedDate: Date | undefined
    if (expectedUpdatedAt !== undefined) {
      const parsedExpected = parseExpectedUpdatedAt(expectedUpdatedAt)
      if (!parsedExpected) return badRequest('expectedUpdatedAt must be a valid ISO timestamp')
      expectedDate = parsedExpected
      if (existing.updatedAt.getTime() !== expectedDate.getTime()) return staleRuleResponse(userId, existing)
    }

    if (projectId) {
      const project = await prisma.project.findFirst({
        where: { id: projectId, userId },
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

    const data = { ...rest, ...(projectId !== undefined ? { projectId } : {}), ...(payeeId !== undefined ? { payeeId } : {}) }
    let rule
    if (expectedDate) {
      // Atomic compare-and-swap on updatedAt: the update only lands while the
      // stored rule is still at the caller's revision, so a concurrent edit
      // (e.g. via MCP) landing after the check above cannot be overwritten.
      const { count } = await prisma.categorizationRule.updateMany({
        where: { id, userId, updatedAt: expectedDate },
        data,
      })
      if (count !== 1) {
        const current = await prisma.categorizationRule.findFirst({ where: { id, userId }, include: RULE_INCLUDE })
        if (!current) return notFound('Rule not found')
        return staleRuleResponse(userId, current)
      }
      rule = await prisma.categorizationRule.findFirst({ where: { id, userId }, include: RULE_INCLUDE })
      if (!rule) return serverError('Failed to update rule')
    } else {
      rule = await prisma.categorizationRule.update({ where: { id }, data, include: RULE_INCLUDE })
    }
    const conflicts = await conflictsForSavedRule(userId, rule)
    return ok(withOwnedProjectSummary(userId, rule), { conflicts })
  } catch (err) {
    const mapped = businessTypeErrorResponse(err)
    if (mapped) return mapped
    return serverError('Failed to update rule')
  }
}

export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { userId } = await auth()
    if (!userId) return unauthorized()

    const { id } = await params
    const existing = await prisma.categorizationRule.findFirst({ where: { id, userId }, include: RULE_INCLUDE })
    if (!existing) return notFound('Rule not found')

    // Optional CAS revision via ?expectedUpdatedAt=… (omitted by older callers,
    // which keep the unconditional delete).
    const expectedParam = new URL(request.url).searchParams.get('expectedUpdatedAt')
    let expectedDate: Date | undefined
    if (expectedParam) {
      const parsedExpected = parseExpectedUpdatedAt(expectedParam)
      if (!parsedExpected) return badRequest('expectedUpdatedAt must be a valid ISO timestamp')
      expectedDate = parsedExpected
      if (existing.updatedAt.getTime() !== expectedDate.getTime()) return staleRuleResponse(userId, existing)
    }

    if (expectedDate) {
      const { count } = await prisma.categorizationRule.deleteMany({
        where: { id, userId, updatedAt: expectedDate },
      })
      if (count !== 1) {
        const current = await prisma.categorizationRule.findFirst({ where: { id, userId }, include: RULE_INCLUDE })
        if (!current) return notFound('Rule not found')
        return staleRuleResponse(userId, current)
      }
    } else {
      await prisma.categorizationRule.delete({ where: { id } })
    }
    return ok({ deleted: true })
  } catch {
    return serverError('Failed to delete rule')
  }
}
