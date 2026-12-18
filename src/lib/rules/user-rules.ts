import { prisma } from '@/lib/prisma'
import type { CategorizationRule } from '@/generated/prisma/client'
import type { Rule } from './engine'
import type { TransactionFact, CategorizationResult } from './categorization'
import { matchesConditions, type ConditionDef } from './evaluate-condition'

interface ConditionGroup {
  all?: ConditionDef[]
  any?: ConditionDef[]
}

// ── Condition hydration ───────────────────────────────────────────────────────

export function buildCondition(
  group: ConditionGroup
): (fact: TransactionFact) => boolean {
  return (fact: TransactionFact) => matchesConditions(group, fact)
}

// ── Pure hydration ────────────────────────────────────────────────────────────

/**
 * Hydrate stored rule rows into engine rules: active rules only, in the
 * caller's (priority, id) order. Pause and delete are represented by
 * `isActive: false` / absence in the row set, never by evaluator input.
 */
export function hydrateUserRules(
  rows: CategorizationRule[],
): Rule<TransactionFact, CategorizationResult>[] {
  return rows
    .filter((row) => row.isActive)
    .map((row) => ({
      id: row.id,
      name: row.name,
      priority: row.priority,
      condition: buildCondition(row.conditions as ConditionGroup),
      action: () => ({
        categoryName: row.categoryName,
        categoryId: row.categoryId ?? null,
        payeeId: row.payeeId ?? null,
        workspaceId: row.workspaceId ?? null,
        notes: row.setNotes ?? null,
        addTags: row.addTags ?? [],
        confidence: 'high' as const,
        ruleId: row.id,
      }),
    }))
}

// ── Public loader ─────────────────────────────────────────────────────────────

export async function loadUserRules(
  userId: string, db: Pick<typeof prisma, 'categorizationRule'> = prisma,
): Promise<Rule<TransactionFact, CategorizationResult>[]> {
  const rows = await db.categorizationRule.findMany({
    where: { userId, isActive: true },
    orderBy: [{ priority: 'asc' }, { id: 'asc' }],
  })

  return hydrateUserRules(rows)
}
