import { createHash, randomUUID } from 'node:crypto'
import type { Prisma, PrismaClient } from '@/generated/prisma/client'
import { importFact, type FactRow } from '@/lib/rules/import-fact'
import { assignableProjectIds, assignmentName, canAssignProject } from '@/lib/assignments'
import { assignmentSelect, getUserBusinessType } from '@/lib/business-type'
import { evaluateRules, type Rule } from '@/lib/rules/engine'
import { hydrateUserRules } from '@/lib/rules/user-rules'
import { matchesConditions } from '@/lib/rules/evaluate-condition'
import { descriptionConditions, distinctVariants } from '@/lib/rules/description-variants'
import type { CategorizationResult, TransactionFact } from '@/lib/rules/categorization'
import { FinanceInputError } from '@/lib/mcp/finance-data'
import { applyRuleChange, previewRuleChange, type ApplyRuleChangePrecondition } from '@/lib/mcp/saved-rule-service'
import { DomainError, invalid, missing, stale } from './errors'
import { serializable } from './receipts'
import { prepareReview } from './review-grouping'
import { loadRows } from './records'
import { day, fingerprint, type Tx } from './scope'
import type { RuleOfferResult, RuleCheck, RuleWinner } from './review-schemas'

export { importFact, type FactRow }

export function keywordMatches(row: FactRow, keyword: string): boolean {
  return matchesConditions(
    { all: [{ field: 'description', operator: 'contains', value: keyword }] },
    importFact(row),
  )
}

// ── Keyword specificity + derivation (pure) ─────────────────────────────────

const GENERIC_WORDS = new Set([
  'payment', 'payments', 'transfer', 'transfers', 'purchase', 'purchases', 'debit', 'credit',
  'card', 'pos', 'ach', 'check', 'cheque', 'withdrawal', 'deposit', 'online', 'fee', 'fees',
  'the', 'to', 'from', 'and', 'via', 'txn', 'transaction', 'transactions', 'ref', 'reference',
  'www', 'com', 'net', 'org', 'inc', 'ltd', 'llc', 'corp', 'co', 'gmbh', 'sa', 'sarl',
])

export const MAX_KEYWORD_LENGTH = 120

