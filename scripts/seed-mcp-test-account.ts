/**
 * Seed a disposable, two-tenant Backoffice database for live MCP testing.
 *
 *   MCP_SEED_DATABASE_URL='postgresql://user@127.0.0.1:5432/backoffice_mcp_test' \
 *     pnpm seed:mcp-test
 *
 * The guard only accepts a loopback PostgreSQL URL with an explicit port and a
 * database name ending in `_test`. It never touches a configured production
 * DATABASE_URL. Each run adds a new random tenant pair; drop the database when
 * finished.
 */
import { randomUUID } from 'node:crypto'
import { PrismaPg } from '@prisma/adapter-pg'
import { PrismaClient } from '../src/generated/prisma/client'

const message = 'Set MCP_SEED_DATABASE_URL to a disposable loopback PostgreSQL URL with an explicit port and a database name ending in _test (no URL options).'
const raw = process.env.MCP_SEED_DATABASE_URL
let url: URL
try {
  url = new URL(raw ?? '')
} catch {
  throw new Error(message)
}
if (!['postgresql:', 'postgres:'].includes(url.protocol) || !['127.0.0.1', '[::1]'].includes(url.hostname)
  || !url.port || !url.username || !/^\/[a-z][a-z0-9_]*_test$/.test(url.pathname) || url.search || url.hash) {
  throw new Error(message)
}

const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: raw }) })
const token = randomUUID().replaceAll('-', '').slice(0, 12)
const owner = process.env.MCP_TEST_OWNER_USER_ID ?? `mcp-owner-${token}`
const foreign = process.env.MCP_TEST_FOREIGN_USER_ID ?? `mcp-foreign-${token}`
const day = (value: string) => new Date(`${value}T00:00:00Z`)

