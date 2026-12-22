import type { Prisma } from '@/generated/prisma/client'
import { money } from '@/lib/money'
import { prisma } from '@/lib/prisma'
import { z } from 'zod/v4'
import { toCanonicalProjectFields } from '@/lib/project-fields-v4'
import { FinanceInputError, currencyCode, id, paged, pagination } from './finance-data'

/**
 * Opt-in read-only Studio (client delivery) tools. Default off; this does not
 * authorize a production deployment or any write behavior.
 */
export function studioReadsEnabled() {
  return process.env.MCP_STUDIO_READS_ENABLED === '1'
}

const dayMs = 86_400_000
const day = (value: Date) => value.toISOString().slice(0, 10)
const startOf = (value: string) => new Date(`${value}T00:00:00Z`)
const endOf = (value: string) => new Date(`${value}T23:59:59.999Z`)

function checkRange(from: string | undefined, to: string | undefined, prefix: string) {
  if (from && to && from > to) throw new FinanceInputError(`${prefix}From must be on or before ${prefix}To.`)
  if (from && to && (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / dayMs + 1 > 366) {
    throw new FinanceInputError('The date range must be at most 366 days.')
  }
}

function bounds(from: string | undefined, to: string | undefined) {
  if (!from && !to) return undefined
  return { ...(from ? { gte: startOf(from) } : {}), ...(to ? { lte: endOf(to) } : {}) }
}

/** Jobs hang off a client profile, which hangs off an owned workspace. */
export function jobOwnerWhere(userId: string): Prisma.JobWhereInput {
  return { clientProfile: { project: { userId } } }
}

/**
 * A quote always has both a job and a client profile. Both paths must resolve
 * to the caller, so a disagreement fails closed instead of leaking either side.
 */
export function quoteOwnerWhere(userId: string): Prisma.QuoteWhereInput {
  return { AND: [
    { job: { clientProfile: { project: { userId } } } },
    { clientProfile: { project: { userId } } },
  ] }
}

/** Time entries carry their own owner and must also sit in an owned workspace. */
export function timeEntryOwnerWhere(userId: string): Prisma.TimeEntryWhereInput {
  return { userId, project: { userId } }
}

async function requireProject(userId: string, projectId: string | undefined) {
  if (projectId && !await prisma.project.findFirst({ where: { id: projectId, userId }, select: { id: true } })) {
    throw new FinanceInputError('Record not found.')
  }
}

async function requireJob(userId: string, jobId: string | undefined) {
  if (jobId && !await prisma.job.findFirst({
    where: { id: jobId, ...jobOwnerWhere(userId) }, select: { id: true },
  })) {
    throw new FinanceInputError('Record not found.')
  }
}

const jobSelect = {
  id: true, name: true, description: true, status: true, budgetAmount: true,
  startDate: true, endDate: true, billingType: true, defaultRate: true,
  createdAt: true, updatedAt: true, clientProfileId: true,
  clientProfile: { select: { projectId: true, company: true, project: { select: { name: true } } } },
} satisfies Prisma.JobSelect

type JobRow = Prisma.JobGetPayload<{ select: typeof jobSelect }>

const jobStatus = z.enum(['DRAFT', 'ACTIVE', 'ON_HOLD', 'COMPLETED', 'CANCELLED'])

export const jobListSchema = z.strictObject({
  ...pagination,
  status: z.array(jobStatus).min(1).max(5).optional(),
  projectId: id.optional(),
  workspaceId: id.optional().describe('Deprecated alias for projectId.'),
}).transform(toCanonicalProjectFields)

/** Client identity is the business name only; contact fields are never returned. */
function jobSummary(row: JobRow) {
  return {
    id: row.id,
    name: row.name,
    status: row.status,
    projectId: row.clientProfile.projectId,
    projectName: row.clientProfile.project.name,
    clientProfileId: row.clientProfileId,
    clientName: row.clientProfile.company?.trim() || null,
    budgetAmount: row.budgetAmount === null ? null : money(row.budgetAmount).toFixed(2),
    startDate: row.startDate ? day(row.startDate) : null,
    endDate: row.endDate ? day(row.endDate) : null,
    billingType: row.billingType,
    defaultRate: row.defaultRate === null ? null : money(row.defaultRate).toFixed(2),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }
}

export async function listJobs(userId: string, input: z.infer<typeof jobListSchema>) {
  await requireProject(userId, input.projectId)
  const where: Prisma.JobWhereInput = { AND: [
    jobOwnerWhere(userId),
    ...(input.status ? [{ status: { in: [...new Set(input.status)] } }] : []),
    ...(input.projectId ? [{ clientProfile: { projectId: input.projectId } }] : []),
  ] }
  const result = await paged(input, window => prisma.job.findMany({
    where, select: jobSelect, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], ...window,
  }))
  return { ...result, items: result.items.map(jobSummary) }
}

export async function getJob(userId: string, { id: jobId }: { id: string }) {
  const row = await prisma.job.findFirst({ where: { id: jobId, ...jobOwnerWhere(userId) }, select: jobSelect })
  if (!row) throw new FinanceInputError('Record not found.')
  return { ...jobSummary(row), description: row.description }
}

const timeEntrySelect = {
  id: true, date: true, minutes: true, description: true, billable: true, rate: true,
  projectId: true, jobId: true, createdAt: true, updatedAt: true,
  job: { select: { id: true, name: true, clientProfile: { select: { project: { select: { userId: true } } } } } },
} satisfies Prisma.TimeEntrySelect

type TimeEntryRow = Prisma.TimeEntryGetPayload<{ select: typeof timeEntrySelect }>