function keywordTokens(text: string): string[] {
  const cleaned = text.toLowerCase()
    .replace(/\b\d{4}-\d{2}-\d{2}\b/g, ' ')
    .replace(/\b\d{1,2}[/.\-]\d{1,2}([/.\-]\d{2,4})?\b/g, ' ')
    .replace(/\b\w*\d\w*\b/g, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
  return cleaned.split(/\s+/).filter(Boolean)
}

/** Same specificity floor a derived suggestion must pass: 4–120 chars, at
 *  least one non-generic word. */
export function isSpecificKeyword(keyword: string, maxLength = MAX_KEYWORD_LENGTH): boolean {
  const trimmed = keyword.trim()
  if (trimmed.length < 4 || trimmed.length > maxLength) return false
  const tokens = keywordTokens(trimmed)
  return tokens.length > 0 && tokens.some(token => !GENERIC_WORDS.has(token))
}

type OfferInput = ({ keyword: string } | { payeeId: string; variants: string[] }) & {
  priority?: number; includeProject?: boolean
}
type Predicate = { variants: string[]; payeeId: string | null }

function offerPredicate(input: OfferInput): Predicate {
  const variants = ('keyword' in input ? [input.keyword] : input.variants).map(value => value.trim())
  const payeeId = 'payeeId' in input ? input.payeeId.trim() : null
  if (payeeId === '' || !variants.length || variants.length > 10 || !distinctVariants(variants)) {
    throw invalid('Choose a Payee and 1–10 distinct description variants.')
  }
  if (!variants.every(value => isSpecificKeyword(value, payeeId ? 200 : MAX_KEYWORD_LENGTH))) {
    throw invalid('Choose a more specific keyword — at least 4 characters and not only generic banking words.')
  }
  return { variants, payeeId }
}

function trimGenericEdges(tokens: string[]): string[] {
  let start = 0
  let end = tokens.length
  while (start < end && GENERIC_WORDS.has(tokens[start])) start += 1
  while (end > start && GENERIC_WORDS.has(tokens[end - 1])) end -= 1
  return tokens.slice(start, end)
}

function containsSequence(haystack: string[], needle: string[]): boolean {
  if (!needle.length || needle.length > haystack.length) return false
  for (let i = 0; i + needle.length <= haystack.length; i += 1) {
    if (needle.every((token, j) => haystack[i + j] === token)) return true
  }
  return false
}

/** Verbatim span of `tokens` in the first raw description, or null. */
function verbatimSpan(raw: string, tokens: string[]): string | null {
  let from = 0
  let start = -1
  let end = -1
  for (const token of tokens) {
    const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const match = new RegExp(`\\b${escaped}\\b`, 'i').exec(raw.slice(from))
    if (!match) return null
    if (start < 0) start = from + match.index
    end = from + match.index + match[0].length
    from = end
  }
  return start >= 0 ? raw.slice(start, end) : null
}

function verbatimInAll(descriptions: string[], phrase: string): boolean {
  const lowered = phrase.toLowerCase()
  return descriptions.every(d => d.toLowerCase().includes(lowered))
}

/**
 * A recurring-merchant phrase shared by every description: digits, dates and
 * reference numbers stripped, generic banking words trimmed from the edges,
 * and the result must be a verbatim (case-insensitive) substring of every
 * original description so a `contains` rule really matches. Never longer
 * than 120 chars — longer phrases shrink on a token boundary and are
 * re-verified, or dropped. Vague or mixed descriptions yield null.
 */
export function deriveSuggestedKeyword(descriptions: string[]): string | null {
  if (!descriptions.length) return null
  const tokenLists = descriptions.map(keywordTokens)
  const first = tokenLists[0]
  if (!first.length) return null
  const seen = new Set<string>()
  let best: { phrase: string; score: number; tokens: number } | null = null
  for (let i = 0; i < first.length; i += 1) {
    for (let j = i; j < first.length; j += 1) {
      const tokens = trimGenericEdges(first.slice(i, j + 1))
      if (!tokens.length || tokens.every(token => GENERIC_WORDS.has(token))) continue
      if (tokens.join(' ').length < 4) continue
      const key = tokens.join('\u0000')
      if (seen.has(key)) continue
      seen.add(key)
      if (!tokenLists.every(list => containsSequence(list, tokens))) continue
      let narrowed = tokens
      let phrase = verbatimSpan(descriptions[0], narrowed)
      while (phrase && phrase.length > MAX_KEYWORD_LENGTH && narrowed.length > 1) {
        narrowed = narrowed.slice(0, -1)
        phrase = verbatimSpan(descriptions[0], narrowed)
        if (phrase && !verbatimInAll(descriptions, phrase)) phrase = null
      }
      if (!phrase || phrase.length < 4 || phrase.length > MAX_KEYWORD_LENGTH) continue
      if (!verbatimInAll(descriptions, phrase)) continue
      const score = phrase.length
      if (!best || score > best.score || (score === best.score && narrowed.length > best.tokens)) {
        best = { phrase, score, tokens: narrowed.length }
      }
    }
  }
  return best && best.phrase.length <= MAX_KEYWORD_LENGTH ? best.phrase : null
}

// ── Deterministic offer identity ────────────────────────────────────────────

/** Stable UUID for one category receipt's rule offer, so retries never duplicate. */
export function reviewRuleUuid(userId: string, receiptId: string): string {
  const hex = createHash('sha256').update(`review-rule-offer:v1:${userId}:${receiptId}`).digest('hex')
  const variant = ((parseInt(hex[16], 16) & 0x3) | 0x8).toString(16)
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}

async function savedReceiptForOffer(db: Tx, userId: string, receiptId: string) {
  return db.savedRuleChangeReceipt.findUnique({
    where: { userId_requestId: { userId, requestId: reviewRuleUuid(userId, receiptId) } },
    select: { ruleId: true },
  })
}

// ── Error mapping ───────────────────────────────────────────────────────────

/** MCP saved-rule errors become owner-facing domain errors (no tool names). */
export function mapFinanceError(error: unknown): DomainError {
  if (error instanceof DomainError) return error
  if (error instanceof FinanceInputError) {
    const message = error.message
      .replace(/\bpreview_rule_change\b/g, 'the preview')
      .replace(/\bapply_rule_change\b/g, 'saving the rule')
      .replace(/\bpreview_categorization_rule\b/g, 'the rule preview')
      .replace(/\blist_categorization_rules\b/g, 'the rule list')
    if (/^stale_preview:/.test(message) || message.includes('changed since it was previewed')) {
      return new DomainError('The rules or entries changed. Check the preview again.', 409)
    }
    if (message.startsWith('preview_expired:')) {
      return new DomainError('This preview has expired. Check the preview again.', 409)
    }
    if (message.startsWith('request_conflict:')) {
      return new DomainError('This request was already used for a different rule change.', 409)
    }
    // Fence failures from inside the saved-rule transaction (see applyRuleOffer).
    if (message.startsWith('rule_offer_reversed:')) {
      return new DomainError('This change was reversed, so its rule offer is no longer available.', 409)
    }
    if (message.startsWith('rule_offer_claim_lost:')) {
      return new DomainError('This rule offer is already being saved. Try again in a moment.', 409)
    }
    const cleaned = message.replace(/^[a-z_]+:\s*/, '')
    if (cleaned.trim() === 'Record not found.') return missing()
    return invalid(cleaned)
  }
  throw error
}

// ── Shared lookups ──────────────────────────────────────────────────────────

type RuleRow = Awaited<ReturnType<Tx['categorizationRule']['findMany']>>[number]

async function activeRuleRows(db: Tx, userId: string): Promise<RuleRow[]> {
  return db.categorizationRule.findMany({
    where: { userId, isActive: true }, orderBy: [{ priority: 'asc' }, { id: 'asc' }],
  })
}

/** True when any active rule wins on a selected row (import-equivalent facts). */
export async function hasWinningRule(db: Tx, userId: string, selected: FactRow[]): Promise<boolean> {
  if (!selected.length) return false
  const rules = hydrateUserRules(await activeRuleRows(db, userId))
  return selected.some(row => evaluateRules(importFact(row), rules, 'first').length > 0)
}

async function assignableProjects(db: Tx, userId: string) {
  const [businessType, projects] = await Promise.all([
    getUserBusinessType(userId, db),
    db.project.findMany({ where: { userId }, select: assignmentSelect }),
  ])
  return {
    ids: assignableProjectIds(businessType, projects),
    nameById: new Map(projects.map(p => [p.id, p.name])),
  }
}

function resolveRuleCategory(
  row: Pick<RuleRow, 'categoryId' | 'categoryName'>,
  ownedIds: ReadonlySet<string>,
  idByName: ReadonlyMap<string, string>,
  nameById: ReadonlyMap<string, string>,
) {
  let categoryId = row.categoryId && ownedIds.has(row.categoryId) ? row.categoryId : null
  if (!categoryId && row.categoryName?.trim()) {
    categoryId = idByName.get(row.categoryName.toLowerCase()) ?? null
  }
  const categoryName = row.categoryName?.trim()
    ? row.categoryName
    : (categoryId ? (nameById.get(categoryId) ?? null) : null)
  return { categoryId, categoryName }
}

function storedVariants(row: Pick<RuleRow, 'conditions'>): string[] | null {
  const conditions = row.conditions as { all?: unknown; any?: unknown } | null
  const defs = conditions?.all ?? conditions?.any
  if (!conditions || Object.keys(conditions).length !== 1 || !Array.isArray(defs) ||
      !defs.length || (conditions.all && defs.length !== 1)) return null
  const variants: string[] = []
  for (const def of defs) {
    if (def?.field !== 'description' || def.operator !== 'contains' || typeof def.value !== 'string') return null
    variants.push(def.value)
  }
  return variants
}

function samePredicate(row: Pick<RuleRow, 'conditions' | 'payeeId'>, predicate: Predicate) {
  const values = storedVariants(row)
  if (!values || row.payeeId !== predicate.payeeId || values.length !== predicate.variants.length) return false
  const normalized = (items: string[]) => items.map(item => item.toLowerCase()).sort()
  const wanted = normalized(predicate.variants)
  return normalized(values).every((value, i) => value === wanted[i])
}

// ── Existing-rule check ─────────────────────────────────────────────────────

export async function checkReviewRules(
  db: Tx, userId: string, reviewId: string, transactionIds: string[],
): Promise<RuleCheck> {
  if (!transactionIds.length || transactionIds.length > 500
    || new Set(transactionIds).size !== transactionIds.length) {
    throw invalid('Choose 1–500 distinct entries.')
  }
  const { rows, queue } = await prepareReview(db, userId, reviewId)
  if (queue.truncated) throw new DomainError(queue.warning!)
  const byId = new Map(rows.map(r => [r.id, r]))
  const selected = transactionIds.map(id => byId.get(id))
  if (selected.some(r => !r)) throw missing()
  const requested = selected as typeof rows

  const ruleRows = await activeRuleRows(db, userId)
  const rules = hydrateUserRules(ruleRows)
  const storedById = new Map(ruleRows.map(r => [r.id, r]))
  const [categories, assignable] = await Promise.all([
    db.category.findMany({ where: { userId }, select: { id: true, name: true } }),
    assignableProjects(db, userId),
  ])
  const ownedCategoryIds = new Set(categories.map(c => c.id))
  const categoryIdByName = new Map(categories.map(c => [c.name.toLowerCase(), c.id]))
  const categoryNameById = new Map(categories.map(c => [c.id, c.name]))

  const winners = new Map<string, RuleWinner>()
  for (const row of requested) {
    const match = evaluateRules(importFact(row), rules, 'first')[0] ?? null
    if (!match) continue
    const stored = storedById.get(match.ruleId)
    if (!stored) continue
    const { categoryId, categoryName } = resolveRuleCategory(
      stored, ownedCategoryIds, categoryIdByName, categoryNameById)
    // Project actions count only when import would actually apply them:
    // an owned project assignable for this business type.
    const setsProject = stored.projectId != null && assignable.ids.has(stored.projectId)
    const projectName = setsProject ? (assignable.nameById.get(stored.projectId!) ?? null) : null
    const existing = winners.get(match.ruleId)
    if (existing) {
      existing.transactionIds.push(row.id)
    } else {
      winners.set(match.ruleId, {
        ruleId: match.ruleId, ruleName: stored.name,
        priority: stored.priority, categoryId, categoryName,
        transactionIds: [row.id], setsProject, projectName, setsPayee: stored.payeeId != null,
        projectId: setsProject ? stored.projectId : null,
      })
    }
  }
  const winnerList = [...winners.values()]
    .sort((a, b) => a.priority - b.priority || a.ruleId.localeCompare(b.ruleId))

  let suggestedKeyword: string | null = null
  if (!winnerList.length) {
    const selectedSet = new Set(transactionIds)
    const inRecurringGroup = [...queue.groups, ...queue.undecided].some(
      g => g.rows.length >= 2 && g.rows.some(r => selectedSet.has(r.id)),
    )
    if (requested.length >= 2 || inRecurringGroup) {
      suggestedKeyword = deriveSuggestedKeyword(requested.map(r => r.description))
    }
  }
  return {
    activeRuleCount: ruleRows.length, evaluatedIds: [...transactionIds],
    winners: winnerList, suggestedKeyword,
  }
}

// ── Rule offers stored on category receipts ─────────────────────────────────

export interface StoredRuleOffer {
  keyword: string
  status: string
  excludedIds: string[]
  ruleId?: string
  claimId?: string
  claimedAt?: string
}

export function parseRuleOffer(receipt: { afterState: unknown }): StoredRuleOffer | null {
  const after = receipt.afterState as { ruleOffer?: unknown } | null
  const offer = after?.ruleOffer as Partial<StoredRuleOffer> | undefined
  if (!offer || typeof offer.keyword !== 'string' || typeof offer.status !== 'string') return null
  return {
    keyword: offer.keyword, status: offer.status,
    excludedIds: Array.isArray(offer.excludedIds) ? offer.excludedIds.filter((v): v is string => typeof v === 'string') : [],
    ...(typeof offer.ruleId === 'string' ? { ruleId: offer.ruleId } : {}),
    ...(typeof offer.claimId === 'string' ? { claimId: offer.claimId } : {}),
    ...(typeof offer.claimedAt === 'string' ? { claimedAt: offer.claimedAt } : {}),
  }
}

type OfferReceipt = {
  id: string; actionType: string; afterState: unknown
  reversesReceiptId?: string | null; reversedByReceipt?: { id: string } | null
}

/** Owner-facing one-liner for a pending rule offer. The project (when the
 *  receipt assigned one) is shown separately via `projectName`. On a category
 *  receipt the owner can opt out of carrying it into the rule; on an
 *  assignment receipt the rule must set the project, so `requiresProject`
 *  is true and the opt-out must not be offered. */
export function ruleOfferSummary(keyword: string, categoryName: string): string {
  return `When description contains "${keyword}", set category to ${categoryName}`
}

export async function pendingRuleOffers(
  db: Tx, userId: string, receipts: OfferReceipt[],
): Promise<{ receiptId: string; keyword: string; summary: string; projectName: string | null; requiresProject: boolean }[]> {
  // A crashed claim (stale `claiming`) is recoverable and resurfaces as a
  // pending offer; fresh claims stay hidden while their save is in flight.
  // Saved and reversed receipts are excluded below / by the filters here.
  const candidates = receipts.filter(r => {
    if (r.actionType !== 'CATEGORY_BATCH_APPLY' && r.actionType !== 'ASSIGNMENT_BATCH_APPLY') return false
    if (r.reversedByReceipt || r.reversesReceiptId) return false
    const offer = parseRuleOffer(r)
    return !!offer && (offer.status === 'pending' || (offer.status === 'claiming' && claimIsStale(offer)))
  })
  if (!candidates.length) return []
  const saved = await db.savedRuleChangeReceipt.findMany({
    where: { userId, requestId: { in: candidates.map(r => reviewRuleUuid(userId, r.id)) } },
    select: { requestId: true },
  })
  const savedRequestIds = new Set(saved.map(s => s.requestId))
  return candidates
    .filter(r => !savedRequestIds.has(reviewRuleUuid(userId, r.id)))
    .map(r => {
      const offer = parseRuleOffer(r)!
      const after = r.afterState as { targetCategoryName?: unknown; targetProjectName?: unknown }
      const category = typeof after?.targetCategoryName === 'string' && after.targetCategoryName
        ? after.targetCategoryName : 'the chosen category'
      const projectName = typeof after?.targetProjectName === 'string' && after.targetProjectName ? after.targetProjectName : null
      return {
        receiptId: r.id, keyword: offer.keyword,
        summary: ruleOfferSummary(offer.keyword, category), projectName,
        requiresProject: r.actionType === 'ASSIGNMENT_BATCH_APPLY',
      }
    })
}

async function loadOfferReceipt(db: Tx, userId: string, reviewId: string, receiptId: string) {
  const receipt = await db.reviewReceipt.findFirst({
    where: { id: receiptId, userId, reviewId },
    include: { reversedByReceipt: { select: { id: true } } },
  })
  if (!receipt || (receipt.actionType !== 'CATEGORY_BATCH_APPLY' && receipt.actionType !== 'ASSIGNMENT_BATCH_APPLY')) throw missing()
  return receipt
}

function offerTarget(receipt: { afterState: unknown }) {
  const after = receipt.afterState as { targetCategoryId?: unknown; targetCategoryName?: unknown;
    targetProjectId?: unknown; targetProjectName?: unknown }
  const categoryId = typeof after?.targetCategoryId === 'string' ? after.targetCategoryId : null
  const categoryName = typeof after?.targetCategoryName === 'string' ? after.targetCategoryName : ''
  const projectId = typeof after?.targetProjectId === 'string' ? after.targetProjectId : null
  const projectName = typeof after?.targetProjectName === 'string' ? after.targetProjectName : null
  return { categoryId, categoryName, projectId, projectName }
}

/**
 * The project a rule offer would save: the project recorded on the category
 * receipt, only when the owner opted to include it. A receipt project that is
 * no longer an active assignable destination fails clearly; opting out
 * (includeProject=false) always works.
 */
async function resolveOfferedProject(
  db: Tx, userId: string, receiptProjectId: string | null, includeProject: boolean, fromAssignment = false,
): Promise<{ projectId: string | null; projectName: string | null }> {
  if (!includeProject || !receiptProjectId) return { projectId: null, projectName: null }
  const [businessType, project] = await Promise.all([
    getUserBusinessType(userId, db),
    db.project.findFirst({ where: { id: receiptProjectId, userId, isActive: true }, select: assignmentSelect }),
  ])
  if (!project || !businessType || !canAssignProject(businessType, project)) {
    throw invalid(fromAssignment
      ? 'The project from this assignment is no longer available. Choose a new assignment first.'
      : 'The project from this category change is no longer available. Save the rule without a project, or choose a new assignment first.')
  }
  return { projectId: project.id, projectName: assignmentName(project) }
}

function proposedRuleName(keyword: string, categoryName: string): string {
  return `${keyword} → ${categoryName}`.slice(0, 120)
}

/** The category's current name (receipts freeze the name at apply time). */
async function currentCategory(db: Tx, userId: string, categoryId: string | null) {
  if (!categoryId) throw new DomainError('This rule offer is no longer available.', 409)
  const category = await db.category.findFirst({
    where: { id: categoryId, userId }, select: { id: true, name: true },
  })
  if (!category) throw missing()
  return category
}

// ── Atomic offer-status transitions (claim / release / decline / saved) ─────

type ReceiptRow = Awaited<ReturnType<typeof loadOfferReceipt>>

/**
 * Conditional status transition on the receipt JSON: the update only lands
 * when the stored status (and claim, when given) still matches the snapshot
 * the caller read, so decline and apply can never overwrite each other.
 */
async function transitionOffer(
  db: Tx, userId: string, receipt: ReceiptRow,
  patch: Partial<StoredRuleOffer>, expectStatus: string, expectClaimId?: string,
): Promise<boolean> {
  const after = (receipt.afterState ?? {}) as Record<string, unknown>
  const offer = parseRuleOffer(receipt)
  if (!offer) return false
  const nextOffer: Record<string, unknown> = { ...offer }
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) delete nextOffer[key]
    else nextOffer[key] = value
  }
  const where: Record<string, unknown> = {
    id: receipt.id, userId,
    afterState: { path: ['ruleOffer', 'status'], equals: expectStatus },
  }
  if (expectClaimId) {
    where.AND = [
      { afterState: { path: ['ruleOffer', 'status'], equals: expectStatus } },
      { afterState: { path: ['ruleOffer', 'claimId'], equals: expectClaimId } },
    ]
  }
  const updated = await db.reviewReceipt.updateMany({
    where: where as Prisma.ReviewReceiptWhereInput,
    data: { afterState: { ...after, ruleOffer: nextOffer } as Prisma.InputJsonValue },
  })
  return updated.count > 0
}

