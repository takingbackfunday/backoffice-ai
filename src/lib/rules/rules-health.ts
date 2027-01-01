import type { ConditionDef } from './evaluate-condition'
import { importFact } from './import-fact'
import { buildCondition } from './user-rules'

/**
 * Pure, read-only Rules Health evaluation.
 *
 * Every active rule is evaluated against the import-time fact for each
 * transaction, exactly as a fresh import would see it today (`importFact`):
 * the stored ledger Payee and tags are never injected. All matches are
 * collected for diagnosis, but only the first matching rule (lowest
 * priority, then rule id) is the winner — the rule whose action would run.
 *
 * The findings (overlap, redundancy, ineffective, missing automation and
 * broad matches) are overlapping leads, never additive totals: one
 * transaction can appear in several of them at once.
 */

export const MAX_EXAMPLES = 20

const MAX_DESCRIPTION_LENGTH = 240

export type RulesHealthDifferingField = 'category' | 'notes' | 'payee' | 'project' | 'tags'

export interface RulesHealthAction {
  categoryName: string
  categoryId: string | null
  payeeId: string | null
  projectId: string | null
  notes: string | null
  addTags: string[]
}

export interface RulesHealthRule {
  id: string
  name: string
  priority: number
  isActive: boolean
  conditions: { all?: ConditionDef[]; any?: ConditionDef[] }
  action: RulesHealthAction
}

export interface RulesHealthTransaction {
  id: string
  date: Date
  description: string
  notes?: string | null
  amount: number
  account: { id: string; name: string; currency: string }
  storedPayee: { id: string; name: string; isOwned: boolean } | null
}

export interface RulesHealthScope {
  accountIds: string[]
  dateFrom: string
  dateTo: string
}

export interface RulesHealthInput {
  rules: RulesHealthRule[]
  transactions: RulesHealthTransaction[]
  /** Owned target ids, used to mask unowned targets when comparing actions. */
  ownedPayeeIds?: ReadonlySet<string>
  ownedCategoryIds?: ReadonlySet<string>
  ownedProjectIds?: ReadonlySet<string>
  scope: RulesHealthScope
}

export interface RulesHealthExample {
  transactionId: string
  /** YYYY-MM-DD */
  date: string
  description: string
  amount: number
  currency: string
  accountName: string
}

export interface RulesHealthExamples {
  items: RulesHealthExample[]
  total: number
  truncated: boolean
}

export interface RulesHealthLostTo {
  winningRuleId: string
  winningRuleName: string
  winningRulePriority: number
  count: number
  differingFields: RulesHealthDifferingField[]
  examples: RulesHealthExamples
}

export interface RulesHealthRuleStat {
  ruleId: string
  name: string
  priority: number
  matches: number
  wins: number
  losses: number
  lostTo: RulesHealthLostTo[]
}

export interface RulesHealthRedundancyPair {
  earlierRuleId: string
  earlierRuleName: string
  earlierRulePriority: number
  laterRuleId: string
  laterRuleName: string
  laterRulePriority: number
  matchCount: number
  examples: RulesHealthExamples
}

export interface RulesHealthZeroMatchesEntry {
  ruleId: string
  name: string
  priority: number
  matches: 0
  wins: 0
  losses: 0
  unavailableImportFields: string[]
  allConditionsUnavailable: boolean
}

export interface RulesHealthZeroWinsEntry {
  ruleId: string
  name: string
  priority: number
  matches: number
  wins: 0
  losses: number
  lostTo: RulesHealthLostTo[]
}

export type RulesHealthMissingAutomationKind = 'absent' | 'conflicting'

export interface RulesHealthMissingAutomationEntry {
  payeeId: string
  payeeName: string
  kind: RulesHealthMissingAutomationKind
  count: number
  examples: RulesHealthExamples
}

export interface RulesHealthBroadMatchDistinctPayee {
  payeeId: string
  payeeName: string
  count: number
}

export interface RulesHealthBroadMatchEntry {
  ruleId: string
  name: string
  priority: number
  distinctPayees: RulesHealthBroadMatchDistinctPayee[]
  /** Matched transactions with an owned stored Payee (the evidence set). */
  matchCount: number
  examples: RulesHealthExamples
}

export interface RulesHealthResult {
  scope: RulesHealthScope
  checkedCount: number
  activeRuleCount: number
  evaluatedAtLabel: 'if imported today'
  overlap: {
    distinctTransactionCount: number
    ruleStats: RulesHealthRuleStat[]
  }
  redundancy: RulesHealthRedundancyPair[]
  ineffective: {
    zeroMatches: RulesHealthZeroMatchesEntry[]
    zeroWins: RulesHealthZeroWinsEntry[]
  }
  missingAutomation: RulesHealthMissingAutomationEntry[]
  broadMatches: RulesHealthBroadMatchEntry[]
}

