import { prisma } from '@/lib/prisma'
import { runToolLoop } from './tool-loop'
import { DEEPSEEK_MODEL } from '@/lib/llm/openrouter'
import { formatHistory } from './format-history'
import { getOmniTools, dispatchOmniTool } from './omni-tools'
import { recordAgentUsage, checkDailyBudget } from './usage'
import { buildOmniSystemPrompt } from './prompts/omni'
import type { ChatMessage } from '@/lib/llm/openrouter'
import type { ConversationTurn } from './types'
import type { SerializablePageContext, EditorAction } from './page-context'
import type { LinkPayload } from './omni-tools'
import type { ReviewCardPayload } from '@/lib/chat/review-card'
import { describeAccount } from './account-identity'

const AGENT_MODEL = DEEPSEEK_MODEL
const MAX_ROUNDS = 8

export interface OmniContext {
  userId: string
  question: string
  conversationHistory: ConversationTurn[]
  pageContext?: SerializablePageContext
  onStatus: (message: string) => void
  onToken: (text: string) => void
  onAction: (target: 'invoice' | 'quote', action: EditorAction) => void
  onLink: (link: LinkPayload) => void
  /** Stage C C6 (HA-U7): validated review-card payloads from tool results. */
  onReviewCard?: (card: ReviewCardPayload) => void
}

export interface OmniResult {
  answer: string
  toolsUsed: string[]
}

// ── Snapshot cache (60s TTL per userId) ──────────────────────────────────────

import { snapshotCache } from './snapshot-cache'
export { invalidateSnapshotCache } from './snapshot-cache'
const SNAPSHOT_TTL_MS = 60_000

export async function buildSnapshot(userId: string): Promise<string> {
  const cached = snapshotCache.get(userId)
  if (cached && Date.now() < cached.expiresAt) return cached.data

  const [txCount, accounts, activeRules, nonDeductibleGroups, dateRange, projects] = await Promise.all([
    prisma.transaction.count({ where: { account: { userId } } }),
    prisma.account.findMany({
      where: { userId },
      select: { id: true, name: true, currency: true, type: true, archivedAt: true },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
    }),
    prisma.categorizationRule.count({ where: { userId, isActive: true } }),
    prisma.categoryGroup.findMany({
      where: { userId, taxType: 'non_deductible' },
      select: { name: true, categories: { select: { name: true } } },
    }),
    prisma.transaction.aggregate({
      where: { account: { userId } },
      _min: { date: true },
      _max: { date: true },
    }),
    prisma.project.findMany({ where: { userId }, select: { type: true } }),
  ])

  const nonDeductibleCategoryNames = nonDeductibleGroups.flatMap(g => g.categories.map(c => c.name))
  const projectTypes = [...new Set(projects.map(p => p.type))]
  const hasProperty = projectTypes.includes('PROPERTY')
  const hasClient = projectTypes.includes('CLIENT')

  const data = `Financial database snapshot:
- Project types active: ${projectTypes.join(', ') || 'none'}${!hasProperty ? '\n- NOTE: This user has NO property projects. Never mention tenants, rent, maintenance requests, or property-related features.' : ''}${!hasClient ? '\n- NOTE: This user has NO freelance/client projects. Never mention invoices, clients, or studio features.' : ''}
- Accounts (names are not unique — refer to the id when names overlap, e.g. via accountIds; archived accounts are historical only and are not bank closures): ${accounts.length ? accounts.map(a => describeAccount(a)).join(', ') : 'none'}
- Transactions: ${txCount} total
- Date range: ${dateRange._min.date?.toISOString().slice(0, 10) ?? 'n/a'} → ${dateRange._max.date?.toISOString().slice(0, 10) ?? 'n/a'}
- Active rules: ${activeRules}

NON-DEDUCTIBLE CATEGORIES (exclude from revenue/expense/spending analysis unless user specifically asks):
${nonDeductibleCategoryNames.length ? nonDeductibleCategoryNames.map(n => `  - ${n}`).join('\n') : '  (none configured)'}`

  snapshotCache.set(userId, { data, expiresAt: Date.now() + SNAPSHOT_TTL_MS })
  return data
}

// ── Main entry point ─────────────────────────────────────────────────────────

export async function runOmniAgent(ctx: OmniContext): Promise<OmniResult> {
  const { userId, question, conversationHistory, pageContext, onStatus, onToken, onAction, onLink, onReviewCard } = ctx

  // Budget gate — check before spending tokens
  const budget = await checkDailyBudget(userId)
  if (!budget.ok) {
    const msg = `You've hit your daily AI limit (${budget.used.toLocaleString()} / ${budget.cap.toLocaleString()} tokens used in the last 24h). Try again tomorrow.`
    onStatus(msg)
    return { answer: msg, toolsUsed: [] }
  }

  onStatus('Loading your data overview…')
  const snapshot = await buildSnapshot(userId)

  const history = formatHistory(conversationHistory)

  const messages: ChatMessage[] = [
    { role: 'system', content: buildOmniSystemPrompt({ snapshot, pageContext, history }) },
    { role: 'user', content: question },
  ]

  const tools = getOmniTools(pageContext)

  const t0 = Date.now()
  const { answer, toolsUsed, usage } = await runToolLoop({
    messages,
    tools,
    dispatchTool: (name, args) => dispatchOmniTool({ userId, name, args, pageContext, onAction, onLink, onReviewCard }),
    model: AGENT_MODEL,
    maxRounds: MAX_ROUNDS,
    onStatus,
    onToken,
  })

  // Record usage (fire-and-forget)
  recordAgentUsage({
    userId,
    endpoint: 'omni',
    model: AGENT_MODEL,
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    toolRounds: toolsUsed.length,
    durationMs: Date.now() - t0,
  })

  return { answer, toolsUsed }
}
