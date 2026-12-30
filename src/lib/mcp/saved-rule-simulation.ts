import { createHash } from 'node:crypto'
import { z } from 'zod/v4'
import type { CategorizationRule, Prisma } from '@/generated/prisma/client'
import { normalizeProjectFields } from '@/lib/project-aliases'
import { importFact } from '@/lib/rules/import-fact'
import type { CategorizationResult, TransactionFact } from '@/lib/rules/categorization'
import { evaluateRules } from '@/lib/rules/engine'
import type { ConditionDef } from '@/lib/rules/evaluate-condition'
import { buildCondition, hydrateUserRules } from '@/lib/rules/user-rules'
import { FinanceInputError, resolveLedgerCategory, transactionFilter } from './finance-data'
import { RULE_PREVIEW_ROW_LIMIT } from './finance-rule-preview'
import { assertEvaluable, type previewInput } from './saved-rule-domain'

type Scope = NonNullable<z.output<typeof previewInput>['scope']>

const MAX_DAYS = 366
const MAX_ACCOUNTS = 50
const SAMPLE_LIMIT = 20
const DESCRIPTION_LIMIT = 240
const DIGEST_VERSION = 'saved-rule-simulation-v2'

type ConditionGroup = { all?: ConditionDef[]; any?: ConditionDef[] }

const candidateSelect = {
  id: true, date: true, accountId: true, amount: true, description: true, tags: true, notes: true,
  categoryId: true, category: true,
  account: { select: { name: true, currency: true } },
  payee: { select: { name: true, userId: true } },
  categoryRef: { select: { userId: true } },
} satisfies Prisma.TransactionSelect

interface CanonAction {
  categoryName: string
  categoryId: string | null
  payeeId: string | null
  workspaceId: string | null
  notes: string | null
  addTags: string[]
}

function canonAction(result: CategorizationResult | null): CanonAction | null {
  if (!result) return null
  return {
    categoryName: result.categoryName,
    categoryId: result.categoryId ?? null,
    payeeId: result.payeeId ?? null,
    workspaceId: result.workspaceId ?? null,
    notes: result.notes ?? null,
    addTags: [...new Set(result.addTags ?? [])].sort(),
  }
}

const byPriorityThenId = (a: CategorizationRule, b: CategorizationRule) =>
  a.priority - b.priority || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)

/** Proposed ordered set: `before` replaced by `after`, created appended, deleted removed. */
function proposedRows(
  rows: CategorizationRule[],
  before: CategorizationRule | null,
  after: CategorizationRule | null,
): CategorizationRule[] {
  let set = [...rows]
  if (before && after && before.id !== after.id) set = set.filter((row) => row.id !== before.id)
  if (after) {
    const index = set.findIndex((row) => row.id === after.id)
    if (index >= 0) set[index] = after
    else set.push(after)
  } else if (before) {
    set = set.filter((row) => row.id !== before.id)
  }
  return set.sort(byPriorityThenId)
}

function targetCondition(rule: CategorizationRule | null) {
  return rule?.isActive ? buildCondition(rule.conditions as ConditionGroup) : null
}

/**
 * Replay both ordered rule sets on the same scoped cohort, first as recorded
 * and then with only import-time inputs. Read-only. Fails closed (via
 * `assertEvaluable`) when any active rule in either set cannot be safely
 * evaluated, and rejects scopes/candidates exactly as `preview_categorization_rule`
 * does (owned accounts/projects, ≤366 days, ≤2,000 candidates before the
 * category-state filter). The digest binds the canonical scope and the full
 * per-transaction plan (target predicate outcome plus before/after winner
 * and canonical action for every evaluated row), sorted by transaction ID
 * so it is independent of fetch order.
 */