/** Claims are recoverable: a crashed claim goes stale after this long. */
const CLAIM_STALE_MS = 60_000

function claimIsStale(offer: StoredRuleOffer): boolean {
  const at = offer.claimedAt ? Date.parse(offer.claimedAt) : Number.NaN
  return !Number.isFinite(at) || Date.now() - at >= CLAIM_STALE_MS
}

/** Best-effort repair of the stored status once the saved-rule receipt is
 *  known to exist; resolution never depends on this succeeding. */
async function repairSavedStatus(db: Tx, userId: string, receipt: ReceiptRow, ruleId: string) {
  const offer = parseRuleOffer(receipt)
  if (!offer || offer.status === 'saved') return
  try {
    if (offer.status === 'pending') {
      await transitionOffer(db, userId, receipt, { status: 'saved', ruleId }, 'pending')
    } else if (offer.status === 'claiming') {
      await transitionOffer(db, userId, receipt,
        { status: 'saved', ruleId, claimId: undefined, claimedAt: undefined }, 'claiming', offer.claimId)
    }
  } catch { /* resolution reads the saved-rule receipt, not this marker */ }
}

type SavedResolution =
  | { status: 'saved'; ruleId: string; isActive: boolean; keyword: string; differs: boolean }
  | { status: 'deleted'; ruleId: string }

