import { auth } from '@clerk/nextjs/server'
import { prisma } from '@/lib/prisma'
import { DEEPSEEK_MODEL, openrouterChat } from '@/lib/llm/openrouter'
import { unauthorized, forbidden } from '@/lib/api-response'
import { isTenantRole } from '@/lib/role-guard'
import { toDisplay } from '@/lib/money'
import { checkDailyBudget, recordAgentUsage } from '@/lib/agent/usage'

interface SseEvent {
  type: 'status' | 'report' | 'done' | 'error'
  message?: string
  report?: string
  error?: string
}

function encode(event: SseEvent): Uint8Array {
  return new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`)
}

export async function GET() {
  const { userId, sessionClaims } = await auth()
  if (!userId) return unauthorized()
  if (isTenantRole(sessionClaims)) return forbidden()

  // Budget gate
  const budget = await checkDailyBudget(userId)
  if (!budget.ok) {
    const stream = new ReadableStream({
      start(controller) {
        const encoder = new TextEncoder()
        const msg = `You've hit your daily AI limit (${budget.used.toLocaleString()} / ${budget.cap.toLocaleString()} tokens used in the last 24h). Try again tomorrow.`
        controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: 'error', error: msg })}\n\n`))
        controller.close()
      },
    })
    return new Response(stream, {
      headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' },
    })
  }

  const stream = new ReadableStream({
    async start(controller) {
      function send(event: SseEvent) { controller.enqueue(encode(event)) }

      try {
        send({ type: 'status', message: 'Fetching data…' })

        const [transactions, rules, projects, accounts] = await Promise.all([
          prisma.transaction.findMany({
            where: { account: { userId } },
            select: {
              id: true, amount: true, description: true, date: true,
              categoryId: true, workspaceId: true,
              payeeId: true, payee: { select: { name: true } },
              account: { select: { name: true, currency: true } },
              workspace: { select: { name: true } },
              categoryRef: { select: { name: true } },
              // Ledger lines (SDD §3.9): category and project spend read split
              // lines, not split parents (the parent is unassigned while split).
              splits: { select: { amount: true, category: { select: { name: true } }, workspace: { select: { name: true } } } },
            },
          }),
          prisma.categorizationRule.count({ where: { userId, isActive: true } }),
          prisma.workspace.findMany({ where: { userId }, select: { id: true, name: true } }),
          prisma.account.findMany({ where: { userId }, select: { name: true, currency: true } }),
        ])

        send({ type: 'status', message: `Analysing ${transactions.length} transactions…` })

        // ── Compute stats ──────────────────────────────────────────────────────

        const total = transactions.length
        const categorised = transactions.filter((t) => t.categoryId).length
        const uncategorised = total - categorised
        const tagged = transactions.filter((t) => t.workspaceId).length
        const untagged = total - tagged

        const income = transactions.filter((t) => toDisplay(t.amount) > 0)
        const expenses = transactions.filter((t) => toDisplay(t.amount) < 0)
        const totalIncome = income.reduce((s, t) => s + toDisplay(t.amount), 0)
        const totalExpenses = expenses.reduce((s, t) => s + toDisplay(t.amount), 0)

        // Top 5 spend categories — per ledger line, so split lines carry their
        // own category (a split parent contributes no line of its own).
        const byCat = new Map<string, number>()
        const spendLines = transactions.flatMap(t => t.splits.length
          ? t.splits.map(split => ({ amount: toDisplay(split.amount), categoryName: split.category?.name ?? null, projectName: split.workspace?.name ?? null }))
          : [{ amount: toDisplay(t.amount), categoryName: t.categoryRef?.name ?? null, projectName: t.workspace?.name ?? null }])
        for (const line of spendLines) {
          if (line.amount >= 0) continue
          const key = line.categoryName ?? '(uncategorised)'
          byCat.set(key, (byCat.get(key) ?? 0) + Math.abs(line.amount))
        }
        const topCategories = [...byCat.entries()]
          .sort((a, b) => b[1] - a[1])
          .slice(0, 5)

        // Top 5 payees by spend
        const byPayee = new Map<string, number>()
        for (const tx of expenses) {
          const key = tx.payee?.name ?? '(no payee)'
          if (key === '(no payee)') continue
          byPayee.set(key, (byPayee.get(key) ?? 0) + Math.abs(toDisplay(tx.amount)))
        }
        const topPayees = [...byPayee.entries()]
          .sort((a, b) => b[1] - a[1])
          .slice(0, 5)

        // Project spend breakdown — per ledger line with its own project.
        const byProject = new Map<string, number>()
        for (const line of spendLines) {
          if (!line.projectName) continue
          byProject.set(line.projectName, (byProject.get(line.projectName) ?? 0) + Math.abs(line.amount))
        }
        const projectBreakdown = [...byProject.entries()]
          .sort((a, b) => b[1] - a[1])

        // Date range
        const dates = transactions.map((t) => new Date(t.date).getTime())
        const earliest = dates.length ? new Date(Math.min(...dates)).toLocaleDateString() : 'n/a'
        const latest = dates.length ? new Date(Math.max(...dates)).toLocaleDateString() : 'n/a'

        // Currency
        const currencies = [...new Set(accounts.map((a) => a.currency))].join(', ')

        send({ type: 'status', message: 'Calling AI…' })

        const systemPrompt = `You are a terse financial analyst. Respond only with a plain-text report — no markdown headers, no verbose prose. Use short bullet points and compact stats. Think CLI output, not an essay.`

        const userPrompt = `Generate a brief financial snapshot report for this user's data.

