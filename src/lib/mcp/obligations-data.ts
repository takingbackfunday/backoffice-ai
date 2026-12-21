import type { Prisma } from '@/generated/prisma/client'
import { computeInvoiceTotals, money } from '@/lib/money'
import { prisma } from '@/lib/prisma'
import { z } from 'zod/v4'
import { toCanonicalProjectFields } from '@/lib/project-fields-v4'
import { currencyCode, FinanceInputError, id, paged, pagination, signedAmount } from './finance-data'

/**
 * Opt-in read-only obligations and evidence. Default off; the whole MCP
 * endpoint already requires MCP_RESOURCE_URL. This does not authorize a
 * production deployment or any write behavior.
 */
export function obligationsReadsEnabled() {
  return process.env.MCP_OBLIGATIONS_READS_ENABLED === '1'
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

async function requireProject(userId: string, projectId: string | undefined) {
  if (projectId && !await prisma.project.findFirst({ where: { id: projectId, userId }, select: { id: true } })) {
    throw new FinanceInputError('Record not found.')
  }
}

async function requireVendor(userId: string, vendorId: string | undefined) {
  if (vendorId && !await prisma.vendor.findFirst({ where: { id: vendorId, userId }, select: { id: true } })) {
    throw new FinanceInputError('Record not found.')
  }
}

async function requireWorkOrder(userId: string, workOrderId: string | undefined) {
  if (workOrderId && !await prisma.workOrder.findFirst({
    where: { id: workOrderId, userId, project: { userId } }, select: { id: true },
  })) {
    throw new FinanceInputError('Record not found.')
  }
}

/**
 * Invoice ownership is a union of four paths, but every path that is present
 * must resolve to the caller. `invoiceOwnerWhere()` is a plain OR intended for
 * boolean linkage flags and must not be used for record reads.
 */
export function invoiceStrictOwnerWhere(userId: string): Prisma.InvoiceWhereInput {
  const client = { clientProfile: { project: { userId } } } satisfies Prisma.InvoiceWhereInput
  const lease = { lease: { unit: { propertyProfile: { project: { userId } } } } } satisfies Prisma.InvoiceWhereInput
  const tenant = { tenant: {
    userId,
    leases: { some: { unit: { propertyProfile: { project: { userId } } } } },
  } } satisfies Prisma.InvoiceWhereInput
  const applicant = { applicant: { propertyProfile: { project: { userId } } } } satisfies Prisma.InvoiceWhereInput
  return {
    AND: [
      { OR: [client, lease, tenant, applicant] },
      { OR: [{ clientProfileId: null }, client] },
      { OR: [{ leaseId: null }, lease] },
      { OR: [{ tenantId: null }, tenant] },
      { OR: [{ applicantId: null }, applicant] },
    ],
  }
}

export function billOwnerWhere(userId: string): Prisma.BillWhereInput {
  // SDD §3.11: work-order bills must resolve through an owned work order;
  // direct bills (no work order) must resolve through an owned workspace.
  // The vendor must always be owned.
  return {
    userId,
    vendor: { userId },
    OR: [
      { workOrderId: null, project: { userId } },
      { workOrder: { userId, project: { userId } } },
    ],
  }
}

export function workOrderOwnerWhere(userId: string): Prisma.WorkOrderWhereInput {
  return { userId, project: { userId }, OR: [{ vendorId: null }, { vendor: { userId } }] }
}

const invoiceSelect = {
  id: true, invoiceNumber: true, status: true, issueDate: true, dueDate: true, currency: true,
  clientProfile: { select: { id: true, company: true, contactName: true, projectId: true } },
  lease: { select: { tenant: { select: { id: true, name: true, userId: true } }, unit: { select: { propertyProfile: { select: { projectId: true } } } } } },
  tenant: { select: { id: true, name: true, userId: true } },
  applicant: { select: { id: true, name: true, propertyProfile: { select: { projectId: true } } } },
  lineItems: { select: { quantity: true, unitPrice: true, forgivenAt: true } },
  payments: { select: { amount: true, voidedAt: true } },
} satisfies Prisma.InvoiceSelect

type InvoiceRow = Prisma.InvoiceGetPayload<{ select: typeof invoiceSelect }>
type PartyType = 'client' | 'tenant' | 'applicant'
type Party = { type: PartyType | null; id: string | null; name: string | null }

function invoiceParty(userId: string, row: InvoiceRow): Party {
  if (row.clientProfile) {
    return { type: 'client', id: row.clientProfile.id, name: row.clientProfile.company ?? row.clientProfile.contactName ?? null }
  }
  const tenant = row.tenant ?? row.lease?.tenant ?? null
  if (tenant?.userId === userId) return { type: 'tenant', id: tenant.id, name: tenant.name }
  if (row.applicant) return { type: 'applicant', id: row.applicant.id, name: row.applicant.name }
  return { type: null, id: null, name: null }
}

function serializeInvoice(userId: string, row: InvoiceRow, asOf: string) {
  const totals = computeInvoiceTotals(row)
  const voided = row.status === 'VOID'
  const outstanding = voided ? money(0) : totals.balance
  return {
    id: row.id,
    invoiceNumber: row.invoiceNumber,
    status: row.status,
    issueDate: day(row.issueDate),
    dueDate: day(row.dueDate),
    currency: row.currency,
    total: totals.total.toFixed(2),
    paid: totals.paid.toFixed(2),
    outstanding: outstanding.toFixed(2),
    overdue: !voided && row.status !== 'DRAFT' && outstanding.gt(0) && day(row.dueDate) < asOf,
    party: invoiceParty(userId, row),
    projectId: row.clientProfile?.projectId
      ?? row.lease?.unit.propertyProfile.projectId
      ?? row.applicant?.propertyProfile.projectId
      ?? null,
  }
}

const invoiceStatus = z.enum(['DRAFT', 'SENT', 'PARTIAL', 'PAID', 'OVERDUE', 'VOID'])

export const invoiceListSchema = z.strictObject({
  ...pagination,
  status: z.array(invoiceStatus).min(1).max(6).optional(),
  issueFrom: z.iso.date().optional(),
  issueTo: z.iso.date().optional(),
  dueFrom: z.iso.date().optional(),
  dueTo: z.iso.date().optional(),
  currency: currencyCode.optional(),
  projectId: id.optional(),
  workspaceId: id.optional().describe('Deprecated alias for projectId.'),
  asOf: z.iso.date().optional(),
}).transform(toCanonicalProjectFields)

export async function listInvoices(userId: string, input: z.infer<typeof invoiceListSchema>) {
  checkRange(input.issueFrom, input.issueTo, 'issue')
  checkRange(input.dueFrom, input.dueTo, 'due')
  await requireProject(userId, input.projectId)
  const asOf = input.asOf ?? day(new Date())
  const where: Prisma.InvoiceWhereInput = { AND: [
    invoiceStrictOwnerWhere(userId),
    ...(input.status ? [{ status: { in: [...new Set(input.status)] } }] : []),
    ...(input.currency ? [{ currency: input.currency }] : []),
    ...(bounds(input.issueFrom, input.issueTo) ? [{ issueDate: bounds(input.issueFrom, input.issueTo) }] : []),
    ...(bounds(input.dueFrom, input.dueTo) ? [{ dueDate: bounds(input.dueFrom, input.dueTo) }] : []),
    ...(input.projectId ? [{ OR: [
      { clientProfile: { projectId: input.projectId } },
      { lease: { unit: { propertyProfile: { projectId: input.projectId } } } },
      { applicant: { propertyProfile: { projectId: input.projectId } } },
    ] }] : []),
  ] }
  const result = await paged(input, window => prisma.invoice.findMany({
    where, select: invoiceSelect, orderBy: [{ dueDate: 'asc' }, { id: 'asc' }], ...window,
  }))
  return { ...result, items: result.items.map(row => serializeInvoice(userId, row, asOf)), warnings: [] }
}

const billSelect = {
  id: true, billNumber: true, status: true, amount: true, issueDate: true, dueDate: true, paidDate: true,
  source: true, workOrderId: true,
  workOrder: { select: { id: true, projectId: true } },
  project: { select: { id: true, userId: true } },
  vendor: { select: { id: true, name: true } },
  transaction: { select: { id: true, account: { select: { userId: true } } } },
} satisfies Prisma.BillSelect

type BillRow = Prisma.BillGetPayload<{ select: typeof billSelect }>

function linkState(userId: string, transaction: BillRow['transaction']) {
  if (!transaction) return { state: 'none' as const, id: null }
  return transaction.account.userId === userId
    ? { state: 'owned' as const, id: transaction.id }
    : { state: 'unavailable' as const, id: null }
}

const billStatus = z.enum(['RECEIVED', 'APPROVED', 'PAID', 'VOID'])
// A bill is open until it is paid or voided. The overdueOnly filter and the
// per-item overdue flag must use this same definition.
const billOpenStatuses = ['RECEIVED', 'APPROVED'] as const
const billIsOpen = (status: string) => (billOpenStatuses as readonly string[]).includes(status)

export const billListSchema = z.strictObject({
  ...pagination,
  status: z.array(billStatus).min(1).max(4).optional(),
  issueFrom: z.iso.date().optional(),
  issueTo: z.iso.date().optional(),
  dueFrom: z.iso.date().optional(),
  dueTo: z.iso.date().optional(),
  workOrderId: id.optional(),
  vendorId: id.optional(),
  paid: z.boolean().optional(),
  overdueOnly: z.boolean().optional(),
  asOf: z.iso.date().optional(),
})

export async function listBills(userId: string, input: z.infer<typeof billListSchema>) {
  checkRange(input.issueFrom, input.issueTo, 'issue')
  checkRange(input.dueFrom, input.dueTo, 'due')
  await requireWorkOrder(userId, input.workOrderId)
  await requireVendor(userId, input.vendorId)
  const asOf = input.asOf ?? day(new Date())
  const where: Prisma.BillWhereInput = { AND: [
    billOwnerWhere(userId),
    ...(input.status ? [{ status: { in: [...new Set(input.status)] } }] : []),
    ...(input.workOrderId ? [{ workOrderId: input.workOrderId }] : []),
    ...(input.vendorId ? [{ vendorId: input.vendorId }] : []),
    ...(input.paid === undefined ? [] : [input.paid ? { paidDate: { not: null } } : { paidDate: null }]),
    ...(bounds(input.issueFrom, input.issueTo) ? [{ issueDate: bounds(input.issueFrom, input.issueTo) }] : []),
    ...(bounds(input.dueFrom, input.dueTo) ? [{ dueDate: bounds(input.dueFrom, input.dueTo) }] : []),
    ...(input.overdueOnly ? [
      { status: { in: [...billOpenStatuses] } } satisfies Prisma.BillWhereInput,
      { dueDate: { not: null, lt: startOf(asOf) } },
    ] : []),
  ] }
  const result = await paged(input, window => prisma.bill.findMany({
    where, select: billSelect, orderBy: [{ dueDate: 'asc' }, { id: 'asc' }], ...window,
  }))
  const items = result.items.map(row => ({
    id: row.id,
    billNumber: row.billNumber,
    status: row.status,
    source: row.source,
    workOrderId: row.workOrderId,
    projectId: row.project?.userId === userId ? row.project.id : row.workOrder?.projectId ?? null,
    vendorId: row.vendor.id,
    vendorName: row.vendor.name,
    amount: money(row.amount).toFixed(2),
    currency: null,
    currencyKnown: false,
    issueDate: day(row.issueDate),
    dueDate: row.dueDate ? day(row.dueDate) : null,
    paidDate: row.paidDate ? day(row.paidDate) : null,
    overdue: billIsOpen(row.status) && row.dueDate !== null && day(row.dueDate) < asOf,
    transaction: linkState(userId, row.transaction),
  }))
  return { ...result, items, warnings: items.length ? ['Bill currency is not recorded; amounts are unaggregated.'] : [] }
}

// ── Direct bills (Checkpoint D1; SDD §3.11) ────────────────────────────────
// Bills are evidence/payables only: they never enter the P&L, tax close or
// cash flow. A direct bill has no work order and must name an owned project.

const createDirectBillFields = {
  vendorId: id,
  billNumber: z.string().trim().min(1).max(100).nullable().optional(),
  amount: signedAmount,
  issueDate: z.iso.date(),
  dueDate: z.iso.date().nullable().optional(),
  notes: z.string().max(4000).nullable().optional(),
}

// projectId stays required: either spelling satisfies it, and the pipe below
// re-validates the canonical shape after the alias transform.
export const createDirectBillSchema = z.strictObject({
  ...createDirectBillFields,
  projectId: id.optional(),
  workspaceId: id.optional().describe('Deprecated alias for projectId.'),
}).transform(toCanonicalProjectFields).pipe(z.strictObject({
  ...createDirectBillFields,
  projectId: id,
}))

const billSummarySelect = {
  id: true, billNumber: true, status: true, source: true, amount: true,
  issueDate: true, dueDate: true, paidDate: true, notes: true,
  workOrderId: true, projectId: true, vendorId: true,
  vendor: { select: { id: true, name: true } },
} satisfies Prisma.BillSelect

function serializeBillSummary(row: Prisma.BillGetPayload<{ select: typeof billSummarySelect }>) {
  return {
    id: row.id,
    billNumber: row.billNumber,
    status: row.status,
    source: row.source,
    workOrderId: row.workOrderId,
    projectId: row.projectId,
    vendorId: row.vendor.id,
    vendorName: row.vendor.name,
    amount: money(row.amount).toFixed(2),
    issueDate: day(row.issueDate),
    dueDate: row.dueDate ? day(row.dueDate) : null,
    paidDate: row.paidDate ? day(row.paidDate) : null,
    notes: row.notes,
  }
}

export async function createDirectBill(userId: string, input: z.infer<typeof createDirectBillSchema>) {
  await requireVendor(userId, input.vendorId)
  await requireProject(userId, input.projectId)
  if (!money(input.amount).gt(0)) throw new FinanceInputError('Bill amount must be positive.')
  const bill = await prisma.bill.create({
    data: {
      userId,
      vendorId: input.vendorId,
      projectId: input.projectId,
      source: 'MANUAL',
      billNumber: input.billNumber ?? null,
      amount: input.amount,
      issueDate: startOf(input.issueDate),
      dueDate: input.dueDate ? startOf(input.dueDate) : null,
      notes: input.notes ?? null,
    },
    select: billSummarySelect,
  })
  return serializeBillSummary(bill)
}

export const updateDirectBillSchema = z.strictObject({
  billNumber: z.string().trim().min(1).max(100).nullable().optional(),
  amount: signedAmount.optional(),
  issueDate: z.iso.date().optional(),
  dueDate: z.iso.date().nullable().optional(),
  status: z.enum(['RECEIVED', 'APPROVED', 'PAID', 'VOID']).optional(),
  paidDate: z.iso.date().nullable().optional(),
  notes: z.string().max(4000).nullable().optional(),
})

export async function updateDirectBill(userId: string, billId: string, input: z.infer<typeof updateDirectBillSchema>) {
  const existing = await prisma.bill.findFirst({ where: { AND: [billOwnerWhere(userId), { id: billId }] }, select: { id: true } })
  if (!existing) throw new FinanceInputError('Record not found.')
  if (input.amount !== undefined && !money(input.amount).gt(0)) throw new FinanceInputError('Bill amount must be positive.')
  const bill = await prisma.bill.update({
    where: { id: billId },
    data: {
      ...(input.billNumber !== undefined && { billNumber: input.billNumber }),
      ...(input.amount !== undefined && { amount: input.amount }),
      ...(input.issueDate !== undefined && { issueDate: startOf(input.issueDate) }),
      ...(input.dueDate !== undefined && { dueDate: input.dueDate ? startOf(input.dueDate) : null }),
      ...(input.status !== undefined && { status: input.status }),
      ...(input.paidDate !== undefined && { paidDate: input.paidDate ? startOf(input.paidDate) : null }),
      ...(input.notes !== undefined && { notes: input.notes }),
    },
    select: billSummarySelect,
  })
  return serializeBillSummary(bill)
}

export async function deleteDirectBill(userId: string, billId: string) {
  const existing = await prisma.bill.findFirst({ where: { AND: [billOwnerWhere(userId), { id: billId }] }, select: { id: true } })
  if (!existing) throw new FinanceInputError('Record not found.')
  await prisma.bill.delete({ where: { id: billId } })
  return { id: billId, deleted: true }
}

const workOrderSelect = {
  id: true, status: true, agreedCost: true, scheduledDate: true, completedDate: true, createdAt: true,
  projectId: true, vendorId: true, vendor: { select: { id: true, name: true } },
} satisfies Prisma.WorkOrderSelect

type WorkOrderRow = Prisma.WorkOrderGetPayload<{ select: typeof workOrderSelect }>

const workOrderStatus = z.enum(['OPEN', 'ASSIGNED', 'IN_PROGRESS', 'COMPLETED', 'BILLED', 'PAID', 'CANCELLED'])

export const workOrderListSchema = z.strictObject({
  ...pagination,
  status: z.array(workOrderStatus).min(1).max(7).optional(),
  projectId: id.optional(),
  workspaceId: id.optional().describe('Deprecated alias for projectId.'),
  vendorId: id.optional(),
  scheduledFrom: z.iso.date().optional(),
  scheduledTo: z.iso.date().optional(),
  completedFrom: z.iso.date().optional(),
  completedTo: z.iso.date().optional(),
}).transform(toCanonicalProjectFields)

export async function listWorkOrders(userId: string, input: z.infer<typeof workOrderListSchema>) {
  checkRange(input.scheduledFrom, input.scheduledTo, 'scheduled')
  checkRange(input.completedFrom, input.completedTo, 'completed')
  await requireProject(userId, input.projectId)
  await requireVendor(userId, input.vendorId)
  const where: Prisma.WorkOrderWhereInput = { AND: [
    workOrderOwnerWhere(userId),
    ...(input.status ? [{ status: { in: [...new Set(input.status)] } }] : []),
    ...(input.projectId ? [{ projectId: input.projectId }] : []),
    ...(input.vendorId ? [{ vendorId: input.vendorId }] : []),
    ...(bounds(input.scheduledFrom, input.scheduledTo) ? [{ scheduledDate: bounds(input.scheduledFrom, input.scheduledTo) }] : []),
    ...(bounds(input.completedFrom, input.completedTo) ? [{ completedDate: bounds(input.completedFrom, input.completedTo) }] : []),
  ] }
  const result = await paged(input, window => prisma.workOrder.findMany({
    where, select: workOrderSelect, orderBy: [{ scheduledDate: 'asc' }, { id: 'asc' }], ...window,
  }))
  const items = result.items.map((row: WorkOrderRow) => ({
    id: row.id,
    projectId: row.projectId,
    vendorId: row.vendorId,
    vendorName: row.vendor?.name ?? null,
    status: row.status,
    agreedCost: row.agreedCost === null ? null : money(row.agreedCost).toFixed(2),
    currency: null,
    currencyKnown: false,
    scheduledDate: row.scheduledDate ? day(row.scheduledDate) : null,
    completedDate: row.completedDate ? day(row.completedDate) : null,
    createdAt: row.createdAt.toISOString(),
  }))
  return { ...result, items, warnings: items.length ? ['Work-order currency is not recorded; amounts are unaggregated.'] : [] }
}

const receiptSelect = {
  id: true, status: true, source: true, createdAt: true, originalSizeKb: true, mimeType: true,
  transaction: { select: { id: true, account: { select: { userId: true } } } },
  project: { select: { id: true, userId: true } },
  invoiceLineItem: { select: { invoiceId: true } },
} satisfies Prisma.ReceiptSelect

const receiptStatus = z.enum(['PROCESSING', 'NEEDS_REVIEW', 'READY', 'INVOICED', 'FAILED'])

export const receiptListSchema = z.strictObject({
  ...pagination,
  status: z.array(receiptStatus).min(1).max(5).optional(),
  createdFrom: z.iso.date().optional(),
  createdTo: z.iso.date().optional(),
  hasOcr: z.boolean().optional(),
  transactionLinked: z.boolean().optional(),
  invoiceLinked: z.boolean().optional(),
})

export async function listReceipts(userId: string, input: z.infer<typeof receiptListSchema>) {
  checkRange(input.createdFrom, input.createdTo, 'created')
  const where: Prisma.ReceiptWhereInput = { AND: [
    { userId },
    ...(input.status ? [{ status: { in: [...new Set(input.status)] } }] : []),
    ...(bounds(input.createdFrom, input.createdTo) ? [{ createdAt: bounds(input.createdFrom, input.createdTo) }] : []),
    ...(input.hasOcr === undefined ? [] : [input.hasOcr ? { ocrMarkdown: { not: null } } : { ocrMarkdown: null }]),
    ...(input.transactionLinked === undefined ? [] : [input.transactionLinked ? { transactionId: { not: null } } : { transactionId: null }]),
    ...(input.invoiceLinked === undefined ? [] : [input.invoiceLinked ? { invoiceLineItem: { isNot: null } } : { invoiceLineItem: { is: null } }]),
  ] }
  const result = await paged(input, window => prisma.receipt.findMany({
    where, select: receiptSelect, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], ...window,
  }))
  const ids = result.items.map(row => row.id)
  // Presence-only lookups: never load OCR text or extracted fields into memory.
  let withOcr: { id: string }[] = []
  let ownedLinks: { receiptId: string | null; invoiceId: string }[] = []
  if (ids.length) {
    [withOcr, ownedLinks] = await Promise.all([
      prisma.receipt.findMany({ where: { id: { in: ids }, ocrMarkdown: { not: null } }, select: { id: true } }),
      prisma.invoiceLineItem.findMany({
        where: { receiptId: { in: ids }, invoice: invoiceStrictOwnerWhere(userId) },
        select: { receiptId: true, invoiceId: true },
      }),
    ])
  }
  const ocr = new Set(withOcr.map(row => row.id))
  const ownedInvoice = new Map<string, string>()
  for (const row of ownedLinks) if (row.receiptId) ownedInvoice.set(row.receiptId, row.invoiceId)
  const items = result.items.map(row => ({
    id: row.id,
    status: row.status,
    source: row.source,
    createdAt: row.createdAt.toISOString(),
    sizeKb: row.originalSizeKb,
    mimeType: row.mimeType,
    ocrPresent: ocr.has(row.id),
    transaction: linkState(userId, row.transaction),
    invoice: !row.invoiceLineItem
      ? { state: 'none' as const, id: null }
      : ownedInvoice.has(row.id)
        ? { state: 'owned' as const, id: ownedInvoice.get(row.id)! }
        : { state: 'unavailable' as const, id: null },
    projectId: row.project?.userId === userId ? row.project.id : null,
  }))
  return { ...result, items, warnings: [] }
}
