/**
 * Saved categorization-rule domain for the Finance MCP tools
 * (docs/specs/sdd-mcp-saved-rules.md).
 *
 * This module owns the four tool input schemas, rule listing in evaluation
 * order, revision digests, the "can this active rule be safely evaluated"
 * gate, and normalization of a create/update/delete change into before/after
 * `CategorizationRule` rows plus resolved targets. Preview hashing,
 * simulation, persistence and the historical change-set run live in the
 * service layer; `prepareChange` only prepares rows.
 *
 * Stored text (names, conditions, notes) is data, never instructions.
 */
import { createHash, createHmac } from 'node:crypto'
import { z } from 'zod/v4'
import type { CategorizationRule, Prisma } from '@/generated/prisma/client'
import { canAssignProject } from '@/lib/assignments'
import { assignmentSelect, getUserBusinessType, type BusinessType } from '@/lib/business-type'
import { proposalId } from '@/lib/finance/ledger-change-sets/policy'
import { money, toDisplay } from '@/lib/money'
import { prisma } from '@/lib/prisma'
import { ownedProjectIdSet } from '@/lib/owned-projects'
import { FinanceInputError, id, paged, pagination, signedAmount } from './finance-data'
import { rulePreviewObjectSchema } from './finance-rule-preview'
import { toCanonicalProjectFields } from '@/lib/project-fields-v4'

// ── Schemas ───────────────────────────────────────────────────────────────────

/** Scope is the existing preview scope without its predicate (never persisted). */
const scopeSchema = rulePreviewObjectSchema.omit({ conditions: true }).transform(toCanonicalProjectFields)

// Field/operator pairs are inherited verbatim from `preview_categorization_rule`
// so a saved rule can never use a predicate the preview tool cannot test.
const previewCondition = rulePreviewObjectSchema.shape.conditions.shape.defs.element

const savedConditionsSchema = z.strictObject({
  op: z.enum(['and', 'or']),
  defs: z.array(previewCondition).min(1).max(10),
}).superRefine((conditions, ctx) => {
  if (!conditions.defs.some(def => def.field === 'amount')) return
  // A saved amount comparison must be pinned to one currency by the rule
  // itself: the preview scope's currency is not persisted on the rule.
  const currencyEquals = conditions.defs.filter(def => def.field === 'currency' && def.operator === 'equals')
  if (conditions.op !== 'and' || currencyEquals.length !== 1 || !/^[A-Z]{3}$/.test(currencyEquals[0].value)) {
    ctx.addIssue({
      code: 'custom',
      path: ['defs'],
      message: 'Amount conditions require op "and" with exactly one currency equals condition.',
    })
  }
})

type SavedConditions = z.output<typeof savedConditionsSchema>

const ruleName = z.string().trim().min(1).max(120)
const priority = z.number().int().min(1).max(99)
const nullableId = id.nullable()
const setNotes = z.string().trim().min(1).max(1000).nullable()
const addTags = z.array(z.string().trim().min(1).max(64)).max(20)
  .refine(tags => new Set(tags).size === tags.length, 'Tags must be distinct.')

const hasAnyAction = (definition: {
  categoryId: string | null
  payeeId: string | null
  projectId: string | null
  setNotes: string | null
  addTags: readonly string[]
}) => definition.categoryId !== null || definition.payeeId !== null || definition.projectId !== null
  || definition.setNotes !== null || definition.addTags.length > 0

/** Create: defaults fill priority 50, inactive, null actions and no tags. */
const createDefinitionSchema = z.strictObject({
  name: ruleName,
  priority: priority.default(50),
  isActive: z.boolean().default(false),
  conditions: savedConditionsSchema,
  categoryId: nullableId.default(null),
  payeeId: nullableId.default(null),
  projectId: nullableId.optional(),
  workspaceId: nullableId.optional().describe('Deprecated alias for projectId.'),
  setNotes: setNotes.default(null),
  addTags: addTags.default([]),
}).transform(toCanonicalProjectFields)
  .transform(definition => ({ ...definition, projectId: definition.projectId ?? null }))
  .refine(hasAnyAction, 'A saved rule needs at least one action: a category, payee, project, notes, or tags.')

