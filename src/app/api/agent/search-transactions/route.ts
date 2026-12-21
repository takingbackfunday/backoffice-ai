import { auth } from '@clerk/nextjs/server'
import { prisma } from '@/lib/prisma'
import { DEEPSEEK_MODEL, openrouterChat } from '@/lib/llm/openrouter'
import { ok, unauthorized, forbidden, serverError, badRequest } from '@/lib/api-response'
import { resolveIsTenantRole } from '@/lib/role-guard'
import { checkDailyBudget, recordAgentUsage } from '@/lib/agent/usage'
import { logger } from '@/lib/log'
import { withProjectAlias, withWorkspaceId } from '@/lib/project-fields'
import { z } from 'zod'

const searchFilters = withProjectAlias(z.object({ projectId: z.string().optional() }).catchall(z.string()), 'canonical')

export async function POST(request: Request) {
  const { userId, sessionClaims } = await auth()
  if (!userId) return unauthorized()
  if (await resolveIsTenantRole(userId, sessionClaims)) return forbidden()

  // Budget gate
  const budget = await checkDailyBudget(userId)
  if (!budget.ok) {
    return badRequest(`You've hit your daily AI limit (${budget.used.toLocaleString()} / ${budget.cap.toLocaleString()} tokens used in the last 24h). Try again tomorrow.`)
  }

  let query: string
  try {
    const body = await request.json()
    query = (body.query ?? '').trim()
  } catch {
    return new Response('Bad request', { status: 400 })
  }
  if (!query) return new Response('Missing query', { status: 400 })

  try {
    const [categoryGroups, payees, projects, accounts, dateRange] = await Promise.all([
      prisma.categoryGroup.findMany({
        where: { userId },
        include: { categories: { select: { id: true, name: true } } },
        orderBy: { name: 'asc' },
      }),
      prisma.payee.findMany({ where: { userId }, select: { id: true, name: true }, orderBy: { name: 'asc' } }),
      prisma.project.findMany({ where: { userId }, select: { id: true, name: true }, orderBy: { name: 'asc' } }),
      prisma.account.findMany({ where: { userId }, select: { name: true }, orderBy: { name: 'asc' } }),
      prisma.transaction.aggregate({
        where: { account: { userId } },
        _min: { date: true },
        _max: { date: true },
      }),
    ])

    const today = new Date().toISOString().slice(0, 10)
    const minDate = dateRange._min.date?.toISOString().slice(0, 10) ?? today
    const maxDate = dateRange._max.date?.toISOString().slice(0, 10) ?? today

    const categoryList = categoryGroups.map((g) =>
      `${g.name}:\n${g.categories.map((c) => `  - ${c.name} (id: ${c.id})`).join('\n')}`
    ).join('\n') || '(none)'

    const payeeList = payees.map((p) => `  - ${p.name}`).join('\n') || '(none)'
    const projectList = projects.map((p) => `  - ${p.name} (id: ${p.id})`).join('\n') || '(none)'
    const accountList = accounts.map((a) => `  - ${a.name}`).join('\n') || '(none)'

    const systemPrompt = `You are a filter translator for a financial transactions table. The user will describe what transactions they want to see in natural language. You must output a JSON object with filter values that match the database query parameters.

Today's date: ${today}
Transaction date range in database: ${minDate} to ${maxDate}

Available categories (use the id for categoryId):
${categoryList}

Available payees (use the name for payeeName):
${payeeList}

Available projects (use the id for projectId):
${projectList}

Available accounts (use the name for accountName):
${accountList}

IMPORTANT RULES:
- Amounts in the database are SIGNED: negative = expense, positive = income
- When the user says "expenses over $50", they mean transactions where amount <= -50, so set amountMax to "-50"
- When the user says "income over $1000", they mean amount >= 1000, so set amountMin to "1000"
- For "expenses between $100 and $500", set amountMin to "-500" and amountMax to "-100"
- Use "description" for keyword/merchant matching (case-insensitive substring match)
- Use "search" only when the query is very broad and should match across description, notes, category, payee, and account
- Use "payeeName" when the user references a known payee by name (case-insensitive substring match)
- Use "categoryId" when the user references a category — resolve fuzzy names to the best matching category ID from the list above
- Use "projectId" when the user references a project — resolve to the best matching project ID
- Use "accountName" when the user references a specific bank account
- Date formats must be YYYY-MM-DD
- For relative dates like "last month", "this quarter", "past 90 days", calculate the actual dates based on today's date
- Only include fields that are relevant to the query. Leave irrelevant fields as empty strings.
- sortBy must be one of: "date", "amount", "description", "category"
- sortDir must be "asc" or "desc"

Respond with ONLY a JSON object, no markdown, no explanation outside the JSON:
{
  "filters": {
    "search": "",
    "description": "",
    "accountName": "",
    "payeeName": "",
    "categoryId": "",
    "projectId": "",
    "amountMin": "",
    "amountMax": "",
    "dateFrom": "",
    "dateTo": "",
    "sortBy": "date",
    "sortDir": "desc"
  },
  "explanation": "One-sentence summary of what the filters show"
}`

    logger.info('search-transactions', 'query', { query })

    const t0 = Date.now()
    const raw = await openrouterChat(
      [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: query },
      ],
      DEEPSEEK_MODEL
    )

    // Record usage (fire-and-forget)
    const inputEst = Math.ceil((systemPrompt.length + query.length) / 4)
    const outputEst = Math.ceil(raw.length / 4)
    recordAgentUsage({
      userId,
      endpoint: 'search',
      model: DEEPSEEK_MODEL,
      inputTokens: inputEst,
      outputTokens: outputEst,
      toolRounds: 0,
      durationMs: Date.now() - t0,
    })

    // Strip markdown code fences if the model wrapped the JSON
    const cleaned = raw.trim().replace(/^```json?\s*/i, '').replace(/```\s*$/, '').trim()

    let parsed: { filters: Record<string, string>; explanation: string }
    try {
      parsed = JSON.parse(cleaned)
    } catch {
      logger.error('search-transactions', 'JSON parse failed', { rawPreview: raw.slice(0, 500) })
      return badRequest('Failed to parse AI response')
    }

    // Log the active filters (non-empty values only)
    const activeFilters = Object.fromEntries(Object.entries(parsed.filters).filter(([, v]) => v !== ''))
    logger.info('search-transactions', 'result', { activeFilters, explanation: parsed.explanation })

    const filters = searchFilters.safeParse(parsed.filters)
    if (!filters.success) return badRequest('Invalid search filters.')
    // Empty strings are the model's explicit sentinel for unused filters.
    const projectId = filters.data.projectId ?? ''
    if (projectId && !projects.some(p => p.id === projectId)) return badRequest('Unknown project filter.')
    return ok({ filters: withWorkspaceId({ ...filters.data, projectId }), explanation: parsed.explanation ?? '' })
  } catch (err) {
    logger.error('search-transactions', 'error', { message: err instanceof Error ? err.message : String(err) })
    return serverError('AI search failed')
  }
}