async function main() {
  const institution = await db.institutionSchema.create({
    data: { name: `MCP test ${token}`, country: 'US', csvMapping: {} },
  })
  const account = (userId: string, name: string) => db.account.create({
    data: { userId, name, currency: 'USD', type: 'CHECKING', institutionSchemaId: institution.id },
  })
  const [ownerAccount, foreignAccount] = await Promise.all([
    account(owner, 'Owner checking'), account(foreign, 'Foreign checking'),
  ])
  await db.transaction.createMany({ data: [
    {
      id: `tx-owner-${token}`, accountId: ownerAccount.id, date: day('2026-11-01'), amount: '-42.50',
      description: 'Owner coffee 50%', tags: ['mcp'], rawData: {}, duplicateHash: `owner-${token}`,
    },
    {
      id: `tx-foreign-${token}`, accountId: foreignAccount.id, date: day('2026-11-01'), amount: '-99.00',
      description: 'Foreign secret', tags: [], rawData: {}, duplicateHash: `foreign-${token}`,
    },
  ] })

  const workspace = (userId: string, name: string, type: 'CLIENT' | 'PROPERTY', slug: string) =>
    db.workspace.create({ data: { userId, name, slug, type } })
  const [ownerClientProject, ownerPropertyProject, foreignClientProject] = await Promise.all([
    workspace(owner, 'Owner client', 'CLIENT', `owner-client-${token}`),
    workspace(owner, 'Owner property', 'PROPERTY', `owner-property-${token}`),
    workspace(foreign, 'Foreign client', 'CLIENT', `foreign-client-${token}`),
  ])
  const [ownerClientProfile, foreignClientProfile] = await Promise.all([
    db.clientProfile.create({ data: {
      workspaceId: ownerClientProject.id, company: 'Owner Client Ltd', contactName: 'Private Contact',
      email: `owner-${token}@example.com`, phone: '555-0100',
    } }),
    db.clientProfile.create({ data: { workspaceId: foreignClientProject.id, company: 'Foreign Client Ltd' } }),
  ])
  const ownerPropertyProfile = await db.propertyProfile.create({
    data: { workspaceId: ownerPropertyProject.id, address: '1 Owner Street' },
  })
  const ownerTenant = await db.tenant.create({ data: { userId: owner, name: 'Owner Tenant', email: `tenant-${token}@example.com` } })
  const ownerUnit = await db.unit.create({ data: { propertyProfileId: ownerPropertyProfile.id, unitLabel: 'A' } })
  const ownerLease = await db.lease.create({ data: {
    unitId: ownerUnit.id, tenantId: ownerTenant.id, startDate: day('2026-01-01'), endDate: day('2026-12-31'),
    monthlyRent: '1200.00',
  } })

  const ownerVendor = await db.vendor.create({ data: { userId: owner, name: 'Owner Vendor' } })
  const ownerWorkOrder = await db.workOrder.create({ data: {
    userId: owner, workspaceId: ownerPropertyProject.id, vendorId: ownerVendor.id,
    title: 'Owner work order', description: 'Private scope', agreedCost: '300.00',
    status: 'ASSIGNED', scheduledDate: day('2026-11-10'),
  } })
  const ownerBill = await db.bill.create({ data: {
    userId: owner, workOrderId: ownerWorkOrder.id, workspaceId: ownerPropertyProject.id,
    vendorId: ownerVendor.id, billNumber: `BILL-${token}`,
    amount: '300.00', issueDate: day('2026-11-11'), dueDate: day('2026-11-25'), status: 'RECEIVED',
  } })
  const ownerInvoice = await db.invoice.create({ data: {
    invoiceNumber: `INV-${token}`, status: 'SENT', issueDate: day('2026-10-01'),
    dueDate: day('2026-10-31'), currency: 'USD', clientProfileId: ownerClientProfile.id,
  } })
  await db.invoiceLineItem.create({ data: {
    invoiceId: ownerInvoice.id, description: 'Owner services', quantity: '10.000', unitPrice: '100.00',
  } })
  await db.invoicePayment.create({ data: { invoiceId: ownerInvoice.id, amount: '200.00', paidDate: day('2026-10-15') } })
  const leaseInvoice = await db.invoice.create({ data: {
    invoiceNumber: `RENT-${token}`, status: 'SENT', issueDate: day('2026-11-01'),
    dueDate: day('2026-11-05'), currency: 'USD', leaseId: ownerLease.id,
  } })
  await db.invoiceLineItem.create({ data: {
    invoiceId: leaseInvoice.id, description: 'November rent', quantity: '1.000', unitPrice: '1200.00',
  } })
  await db.receipt.create({ data: {
    userId: owner, transactionId: `tx-owner-${token}`, workspaceId: ownerClientProject.id,
    status: 'READY', originalHash: `hash-${token}`, originalSizeKb: 640, mimeType: 'image/jpeg',
    ocrMarkdown: 'PRIVATE OCR TEXT',
  } })

  const ownerJob = await db.job.create({ data: {
    clientProfileId: ownerClientProfile.id, name: 'Owner job', description: 'Private job description',
    status: 'ACTIVE', budgetAmount: '5000.00', startDate: day('2026-01-05'), endDate: day('2026-06-30'),
    billingType: 'HOURLY', defaultRate: '95.00',
  } })
  await db.timeEntry.createMany({ data: [
    {
      userId: owner, workspaceId: ownerClientProject.id, jobId: ownerJob.id, date: day('2026-11-20'),
      minutes: 90, description: 'Owner design review', billable: true, rate: '95.00',
    },
    {
      userId: owner, workspaceId: ownerClientProject.id, jobId: null, date: day('2026-11-21'),
      minutes: 30, description: 'Owner admin', billable: false, rate: null,
    },
  ] })
  const ownerQuote = await db.quote.create({ data: {
    jobId: ownerJob.id, clientProfileId: ownerClientProfile.id, quoteNumber: `Q-${token}`,
    title: 'Owner quote', status: 'SENT', version: 2, currency: 'USD', validUntil: day('2026-12-15'),
    totalQuoted: '5000.00', totalCost: '2500.00', sentAt: day('2026-11-01'), notes: 'Private notes',
    terms: 'Private terms',
  } })
  const section = await db.quoteSection.create({ data: { quoteId: ownerQuote.id, name: 'Discovery', sortOrder: 0 } })
  await db.quoteLineItem.create({ data: {
    sectionId: section.id, description: 'Workshop', quantity: '2.000', unit: 'day', unitPrice: '1000.00',
    costRate: '400.00', internalNotes: 'Private partner rate', riskLevel: 'low', marginPercent: '60.00',
    priceManual: true, tags: ['design'], sortOrder: 0,
  } })

  // A foreign row in every domain proves the owner-scoped queries exclude it.
  const foreignJob = await db.job.create({ data: {
    clientProfileId: foreignClientProfile.id, name: 'Foreign job', description: 'Foreign secret',
  } })
  await db.timeEntry.create({ data: {
    userId: foreign, workspaceId: foreignClientProject.id, jobId: foreignJob.id, date: day('2026-11-20'),
    minutes: 60, description: 'Foreign time', billable: true, rate: '150.00',
  } })
  await db.quote.create({ data: {
    jobId: foreignJob.id, clientProfileId: foreignClientProfile.id, quoteNumber: `QF-${token}`,
    title: 'Foreign quote', currency: 'USD', totalQuoted: '999.00',
  } })

  console.log(JSON.stringify({
    owner, foreign,
    accounts: { owner: ownerAccount.id, foreign: foreignAccount.id },
    projects: { client: ownerClientProject.id, property: ownerPropertyProject.id, foreign: foreignClientProject.id },
    invoices: { client: ownerInvoice.id, rent: leaseInvoice.id },
    bills: { owner: ownerBill.id }, workOrders: { owner: ownerWorkOrder.id },
    jobs: { owner: ownerJob.id, foreign: foreignJob.id }, quotes: { owner: ownerQuote.id },
    note: 'Disposable MCP test data. Drop the database after the run.',
  }, null, 2))
}

main()
  .catch(cause => { console.error(cause); process.exitCode = 1 })
  .finally(() => db.$disconnect())