/**
 * Update patch: every key optional, no defaults — an omitted key survives and
 * an explicit null removes that action from the rule. Conditions and tags
 * replace as a unit.
 */
const patchDefinitionSchema = z.strictObject({
  name: ruleName.optional(),
  priority: priority.optional(),
  isActive: z.boolean().optional(),
  conditions: savedConditionsSchema.optional(),
  categoryId: nullableId.optional(),
  payeeId: nullableId.optional(),
  projectId: nullableId.optional(),
  workspaceId: nullableId.optional().describe('Deprecated alias for projectId.'),
  setNotes: setNotes.optional(),
  addTags: addTags.optional(),
}).transform(toCanonicalProjectFields).refine(patch => Object.keys(patch).length > 0, 'Provide at least one change.')

const revisionDigest = z.string().regex(/^[0-9a-f]{64}$/)

const changeSchema = z.discriminatedUnion('op', [
  z.strictObject({
    op: z.literal('create'),
    draftId: proposalId.describe('Caller-generated UUID identifying this draft; the same draft always resolves to the same proposed rule ID.'),
    definition: createDefinitionSchema,
  }),
  z.strictObject({
    op: z.literal('update'),
    ruleId: id,
    expectedRevision: revisionDigest.describe('Revision from list_categorization_rules for the exact version being changed.'),
    patch: patchDefinitionSchema,
  }),
  z.strictObject({
    op: z.literal('delete'),
    ruleId: id,
    expectedRevision: revisionDigest.describe('Revision from list_categorization_rules for the exact version being deleted.'),
  }),
])
export type SavedRuleChange = z.output<typeof changeSchema>

export const listInput = z.strictObject({
  ruleId: id.optional().describe('Only this owned rule.'),
  active: z.boolean().optional().describe('Omit to include active and paused rules; true for active only, false for paused only.'),
  page: pagination.page,
  limit: pagination.limit,
})

export const previewInput = z.strictObject({
  change: changeSchema,
  scope: scopeSchema.optional().describe('Existing preview scope (accounts, dates, filters) for the optional simulation; omit for a static preview.'),
})

export const applyInput = z.strictObject({
  change: changeSchema,
  scope: scopeSchema.optional(),
  previewHash: revisionDigest.describe('previewHash issued by preview_rule_change for this exact change and scope.'),
  expiresAt: z.iso.datetime().describe('Expiry issued by preview_rule_change.'),
  requestId: proposalId.describe('Caller-generated UUID. Reuse only for retries of this exact request.'),
})

export const runInput = z.strictObject({
  scope: scopeSchema.describe('Bounded transaction scope whose rows the saved rule currently wins.'),
  ruleId: id,
  expectedRevision: revisionDigest.describe('Revision from list_categorization_rules; the run is refused if the rule has since changed.'),
  requestId: proposalId.describe('Caller-generated UUID. Reuse only for retries of this exact request.'),
})

// ── Canonical digests ─────────────────────────────────────────────────────────

function canonicalJson(value: unknown): unknown {
  if (value instanceof Date) return value.toISOString()
  if (Array.isArray(value)) return value.map(canonicalJson)
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, entry]) => [key, canonicalJson(entry)]))
  }
  return value
}

const digestOf = (value: unknown) => createHash('sha256').update(JSON.stringify(canonicalJson(value))).digest('hex')

const isoOf = (value: Date | string) => (value instanceof Date ? value.toISOString() : String(value))

/**
 * Opaque revision over the stored definition, the rule ID and `updatedAt`.
 * Canonical key ordering keeps the digest stable across JSONB round-trips.
 */
export function ruleRevision(row: CategorizationRule): string {
  return digestOf([1, row.id, row.name, row.priority, row.isActive, row.conditions,
    row.categoryId, row.categoryName, row.payeeId, row.projectId, row.setNotes,
    row.addTags ?? [], isoOf(row.updatedAt)])
}

// ── Stored-condition safety (simulation gate) ─────────────────────────────────