/** Truthful saved state: resolves from the saved-rule receipt + stored rule,
 *  never from the offer marker alone. */
async function resolveSavedOffer(
  db: Tx, userId: string, receiptId: string,
  requested: { predicate: Predicate; priority: number; categoryId: string | null; projectId?: string | null },
): Promise<SavedResolution | null> {
  const saved = await savedReceiptForOffer(db, userId, receiptId)
  if (!saved) return null
  const rule = await db.categorizationRule.findFirst({
    where: { id: saved.ruleId, userId },
    select: { id: true, priority: true, isActive: true, conditions: true, categoryId: true, categoryName: true,
      projectId: true, payeeId: true, setNotes: true, addTags: true },
  })
  if (!rule) return { status: 'deleted', ruleId: saved.ruleId }
  const keyword = storedVariants(rule)?.[0] ?? requested.predicate.variants[0]
  let effectiveCategoryId: string | null = rule.categoryId
  if (requested.categoryId) {
    const categories = await db.category.findMany({ where: { userId }, select: { id: true, name: true } })
    effectiveCategoryId = resolveRuleCategory(rule,
      new Set(categories.map(c => c.id)),
      new Map(categories.map(c => [c.name.toLowerCase(), c.id])),
      new Map(categories.map(c => [c.id, c.name]))).categoryId
  }
  const differs = !samePredicate(rule, requested.predicate) || !!rule.setNotes || !!rule.addTags.length
    || rule.priority !== requested.priority
    || (requested.categoryId != null && effectiveCategoryId !== requested.categoryId)
    || (rule.projectId ?? null) !== (requested.projectId ?? null)
  return { status: 'saved', ruleId: rule.id, isActive: rule.isActive, keyword, differs }
}