export async function simulateChange(
  db: Prisma.TransactionClient,
  userId: string,
  scope: Scope,
  rows: CategorizationRule[],
  before: CategorizationRule | null,
  after: CategorizationRule | null,
  ownedProjectIds: ReadonlySet<string> = new Set(),
): Promise<{ summary: unknown; digest: string }> {
  const where = transactionFilter(userId, scope)
  const days = (Date.parse(scope.dateTo) - Date.parse(scope.dateFrom)) / 86_400_000 + 1
  if (days > MAX_DAYS) throw new FinanceInputError(`Date range must be at most ${MAX_DAYS} calendar days inclusive.`)
  if (!scope.accountIds.length || scope.accountIds.length > MAX_ACCOUNTS) {
    throw new FinanceInputError(`accountIds must contain between 1 and ${MAX_ACCOUNTS} IDs.`)
  }
  if (new Set(scope.accountIds).size !== scope.accountIds.length) {
    throw new FinanceInputError('accountIds must contain distinct IDs.')
  }

  const beforeRows = [...rows].sort(byPriorityThenId)
  const afterRows = proposedRows(rows, before, after)
  assertEvaluable(beforeRows)
  assertEvaluable(afterRows)

  const accounts = await db.account.findMany({
    where: { userId, id: { in: scope.accountIds } }, select: { id: true },
  })
  if (accounts.length !== scope.accountIds.length) throw new FinanceInputError('Record not found.')
  if (typeof scope.projectId === 'string' && !await db.project.findFirst({
    where: { id: scope.projectId, userId }, select: { id: true },
  })) throw new FinanceInputError('Record not found.')

  const txRows = await db.transaction.findMany({
    where: { ...where, accountId: { in: scope.accountIds } }, select: candidateSelect,
    orderBy: [{ date: 'desc' }, { id: 'asc' }], take: RULE_PREVIEW_ROW_LIMIT + 1,
  })
  if (txRows.length > RULE_PREVIEW_ROW_LIMIT) {
    throw new FinanceInputError(`Rule preview exceeds ${RULE_PREVIEW_ROW_LIMIT} candidate transactions before category and rule evaluation. Choose fewer accounts, a shorter period, or a narrower currency/amount range.`)
  }

  const cohort = txRows.flatMap(row => {
    const { state } = resolveLedgerCategory(userId, row)
    if (scope.categoryState && scope.categoryState !== state) return []
    const imported = importFact(row)
    const ledger = {
      ...imported, payeeName: row.payee?.userId === userId ? row.payee.name : null, tags: row.tags ?? [],
    }
    return [{ row, state, ledger, imported }]
  })
  const inputs = { cohort, beforeRows, afterRows, before, after, ownedProjectIds }
  const ledger = evaluateCohort(inputs, 'ledger')
  const imported = evaluateCohort(inputs, 'imported')
  const canonicalScope = {
    dateFrom: scope.dateFrom, dateTo: scope.dateTo,
    accountIds: [...scope.accountIds].sort(),
    projectIdMode: scope.projectId === undefined ? 'any' : 'exact',
    projectId: scope.projectId === undefined ? null : scope.projectId,
    currency: scope.currency ?? null,
    amountMin: scope.amountMin ?? null,
    amountMax: scope.amountMax ?? null,
    categoryState: scope.categoryState ?? null,
  }
  const digest = createHash('sha256')
    .update(JSON.stringify({
      version: DIGEST_VERSION, scope: canonicalScope, targetRuleId: after?.id ?? before?.id ?? null,
      ledger: ledger.plan, imported: imported.plan,
    }))
    .digest('hex')
  const summary = {
    scope: { ...scope, accountIds: [...scope.accountIds] },
    candidateCount: txRows.length,
    basis: 'ledger',
    ...ledger.counts,
    examples: ledger.examples,
    examplesTruncated: ledger.counts.changedCount > ledger.examples.length,
    // No second list of transaction examples or private source values.
    importEquivalent: {
      basis: 'current_description_and_notes_without_linked_payee_or_tags',
      ...imported.counts,
      actionChangeByField: normalizeProjectFields(imported.counts.actionChangeByField, 'canonical'),
      competingRules: imported.competitors.slice(0, SAMPLE_LIMIT),
      competingRulesTruncated: imported.competitors.length > SAMPLE_LIMIT,
    },
  }
  return { summary, digest }
}

type CohortInputs = {
  cohort: {
    row: Prisma.TransactionGetPayload<{ select: typeof candidateSelect }>
    state: string
    ledger: TransactionFact
    imported: TransactionFact
  }[]
  beforeRows: CategorizationRule[]
  afterRows: CategorizationRule[]
  before: CategorizationRule | null
  after: CategorizationRule | null
  ownedProjectIds: ReadonlySet<string>
}