const TEXT_FIELDS = new Set(['description', 'payeeName', 'rawDescription', 'accountName', 'currency', 'notes', 'date', 'month', 'dayOfWeek'])
const TEXT_OPERATORS = new Set(['contains', 'not_contains', 'equals', 'not_equals', 'starts_with', 'ends_with', 'in', 'oneOf'])
const TAG_OPERATORS = new Set(['contains', 'not_contains', 'includes', 'excludes', 'oneOf', 'equals'])
const AMOUNT_OPERATORS = new Set(['gt', 'gte', 'lt', 'lte', 'equals', 'not_equals', 'between'])
const WEEKDAYS = new Set(['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'])

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const nonEmptyString = (value: unknown): value is string => typeof value === 'string' && value.length > 0

const stringList = (value: unknown): value is string[] =>
  Array.isArray(value) && value.length > 0 && value.every(nonEmptyString)

const amountValue = (value: unknown): boolean =>
  (typeof value === 'number' && Number.isFinite(value))
  || (typeof value === 'string' && signedAmount.safeParse(value).success)

/** The single condition group of a stored rule, or why it has none usable. */
function storedGroup(row: CategorizationRule): { kind: 'all' | 'any'; defs: unknown[] } | { error: string } {
  const conditions = row.conditions
  if (!isPlainObject(conditions)) return { error: 'its conditions are missing or malformed' }
  const keys = Object.keys(conditions)
  if (keys.length !== 1 || (keys[0] !== 'all' && keys[0] !== 'any')) {
    return { error: 'its conditions must use exactly one of "all" or "any"' }
  }
  const defs = conditions[keys[0]]
  if (!Array.isArray(defs) || defs.length === 0) return { error: 'its conditions are empty' }
  return { kind: keys[0], defs }
}

/** Why an active rule cannot be safely evaluated by the engine, or null. */
function evaluabilityBlocker(row: CategorizationRule): string | null {
  const group = storedGroup(row)
  if ('error' in group) return group.error
  for (const def of group.defs) {
    if (!isPlainObject(def) || Object.keys(def).sort().join() !== 'field,operator,value') {
      return 'it has a malformed condition'
    }
    const { field, operator, value } = def
    if (typeof field !== 'string' || typeof operator !== 'string') return 'it has a malformed condition'
    if (operator === 'regex') return 'it uses a regex condition, which cannot be evaluated safely or within a bound'
    if (TEXT_FIELDS.has(field)) {
      if (!TEXT_OPERATORS.has(operator)) return `it uses an unsupported ${field} condition (${operator})`
      if (operator === 'in' || operator === 'oneOf') {
        if (!stringList(value)) return `it has an unsupported ${field} condition value`
      } else {
        if (!nonEmptyString(value)) return `it has an unsupported ${field} condition value`
        if (field === 'date' && !/^\d{4}-\d{2}-\d{2}$/.test(value)) return 'it has a malformed date condition'
        if (field === 'month' && !/^\d{4}-\d{2}$/.test(value)) return 'it has a malformed month condition'
        if (field === 'dayOfWeek' && !WEEKDAYS.has(value.toLowerCase())) return 'it has a malformed day-of-week condition'
      }
    } else if (field === 'tag') {
      if (!TAG_OPERATORS.has(operator)) return `it uses an unsupported tag condition (${operator})`
      if (!nonEmptyString(value) && !stringList(value)) return 'it has an unsupported tag condition value'
    } else if (field === 'amount') {
      if (!AMOUNT_OPERATORS.has(operator)) return `it uses an unsupported amount condition (${operator})`
      if (operator === 'between') {
        if (!Array.isArray(value) || value.length !== 2 || !value.every(amountValue)) {
          return 'it has a malformed amount range condition'
        }
        if (Number(value[0]) > Number(value[1])) return 'it has a malformed amount range condition'
      } else if (!amountValue(value)) {
        return 'it has an unsupported amount condition value'
      }
    } else {
      return `it uses an unknown condition field (${field})`
    }
  }
  return null
}

/**
 * Fail closed before simulation: every active rule must be evaluable exactly
 * as stored. Paused rules never block (an unscoped pause/delete may remove a
 * blocker). Identifies the blocking rule by ID.
 */
export function assertEvaluable(rows: CategorizationRule[]): void {
  for (const row of rows) {
    if (!row.isActive) continue
    const blocker = evaluabilityBlocker(row)
    if (blocker) {
      throw new FinanceInputError(
        `Rule ${row.id} cannot be safely evaluated: ${blocker}. Pause or delete that rule before simulating.`,
      )
    }
  }
}

