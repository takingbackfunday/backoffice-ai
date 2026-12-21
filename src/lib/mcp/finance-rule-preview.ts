import { z } from 'zod/v4'
import type { Prisma } from '@/generated/prisma/client'
import { toDisplay } from '@/lib/money'
import { prisma } from '@/lib/prisma'
import { matchesConditions, type ConditionDef } from '@/lib/rules/evaluate-condition'
import { amountFilters, FinanceInputError, id, resolveLedgerCategory, signedAmount, transactionFilter } from './finance-data'
import { proposalId } from '@/lib/finance/ledger-change-sets/policy'
import { toCanonicalProjectFields } from '@/lib/project-fields-v4'

export const RULE_PREVIEW_ROW_LIMIT = 2_000
const MAX_DAYS = 366
const SAMPLE_LIMIT = 20
const DESCRIPTION_LIMIT = 240

const condition = z.union([
  z.strictObject({
    field: z.enum(['description', 'payeeName', 'accountName', 'currency']),
    operator: z.enum(['contains', 'not_contains', 'equals', 'not_equals', 'starts_with', 'ends_with']),
    value: z.string().min(1).max(200),
  }),
  z.strictObject({
    field: z.literal('tag'), operator: z.enum(['contains', 'not_contains']), value: z.string().min(1).max(100),
  }),
  z.strictObject({
    field: z.literal('amount'), operator: z.enum(['gt', 'gte', 'lt', 'lte', 'equals', 'not_equals']),
    value: signedAmount.describe('Signed decimal string. Requires currency in the preview scope.'),
  }),
])

/**
 * Untransformed preview scope. Consumers that derive shapes from this object
 * (saved-rule scope/conditions) should apply toCanonicalProjectFields to
 * their derived schema so alias input canonicalizes before hashing.
 */
export const rulePreviewObjectSchema = z.strictObject({
  dateFrom: z.iso.date(), dateTo: z.iso.date(),
  accountIds: z.array(id).min(1).max(50).describe('1–50 distinct owned account IDs.'),
  projectId: id.nullable().optional().describe('One owned project, null for physically unassigned, or omit for all.'),
  workspaceId: id.nullable().optional().describe('Deprecated alias for projectId.'),
  ...amountFilters,
  categoryState: z.enum(['uncategorized', 'current', 'legacy']).optional().describe('Use the same category states as the accountant export; omit for all.'),
  conditions: z.strictObject({ op: z.enum(['and', 'or']), defs: z.array(condition).min(1).max(10) }),
})

export const rulePreviewSchema = rulePreviewObjectSchema.transform(toCanonicalProjectFields)

/** Same scope + conditions as preview_categorization_rule, plus the target category (MX-R1.3b). */
export const ruleChangeSetInput = rulePreviewObjectSchema.extend({
  targetCategoryId: id.describe('Owned category every matched row will be re-categorized to.'),
  requestId: proposalId.describe('Caller-generated UUID. Reuse for retries of this exact request.'),
}).transform(toCanonicalProjectFields)
export type RuleChangeSetInput = z.output<typeof ruleChangeSetInput>

const candidateSelect = {
  id: true, date: true, accountId: true, amount: true, description: true, tags: true, categoryId: true, category: true,
  account: { select: { name: true, currency: true } },
  payee: { select: { name: true, userId: true } },
  categoryRef: { select: { userId: true } },
} satisfies Prisma.TransactionSelect

export async function previewCategorizationRule(userId: string, { conditions, ...scope }: z.output<typeof rulePreviewSchema>) {
  const where = transactionFilter(userId, scope)
  const days = (Date.parse(scope.dateTo) - Date.parse(scope.dateFrom)) / 86_400_000 + 1
  if (days > MAX_DAYS) throw new FinanceInputError(`Date range must be at most ${MAX_DAYS} calendar days inclusive.`)
  if (new Set(scope.accountIds).size !== scope.accountIds.length) throw new FinanceInputError('accountIds must contain distinct IDs.')
  if (!scope.currency && conditions.defs.some(def => def.field === 'amount')) {
    throw new FinanceInputError('Specify currency when matching an amount condition.')
  }

  const accounts = await prisma.account.findMany({
    where: { userId, id: { in: scope.accountIds } }, select: { id: true },
  })
  if (accounts.length !== scope.accountIds.length) throw new FinanceInputError('Record not found.')
  if (typeof scope.projectId === 'string' && !await prisma.project.findFirst({
    where: { id: scope.projectId, userId }, select: { id: true },
  })) throw new FinanceInputError('Record not found.')

  const rows = await prisma.transaction.findMany({
    where: { ...where, accountId: { in: scope.accountIds } }, select: candidateSelect,
    orderBy: [{ date: 'desc' }, { id: 'asc' }], take: RULE_PREVIEW_ROW_LIMIT + 1,
  })
  if (rows.length > RULE_PREVIEW_ROW_LIMIT) {
    throw new FinanceInputError(`Rule preview exceeds ${RULE_PREVIEW_ROW_LIMIT} candidate transactions before category and rule evaluation. Choose fewer accounts, a shorter period, or a narrower currency/amount range.`)
  }

  // The existing rule engine compares display numbers; Decimal(12,2) signed
  // amounts are small enough that conversion preserves ordering at cent precision.
  const defs: ConditionDef[] = conditions.defs.map(def => ({
    ...def, value: def.field === 'amount' ? toDisplay(def.value) : def.value,
  }))
  const group = conditions.op === 'and' ? { all: defs } : { any: defs }
  let evaluatedCount = 0
  let matchCount = 0
  const examples = []
  for (const row of rows) {
    const { state } = resolveLedgerCategory(userId, row)
    if (scope.categoryState && scope.categoryState !== state) continue
    evaluatedCount++
    if (!matchesConditions(group, {
      description: row.description, tags: row.tags, amount: toDisplay(row.amount),
      currency: row.account.currency, accountName: row.account.name,
      payeeName: row.payee?.userId === userId ? row.payee.name : null,
    })) continue
    matchCount++
    if (examples.length >= SAMPLE_LIMIT) continue
    examples.push({
      id: row.id, accountId: row.accountId, date: row.date.toISOString().slice(0, 10),
      amount: row.amount.toFixed(2), currency: row.account.currency,
      description: row.description.slice(0, DESCRIPTION_LIMIT),
      descriptionTruncated: row.description.length > DESCRIPTION_LIMIT, categoryState: state,
    })
  }

  return {
    scope, evaluatedCount, matchCount, examples, examplesTruncated: matchCount > examples.length,
    warning: 'Matches show this condition only, not precedence, edit eligibility, or what applying a rule would change. Nothing was saved or applied.',
  }
}
