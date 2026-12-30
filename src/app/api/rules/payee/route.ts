import { NextResponse } from 'next/server'
import { z } from 'zod/v4'
import { authedRoute } from '@/lib/api-handler'
import { applyInput, previewInput } from '@/lib/mcp/saved-rule-domain'
import { FinanceInputError } from '@/lib/mcp/finance-data'
import { applyRuleChange, previewRuleChange } from '@/lib/mcp/saved-rule-service'

const PAYEE_RULE_APPROVAL_CHANNEL = 'web_payee_offer'

const id = z.string().trim().min(1).max(128)
const priority = z.number().int().min(1).max(99)

const variantsSchema = z.array(z.string().trim().min(1).max(200))
  .min(1)
  .max(10)
  .refine(
    variants => new Set(variants.map(variant => variant.toLowerCase())).size === variants.length,
    'Variants must be distinct (case-insensitive).',
  )

const scopeSchema = z.strictObject({
  accountIds: z.array(id).min(1).max(50)
    .refine(ids => new Set(ids).size === ids.length, 'Account IDs must be distinct.'),
  dateFrom: z.iso.date(),
  dateTo: z.iso.date(),
}).refine(scope => scope.dateFrom <= scope.dateTo, 'dateFrom must be on or before dateTo.')

const baseFields = {
  draftId: z.uuid(),
  payeeId: id,
  categoryId: id.nullable(),
  variants: variantsSchema,
  priority,
  scope: scopeSchema,
}

const bodySchema = z.discriminatedUnion('action', [
  z.strictObject({ ...baseFields, action: z.literal('preview') }),
  z.strictObject({
    ...baseFields,
    action: z.literal('save'),
    previewHash: z.string().regex(/^[0-9a-f]{64}$/),
    expiresAt: z.iso.datetime(),
    requestId: z.uuid(),
  }),
])

type ParsedBody = z.output<typeof bodySchema>

function buildChange(body: ParsedBody) {
  return {
    op: 'create' as const,
    draftId: body.draftId,
    definition: {
      name: `Payee: ${body.variants[0]}`.slice(0, 120),
      priority: body.priority,
      isActive: true,
      conditions: {
        op: 'or' as const,
        defs: body.variants.map(value => ({
          field: 'description' as const,
          operator: 'contains' as const,
          value,
        })),
      },
      categoryId: body.categoryId,
      payeeId: body.payeeId,
      projectId: null,
      setNotes: null,
      addTags: [] as string[],
    },
  }
}

function fail(status: number, error: string) {
  return NextResponse.json({ error }, { status })
}

type ImportEquivalent = {
  evaluatedCount: number
  target: { after: { predicateMatches: number; wins: number; shadowedMatches: number } | null } | null
  actionChanges: number
  actionChangeByField: Record<string, number>
  competingRules: { ruleId: string; ruleName: string; priority: number; count: number }[]
  competingRulesTruncated: boolean
}

function projectPreview(
  preview: Awaited<ReturnType<typeof previewRuleChange>>,
  fallbackRuleName: string,
  payeeId: string,
  categoryId: string | null,
) {
  const targets = preview.targets as {
    payee?: { id?: unknown; name?: unknown } | null
    category?: { id?: unknown; name?: unknown } | null
  } | null
  const payee = targets?.payee
  const category = targets?.category
  if (payee?.id !== payeeId || typeof payee.name !== 'string' || !payee.name) {
    throw new Error('Payee target was not resolved for this owner.')
  }
  if (categoryId !== null && (category?.id !== categoryId || typeof category.name !== 'string' || !category.name)) {
    throw new Error('Category target was not resolved for this owner.')
  }
  const simulation = preview.simulation as { importEquivalent?: ImportEquivalent } | null
  const equivalent = simulation?.importEquivalent
  if (!equivalent) throw new Error('Scoped simulation was not returned.')
  const after = equivalent.target?.after ?? null
  return {
    previewHash: preview.previewHash,
    expiresAt: preview.expiresAt,
    ruleName: preview.after?.name ?? fallbackRuleName,
    payeeName: payee.name,
    categoryName: categoryId !== null && category ? category.name as string : null,
    impact: {
      evaluatedCount: equivalent.evaluatedCount,
      matches: after?.predicateMatches ?? 0,
      wins: after?.wins ?? 0,
      shadowed: after?.shadowedMatches ?? 0,
      actionChanges: equivalent.actionChanges,
      actionChangeByField: equivalent.actionChangeByField,
      competingRules: equivalent.competingRules.map(rule => ({
        ruleId: rule.ruleId,
        ruleName: rule.ruleName,
        priority: rule.priority,
        count: rule.count,
      })),
      competingRulesTruncated: equivalent.competingRulesTruncated,
    },
  }
}

function errorResponse(error: unknown) {
  if (error instanceof FinanceInputError) {
    const message = error.message
    if (message.startsWith('stale_preview:') || message.includes('changed since it was previewed')) {
      return fail(409, 'The preview is no longer current. Preview the rule again before saving.')
    }
    if (message.startsWith('preview_expired:')) {
      return fail(409, 'This preview has expired. Preview the rule again before saving.')
    }
    if (message.startsWith('request_conflict:')) {
      return NextResponse.json({ error: 'This request ID was already used for a different rule change.', checkRules: true }, { status: 409 })
    }
    if (message === 'A rule with this draft already exists.') {
      return NextResponse.json({ error: 'A rule for this draft already exists.', checkRules: true }, { status: 409 })
    }
    const safe = message
      .replace(/\bpreview_rule_change\b/g, 'the rule preview')
      .replace(/\bapply_rule_change\b/g, 'saving the rule')
      .replace(/^[a-z_]+:\s*/, '')
    return fail(400, safe || 'Invalid rule input.')
  }
  const code = error && typeof error === 'object' ? (error as { code?: string }).code : undefined
  if (code === 'P2002') return NextResponse.json({ error: 'This rule change conflicts with an existing rule.', checkRules: true }, { status: 409 })
  if (code === 'P2034') return fail(409, 'Rules changed concurrently. Please try again.')
  return fail(500, 'Unable to process the payee rule request. Please try again.')
}

export const POST = authedRoute({
  handler: async ({ userId, request }) => {
    let raw: unknown
    try {
      raw = await request.json()
    } catch {
      return fail(400, 'Invalid JSON body.')
    }
    const body = bodySchema.safeParse(raw)
    if (!body.success) return fail(400, body.error.issues[0]?.message ?? 'Invalid request body.')

    const change = buildChange(body.data)
    try {
      if (body.data.action === 'preview') {
        const input = previewInput.safeParse({ change, scope: body.data.scope })
        if (!input.success) return fail(400, 'Invalid rule preview scope or definition.')
        const preview = await previewRuleChange(userId, {
          change: input.data.change,
          scope: input.data.scope,
        })
        return NextResponse.json(projectPreview(
          preview, input.data.change.op === 'create' ? input.data.change.definition.name : '',
          body.data.payeeId, body.data.categoryId,
        ))
      }

      const input = applyInput.safeParse({
        change,
        scope: body.data.scope,
        previewHash: body.data.previewHash,
        expiresAt: body.data.expiresAt,
        requestId: body.data.requestId,
      })
      if (!input.success) return fail(400, 'Invalid rule save input.')
      const result = await applyRuleChange(userId, input.data, PAYEE_RULE_APPROVAL_CHANNEL)
      return NextResponse.json({
        ruleId: result.ruleId,
        replayed: result.replayed,
        historicalRowsChanged: 0,
      })
    } catch (error) {
      return errorResponse(error)
    }
  },
})
