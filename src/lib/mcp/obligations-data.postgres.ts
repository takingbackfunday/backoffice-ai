import { randomUUID } from 'node:crypto'
import { afterAll, beforeEach, expect, it, vi } from 'vitest'
import { prisma as db } from '@/lib/prisma'
import {
  billListSchema, createDirectBill, createDirectBillSchema, deleteDirectBill, invoiceListSchema,
  listBills, listInvoices, listReceipts, listWorkOrders,
  receiptListSchema, updateDirectBill, updateDirectBillSchema, workOrderListSchema,
} from './obligations-data'

// Only included by the opt-in config, which validates the explicit URL. Using
// the same module instance the tools import keeps the test on the real client.
vi.mock('@/lib/prisma', async () => {
  const { PrismaClient } = await import('@/generated/prisma/client')
  const { PrismaPg } = await import('@prisma/adapter-pg')
  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: process.env.MCP_OBLIGATIONS_TEST_DATABASE_URL! }),
  })
  return { prisma }
})

type BillStatusValue = 'RECEIVED' | 'APPROVED' | 'PAID' | 'VOID'
type InvoiceStatusValue = 'DRAFT' | 'SENT' | 'PARTIAL' | 'PAID' | 'OVERDUE' | 'VOID'

async function seed() {
  const token = randomUUID().replaceAll('-', '').slice(0, 12)
  const owner = `owner-${token}`
  const foreign = `foreign-${token}`

  const institution = await db.institutionSchema.create({
    data: { name: `Test ${token}`, country: 'US', csvMapping: {} },
  })
  const account = (userId: string, name: string) => db.account.create({
    data: { userId, name, currency: 'USD', type: 'CHECKING', institutionSchemaId: institution.id },
  })
  const [ownerAccount, foreignAccount] = await Promise.all([
    account(owner, 'Owner account'), account(foreign, 'Foreign account'),
  ])
  const txOwnerId = `tx-owner-${token}`
  const txForeignId = `tx-foreign-${token}`
  await db.transaction.createMany({ data: [
    { id: txOwnerId, accountId: ownerAccount.id, date: new Date('2026-11-01T12:00:00Z'), amount: '-10.00', description: 'Sensitive bank description', tags: [], rawData: { private: true }, duplicateHash: `owner-${token}` },
    { id: txForeignId, accountId: foreignAccount.id, date: new Date('2026-11-01T12:00:00Z'), amount: '-10.00', description: 'Foreign bank description', tags: [], rawData: { private: true }, duplicateHash: `foreign-${token}` },
  ] })

  const workspace = (userId: string, name: string, type: 'CLIENT' | 'PROPERTY' | 'OTHER', slug: string) =>
    db.workspace.create({ data: { userId, name, slug, type } })
  const [ownerProject, ownerPropertyProject, foreignProject, foreignPropertyProject] = await Promise.all([
    workspace(owner, 'Owner project', 'CLIENT', `owner-${token}`),
    workspace(owner, 'Owner property', 'PROPERTY', `owner-property-${token}`),
    workspace(foreign, 'Foreign project', 'CLIENT', `foreign-${token}`),
    workspace(foreign, 'Foreign property', 'PROPERTY', `foreign-property-${token}`),
  ])

  const [ownerClient, foreignClient] = await Promise.all([
    db.clientProfile.create({ data: { workspaceId: ownerProject.id, company: 'Acme Ltd', contactName: 'Jane Doe', email: 'jane@example.com' } }),
    db.clientProfile.create({ data: { workspaceId: foreignProject.id, company: 'Foreign Co' } }),
  ])
  const [ownerProperty, foreignProperty] = await Promise.all([
    db.propertyProfile.create({ data: { workspaceId: ownerPropertyProject.id, address: '1 Owner St' } }),
    db.propertyProfile.create({ data: { workspaceId: foreignPropertyProject.id, address: '1 Foreign St' } }),
  ])
  const [ownerTenant, foreignTenant] = await Promise.all([
    db.tenant.create({ data: { userId: owner, name: 'Owner Tenant', email: `tenant-${token}@example.com` } }),
    db.tenant.create({ data: { userId: foreign, name: 'Foreign Tenant', email: `foreign-tenant-${token}@example.com` } }),
  ])
  const [ownerUnit, foreignUnit] = await Promise.all([
    db.unit.create({ data: { propertyProfileId: ownerProperty.id, unitLabel: 'A' } }),
    db.unit.create({ data: { propertyProfileId: foreignProperty.id, unitLabel: 'B' } }),
  ])
  const lease = (unitId: string, tenantId: string) => db.lease.create({
    data: { unitId, tenantId, startDate: new Date('2026-01-01'), endDate: new Date('2026-12-31'), monthlyRent: '1000.00' },
  })
  const [ownerLease, foreignLease] = await Promise.all([
    lease(ownerUnit.id, ownerTenant.id), lease(foreignUnit.id, foreignTenant.id),
  ])
  const applicant = (userId: string, propertyProfileId: string, name: string, email: string) => db.applicant.create({
    data: { userId, propertyProfileId, name, email },
  })
  const [ownerApplicant, foreignApplicant] = await Promise.all([
    applicant(owner, ownerProperty.id, 'Owner Applicant', `applicant-${token}@example.com`),
    applicant(foreign, foreignProperty.id, 'Foreign Applicant', `foreign-applicant-${token}@example.com`),
  ])

  const invoice = async (data: {
    number: string
    status?: InvoiceStatusValue
    clientProfileId?: string
    leaseId?: string
    tenantId?: string
    applicantId?: string
    dueDate?: string
    currency?: string
    lines?: { qty: string; price: string; forgiven?: boolean }[]
    payments?: { amount: string; voided?: boolean }[]
  }) => {
    const row = await db.invoice.create({ data: {
      invoiceNumber: data.number,
      status: data.status ?? 'SENT',
      issueDate: new Date('2026-10-01T00:00:00Z'),
      dueDate: new Date(`${data.dueDate ?? '2026-10-31'}T00:00:00Z`),
      currency: data.currency ?? 'EUR',
      clientProfileId: data.clientProfileId ?? null,
      leaseId: data.leaseId ?? null,
      tenantId: data.tenantId ?? null,
      applicantId: data.applicantId ?? null,
    } })
    const lineItems = await Promise.all((data.lines ?? [{ qty: '1', price: '100' }]).map((line, index) =>
      db.invoiceLineItem.create({ data: {
        invoiceId: row.id, description: `Sensitive line ${index}`, quantity: line.qty, unitPrice: line.price,
        forgivenAt: line.forgiven ? new Date('2026-10-02T00:00:00Z') : null,
      } })))
    if (data.payments?.length) {
      await db.invoicePayment.createMany({ data: data.payments.map(payment => ({
        invoiceId: row.id, amount: payment.amount, paidDate: new Date('2026-10-20T00:00:00Z'),
        voidedAt: payment.voided ? new Date('2026-10-21T00:00:00Z') : null,
      })) })
    }
    return { ...row, lineItems }
  }

  const clientInvoice = await invoice({ number: `INV-CLIENT-${token}`, clientProfileId: ownerClient.id, lines: [{ qty: '10', price: '100' }], payments: [{ amount: '200' }] })
  const leaseInvoice = await invoice({ number: `INV-LEASE-${token}`, leaseId: ownerLease.id, status: 'PARTIAL', dueDate: '2026-11-30', lines: [{ qty: '2', price: '50' }], payments: [{ amount: '40' }] })
  const tenantInvoice = await invoice({ number: `INV-TENANT-${token}`, tenantId: ownerTenant.id, dueDate: '2026-11-01', lines: [{ qty: '5', price: '100' }] })
  const applicantInvoice = await invoice({ number: `INV-APPLICANT-${token}`, applicantId: ownerApplicant.id, status: 'DRAFT', dueDate: '2026-11-01', lines: [{ qty: '3', price: '100' }] })
  const voidInvoice = await invoice({ number: `INV-VOID-${token}`, clientProfileId: ownerClient.id, status: 'VOID', dueDate: '2026-11-01', lines: [{ qty: '1', price: '100' }] })
  const forgivenInvoice = await invoice({ number: `INV-FORGIVEN-${token}`, clientProfileId: ownerClient.id, dueDate: '2026-11-30', lines: [{ qty: '1', price: '100', forgiven: true }, { qty: '1', price: '50' }], payments: [{ amount: '30', voided: true }, { amount: '20' }] })
  // Each conflicts on a second present ownership path, so strict ownership must exclude it.
  const conflictTenant = await invoice({ number: `INV-CONFLICT-T-${token}`, clientProfileId: ownerClient.id, tenantId: foreignTenant.id })
  const conflictLease = await invoice({ number: `INV-CONFLICT-L-${token}`, clientProfileId: ownerClient.id, leaseId: foreignLease.id })
  const conflictApplicant = await invoice({ number: `INV-CONFLICT-A-${token}`, clientProfileId: ownerClient.id, applicantId: foreignApplicant.id })
  const foreignInvoice = await invoice({ number: `INV-FOREIGN-${token}`, clientProfileId: foreignClient.id })
  const foreignReceiptInvoice = await invoice({ number: `INV-FOREIGN-RCPT-${token}`, clientProfileId: foreignClient.id, lines: [{ qty: '1', price: '10' }] })

  const vendor = (userId: string, name: string) => db.vendor.create({ data: { userId, name } })
  const [ownerVendor, foreignVendor] = await Promise.all([vendor(owner, 'Owner Vendor'), vendor(foreign, 'Foreign Vendor')])
  const workOrder = (data: { userId: string; workspaceId: string; vendorId: string | null; title: string }) =>
    db.workOrder.create({ data: { ...data, description: 'Sensitive description' } })
  const woOwner = await workOrder({ userId: owner, workspaceId: ownerProject.id, vendorId: ownerVendor.id, title: 'Sensitive title' })
  const woNoVendor = await workOrder({ userId: owner, workspaceId: ownerProject.id, vendorId: null, title: 'Sensitive title two' })
  const woForeignVendor = await workOrder({ userId: owner, workspaceId: ownerProject.id, vendorId: foreignVendor.id, title: 'Foreign vendor order' })
  const woForeignWorkspace = await workOrder({ userId: owner, workspaceId: foreignProject.id, vendorId: ownerVendor.id, title: 'Foreign workspace order' })
  const woForeign = await workOrder({ userId: foreign, workspaceId: foreignProject.id, vendorId: foreignVendor.id, title: 'Foreign order' })

  const bill = (data: {
    userId: string; workOrderId: string | null; workspaceId?: string | null; source?: 'WORK_ORDER' | 'MANUAL' | 'EMAIL'
    vendorId: string; number: string; amount: string; issueDate: string
    dueDate: string | null; status?: BillStatusValue; paidDate?: string; transactionId?: string
  }) => db.bill.create({ data: {
    userId: data.userId, workOrderId: data.workOrderId, workspaceId: data.workspaceId ?? null,
    source: data.source ?? (data.workOrderId ? 'WORK_ORDER' : 'MANUAL'),
    vendorId: data.vendorId, billNumber: data.number, amount: data.amount,
    issueDate: new Date(`${data.issueDate}T00:00:00Z`),
    dueDate: data.dueDate ? new Date(`${data.dueDate}T00:00:00Z`) : null,
    status: data.status ?? 'RECEIVED',
    paidDate: data.paidDate ? new Date(`${data.paidDate}T00:00:00Z`) : null,
    transactionId: data.transactionId ?? null,
  } })
  const billOpen = await bill({ userId: owner, workOrderId: woOwner.id, workspaceId: ownerProject.id, vendorId: ownerVendor.id, number: `B-OPEN-${token}`, amount: '480.00', issueDate: '2026-11-02', dueDate: '2026-11-10', transactionId: txOwnerId })
  const billPaid = await bill({ userId: owner, workOrderId: woOwner.id, workspaceId: ownerProject.id, vendorId: ownerVendor.id, number: `B-PAID-${token}`, amount: '50.00', issueDate: '2026-11-01', dueDate: '2026-11-01', status: 'PAID', paidDate: '2026-11-02', transactionId: txForeignId })
  const billNoTx = await bill({ userId: owner, workOrderId: woOwner.id, workspaceId: ownerProject.id, vendorId: ownerVendor.id, number: `B-NOTX-${token}`, amount: '20.00', issueDate: '2026-11-03', dueDate: '2026-12-01', status: 'APPROVED' })
  const billForeignVendor = await bill({ userId: owner, workOrderId: woForeignVendor.id, workspaceId: ownerProject.id, vendorId: foreignVendor.id, number: `B-FV-${token}`, amount: '10.00', issueDate: '2026-11-01', dueDate: '2026-11-10' })
  const billForeignWorkspace = await bill({ userId: owner, workOrderId: woForeignWorkspace.id, workspaceId: foreignProject.id, vendorId: ownerVendor.id, number: `B-FW-${token}`, amount: '10.00', issueDate: '2026-11-01', dueDate: '2026-11-10' })
  const billDirect = await bill({ userId: owner, workOrderId: null, workspaceId: ownerProject.id, vendorId: ownerVendor.id, number: `B-DIRECT-${token}`, amount: '75.00', issueDate: '2026-11-05', dueDate: '2026-11-20' })
  const billDirectForeignWorkspace = await bill({ userId: owner, workOrderId: null, workspaceId: foreignProject.id, vendorId: ownerVendor.id, number: `B-DIRECT-FW-${token}`, amount: '10.00', issueDate: '2026-11-05', dueDate: '2026-11-20' })

  const receipt = (data: {
    userId: string; transactionId: string; workspaceId: string; status: 'PROCESSING' | 'READY'
    hash: string; sizeKb: number; mimeType: string; ocr?: string
  }) => db.receipt.create({ data: {
    userId: data.userId, transactionId: data.transactionId, workspaceId: data.workspaceId, status: data.status,
    originalHash: data.hash, originalSizeKb: data.sizeKb, mimeType: data.mimeType, ocrMarkdown: data.ocr ?? null,
  } })
  const receiptOwner = await receipt({ userId: owner, transactionId: txOwnerId, workspaceId: ownerProject.id, status: 'READY', hash: `hash-owner-${token}`, sizeKb: 812, mimeType: 'image/jpeg', ocr: 'TOP SECRET OCR' })
  const receiptRedacted = await receipt({ userId: owner, transactionId: txForeignId, workspaceId: foreignProject.id, status: 'PROCESSING', hash: `hash-redacted-${token}`, sizeKb: 100, mimeType: 'application/pdf' })
  const receiptForeign = await receipt({ userId: foreign, transactionId: txForeignId, workspaceId: foreignProject.id, status: 'READY', hash: `hash-foreign-${token}`, sizeKb: 50, mimeType: 'image/png' })
  await db.invoiceLineItem.update({ where: { id: clientInvoice.lineItems[0].id }, data: { receiptId: receiptOwner.id } })
  await db.invoiceLineItem.update({ where: { id: foreignReceiptInvoice.lineItems[0].id }, data: { receiptId: receiptRedacted.id } })

  return {
    owner, foreign, txOwnerId, txForeignId, ownerProject, ownerPropertyProject, foreignProject,
    ownerClient, foreignClient, ownerTenant, foreignTenant, ownerApplicant, foreignApplicant,
    clientInvoice, leaseInvoice, tenantInvoice, applicantInvoice, voidInvoice, forgivenInvoice,
    conflictTenant, conflictLease, conflictApplicant, foreignInvoice,
    ownerVendor, foreignVendor, woOwner, woNoVendor, woForeignVendor, woForeignWorkspace, woForeign,
    billOpen, billPaid, billNoTx, billForeignVendor, billForeignWorkspace, billDirect, billDirectForeignWorkspace,
    receiptOwner, receiptRedacted, receiptForeign,
  }
}