// ── Ordering helpers ──────────────────────────────────────────────────────────

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

function compareRules(a: RulesHealthRule, b: RulesHealthRule): number {
  return a.priority - b.priority || compareStrings(a.id, b.id)
}

// ── Example pages ─────────────────────────────────────────────────────────────

/** `transactions` must already be in deterministic (id) order. */
function toExamplesPage(transactions: RulesHealthTransaction[]): RulesHealthExamples {
  return {
    items: transactions.slice(0, MAX_EXAMPLES).map((tx) => ({
      transactionId: tx.id,
      date: tx.date.toISOString().slice(0, 10),
      description: tx.description.slice(0, MAX_DESCRIPTION_LENGTH),
      amount: tx.amount,
      currency: tx.account.currency,
      accountName: tx.account.name,
    })),
    total: transactions.length,
    truncated: transactions.length > MAX_EXAMPLES,
  }
}

// ── Action comparison ─────────────────────────────────────────────────────────

export interface RulesHealthOwnership {
  ownedPayeeIds?: ReadonlySet<string>
  ownedCategoryIds?: ReadonlySet<string>
  ownedProjectIds?: ReadonlySet<string>
}

interface NormalizedAction {
  categoryId: string | null
  categoryName: string
  payeeId: string | null
  projectId: string | null
  notes: string | null
  addTags: string[]
}

/**
 * Mask a target id when ownership sets are supplied: an id that is not in
 * the owned set (or is missing) normalizes to `null`, so unowned targets
 * never leak into — or spuriously differ in — a summary. When a set is
 * left undefined the id is compared as-is; only field names are ever
 * returned, so no id is exposed either way.
 */
function maskTargetId(id: string | null, owned: ReadonlySet<string> | undefined): string | null {
  if (id === null) return null
  if (owned === undefined) return id
  return owned.has(id) ? id : null
}

function normalizeAction(action: RulesHealthAction, ownership?: RulesHealthOwnership): NormalizedAction {
  return {
    categoryId: maskTargetId(action.categoryId, ownership?.ownedCategoryIds),
    categoryName: action.categoryName.trim(),
    payeeId: maskTargetId(action.payeeId, ownership?.ownedPayeeIds),
    projectId: maskTargetId(action.projectId, ownership?.ownedProjectIds),
    notes: action.notes === null || action.notes.trim() === '' ? null : action.notes.trim(),
    addTags: [...new Set(action.addTags.map((tag) => tag.trim()).filter((tag) => tag !== ''))].sort(compareStrings),
  }
}

/**
 * Sorted names of the action fields that differ between two complete,
 * normalized actions. Never includes raw notes text or target ids.
 */
export function diffActionFields(
  a: RulesHealthAction,
  b: RulesHealthAction,
  ownership?: RulesHealthOwnership,
): RulesHealthDifferingField[] {
  const na = normalizeAction(a, ownership)
  const nb = normalizeAction(b, ownership)
  const fields: RulesHealthDifferingField[] = []
  if (na.categoryId !== nb.categoryId || na.categoryName !== nb.categoryName) fields.push('category')
  if (na.notes !== nb.notes) fields.push('notes')
  if (na.payeeId !== nb.payeeId) fields.push('payee')
  if (na.projectId !== nb.projectId) fields.push('project')
  if (na.addTags.length !== nb.addTags.length || na.addTags.some((tag, i) => tag !== nb.addTags[i])) fields.push('tags')
  return fields.sort(compareStrings)
}

// ── Unavailable import fields ─────────────────────────────────────────────────

/** Condition fields `importFact` can never supply as a matching value. */
const UNAVAILABLE_IMPORT_FIELD_NAMES = new Map<string, string>([
  ['payeeName', 'payeeName'],
  ['tag', 'tags'],
  ['tags', 'tags'],
])

function unavailableImportFields(conditions: RulesHealthRule['conditions']): string[] {
  const defs = [...(conditions.all ?? []), ...(conditions.any ?? [])]
  const names = defs.flatMap((def) => {
    const name = UNAVAILABLE_IMPORT_FIELD_NAMES.get(def.field)
    return name === undefined ? [] : [name]
  })
  return [...new Set(names)].sort(compareStrings)
}