function evaluateCohort(
  { cohort, beforeRows, afterRows, before, after, ownedProjectIds }: CohortInputs,
  basis: 'ledger' | 'imported',
) {
  const beforeRules = hydrateUserRules(beforeRows)
  const afterRules = hydrateUserRules(afterRows)
  const beforeNames = new Map(beforeRows.map((row) => [row.id, row.name]))
  const afterNames = new Map(afterRows.map((row) => [row.id, row.name]))
  const targetBeforeId = before?.id ?? null
  const targetAfterId = after?.id ?? null
  const targetId = targetAfterId ?? targetBeforeId
  const matchTargetBefore = targetCondition(before)
  const matchTargetAfter = targetCondition(after)

  let evaluatedCount = 0
  let targetBeforeMatches = 0
  let targetBeforeWins = 0
  let targetAfterMatches = 0
  let targetAfterWins = 0
  let winnerChanges = 0
  let actionChanges = 0
  let changedCount = 0
  let gainedWinnerCount = 0
  let lostWinnerCount = 0
  let replacedWinnerCount = 0
  const actionChangeByField = { categoryName: 0, categoryId: 0, payeeId: 0, workspaceId: 0, notes: 0, addTags: 0 }
  const fallbackCounts = new Map<string | null, number>()
  const competition = new Map<string, number>()
  const plan: {
    id: string
    facts: TransactionFact
    accountId: string
    categoryState: string
    targetBefore: boolean
    targetAfter: boolean
    before: { ruleId: string | null; action: CanonAction | null }
    after: { ruleId: string | null; action: CanonAction | null }
  }[] = []
  const examples: Record<string, unknown>[] = []
  // Examples are a public projection: only their action copies are masked.
  // The digest plan (and all counting above) always uses the raw action.
  const publicExampleAction = (action: CanonAction | null): CanonAction | null => {
    const projectId = action?.workspaceId
    return action && projectId && !ownedProjectIds.has(projectId)
      ? { ...action, workspaceId: null }
      : action
  }

  for (const entry of cohort) {
    const { row, state } = entry
    evaluatedCount++

    const fact = entry[basis]
    const beforeResult = evaluateRules(fact, beforeRules, 'first')[0] ?? null
    const afterResult = evaluateRules(fact, afterRules, 'first')[0] ?? null
    const beforeAction = canonAction(beforeResult)
    const afterAction = canonAction(afterResult)
    const beforeRuleId = beforeResult?.ruleId ?? null
    const afterRuleId = afterResult?.ruleId ?? null

    const hitBefore = matchTargetBefore ? matchTargetBefore(fact) : false
    const hitAfter = matchTargetAfter ? matchTargetAfter(fact) : false
    if (hitBefore) targetBeforeMatches++
    if (hitAfter) targetAfterMatches++
    if (targetBeforeId && beforeRuleId === targetBeforeId) targetBeforeWins++
    if (targetAfterId && afterRuleId === targetAfterId) targetAfterWins++
    if (hitAfter && afterRuleId && afterRuleId !== targetAfterId) {
      competition.set(afterRuleId, (competition.get(afterRuleId) ?? 0) + 1)
    }

    const winnerChanged = beforeRuleId !== afterRuleId
    const actionChanged = JSON.stringify(beforeAction) !== JSON.stringify(afterAction)
    if (winnerChanged) winnerChanges++
    if (actionChanged) {
      actionChanges++
      for (const field of ['categoryName', 'categoryId', 'payeeId', 'workspaceId', 'notes'] as const) {
        if ((beforeAction?.[field] || null) !== (afterAction?.[field] || null)) actionChangeByField[field]++
      }
      if (JSON.stringify(beforeAction?.addTags ?? []) !== JSON.stringify(afterAction?.addTags ?? [])) actionChangeByField.addTags++
    }
    if (!beforeResult && afterResult) gainedWinnerCount++
    else if (beforeResult && !afterResult) lostWinnerCount++
    else if (winnerChanged) replacedWinnerCount++

    if (targetBeforeId && beforeRuleId === targetBeforeId && afterRuleId !== targetBeforeId) {
      fallbackCounts.set(afterRuleId, (fallbackCounts.get(afterRuleId) ?? 0) + 1)
    }

    plan.push({
      id: row.id, accountId: row.accountId, categoryState: state, facts: fact,
      targetBefore: hitBefore, targetAfter: hitAfter,
      before: { ruleId: beforeRuleId, action: beforeAction },
      after: { ruleId: afterRuleId, action: afterAction },
    })

    if (winnerChanged || actionChanged) {
      changedCount++
      if (basis === 'ledger' && examples.length < SAMPLE_LIMIT) {
        examples.push({
          id: row.id, accountId: row.accountId, date: row.date.toISOString().slice(0, 10),
          amount: row.amount.toFixed(2), currency: row.account.currency,
          description: row.description.slice(0, DESCRIPTION_LIMIT),
          descriptionTruncated: row.description.length > DESCRIPTION_LIMIT, categoryState: state,
          before: {
            ruleId: beforeRuleId,
            ruleName: beforeRuleId ? beforeNames.get(beforeRuleId) ?? null : null,
            action: publicExampleAction(beforeAction),
          },
          after: {
            ruleId: afterRuleId,
            ruleName: afterRuleId ? afterNames.get(afterRuleId) ?? null : null,
            action: publicExampleAction(afterAction),
          },
        })
      }
    }
  }

  const targetSummary = targetId ? {
    ruleId: targetId,
    before: before ? {
      active: before.isActive,
      predicateMatches: targetBeforeMatches,
      wins: targetBeforeWins,
      shadowedMatches: targetBeforeMatches - targetBeforeWins,
    } : null,
    after: after ? {
      active: after.isActive,
      predicateMatches: targetAfterMatches,
      wins: targetAfterWins,
      shadowedMatches: targetAfterMatches - targetAfterWins,
    } : null,
  } : null

  const counts = {
    evaluatedCount,
    target: targetSummary,
    winnerChanges,
    actionChanges,
    changedCount,
    actionChangeByField,
    gainedWinnerCount,
    lostWinnerCount,
    replacedWinnerCount,
    fallbackWinners: [...fallbackCounts.entries()]
      .map(([ruleId, count]) => ({ ruleId, count }))
      .sort((a, b) => b.count - a.count || ((a.ruleId ?? '') < (b.ruleId ?? '') ? -1 : (a.ruleId ?? '') > (b.ruleId ?? '') ? 1 : 0)),
  }
  const competitors = afterRows.flatMap(rule => {
    const count = competition.get(rule.id)
    return count ? [{ ruleId: rule.id, ruleName: rule.name, priority: rule.priority, count }] : []
  })
  plan.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  return { counts, examples, plan, competitors }
}