let f: Awaited<ReturnType<typeof seed>>
beforeEach(async () => { f = await seed() })
afterAll(() => db.$disconnect())

it('lists only strictly owned invoices with app-consistent money, party and overdue state', async () => {
  const result = await listInvoices(f.owner, invoiceListSchema.parse({ asOf: '2026-11-27' }))
  const ids = result.items.map(item => item.id)
  expect(ids.sort()).toEqual([
    f.clientInvoice.id, f.leaseInvoice.id, f.tenantInvoice.id, f.applicantInvoice.id,
    f.voidInvoice.id, f.forgivenInvoice.id,
  ].sort())
  const byId = new Map(result.items.map(item => [item.id, item]))

  expect(byId.get(f.clientInvoice.id)).toMatchObject({
    total: '1000.00', paid: '200.00', outstanding: '800.00', overdue: true,
    party: { type: 'client', id: f.ownerClient.id, name: 'Acme Ltd' }, projectId: f.ownerProject.id,
  })
  expect(byId.get(f.leaseInvoice.id)).toMatchObject({
    total: '100.00', paid: '40.00', outstanding: '60.00', overdue: false,
    party: { type: 'tenant', id: f.ownerTenant.id, name: 'Owner Tenant' }, projectId: f.ownerPropertyProject.id,
  })
  expect(byId.get(f.tenantInvoice.id)).toMatchObject({
    outstanding: '500.00', overdue: true, party: { type: 'tenant', name: 'Owner Tenant' }, projectId: null,
  })
  expect(byId.get(f.applicantInvoice.id)).toMatchObject({
    outstanding: '300.00', overdue: false, party: { type: 'applicant', name: 'Owner Applicant' },
  })
  expect(byId.get(f.voidInvoice.id)).toMatchObject({ outstanding: '0.00', overdue: false, total: '100.00', paid: '0.00' })
  expect(byId.get(f.forgivenInvoice.id)).toMatchObject({ total: '50.00', paid: '20.00', outstanding: '30.00' })

  const json = JSON.stringify(result)
  for (const forbidden of [
    'Foreign Tenant', 'Foreign Applicant', 'Foreign Co', 'Sensitive', 'jane@example.com',
    'lineItems', 'payments', 'notes', 'sentTo',
  ]) expect(json).not.toContain(forbidden)
})