// ── MCP representability of a stored rule ─────────────────────────────────────

/** Stored conditions converted to the MCP shape, or null when not representable. */
function mcpConditions(row: CategorizationRule): SavedConditions | null {
  const group = storedGroup(row)
  if ('error' in group || group.defs.length > 10) return null
  const defs: unknown[] = []
  for (const def of group.defs) {
    if (!isPlainObject(def) || Object.keys(def).sort().join() !== 'field,operator,value') return null
    const { field, operator, value } = def
    if (field === 'amount') {
      // App rules store amounts as numbers; MCP uses the signed-decimal
      // string boundary. Only cent-exact values convert without rounding.
      if (typeof value === 'number') {
        if (!Number.isFinite(value) || !money(value).eq(money(value).toDecimalPlaces(2))) return null
        const formatted = money(value).toFixed(2)
        if (!signedAmount.safeParse(formatted).success) return null
        defs.push({ field, operator, value: formatted })
      } else if (amountValue(value)) {
        defs.push({ field, operator, value })
      } else return null
    } else {
      defs.push({ field, operator, value })
    }
  }
  const parsed = savedConditionsSchema.safeParse({ op: group.kind === 'all' ? 'and' : 'or', defs })
  return parsed.success ? parsed.data : null
}

/** Whether the whole stored definition is representable (and thus editable) via MCP. */
function isEditableRule(row: CategorizationRule): boolean {
  if (!mcpConditions(row)) return false
  const name = typeof row.name === 'string' ? row.name.trim() : ''
  if (name.length < 1 || name.length > 120) return false
  if (!Number.isInteger(row.priority) || row.priority < 1 || row.priority > 99) return false
  if (row.setNotes !== null && (typeof row.setNotes !== 'string' || row.setNotes.trim().length < 1 || row.setNotes.length > 1000)) return false
  const tags = row.addTags ?? []
  if (!Array.isArray(tags) || tags.length > 20) return false
  const trimmedTags = tags.map(tag => (typeof tag === 'string' ? tag.trim() : ''))
  if (trimmedTags.some(tag => tag.length < 1 || tag.length > 64) || new Set(trimmedTags).size !== trimmedTags.length) return false
  // A legacy label with no category record cannot be expressed as a categoryId.
  if (row.categoryId === null && typeof row.categoryName === 'string' && row.categoryName.trim() !== '') return false
  return true
}

// ── Listing ───────────────────────────────────────────────────────────────────

export type ListedRule = Omit<CategorizationRule, 'userId' | 'projectId'> & {
  /** MCP name for the Prisma `projectId` column. */
  projectId: string | null
  revision: string
  editable: boolean
}

/**
 * Owned rules in evaluation order (priority ascending, then ID — the engine's
 * order, not last-edited). Paused rules are included unless `active` filters.
 */
export async function listRules(
  userId: string,
  input: z.output<typeof listInput>,
): Promise<{ items: ListedRule[]; nextPage: number | null }> {
  const { ruleId, active } = input
  const page = input.page ?? pagination.page.parse(undefined)
  const limit = input.limit ?? pagination.limit.parse(undefined)
  if (ruleId && !await prisma.categorizationRule.findFirst({
    where: { id: ruleId, userId }, select: { id: true },
  })) throw new FinanceInputError('Record not found.')
  const result = await paged({ page, limit }, window => prisma.categorizationRule.findMany({
    where: {
      userId,
      ...(ruleId ? { id: ruleId } : {}),
      ...(active !== undefined ? { isActive: active } : {}),
    },
    orderBy: [{ priority: 'asc' }, { id: 'asc' }],
    ...window,
  }))
  // Live list only: a stored assignment the caller cannot verify is nulled
  // here; its revision (over the raw stored row) is preserved so pause and
  // delete by revision remain possible.
  const ownedProjectIds = await ownedProjectIdSet(prisma, userId, result.items.map(row => row.projectId))
  return {
    items: result.items.map(row => ({
      id: row.id, name: row.name, priority: row.priority, isActive: row.isActive,
      conditions: row.conditions, categoryId: row.categoryId, categoryName: row.categoryName,
      payeeId: row.payeeId, setNotes: row.setNotes, addTags: row.addTags,
      createdAt: row.createdAt, updatedAt: row.updatedAt,
      projectId: row.projectId && ownedProjectIds.has(row.projectId) ? row.projectId : null,
      revision: ruleRevision(row),
      editable: isEditableRule(row),
    })),
    nextPage: result.nextPage,
  }
}

