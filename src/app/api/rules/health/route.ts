import { NextResponse } from 'next/server'
import { z } from 'zod/v4'
import { authedRoute } from '@/lib/api-handler'
import { badRequest, notFound } from '@/lib/api-response'
import { prisma } from '@/lib/prisma'
import { toDisplay } from '@/lib/money'
import { evaluateRulesHealth, type RulesHealthRule } from '@/lib/rules/rules-health'
import { assertEvaluable } from '@/lib/mcp/saved-rule-domain'

const MAX_ACCOUNTS = 50
const MAX_DAYS = 366
const MAX_TRANSACTIONS = 2000

const healthQuerySchema = z.object({
  accountIds: z.array(z.string().min(1))
    .min(1, 'Choose at least one account.')
    .max(MAX_ACCOUNTS, `Choose at most ${MAX_ACCOUNTS} accounts.`)
    .refine(ids => new Set(ids).size === ids.length, 'Account IDs must be distinct.'),
  dateFrom: z.iso.date(),
  dateTo: z.iso.date(),
}).refine(
  query => query.dateFrom <= query.dateTo,
  'dateFrom must be on or before dateTo.',
).refine(
  query => (Date.parse(query.dateTo) - Date.parse(query.dateFrom)) / 86_400_000 + 1 <= MAX_DAYS,
  `Date range must be at most ${MAX_DAYS} calendar days inclusive.`,
)

/**
 * Read-only Rules Health for an owned account/date scope.
 *
 * Auth, tenant rejection and error mapping come from `authedRoute`. Query
 * validation fails closed with 400 before any DB read. Accounts are verified
 * against the caller (a mismatch is the same 404 as any other miss), active
 * rules must pass `assertEvaluable` (an unevaluable rule is a 400, distinct
 * from a completed evaluation with no findings), and parent transactions are
 * bounded to 2,000 candidates. The handler performs zero writes: it only
 * loads rows, maps them to the pure evaluator input, and returns its result.
 */
export const GET = authedRoute({
  handler: async ({ userId, request }) => {
    const { searchParams } = new URL(request.url)
    const dateFromValues = searchParams.getAll('dateFrom')
    if (dateFromValues.length > 1) return badRequest('Choose a single dateFrom.')
    const dateToValues = searchParams.getAll('dateTo')
    if (dateToValues.length > 1) return badRequest('Choose a single dateTo.')

    const rawAccountIds = searchParams.getAll('accountIds')
      .flatMap(value => value.split(','))
      .map(value => value.trim())
      .filter(value => value !== '')

    const parsed = healthQuerySchema.safeParse({
      accountIds: rawAccountIds,
      dateFrom: dateFromValues[0],
      dateTo: dateToValues[0],
    })
    if (!parsed.success) {
      return badRequest(parsed.error.issues.map(issue => issue.message).join('; '))
    }
    const { accountIds, dateFrom, dateTo } = parsed.data

    const accounts = await prisma.account.findMany({
      where: { userId, id: { in: accountIds } },
      select: { id: true },
    })
    if (accounts.length !== accountIds.length) return notFound('Record not found.')

    const rules = await prisma.categorizationRule.findMany({
      where: { userId, isActive: true },
      orderBy: [{ priority: 'asc' }, { id: 'asc' }],
    })
    try {
      assertEvaluable(rules)
    } catch (err) {
      return badRequest(err instanceof Error ? err.message : 'An active rule cannot be safely evaluated.')
    }

    // Transaction.date is timestamp without time zone at midnight UTC, so the
    // scope is the half-open UTC range [dateFromT00:00:00Z, day after dateTo).
    // Every Transaction row is a parent row (splits live on their own model),
    // scoped to the caller through its account.
    const startUtc = new Date(`${dateFrom}T00:00:00.000Z`)
    const nextDayUtc = new Date(`${dateTo}T00:00:00.000Z`)
    nextDayUtc.setUTCDate(nextDayUtc.getUTCDate() + 1)

    const rows = await prisma.transaction.findMany({
      where: {
        account: { userId },
        accountId: { in: accountIds },
        date: { gte: startUtc, lt: nextDayUtc },
      },
      orderBy: { id: 'asc' },
      take: MAX_TRANSACTIONS + 1,
      select: {
        id: true,
        date: true,
        description: true,
        notes: true,
        amount: true,
        account: { select: { id: true, name: true, currency: true } },
        payee: { select: { id: true, name: true, userId: true } },
      },
    })
    if (rows.length > MAX_TRANSACTIONS) {
      return badRequest(
        `Rules health check exceeds ${MAX_TRANSACTIONS} candidate transactions. Choose fewer accounts or a narrower date range.`,
      )
    }

    const [payees, categories, projects] = await Promise.all([
      prisma.payee.findMany({ where: { userId }, select: { id: true } }),
      prisma.category.findMany({ where: { userId }, select: { id: true } }),
      prisma.project.findMany({ where: { userId }, select: { id: true } }),
    ])

    const result = evaluateRulesHealth({
      rules: rules.map((rule): RulesHealthRule => ({
        id: rule.id,
        name: rule.name,
        priority: rule.priority,
        isActive: rule.isActive,
        conditions: rule.conditions as unknown as RulesHealthRule['conditions'],
        action: {
          categoryName: rule.categoryName,
          categoryId: rule.categoryId,
          payeeId: rule.payeeId,
          projectId: rule.projectId,
          notes: rule.setNotes,
          addTags: rule.addTags ?? [],
        },
      })),
      transactions: rows.map(tx => ({
        id: tx.id,
        date: tx.date,
        description: tx.description,
        notes: tx.notes,
        amount: toDisplay(tx.amount),
        account: tx.account,
        storedPayee: tx.payee
          ? { id: tx.payee.id, name: tx.payee.name, isOwned: tx.payee.userId === userId }
          : null,
      })),
      ownedPayeeIds: new Set(payees.map(payee => payee.id)),
      ownedCategoryIds: new Set(categories.map(category => category.id)),
      ownedProjectIds: new Set(projects.map(project => project.id)),
      scope: { accountIds, dateFrom, dateTo },
    })

    return NextResponse.json(result)
  },
})