it('rejects foreign filter targets and invalid date bounds before returning rows', async () => {
  await expect(listInvoices(f.owner, invoiceListSchema.parse({ projectId: f.foreignProject.id })))
    .rejects.toThrow('Record not found.')
  await expect(listInvoices(f.owner, invoiceListSchema.parse({ dueFrom: '2026-11-30', dueTo: '2026-11-01' })))
    .rejects.toThrow('dueFrom must be on or before dueTo.')
  await expect(listInvoices(f.owner, invoiceListSchema.parse({ dueFrom: '2025-01-01', dueTo: '2026-01-02' })))
    .rejects.toThrow('The date range must be at most 366 days.')
  await expect(listBills(f.owner, billListSchema.parse({ vendorId: f.foreignVendor.id })))
    .rejects.toThrow('Record not found.')
  await expect(listBills(f.owner, billListSchema.parse({ workOrderId: f.woForeign.id })))
    .rejects.toThrow('Record not found.')
  await expect(listWorkOrders(f.owner, workOrderListSchema.parse({ projectId: f.foreignProject.id })))
    .rejects.toThrow('Record not found.')

  const filtered = await listInvoices(f.owner, invoiceListSchema.parse({ projectId: f.ownerProject.id, asOf: '2026-11-27' }))
  expect(filtered.items.map(item => item.id).sort()).toEqual([
    f.clientInvoice.id, f.voidInvoice.id, f.forgivenInvoice.id,
  ].sort())
})