// ── Offer evaluation (real engine simulation with the proposed rule) ────────

interface OfferEvaluation {
  equivalent?: Pick<RuleRow, 'id' | 'name' | 'isActive'>
  categoryName: string
  matchedSelectedCount: number
  selectedCount: number
  excludedMatches: { id: string; date: string; description: string; amount: string; currency: string }[]
  displaced: { ruleName: string; categoryName: string | null; projectName: string | null; losesProject: boolean; changesProject?: boolean; count: number
    priority?: number; payeeName?: string | null; setsNotes?: boolean; addsTags?: boolean }[]
  competing: { ruleName: string; priority: number; count: number }[]
  payee?: { payeeId: string; name: string; variants: string[] }
  impact: { evaluatedCount: number; matches: number; wins: number }
  previewVersion: string
}

async function evaluateOffer(
  db: Tx, userId: string, reviewId: string,
  receipt: { id: string; targetIds: string[]; afterState: unknown },
  predicate: Predicate, priority: number, proposedId: string,
  offeredProjectId: string | null = null, includeProject = true,
): Promise<OfferEvaluation> {
  const { categoryId } = offerTarget(receipt)
  const category = await currentCategory(db, userId, categoryId)
  const categoryName = category.name
  const offer = parseRuleOffer(receipt)
  const { scope, rows, queue } = await prepareReview(db, userId, reviewId)
  if (queue.truncated) throw new DomainError(queue.warning!)
  const byId = new Map(rows.map(r => [r.id, r]))
  const selectedRows = receipt.targetIds.map(id => byId.get(id))
  if (selectedRows.some(r => !r)) throw stale()
  const selected = selectedRows as typeof rows
  const excluded = (offer?.excludedIds ?? [])
    .map(id => byId.get(id)).filter((r): r is NonNullable<typeof r> => !!r)
  if (!offer || excluded.length !== offer.excludedIds.length || !selected.length) throw stale()

  const ruleRows = await activeRuleRows(db, userId)
  const existingRules = hydrateUserRules(ruleRows)
  const storedById = new Map(ruleRows.map(r => [r.id, r]))
  const { variants, payeeId } = predicate
  const keyword = variants[0]
  const [categories, assignable, payees] = await Promise.all([
    db.category.findMany({ where: { userId }, select: { id: true, name: true } }),
    assignableProjects(db, userId),
    payeeId ? db.payee.findMany({
      where: { userId, id: { in: [payeeId, ...ruleRows.flatMap(rule => rule.payeeId ? [rule.payeeId] : [])] } },
      select: { id: true, name: true },
    }) : [],
  ])
  const payeeNames = new Map(payees.map(row => [row.id, row.name]))
  if (payeeId && !payeeNames.has(payeeId)) throw missing()
  const payee = payeeId ? { payeeId, name: payeeNames.get(payeeId)!, variants } : undefined
  const conditions = { any: descriptionConditions(variants).defs }
  const ownedCategoryIds = new Set(categories.map(c => c.id))
  const categoryIdByName = new Map(categories.map(c => [c.name.toLowerCase(), c.id]))
  const categoryNameById = new Map(categories.map(c => [c.id, c.name]))
  // Compare the same active definitions used for the simulation, including
  // every action. A different priority alone does not warrant a duplicate.
  const equivalent = ruleRows.find(row =>
    row.projectId === offeredProjectId && !row.setNotes && !row.addTags.length &&
    samePredicate(row, predicate) &&
    resolveRuleCategory(row, ownedCategoryIds, categoryIdByName, categoryNameById).categoryId === category.id)

  // Real engine order: by (priority, id), with the proposed rule carrying the
  // id previewRuleChange will save it under. evaluateRules' stable sort then
  // resolves equal priorities exactly as loadUserRules would after saving.
  const proposedRule: Rule<TransactionFact, CategorizationResult> = {
    id: proposedId,
    name: proposedRuleName(keyword, categoryName),
    priority,
    condition: fact => matchesConditions(conditions, fact),
    action: () => ({
      categoryName, categoryId, payeeId, workspaceId: offeredProjectId, notes: null, addTags: [],
      confidence: 'high' as const, ruleId: proposedId,
    } as unknown as CategorizationResult),
  }
  const combined = [...existingRules, proposedRule]
    .sort((a, b) => a.priority - b.priority || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))

  const fingerprintRows: { id: string; [key: string]: unknown }[] = []
  const displaced = new Map<string, OfferEvaluation['displaced'][number] & { ruleId: string; projectId: string | null; setsProject: boolean }>()
  const competing = new Map<string, OfferEvaluation['competing'][number] & { ruleId: string }>()
  const matchedIds = new Set<string>()
  let wins = 0
  for (const row of rows) {
    const fact = importFact(row)
    const existingWinnerId = evaluateRules(fact, existingRules, 'first')[0]?.ruleId ?? null
    const combinedWinnerId = evaluateRules(fact, combined, 'first')[0]?.ruleId ?? null
    const matches = proposedRule.condition(fact)
    fingerprintRows.push({
      id: row.id, accountId: row.accountId, updatedAt: row.updatedAt, splitRevision: row.splitRevision,
      description: row.description, notes: row.notes ?? null,
      amount: row.amount.toFixed(2), currency: row.account.currency,
      accountName: row.account.name, date: day(row.date),
      winnerRuleId: existingWinnerId, combinedWinnerRuleId: combinedWinnerId, matches,
    })
    if (!matches) continue
    matchedIds.add(row.id)
    if (combinedWinnerId === proposedId) wins++
    if (existingWinnerId && combinedWinnerId === proposedId) {
      const stored = storedById.get(existingWinnerId)
      if (!stored) continue
      const oldSetsProject = stored.projectId != null && assignable.ids.has(stored.projectId)
      const losesProject = oldSetsProject && !offeredProjectId
      const changesProject = oldSetsProject && !!offeredProjectId && stored.projectId !== offeredProjectId
      const entry = displaced.get(existingWinnerId) ?? {
        ruleId: existingWinnerId, ruleName: stored.name,
        categoryName: resolveRuleCategory(stored, ownedCategoryIds, categoryIdByName, categoryNameById).categoryName,
        projectName: oldSetsProject ? (assignable.nameById.get(stored.projectId!) ?? null) : null,
        losesProject, ...(changesProject ? { changesProject } : {}), count: 0,
        // Bound into previewVersion below so a deactivated/renamed project
        // cannot leave the disclosed displaced action stale.
        projectId: stored.projectId, setsProject: oldSetsProject,
        ...(payee && {
          priority: stored.priority, payeeName: stored.payeeId ? payeeNames.get(stored.payeeId) ?? null : null,
          setsNotes: !!stored.setNotes, addsTags: !!stored.addTags.length,
        }),
      }
      entry.count += 1
      displaced.set(existingWinnerId, entry)
    } else if (combinedWinnerId && combinedWinnerId !== proposedId) {
      const stored = storedById.get(combinedWinnerId)
      if (!stored) continue
      const entry = competing.get(combinedWinnerId) ?? {
        ruleId: combinedWinnerId, ruleName: stored.name, priority: stored.priority, count: 0,
      }
      entry.count += 1
      competing.set(combinedWinnerId, entry)
    }
  }

  const excludedMatches = excluded.filter(row => matchedIds.has(row.id))
  const definition = {
    variants, payee, priority, categoryId, categoryName,
    name: proposedRuleName(keyword, categoryName), proposedId,
    // Binds the project choice: a preview made with includeProject=true can
    // never be applied with false (or vice versa).
    projectId: offeredProjectId, includeProject,
  }
  const previewVersion = fingerprint({
    v: 3, reviewId, receiptId: receipt.id, definition,
    requiresAcknowledgement: excludedMatches.length > 0,
    actions: ruleRows.filter(r => competing.has(r.id) || displaced.has(r.id)).map(r => [
      r.id, r.categoryId, r.categoryName, r.projectId, r.payeeId, r.payeeId && payeeNames.get(r.payeeId), r.setNotes, r.addTags,
    ]),
    scope: { periodStart: scope.periodStart, periodEnd: scope.periodEnd, accountIds: [...scope.accountIds].sort() },
    selectedIds: [...receipt.targetIds].sort(),
    excludedIds: excluded.map(r => r.id).sort(),
    rows: fingerprintRows.sort((a, b) => a.id.localeCompare(b.id)),
    // A competing priority can change without changing the winning ID.
    competing: [...competing.values()].sort((a, b) => a.ruleId.localeCompare(b.ruleId)),
    // The disclosed displaced actions: project identity, assignability and
    // shown name must still match at apply time.
    displaced: [...displaced.values()]
      .sort((a, b) => a.ruleName.localeCompare(b.ruleName) || a.ruleId.localeCompare(b.ruleId))
      .map(entry => ({ ruleId: entry.ruleId, ruleName: entry.ruleName, categoryName: entry.categoryName,
        priority: storedById.get(entry.ruleId)?.priority, projectId: entry.projectId, setsProject: entry.setsProject,
        projectName: entry.projectName, losesProject: entry.losesProject,
        changesProject: entry.changesProject ?? false, count: entry.count })),
  })
  const serialize = (r: (typeof rows)[number]) => ({
    id: r.id, date: day(r.date), description: r.description,
    amount: r.amount.toFixed(2), currency: r.account.currency,
  })
  return {
    equivalent, categoryName,
    payee, impact: { evaluatedCount: rows.length, matches: matchedIds.size, wins },
    matchedSelectedCount: selected.filter(r => matchedIds.has(r.id)).length,
    selectedCount: selected.length,
    excludedMatches: excludedMatches.map(serialize),
    displaced: [...displaced.values()]
      .sort((a, b) => a.ruleName.localeCompare(b.ruleName) || a.ruleId.localeCompare(b.ruleId))
      .map(entry => ({ ruleName: entry.ruleName, categoryName: entry.categoryName,
        ...(payee && { priority: entry.priority, payeeName: entry.payeeName, setsNotes: entry.setsNotes, addsTags: entry.addsTags }),
        projectName: entry.projectName, losesProject: entry.losesProject,
        ...(entry.changesProject ? { changesProject: entry.changesProject } : {}), count: entry.count })),
    competing: [...competing.values()]
      .sort((a, b) => a.priority - b.priority || a.ruleName.localeCompare(b.ruleName))
      .map(entry => ({ ruleName: entry.ruleName, priority: entry.priority, count: entry.count })),
    previewVersion,
  }
}