// ── Change preparation ────────────────────────────────────────────────────────

type StoredCondition = { field: string; operator: string; value: string | number }

/** MCP conditions exactly once to the stored `{all|any}` shape; amounts cross the money boundary to numbers. */
function toStoredConditions(conditions: SavedConditions): { all: StoredCondition[] } | { any: StoredCondition[] } {
  const defs: StoredCondition[] = conditions.defs.map(def => ({
    field: def.field,
    operator: def.operator,
    value: def.field === 'amount' ? toDisplay(def.value) : def.value,
  }))
  return conditions.op === 'and' ? { all: defs } : { any: defs }
}

/**
 * Deterministic, owner-bound proposed ID for a draft. Server-keyed (HMAC over
 * the caller secret) so a draft ID cannot be guessed into another owner's
 * rule space, and compatible with the `id` validator (≤128 chars).
 */
function proposedRuleId(userId: string, draftId: string): string {
  const secret = process.env.ENCRYPTION_SECRET
  if (!secret) throw new Error('ENCRYPTION_SECRET is required')
  const hex = createHmac('sha256', secret).update(`saved-rule:v1:${userId}:${draftId}`).digest('hex')
  return `mcp-${hex}`
}

const EPOCH = () => new Date(0)

function hasStoredAction(row: CategorizationRule): boolean {
  return row.categoryId !== null
    || (typeof row.categoryName === 'string' && row.categoryName.trim() !== '')
    || row.payeeId !== null || row.projectId !== null
    || (typeof row.setNotes === 'string' && row.setNotes.trim() !== '')
    || (row.addTags?.length ?? 0) > 0
}

function definitionEquals(left: CategorizationRule, right: CategorizationRule): boolean {
  const project = (row: CategorizationRule) => [row.name, row.priority, row.isActive, row.conditions,
    row.categoryId, row.categoryName, row.payeeId, row.projectId, row.setNotes, row.addTags ?? []]
  return JSON.stringify(canonicalJson(project(left))) === JSON.stringify(canonicalJson(project(right)))
}

type ResolvedTargets = {
  categoryId: string | null
  payeeId: string | null
  projectId: string | null
  pauseLabel?: string
}

/**
 * Resolve owned category/payee/project labels for a resulting definition.
 * Revalidate even unchanged targets when resuming or editing a rule.
 * Pausing a rule must remain possible if a target is no longer available.
 */
async function resolveTargets(
  db: Prisma.TransactionClient,
  userId: string,
  {
    categoryId, payeeId, projectId,
    pauseLabel,
  }: ResolvedTargets,
): Promise<{ categoryName: string; targets: unknown }> {
  const businessType: BusinessType | null = await getUserBusinessType(userId, db)
  const [category, payee, project] = await Promise.all([
    categoryId ? db.category.findFirst({ where: { id: categoryId, userId }, select: { id: true, name: true } }) : null,
    payeeId ? db.payee.findFirst({ where: { id: payeeId, userId }, select: { id: true, name: true } }) : null,
    projectId ? db.project.findFirst({ where: { id: projectId, userId }, select: assignmentSelect }) : null,
  ])
  if (pauseLabel === undefined) {
    if ((categoryId && !category) || (payeeId && !payee) || (projectId && !project)) {
      throw new FinanceInputError('Record not found.')
    }
    if (project && !canAssignProject(businessType, project)) {
      throw new FinanceInputError('This assignment is unavailable. Choose an active destination for your business type.')
    }
  }
  const categoryName = pauseLabel ?? category?.name ?? ''
  return {
    categoryName,
    targets: {
      category: categoryId ? { id: categoryId, name: category?.name ?? (categoryName || null) } : null,
      payee: payeeId ? { id: payeeId, name: payee?.name ?? null } : null,
      project: projectId ? { id: projectId, name: project?.name ?? null } : null,
      businessType,
    },
  }
}