it('lists only bills whose work order, project and vendor are owned, and applies overdueOnly correctly', async () => {
  const all = await listBills(f.owner, billListSchema.parse({ asOf: '2026-11-27' }))
  expect(all.items.map(item => item.id).sort()).toEqual([
    f.billOpen.id, f.billPaid.id, f.billNoTx.id, f.billDirect.id,
  ].sort())
  const byId = new Map(all.items.map(item => [item.id, item]))
  expect(byId.get(f.billOpen.id)).toMatchObject({
    amount: '480.00', currency: null, currencyKnown: false, overdue: true, source: 'WORK_ORDER',
    vendorName: 'Owner Vendor', transaction: { state: 'owned', id: f.txOwnerId },
  })
  expect(byId.get(f.billPaid.id)).toMatchObject({
    overdue: false, transaction: { state: 'unavailable', id: null },
  })
  expect(byId.get(f.billNoTx.id)).toMatchObject({ overdue: false, transaction: { state: 'none', id: null } })
  expect(byId.get(f.billDirect.id)).toMatchObject({
    amount: '75.00', source: 'MANUAL', workOrderId: null, projectId: f.ownerProject.id,
    vendorId: f.ownerVendor.id, overdue: true, transaction: { state: 'none', id: null },
  })
  expect(all.items.map(item => item.id)).not.toContain(f.billForeignVendor.id)
  expect(all.items.map(item => item.id)).not.toContain(f.billForeignWorkspace.id)
  expect(all.items.map(item => item.id)).not.toContain(f.billDirectForeignWorkspace.id)
  expect(all.warnings).toEqual(['Bill currency is not recorded; amounts are unaggregated.'])

  // Real SQL regression: open, past-due bills only. Previously this predicate was inverted.
  const overdue = await listBills(f.owner, billListSchema.parse({ asOf: '2026-11-27', overdueOnly: true }))
  expect(overdue.items.map(item => item.id)).toEqual([f.billOpen.id, f.billDirect.id])

  const paid = await listBills(f.owner, billListSchema.parse({ asOf: '2026-11-27', paid: true }))
  expect(paid.items.map(item => item.id)).toEqual([f.billPaid.id])
})