STATS:
- Period: ${earliest} → ${latest}
- Accounts: ${accounts.map((a) => a.name).join(', ')} (${currencies})
- Transactions: ${total} total | ${income.length} income | ${expenses.length} expenses
- Income: ${totalIncome.toFixed(2)} | Expenses: ${Math.abs(totalExpenses).toFixed(2)} | Net: ${(totalIncome + totalExpenses).toFixed(2)}
- Categorised: ${categorised}/${total} (${Math.round((categorised / (total || 1)) * 100)}%)
- Project-tagged: ${tagged}/${total} (${Math.round((tagged / (total || 1)) * 100)}%)
- Active rules: ${rules}
- Projects: ${projects.map((p) => p.name).join(', ') || '(none)'}

TOP SPEND CATEGORIES:
${topCategories.map(([cat, amt]) => `  ${cat}: ${amt.toFixed(2)}`).join('\n') || '  (none)'}

TOP PAYEES BY SPEND:
${topPayees.map(([p, amt]) => `  ${p}: ${amt.toFixed(2)}`).join('\n') || '  (none)'}

PROJECT SPEND:
${projectBreakdown.map(([p, amt]) => `  ${p}: ${amt.toFixed(2)}`).join('\n') || '  (none)'}

Write 3–5 tight bullet observations + a 1-line action recommendation. No fluff. Use plain text only — no asterisks, no markdown.`

        const keepAlive = setInterval(() => {
          controller.enqueue(new TextEncoder().encode(': ping\n\n'))
        }, 5000)

        const t0 = Date.now()
        let report: string
        try {
          report = await openrouterChat(
            [
              { role: 'system', content: systemPrompt },
              { role: 'user', content: userPrompt },
            ],
            DEEPSEEK_MODEL
          )
        } finally {
          clearInterval(keepAlive)
        }

        // Record usage (fire-and-forget)
        const inputEst = Math.ceil((systemPrompt.length + userPrompt.length) / 4)
        const outputEst = Math.ceil(report.length / 4)
        recordAgentUsage({
          userId,
          endpoint: 'analyze',
          model: DEEPSEEK_MODEL,
          inputTokens: inputEst,
          outputTokens: outputEst,
          toolRounds: 0,
          durationMs: Date.now() - t0,
        })

        send({ type: 'report', report: report.trim() })
        send({ type: 'done' })
      } catch (err) {
        send({ type: 'error', error: err instanceof Error ? err.message : 'Unknown error' })
      } finally {
        controller.close()
      }
    },
  })

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    },
  })
}