/** True when a condition can never be satisfied by an import-time fact. */
function isAlwaysFalseOnImport(def: ConditionDef): boolean {
  // importFact sets payeeName to null, and a null field value never matches.
  if (def.field === 'payeeName') return true
  // importFact sets tags to [], so only negation (or an empty equals) can hold.
  if (def.field === 'tag' || def.field === 'tags') {
    if (def.operator === 'not_contains' || def.operator === 'excludes') return false
    if (def.operator === 'equals' && Array.isArray(def.value) && def.value.length === 0) return false
    return true
  }
  return false
}

/**
 * True when the effective condition group cannot match any fresh import.
 * Mirrors `matchesConditions`: an `all` group takes precedence over `any`.
 */
function allConditionsUnavailable(conditions: RulesHealthRule['conditions']): boolean {
  if (conditions.all) {
    return conditions.all.length > 0 && conditions.all.some(isAlwaysFalseOnImport)
  }
  if (conditions.any) {
    return conditions.any.length > 0 && conditions.any.every(isAlwaysFalseOnImport)
  }
  return false
}

// ── Evaluation ────────────────────────────────────────────────────────────────

interface RuleAccumulator {
  matches: RulesHealthTransaction[]
  wins: number
  /** Winning rule index -> transactions this rule lost to that winner. */
  lostToByWinner: Map<number, RulesHealthTransaction[]>
}

interface MissingAutomationAccumulator {
  payeeId: string
  payeeName: string
  kind: RulesHealthMissingAutomationKind
  transactions: RulesHealthTransaction[]
}