it('creates a direct bill only for an owned vendor and project, and refuses foreign targets', async () => {
  const created = await createDirectBill(f.owner, createDirectBillSchema.parse({
    vendorId: f.ownerVendor.id, projectId: f.ownerProject.id,
    billNumber: 'B-CREATED-1', amount: '123.45', issueDate: '2026-11-21', dueDate: '2026-12-05',
  }))
  expect(created).toMatchObject({
    status: 'RECEIVED', source: 'MANUAL', workOrderId: null, projectId: f.ownerProject.id,
    vendorId: f.ownerVendor.id, amount: '123.45', issueDate: '2026-11-21', dueDate: '2026-12-05', paidDate: null,
  })

  await expect(createDirectBill(f.owner, createDirectBillSchema.parse({
    vendorId: f.foreignVendor.id, projectId: f.ownerProject.id, amount: '10.00', issueDate: '2026-11-21',
  }))).rejects.toThrow('Record not found.')
  await expect(createDirectBill(f.owner, createDirectBillSchema.parse({
    vendorId: f.ownerVendor.id, projectId: f.foreignProject.id, amount: '10.00', issueDate: '2026-11-21',
  }))).rejects.toThrow('Record not found.')
  await expect(createDirectBill(f.owner, createDirectBillSchema.parse({
    vendorId: f.ownerVendor.id, projectId: f.ownerProject.id, amount: '0.00', issueDate: '2026-11-21',
  }))).rejects.toThrow('Bill amount must be positive.')

  const updated = await updateDirectBill(f.owner, created.id, updateDirectBillSchema.parse({ status: 'APPROVED', notes: 'checked' }))
  expect(updated).toMatchObject({ id: created.id, status: 'APPROVED', notes: 'checked' })
  await expect(updateDirectBill(f.foreign, created.id, updateDirectBillSchema.parse({ status: 'VOID' })))
    .rejects.toThrow('Record not found.')
  await expect(deleteDirectBill(f.foreign, created.id)).rejects.toThrow('Record not found.')
  await expect(deleteDirectBill(f.owner, created.id)).resolves.toMatchObject({ id: created.id, deleted: true })
})