function proposedChange(userId: string, receiptId: string, predicate: Predicate, priority: number, categoryId: string, categoryName: string, projectId: string | null = null) {
  const { variants, payeeId } = predicate
  return {
    op: 'create' as const,
    draftId: reviewRuleUuid(userId, receiptId),
    definition: {
      name: proposedRuleName(variants[0], categoryName),
      priority, isActive: true,
      conditions: { ...descriptionConditions(variants), op: payeeId ? 'or' as const : 'and' as const },
      categoryId, payeeId, projectId, setNotes: null, addTags: [],
    },
  }
}

function assertMatchesEverySelected(evaluation: OfferEvaluation) {
  if (evaluation.matchedSelectedCount !== evaluation.selectedCount) {
    throw invalid('The description conditions must match every selected entry.')
  }
}

export async function previewRuleOffer(
  db: Tx, userId: string, reviewId: string, receiptId: string,
  input: OfferInput,
) {
  const receipt = await loadOfferReceipt(db, userId, reviewId, receiptId)
  const predicate = offerPredicate(input)
  const priority = input.priority ?? 40
  const includeProject = input.includeProject ?? true
  if (receipt.actionType === 'ASSIGNMENT_BATCH_APPLY' && !includeProject) {
    throw invalid('A rule saved from an assignment must also set the project. Save it with the project, or decline the offer.')
  }
  const { categoryId, projectId: receiptProjectId, projectName: receiptProjectName } = offerTarget(receipt)
  const saved = await resolveSavedOffer(db, userId, receiptId,
    { predicate, priority, categoryId, projectId: includeProject ? receiptProjectId : null })
  if (saved) return saved
  if (receipt.reversedByReceipt) {
    throw new DomainError('This change was reversed, so its rule offer is no longer available.', 409)
  }
  const offer = parseRuleOffer(receipt)
  if (!offer || (offer.status !== 'pending' && offer.status !== 'claiming')) {
    throw new DomainError('This rule offer is no longer available.', 409)
  }
  const category = await currentCategory(db, userId, categoryId)
  const offered = await resolveOfferedProject(db, userId, receiptProjectId, includeProject, receipt.actionType === 'ASSIGNMENT_BATCH_APPLY')
  let previewHash: string
  let expiresAt: string
  let proposedId: string
  try {
    const preview = await previewRuleChange(userId, {
      change: proposedChange(userId, receiptId, predicate, priority, category.id, category.name, offered.projectId),
    })
    previewHash = preview.previewHash
    expiresAt = preview.expiresAt
    proposedId = preview.ruleId
  } catch (error) {
    throw mapFinanceError(error)
  }
  const evaluation = await evaluateOffer(db, userId, reviewId, receipt, predicate, priority, proposedId, offered.projectId, includeProject)
  assertMatchesEverySelected(evaluation)
  const { equivalent } = evaluation
  if (equivalent) {
    return { status: 'equivalent' as const, ruleId: equivalent.id, ruleName: equivalent.name, isActive: equivalent.isActive }
  }
  return {
    status: 'ready' as const, keyword: predicate.variants[0], priority, categoryName: evaluation.categoryName,
    payee: evaluation.payee, impact: evaluation.impact,
    selectedCount: evaluation.selectedCount,
    matchedSelectedCount: evaluation.matchedSelectedCount,
    excludedMatches: evaluation.excludedMatches,
    displaced: evaluation.displaced, competing: evaluation.competing,
    previewVersion: evaluation.previewVersion, previewHash, expiresAt,
    projectName: offered.projectName, receiptProjectName,
  }
}