export const timeEntryListSchema = z.strictObject({
  ...pagination,
  dateFrom: z.iso.date().optional(),
  dateTo: z.iso.date().optional(),
  jobId: id.optional(),
  projectId: id.optional(),
  workspaceId: id.optional().describe('Deprecated alias for projectId.'),
  billable: z.boolean().optional(),
}).transform(toCanonicalProjectFields)

export async function listTimeEntries(userId: string, input: z.infer<typeof timeEntryListSchema>) {
  checkRange(input.dateFrom, input.dateTo, 'date')
  await requireProject(userId, input.projectId)
  await requireJob(userId, input.jobId)
  const where: Prisma.TimeEntryWhereInput = { AND: [
    timeEntryOwnerWhere(userId),
    ...(bounds(input.dateFrom, input.dateTo) ? [{ date: bounds(input.dateFrom, input.dateTo) }] : []),
    ...(input.jobId ? [{ jobId: input.jobId }] : []),
    ...(input.projectId ? [{ projectId: input.projectId }] : []),
    ...(input.billable === undefined ? [] : [{ billable: input.billable }]),
  ] }
  const result = await paged(input, window => prisma.timeEntry.findMany({
    where, select: timeEntrySelect, orderBy: [{ date: 'desc' }, { id: 'asc' }], ...window,
  }))
  const items = result.items.map((row: TimeEntryRow) => {
    // A job link is not an ownership path. Redact it when it points elsewhere.
    const job = row.job?.clientProfile.project.userId === userId ? row.job : null
    return {
      id: row.id,
      date: day(row.date),
      minutes: row.minutes,
      description: row.description,
      billable: row.billable,
      rate: row.rate === null ? null : money(row.rate).toFixed(2),
      projectId: row.projectId,
      jobId: job?.id ?? null,
      jobName: job?.name ?? null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    }
  })
  return { ...result, items }
}

const quoteSelect = {
  id: true, quoteNumber: true, title: true, status: true, version: true, currency: true,
  validUntil: true, totalQuoted: true, sentAt: true, signedAt: true, isAmendment: true,
  createdAt: true, updatedAt: true, jobId: true, clientProfileId: true,
  job: { select: { id: true, name: true } },
  clientProfile: { select: { projectId: true, project: { select: { name: true } } } },
} satisfies Prisma.QuoteSelect

type QuoteRow = Prisma.QuoteGetPayload<{ select: typeof quoteSelect }>

const quoteStatus = z.enum(['DRAFT', 'SENT', 'ACCEPTED', 'REJECTED', 'SUPERSEDED', 'AMENDED', 'INVOICED'])

export const quoteListSchema = z.strictObject({
  ...pagination,
  status: z.array(quoteStatus).min(1).max(7).optional(),
  jobId: id.optional(),
  projectId: id.optional(),
  workspaceId: id.optional().describe('Deprecated alias for projectId.'),
  currency: currencyCode.optional(),
}).transform(toCanonicalProjectFields)

/** Internal cost, margin and manual-pricing fields are deliberately absent. */
function quoteSummary(row: QuoteRow) {
  return {
    id: row.id,
    quoteNumber: row.quoteNumber,
    title: row.title,
    status: row.status,
    version: row.version,
    currency: row.currency,
    validUntil: row.validUntil ? day(row.validUntil) : null,
    totalQuoted: row.totalQuoted === null ? null : money(row.totalQuoted).toFixed(2),
    sentAt: row.sentAt ? row.sentAt.toISOString() : null,
    signedAt: row.signedAt ? row.signedAt.toISOString() : null,
    isAmendment: row.isAmendment,
    jobId: row.jobId,
    jobName: row.job.name,
    clientProfileId: row.clientProfileId,
    projectId: row.clientProfile.projectId,
    projectName: row.clientProfile.project.name,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }
}

export async function listQuotes(userId: string, input: z.infer<typeof quoteListSchema>) {
  await requireProject(userId, input.projectId)
  await requireJob(userId, input.jobId)
  const where: Prisma.QuoteWhereInput = { AND: [
    quoteOwnerWhere(userId),
    ...(input.status ? [{ status: { in: [...new Set(input.status)] } }] : []),
    ...(input.jobId ? [{ jobId: input.jobId }] : []),
    ...(input.projectId ? [{ clientProfile: { projectId: input.projectId } }] : []),
    ...(input.currency ? [{ currency: input.currency }] : []),
  ] }
  const result = await paged(input, window => prisma.quote.findMany({
    where, select: quoteSelect, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], ...window,
  }))
  return { ...result, items: result.items.map(quoteSummary) }
}

const quoteDetailSelect = {
  ...quoteSelect,
  sections: {
    select: {
      id: true, name: true, sortOrder: true,
      items: {
        select: { id: true, description: true, quantity: true, unit: true, unitPrice: true, isOptional: true, sortOrder: true },
        orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
      },
    },
    orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
  },
} satisfies Prisma.QuoteSelect

type QuoteDetailRow = Prisma.QuoteGetPayload<{ select: typeof quoteDetailSelect }>

export async function getQuote(userId: string, { id: quoteId }: { id: string }) {
  const row: QuoteDetailRow | null = await prisma.quote.findFirst({
    where: { id: quoteId, ...quoteOwnerWhere(userId) }, select: quoteDetailSelect,
  })
  if (!row) throw new FinanceInputError('Record not found.')
  return {
    ...quoteSummary(row),
    sections: row.sections.map(section => ({
      id: section.id,
      name: section.name,
      sortOrder: section.sortOrder,
      items: section.items.map(item => ({
        id: item.id,
        description: item.description,
        quantity: item.quantity.toString(),
        unit: item.unit,
        unitPrice: money(item.unitPrice).toFixed(2),
        isOptional: item.isOptional,
        sortOrder: item.sortOrder,
      })),
    })),
  }
}