it('lists only work orders with an owned project and an owned-or-null vendor, without free text', async () => {
  const result = await listWorkOrders(f.owner, workOrderListSchema.parse({}))
  expect(result.items.map(item => item.id).sort()).toEqual([f.woOwner.id, f.woNoVendor.id].sort())
  const byId = new Map(result.items.map(item => [item.id, item]))
  expect(byId.get(f.woOwner.id)).toMatchObject({
    projectId: f.ownerProject.id, vendorId: f.ownerVendor.id, vendorName: 'Owner Vendor',
    currency: null, currencyKnown: false,
  })
  expect(byId.get(f.woNoVendor.id)).toMatchObject({ vendorId: null, vendorName: null })
  expect(result.items.map(item => item.id)).not.toContain(f.woForeignVendor.id)
  expect(result.items.map(item => item.id)).not.toContain(f.woForeignWorkspace.id)
  const json = JSON.stringify(result)
  expect(json).not.toContain('Sensitive title')
  expect(json).not.toContain('Sensitive description')
  expect(result.warnings).toEqual(['Work-order currency is not recorded; amounts are unaggregated.'])
})

it('lists owned receipt metadata, resolves OCR presence, and redacts foreign links', async () => {
  const result = await listReceipts(f.owner, receiptListSchema.parse({}))
  expect(result.items.map(item => item.id).sort()).toEqual([f.receiptOwner.id, f.receiptRedacted.id].sort())
  const byId = new Map(result.items.map(item => [item.id, item]))
  expect(byId.get(f.receiptOwner.id)).toMatchObject({
    sizeKb: 812, mimeType: 'image/jpeg', ocrPresent: true,
    transaction: { state: 'owned', id: f.txOwnerId },
    invoice: { state: 'owned', id: f.clientInvoice.id },
    projectId: f.ownerProject.id,
  })
  expect(byId.get(f.receiptRedacted.id)).toMatchObject({
    ocrPresent: false, transaction: { state: 'unavailable', id: null },
    invoice: { state: 'unavailable', id: null }, projectId: null,
  })
  expect(result.items.map(item => item.id)).not.toContain(f.receiptForeign.id)

  const json = JSON.stringify(result)
  for (const forbidden of ['TOP SECRET', 'originalHash', 'hash-owner', 'ocrMarkdown', 'extractedData', 'thumbnailUrl']) {
    expect(json).not.toContain(forbidden)
  }

  const withOcr = await listReceipts(f.owner, receiptListSchema.parse({ hasOcr: true }))
  expect(withOcr.items.map(item => item.id)).toEqual([f.receiptOwner.id])
})