export function evaluateRulesHealth(input: RulesHealthInput): RulesHealthResult {
  const ownership: RulesHealthOwnership = {
    ownedPayeeIds: input.ownedPayeeIds ?? new Set<string>(),
    ownedCategoryIds: input.ownedCategoryIds ?? new Set<string>(),
    ownedProjectIds: input.ownedProjectIds ?? new Set<string>(),
  }

  const activeRules = input.rules.filter((rule) => rule.isActive).sort(compareRules)
  const predicates = activeRules.map((rule) => buildCondition(rule.conditions))
  const sortedTransactions = input.transactions
    .slice()
    .sort((a, b) => compareStrings(a.id, b.id))

  const accumulators: RuleAccumulator[] = activeRules.map(() => ({
    matches: [],
    wins: 0,
    lostToByWinner: new Map(),
  }))
  const missingByKey = new Map<string, MissingAutomationAccumulator>()
  let distinctOverlapTransactionCount = 0

  for (const tx of sortedTransactions) {
    // Import-time fact only: never inject the stored Payee or ledger tags.
    const fact = importFact({
      description: tx.description,
      notes: tx.notes ?? null,
      amount: tx.amount,
      date: tx.date,
      account: { name: tx.account.name, currency: tx.account.currency },
    })

    const matchingIndexes: number[] = []
    predicates.forEach((predicate, index) => {
      if (predicate(fact)) matchingIndexes.push(index)
    })

    if (matchingIndexes.length >= 2) distinctOverlapTransactionCount += 1
    const winnerIndex = matchingIndexes.length > 0 ? matchingIndexes[0] : null

    for (const index of matchingIndexes) {
      accumulators[index].matches.push(tx)
      if (winnerIndex !== null && index !== winnerIndex) {
        const lost = accumulators[index].lostToByWinner.get(winnerIndex) ?? []
        lost.push(tx)
        accumulators[index].lostToByWinner.set(winnerIndex, lost)
      }
    }
    if (winnerIndex !== null) accumulators[winnerIndex].wins += 1

    // Missing automation compares the winning Payee with the stored owned
    // Payee only after evaluation.
    if (tx.storedPayee?.isOwned === true) {
      const winningPayeeId = winnerIndex === null ? null : (activeRules[winnerIndex].action.payeeId ?? null)
      if (winningPayeeId !== tx.storedPayee.id) {
        const kind: RulesHealthMissingAutomationKind = winningPayeeId === null ? 'absent' : 'conflicting'
        const key = `${tx.storedPayee.id}\u0000${kind}`
        const entry = missingByKey.get(key) ?? {
          payeeId: tx.storedPayee.id,
          payeeName: tx.storedPayee.name,
          kind,
          transactions: [],
        }
        entry.transactions.push(tx)
        missingByKey.set(key, entry)
      }
    }
  }

  const ruleStats: RulesHealthRuleStat[] = activeRules.map((rule, index) => {
    const accumulator = accumulators[index]
    const lostTo: RulesHealthLostTo[] = [...accumulator.lostToByWinner.entries()]
      .map(([winningIndex, transactions]) => {
        const winner = activeRules[winningIndex]
        return {
          winningRuleId: winner.id,
          winningRuleName: winner.name,
          winningRulePriority: winner.priority,
          count: transactions.length,
          differingFields: diffActionFields(rule.action, winner.action, ownership),
          examples: toExamplesPage(transactions),
        }
      })
      .sort(
        (a, b) =>
          b.count - a.count ||
          a.winningRulePriority - b.winningRulePriority ||
          compareStrings(a.winningRuleId, b.winningRuleId),
      )
    return {
      ruleId: rule.id,
      name: rule.name,
      priority: rule.priority,
      matches: accumulator.matches.length,
      wins: accumulator.wins,
      losses: accumulator.matches.length - accumulator.wins,
      lostTo,
    }
  })

  const redundancy: RulesHealthRedundancyPair[] = []
  for (let i = 0; i < activeRules.length; i++) {
    const earlierMatches = accumulators[i].matches
    if (earlierMatches.length === 0) continue
    for (let j = i + 1; j < activeRules.length; j++) {
      const laterMatches = accumulators[j].matches
      if (laterMatches.length !== earlierMatches.length) continue
      const laterIds = new Set(laterMatches.map((tx) => tx.id))
      if (!earlierMatches.every((tx) => laterIds.has(tx.id))) continue
      if (diffActionFields(activeRules[i].action, activeRules[j].action, ownership).length > 0) continue
      redundancy.push({
        earlierRuleId: activeRules[i].id,
        earlierRuleName: activeRules[i].name,
        earlierRulePriority: activeRules[i].priority,
        laterRuleId: activeRules[j].id,
        laterRuleName: activeRules[j].name,
        laterRulePriority: activeRules[j].priority,
        matchCount: earlierMatches.length,
        examples: toExamplesPage(earlierMatches),
      })
    }
  }

  const zeroMatches: RulesHealthZeroMatchesEntry[] = []
  const zeroWins: RulesHealthZeroWinsEntry[] = []
  activeRules.forEach((rule, index) => {
    const stat = ruleStats[index]
    if (stat.matches === 0) {
      zeroMatches.push({
        ruleId: rule.id,
        name: rule.name,
        priority: rule.priority,
        matches: 0,
        wins: 0,
        losses: 0,
        unavailableImportFields: unavailableImportFields(rule.conditions),
        allConditionsUnavailable: allConditionsUnavailable(rule.conditions),
      })
    } else if (stat.wins === 0) {
      zeroWins.push({
        ruleId: rule.id,
        name: rule.name,
        priority: rule.priority,
        matches: stat.matches,
        wins: 0,
        losses: stat.losses,
        lostTo: stat.lostTo,
      })
    }
  })

  const missingAutomation: RulesHealthMissingAutomationEntry[] = [...missingByKey.values()]
    .map((entry) => ({
      payeeId: entry.payeeId,
      payeeName: entry.payeeName,
      kind: entry.kind,
      count: entry.transactions.length,
      examples: toExamplesPage(entry.transactions),
    }))
    .sort(
      (a, b) =>
        b.count - a.count || compareStrings(a.payeeId, b.payeeId) || compareStrings(a.kind, b.kind),
    )

  const broadMatches: RulesHealthBroadMatchEntry[] = []
  activeRules.forEach((rule, index) => {
    const evidence = accumulators[index].matches.filter((tx) => tx.storedPayee?.isOwned === true)
    const byPayee = new Map<string, RulesHealthBroadMatchDistinctPayee>()
    for (const tx of evidence) {
      if (!tx.storedPayee) continue
      const existing = byPayee.get(tx.storedPayee.id)
      if (existing) {
        existing.count += 1
      } else {
        byPayee.set(tx.storedPayee.id, {
          payeeId: tx.storedPayee.id,
          payeeName: tx.storedPayee.name,
          count: 1,
        })
      }
    }
    if (byPayee.size < 2) return
    const distinctPayees = [...byPayee.values()].sort(
      (a, b) => b.count - a.count || compareStrings(a.payeeId, b.payeeId),
    )
    broadMatches.push({
      ruleId: rule.id,
      name: rule.name,
      priority: rule.priority,
      distinctPayees,
      matchCount: evidence.length,
      examples: toExamplesPage(evidence),
    })
  })

  return {
    scope: {
      accountIds: [...input.scope.accountIds],
      dateFrom: input.scope.dateFrom,
      dateTo: input.scope.dateTo,
    },
    checkedCount: input.transactions.length,
    activeRuleCount: activeRules.length,
    evaluatedAtLabel: 'if imported today',
    overlap: {
      distinctTransactionCount: distinctOverlapTransactionCount,
      ruleStats,
    },
    redundancy,
    ineffective: { zeroMatches, zeroWins },
    missingAutomation,
    broadMatches,
  }
}