export async function applyRuleOffer(
  db: Tx, userId: string, reviewId: string, receiptId: string,
  input: OfferInput & {
    previewVersion: string; previewHash: string
    expiresAt: string; acknowledgeExcluded: boolean
  },
): Promise<RuleOfferResult> {
  let receipt = await loadOfferReceipt(db, userId, reviewId, receiptId)
  const predicate = offerPredicate(input)
  const priority = input.priority ?? 40
  const includeProject = input.includeProject ?? true
  if (receipt.actionType === 'ASSIGNMENT_BATCH_APPLY' && !includeProject) {
    throw invalid('A rule saved from an assignment must also set the project. Save it with the project, or decline the offer.')
  }
  const { categoryId, projectId: receiptProjectId } = offerTarget(receipt)
  const requestedProjectId = includeProject ? receiptProjectId : null

  const requested = { predicate, priority, categoryId, projectId: requestedProjectId }
  const saved = await resolveSavedOffer(db, userId, receiptId, requested)
  if (saved) {
    await repairSavedStatus(db, userId, receipt, saved.ruleId)
    return saved
  }
  if (receipt.reversedByReceipt) {
    throw new DomainError('This change was reversed, so its rule offer is no longer available.', 409)
  }
  const offer = parseRuleOffer(receipt)
  if (!offer) throw new DomainError('This rule offer is no longer available.', 409)
  if (offer.status === 'declined') {
    throw new DomainError('This rule offer was declined, so no rule was saved.', 409)
  }

  // ── Claim the offer atomically ──────────────────────────────────────────
  const claimId = randomUUID()
  let claimed = false
  if (offer.status === 'pending') {
    claimed = await transitionOffer(db, userId, receipt,
      { status: 'claiming', claimId, claimedAt: new Date().toISOString() }, 'pending')
  } else if (offer.status === 'claiming') {
    if (!claimIsStale(offer)) {
      throw new DomainError('This rule offer is already being saved. Try again in a moment.', 409)
    }
    claimed = await transitionOffer(db, userId, receipt,
      { status: 'claiming', claimId, claimedAt: new Date().toISOString() }, 'claiming', offer.claimId)
  } else {
    throw new DomainError('This rule offer is no longer available.', 409)
  }
  if (!claimed) {
    // Lost the race: re-read and answer from the winning state.
    receipt = await loadOfferReceipt(db, userId, reviewId, receiptId)
    const nowSaved = await resolveSavedOffer(db, userId, receiptId, requested)
    if (nowSaved) {
      await repairSavedStatus(db, userId, receipt, nowSaved.ruleId)
      return nowSaved
    }
    const nowOffer = parseRuleOffer(receipt)
    if (nowOffer?.status === 'declined') {
      throw new DomainError('This rule offer was declined, so no rule was saved.', 409)
    }
    throw new DomainError('This rule offer is already being saved. Try again in a moment.', 409)
  }

  // ── Claimed section: any failure releases the claim back to pending ─────
  try {
    receipt = await loadOfferReceipt(db, userId, reviewId, receiptId)
    if (receipt.reversedByReceipt) {
      throw new DomainError('This change was reversed, so its rule offer is no longer available.', 409)
    }
    const category = await currentCategory(db, userId, categoryId)
    const offered = await resolveOfferedProject(db, userId, receiptProjectId, includeProject, receipt.actionType === 'ASSIGNMENT_BATCH_APPLY')
    const change = proposedChange(userId, receiptId, predicate, priority, category.id, category.name, offered.projectId)
    // Preserve the single-keyword form's validation error before checking its hash.
    if ('keyword' in input) {
      const { rows } = await loadRows(db, userId, undefined, receipt.targetIds)
      if (rows.some(row => !keywordMatches(row, predicate.variants[0]))) {
        throw invalid('This keyword does not match every selected entry.')
      }
    }
    // Fence inside the saved-rule transaction: lock the source receipt row
    // (the same row corrections and declines lock), verify this call still
    // owns the claim and the receipt is unreversed, and flip the offer
    // marker to `saved` atomically with the rule + saved-rule receipt. A
    // throw here writes nothing — no rule, no receipt, no marker change.
    const fenceRuleWrite: ApplyRuleChangePrecondition = async (tx, context) => {
      const locked = await tx.$queryRaw<{ id: string; afterState: unknown; reversesReceiptId: string | null }[]>`
        SELECT id, "afterState", "reversesReceiptId" FROM "ReviewReceipt"
        WHERE id = ${receiptId} AND "userId" = ${userId} FOR UPDATE`
      if (!locked.length) {
        throw new FinanceInputError('rule_offer_claim_lost: This rule offer is no longer available.')
      }
      const reversals = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM "ReviewReceipt" WHERE "reversesReceiptId" = ${receiptId} LIMIT 1`
      if (reversals.length || locked[0].reversesReceiptId) {
        throw new FinanceInputError('rule_offer_reversed: This change was reversed, so its rule offer is no longer available.')
      }
      const lockedOffer = parseRuleOffer({ afterState: locked[0].afterState })
      if (!lockedOffer || lockedOffer.status !== 'claiming' || lockedOffer.claimId !== claimId) {
        throw new FinanceInputError('rule_offer_claim_lost: This rule offer is already being saved. Try again in a moment.')
      }
      // Re-read the Review sample and exclusions in the same serializable snapshot
      // as the rule write. The saved-rule hash alone does not cover Review facts.
      const current = await loadOfferReceipt(tx, userId, reviewId, receiptId)
      const evaluation = await evaluateOffer(tx, userId, reviewId, current, predicate, priority,
        context.ruleId, offered.projectId, includeProject)
      if (evaluation.previewVersion !== input.previewVersion || evaluation.equivalent) {
        throw new DomainError('The rules or entries changed. Check the preview again.', 409)
      }
      assertMatchesEverySelected(evaluation)
      if (evaluation.excludedMatches.length && !input.acknowledgeExcluded) {
        throw new DomainError(
          'An entry you excluded would also match this rule. Confirm that it will match future imports too, or choose a narrower rule.',
          409,
        )
      }
      const nextOffer: Record<string, unknown> = { ...lockedOffer, status: 'saved', ruleId: context.ruleId }
      delete nextOffer.claimId
      delete nextOffer.claimedAt
      const after = (locked[0].afterState ?? {}) as Record<string, unknown>
      const updated = await tx.reviewReceipt.updateMany({
        where: {
          id: receiptId, userId,
          AND: [
            { afterState: { path: ['ruleOffer', 'status'], equals: 'claiming' } },
            { afterState: { path: ['ruleOffer', 'claimId'], equals: claimId } },
          ],
        } as Prisma.ReviewReceiptWhereInput,
        data: { afterState: { ...after, ruleOffer: nextOffer } as Prisma.InputJsonValue },
      })
      if (updated.count !== 1) {
        throw new FinanceInputError('rule_offer_claim_lost: This rule offer is already being saved. Try again in a moment.')
      }
    }
    let result: Awaited<ReturnType<typeof applyRuleChange>>
    try {
      result = await applyRuleChange(userId, {
        change,
        previewHash: input.previewHash, expiresAt: input.expiresAt,
        requestId: reviewRuleUuid(userId, receiptId),
      }, 'review', { applyPrecondition: fenceRuleWrite })
    } catch (error) {
      throw mapFinanceError(error)
    }
    // The marker flipped to `saved` inside the saved-rule transaction above,
    // so it can never lag a committed saved-rule receipt. repairSavedStatus
    // only mends legacy rows (saved receipt committed before this fence
    // existed, or an idempotent replay of one) and is a no-op otherwise.
    try {
      receipt = await loadOfferReceipt(db, userId, reviewId, receiptId)
      await repairSavedStatus(db, userId, receipt, result.ruleId)
    } catch { /* resolution below reads the committed saved-rule receipt */ }
    return (await resolveSavedOffer(db, userId, receiptId, requested))
      ?? { status: 'saved', ruleId: result.ruleId, isActive: true, keyword: predicate.variants[0], differs: false }
  } catch (error) {
    // Release the claim (best effort — a missed release is stale-recoverable),
    // but never resurrect an offer that was reversed or saved meanwhile:
    // a fence failure after a reversal must stay unavailable, not pending.
    try {
      const fresh = await loadOfferReceipt(db, userId, reviewId, receiptId)
      const fencedOut = !!fresh.reversedByReceipt || !!(await savedReceiptForOffer(db, userId, receiptId))
      if (!fencedOut) {
        await transitionOffer(db, userId, fresh,
          { status: 'pending', claimId: undefined, claimedAt: undefined }, 'claiming', claimId)
      }
    } catch { /* stale-claim recovery covers a missed release */ }
    throw error
  }
}

/**
 * Decline serializes on the receipt row — the same `FOR UPDATE` lock the
 * saved-rule fence and corrections take — inside a Serializable transaction
 * on the passed client: lock, then re-read the offer (incl. reversal state)
 * and the saved-rule receipt under the lock before transitioning. A stale
 * decline can therefore never overwrite a committed save (including a
 * legacy saved-rule receipt whose JSON marker lagged) or land on a reversed
 * receipt; snapshot misses surface as serialization retries via
 * `serializable`, since reversals also write the original row.
 */
export function declineRuleOffer(
  db: PrismaClient, userId: string, reviewId: string, receiptId: string,
): Promise<RuleOfferResult> {
  return serializable(db, async tx => {
    const locked = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM "ReviewReceipt"
      WHERE id = ${receiptId} AND "userId" = ${userId} AND "reviewId" = ${reviewId} FOR UPDATE`
    if (!locked.length) throw missing()
    const receipt = await loadOfferReceipt(tx, userId, reviewId, receiptId)
    if (await savedReceiptForOffer(tx, userId, receiptId)) {
      throw new DomainError('This rule has already been saved.', 409)
    }
    const offer = parseRuleOffer(receipt)
    if (!offer) throw new DomainError('This rule offer is no longer available.', 409)
    if (offer.status === 'declined') return { status: 'declined' }
    if (offer.status === 'saved') {
      throw new DomainError('This rule has already been saved.', 409)
    }
    if (receipt.reversedByReceipt || receipt.reversesReceiptId) {
      throw new DomainError('This change was reversed, so its rule offer is no longer available.', 409)
    }
    if (offer.status === 'pending') {
      if (await transitionOffer(tx, userId, receipt, { status: 'declined' }, 'pending')) {
        return { status: 'declined' }
      }
    } else if (offer.status === 'claiming') {
      if (!claimIsStale(offer)) {
        throw new DomainError('This rule offer is already being saved. Try again in a moment.', 409)
      }
      if (await transitionOffer(tx, userId, receipt,
        { status: 'declined', claimId: undefined, claimedAt: undefined }, 'claiming', offer.claimId)) {
        return { status: 'declined' }
      }
    } else {
      throw new DomainError('This rule offer is no longer available.', 409)
    }
    // Guard lost despite the lock (defensive): answer from live state.
    if (await savedReceiptForOffer(tx, userId, receiptId)) {
      throw new DomainError('This rule has already been saved.', 409)
    }
    throw new DomainError('This rule offer is already being saved. Try again in a moment.', 409)
  })
}