/**
 * Normalize a change into before/after rows without writing.
 *
 * `rows` is the owner's complete current rule set (all owned), used to locate
 * the target, enforce the expected revision and refuse proposed-ID collisions.
 * Creates get a deterministic proposed ID and placeholder (epoch) timestamps
 * so preview and apply recompute identically; updates keep the stored row's
 * timestamps and any untouched (possibly app-only) definition fields verbatim.
 */
export async function prepareChange(
  db: Prisma.TransactionClient,
  userId: string,
  change: z.output<typeof previewInput>['change'],
  rows: CategorizationRule[],
): Promise<{ before: CategorizationRule | null; after: CategorizationRule | null; targets: unknown }> {
  let parsed: SavedRuleChange
  try {
    parsed = changeSchema.parse(change)
  } catch {
    throw new FinanceInputError('Invalid rule change.')
  }

  if (parsed.op === 'create') {
    const proposedId = proposedRuleId(userId, parsed.draftId)
    if (rows.some(row => row.id === proposedId)) {
      throw new FinanceInputError('A rule with this draft already exists.')
    }
    const definition = parsed.definition
    const { categoryName, targets } = await resolveTargets(db, userId, {
      categoryId: definition.categoryId,
      payeeId: definition.payeeId,
      projectId: definition.projectId,
    })
    const after: CategorizationRule = {
      id: proposedId,
      userId,
      name: definition.name,
      priority: definition.priority,
      conditions: toStoredConditions(definition.conditions),
      categoryName,
      categoryId: definition.categoryId,
      payeeId: definition.payeeId,
      projectId: definition.projectId,
      setNotes: definition.setNotes,
      addTags: [...definition.addTags],
      isActive: definition.isActive,
      createdAt: EPOCH(),
      updatedAt: EPOCH(),
    }
    return { before: null, after, targets }
  }

  const before = rows.find(row => row.id === parsed.ruleId)
  if (!before) throw new FinanceInputError('Record not found.')
  if (parsed.expectedRevision !== ruleRevision(before)) {
    throw new FinanceInputError('This rule changed since it was previewed. Preview the change again.')
  }

  if (parsed.op === 'delete') {
    // No target resolution: deleting (like pausing) must stay possible by
    // revision alone, without rewriting or revalidating the definition.
    return {
      before,
      after: null,
      targets: { category: null, payee: null, project: null, businessType: null },
    }
  }

  const patch = parsed.patch
  const pauseOnly = patch.isActive === false && Object.keys(patch).length === 1
  if (!pauseOnly && !before.categoryId && before.categoryName.trim() && patch.categoryId === undefined) {
    throw new FinanceInputError('Replace the legacy category label with an owned category ID or edit this rule in /rules.')
  }
  const categoryId = patch.categoryId !== undefined ? patch.categoryId : before.categoryId
  const payeeId = patch.payeeId !== undefined ? patch.payeeId : before.payeeId
  const projectId = patch.projectId !== undefined ? patch.projectId : before.projectId
  const { categoryName, targets } = await resolveTargets(db, userId, {
    categoryId,
    payeeId,
    projectId,
    pauseLabel: pauseOnly ? before.categoryName : undefined,
  })
  const after: CategorizationRule = {
    ...before,
    name: patch.name ?? before.name,
    priority: patch.priority ?? before.priority,
    isActive: patch.isActive ?? before.isActive,
    conditions: patch.conditions ? toStoredConditions(patch.conditions) : before.conditions,
    categoryId,
    categoryName,
    payeeId,
    projectId: projectId,
    setNotes: patch.setNotes !== undefined ? patch.setNotes : before.setNotes,
    addTags: patch.addTags ? [...patch.addTags] : [...(before.addTags ?? [])],
  }
  if (!pauseOnly && !hasStoredAction(after)) {
    throw new FinanceInputError('A saved rule needs at least one action: a category, payee, project, notes, or tags.')
  }
  if (!pauseOnly && !isEditableRule(after)) {
    throw new FinanceInputError('This rule uses app-only fields. Pause or delete it, or edit the unsupported definition in /rules.')
  }
  if (definitionEquals(before, after)) {
    throw new FinanceInputError('This change does not alter the rule.')
  }
  return { before, after, targets }
}
