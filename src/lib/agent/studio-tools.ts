import { prisma } from '@/lib/prisma'
import type { ToolDefinition } from '@/lib/llm/openrouter'
import { computeInvoiceTotals, toDisplay, money } from '@/lib/money'
import { deriveInvoiceStatus } from '@/lib/invoice-status'

// ── Tool Definitions ────────────────────────────────────────────────────────
//
// Omni has NO direct financial write tools: sending invoices, recording
// payments, sending reminders and creating invoices are all manual routes.
// `apply_invoice_edits` / `apply_quote_edits` are HITL pending-change editor
// previews (highlight + confirm/undo in the UI) and live in omni-tools.ts.

export const STUDIO_TOOLS: ToolDefinition[] = [
  {
    type: 'function',
    function: {
      name: 'list_clients',
      description: 'List all CLIENT projects for this user with contact info and outstanding balance grouped by currency.',
      parameters: {
        type: 'object',
        properties: {
          searchName: { type: 'string', description: 'Optional partial name/company filter' },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'find_client',
      description: 'Fuzzy-find a single client by name or company. Use this when the user refers to a client by name.',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Name or company to search for (partial match)' },
        },
        required: ['name'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_invoices',
      description: 'List invoices with derived status and balance (grouped by invoice currency), optionally filtered by client or status.',
      parameters: {
        type: 'object',
        properties: {
          clientId: { type: 'string', description: 'Filter by project ID (optional)' },
          status: {
            type: 'string',
            enum: ['DRAFT', 'SENT', 'PARTIAL', 'PAID', 'OVERDUE', 'VOID'],
            description: 'Filter by derived invoice status (optional). OVERDUE means past due in UTC calendar days.',
          },
          limit: { type: 'number', description: 'Max number of invoices to return (default 20)' },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_outstanding_summary',
      description: 'Get a summary of outstanding invoices grouped by currency: total outstanding, overdue count/total, and breakdown by client.',
      parameters: {
        type: 'object',
        properties: {},
        required: [],
      },
    },
  },
]

// ── Dispatcher ───────────────────────────────────────────────────────────────

export async function dispatchStudioTool(userId: string, name: string, args: unknown): Promise<string> {
  const a = args as Record<string, unknown>

  switch (name) {

    case 'list_clients': {
      const search = (a.searchName as string | undefined)?.toLowerCase()
      const projects = await prisma.workspace.findMany({
        where: { userId, type: 'CLIENT', isActive: true },
        include: {
          clientProfile: {
            include: {
              invoices: { include: { lineItems: true, payments: true } },
            },
          },
        },
        orderBy: { name: 'asc' },
      })

      const filtered = projects.filter(p => {
        if (!search) return true
        return p.name.toLowerCase().includes(search) ||
          (p.clientProfile?.company ?? '').toLowerCase().includes(search) ||
          (p.clientProfile?.contactName ?? '').toLowerCase().includes(search)
      })

      const now = new Date()
      const clients = filtered.map(p => {
        const profile = p.clientProfile
        const outstandingByCurrency: Record<string, number> = {}
        for (const inv of profile?.invoices ?? []) {
          const status = deriveInvoiceStatus(inv, now)
          if (status === 'DRAFT' || status === 'VOID') continue
          const { balance } = computeInvoiceTotals(inv)
          if (balance.lte(0)) continue
          const currency = inv.currency || 'USD'
          outstandingByCurrency[currency] = toDisplay(
            money(outstandingByCurrency[currency] ?? 0).plus(balance),
          )
        }
        return {
          id: p.id,
          name: p.name,
          company: profile?.company ?? null,
          contactName: profile?.contactName ?? null,
          email: profile?.email ?? null,
          currency: profile?.currency ?? 'USD',
          paymentTermDays: profile?.paymentTermDays ?? 30,
          outstandingByCurrency,
        }
      })

      return JSON.stringify(clients)
    }

    case 'find_client': {
      const name = ((a.name as string) ?? '').toLowerCase()
      const projects = await prisma.workspace.findMany({
        where: { userId, type: 'CLIENT', isActive: true },
        include: { clientProfile: true },
      })

      const scored = projects
        .map(p => {
          const n = p.name.toLowerCase()
          const co = (p.clientProfile?.company ?? '').toLowerCase()
          const cn = (p.clientProfile?.contactName ?? '').toLowerCase()
          const score = n.includes(name) ? 3 : co.includes(name) ? 2 : cn.includes(name) ? 1 : 0
          return { p, score }
        })
        .filter(x => x.score > 0)
        .sort((a, b) => b.score - a.score)

      if (scored.length === 0) return JSON.stringify({ error: `No client found matching "${a.name}"` })
      const best = scored[0].p
      return JSON.stringify({
        id: best.id,
        name: best.name,
        company: best.clientProfile?.company ?? null,
        contactName: best.clientProfile?.contactName ?? null,
        email: best.clientProfile?.email ?? null,
        currency: best.clientProfile?.currency ?? 'USD',
        paymentTermDays: best.clientProfile?.paymentTermDays ?? 30,
      })
    }

    case 'list_invoices': {
      const clientId = a.clientId as string | undefined
      const statusFilter = a.status as string | undefined
      const limit = (a.limit as number | undefined) ?? 20
      const now = new Date()

      const invoices = await prisma.invoice.findMany({
        where: {
          clientProfile: {
            workspace: {
              userId,
              ...(clientId ? { id: clientId } : {}),
            },
          },
        },
        include: {
          job: { select: { id: true, name: true } },
          lineItems: true,
          payments: true,
          clientProfile: { include: { workspace: { select: { id: true, name: true, slug: true } } } },
        },
        orderBy: { createdAt: 'desc' },
        take: limit,
      })

      const rows = invoices.map(inv => {
        const { total, paid, balance } = computeInvoiceTotals(inv)
        const displayStatus = deriveInvoiceStatus(inv, now)
        return {
          id: inv.id,
          invoiceNumber: inv.invoiceNumber,
          status: displayStatus,
          total: toDisplay(total),
          paid: toDisplay(paid),
          balance: toDisplay(balance),
          dueDate: inv.dueDate.toISOString().slice(0, 10),
          clientName: inv.clientProfile?.workspace.name ?? null,
          clientId: inv.clientProfile?.workspace.id ?? null,
          projectSlug: inv.clientProfile?.workspace.slug ?? null,
          jobName: inv.job?.name ?? null,
          currency: inv.currency,
        }
      })

      const filtered = statusFilter ? rows.filter(r => r.status === statusFilter) : rows
      return JSON.stringify(filtered)
    }

    case 'get_outstanding_summary': {
      const now = new Date()
      const projects = await prisma.workspace.findMany({
        where: { userId, type: 'CLIENT' },
        include: {
          clientProfile: {
            include: {
              invoices: { include: { lineItems: true, payments: true } },
            },
          },
        },
      })

      const totalsByCurrency: Record<string, { outstanding: number; overdueCount: number; overdueTotal: number }> = {}
      const byClientMap = new Map<string, { clientName: string; currency: string; outstanding: number; overdueAmount: number }>()

      for (const p of projects) {
        for (const inv of p.clientProfile?.invoices ?? []) {
          const status = deriveInvoiceStatus(inv, now)
          if (status === 'DRAFT' || status === 'VOID') continue
          const { balance } = computeInvoiceTotals(inv)
          if (balance.lte(0)) continue

          const currency = inv.currency || 'USD'
          const totalBucket = totalsByCurrency[currency] ?? { outstanding: 0, overdueCount: 0, overdueTotal: 0 }
          const isOverdue = status === 'OVERDUE'

          const clientKey = `${p.id}:${currency}`
          const clientBucket = byClientMap.get(clientKey) ?? {
            clientName: p.name,
            currency,
            outstanding: 0,
            overdueAmount: 0,
          }

          totalBucket.outstanding = toDisplay(money(totalBucket.outstanding).plus(balance))
          clientBucket.outstanding = toDisplay(money(clientBucket.outstanding).plus(balance))
          if (isOverdue) {
            totalBucket.overdueCount++
            totalBucket.overdueTotal = toDisplay(money(totalBucket.overdueTotal).plus(balance))
            clientBucket.overdueAmount = toDisplay(money(clientBucket.overdueAmount).plus(balance))
          }
          totalsByCurrency[currency] = totalBucket
          byClientMap.set(clientKey, clientBucket)
        }
      }

      const byClient = [...byClientMap.values()].sort((a, b) => b.outstanding - a.outstanding)

      return JSON.stringify({
        totalsByCurrency,
        byClient,
      })
    }

    default:
      return JSON.stringify({ error: `Unknown tool: ${name}` })
  }
}
