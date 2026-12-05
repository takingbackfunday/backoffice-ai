import type { Prisma } from '@/generated/prisma/client'
import { financeTransactionWhere } from '@/lib/mcp/finance-scope'
import { centsFromDecimal, centsToString } from '@/lib/tax-close/types'
import { scheduleUnitWhere } from '@/lib/workspaces/accounting-role'
import type { AttributionPreview, AttributionPreviewInput } from './contracts'
import { suggestPropertyAttribution, type AttributionRow } from './suggest'

const ROW_CAP = 20_000
const PROJECT_CAP = 1_000
export class AttributionPreviewError extends Error {}

const rowSelect = {
  id: true, date: true, amount: true, description: true, notes: true, workspaceId: true,
  account: { select: { currency: true } },
  workspace: { select: { id: true, userId: true, type: true, accountingRole: true } },
  payee: { select: { id: true, userId: true } },
  invoicePayment: { select: { id: true } }, bill: { select: { id: true } },
  _count: { select: { invoicePaymentSuggestions: true } },
} satisfies Prisma.TransactionSelect

function scan(db: Pick<Prisma.TransactionClient, 'workspace' | 'transaction'>, userId: string, year: number) {
  const start = new Date(`${year}-01-01T00:00:00Z`)
  // At most two preceding calendar years provide recurrence evidence, without unbounded scans.
  const historyStart = new Date(`${year - 2}-01-01T00:00:00Z`)
  const end = new Date(`${year + 1}-01-01T00:00:00Z`)
  return [
    db.workspace.findMany({
      where: { userId, isActive: true, ...scheduleUnitWhere },
      select: { id: true, name: true, type: true, accountingRole: true, propertyProfile: { select: { address: true } } },
      take: PROJECT_CAP + 1, orderBy: { id: 'asc' },
    }),
    db.transaction.findMany({
      where: { ...financeTransactionWhere(userId), OR: [
        { date: { gte: start, lt: end }, OR: [{ workspaceId: null }, { workspace: { userId, OR: [scheduleUnitWhere, { accountingRole: 'UNATTRIBUTED' }] } }] },
        { date: { gte: historyStart, lt: start }, workspace: { userId, ...scheduleUnitWhere } },
      ] },
      select: rowSelect, take: ROW_CAP + 1, orderBy: [{ date: 'desc' }, { id: 'asc' }],
    }),
  ] as const
}

type ScanResult = { [I in keyof ReturnType<typeof scan>]: Awaited<ReturnType<typeof scan>[I]> }

function derive(userId: string, year: number, [targets, transactions]: [ScanResult[0], ScanResult[1]]) {
  if (transactions.length > ROW_CAP || targets.length > PROJECT_CAP) {
    throw new AttributionPreviewError('Attribution preview exceeds the supported review size. No partial results were returned.')
  }
  const rows = transactions.flatMap((tx): AttributionRow[] => {
    if (tx.workspaceId !== null && tx.workspace?.userId !== userId) return []
    return [{ id: tx.id, date: tx.date.toISOString(), description: tx.description, notes: tx.notes,
      amountCents: centsFromDecimal(tx.amount), currency: tx.account.currency, project: tx.workspace,
      payeeId: tx.payee?.userId === userId ? tx.payee.id : null,
      linked: Boolean(tx.invoicePayment || tx.bill || tx._count.invoicePaymentSuggestions),
    }]
  })
  const selected = rows.filter(row => row.date.startsWith(`${year}-`))
  const { suggestions, exceptions } = suggestPropertyAttribution(selected,
    targets.map(project => ({ ...project, address: project.propertyProfile?.address ?? null })), rows)
  return { targets, selected, suggestions, exceptions }
}

export async function loadAttributionBatchEvidence(db: Prisma.TransactionClient, userId: string, year: number) {
  return derive(userId, year, await Promise.all(scan(db, userId, year)))
}

export async function previewPropertyAttribution(userId: string, { year, limit, offset }: AttributionPreviewInput): Promise<AttributionPreview> {
  const { prisma } = await import('@/lib/prisma')
  const { selected, suggestions, exceptions } = derive(userId, year,
    await prisma.$transaction([...scan(prisma, userId, year)], { isolationLevel: 'RepeatableRead' }))
  const selectedById = new Map(selected.map(row => [row.id, row]))
  suggestions.sort((a, b) => a.confidence.localeCompare(b.confidence) || a.targetWorkspaceId.localeCompare(b.targetWorkspaceId))
  return {
    year, suggestionCount: suggestions.length, exceptionCount: exceptions.length,
    nextOffset: offset + limit < Math.max(suggestions.length, exceptions.length) ? offset + limit : null,
    suggestions: suggestions.slice(offset, offset + limit).map(suggestion => {
      const row = selectedById.get(suggestion.transactionId)!
      return { ...suggestion, amount: centsToString(row.amountCents), currency: row.currency }
    }),
    exceptions: exceptions.slice(offset, offset + limit),
  }
}
