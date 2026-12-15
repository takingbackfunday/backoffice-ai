import { randomUUID } from 'node:crypto'
import { PrismaPg } from '@prisma/adapter-pg'
import { PrismaClient } from '@/generated/prisma/client'
import type { BusinessType } from '@/lib/business-type'

// Only imported by the guarded vitest.splits-postgres suite.
export const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.SPLITS_TEST_DATABASE_URL! }) })

export async function owner(businessType: BusinessType = 'property') {
  const userId = randomUUID()
  await db.userPreference.create({ data: { userId, businessType } })
  const bank = await db.institutionSchema.create({ data: { name: userId, country: 'US', csvMapping: {} } })
  const account = (name: string, currency = 'USD') => db.account.create({
    data: { userId, name, currency, type: 'CHECKING', institutionSchemaId: bank.id },
  })
  const checking = await account('Checking')
  const scope = { accountIds: [checking.id], periodStart: '2026-12-01', periodEnd: '2026-12-31', periodLabel: 'December 2026' }
  const review = await db.financialReview.create({ data: { userId, ...scope,
    periodStart: new Date(scope.periodStart), periodEnd: new Date(scope.periodEnd) } })
  const base = { accountId: checking.id, date: new Date(scope.periodStart), rawData: {}, description: 'Security deposit', amount: '1200.00' }
  const lock = (date = scope.periodEnd) => db.periodLock.create({ data: {
    userId, lockedThroughDate: new Date(date), reason: 'Fixture', source: 'SETTINGS',
  } })
  return { userId, checking, scope, reviewId: review.id, account, base, lock }
}

export async function property(userId: string, name: string) {
  const project = await db.workspace.create({ data: { userId, type: 'PROPERTY', name, slug: name.toLowerCase() } })
  const profile = await db.propertyProfile.create({ data: { workspaceId: project.id, address: name } })
  const unit = await db.unit.create({ data: { propertyProfileId: profile.id, unitLabel: 'Apartment 2' } })
  const tenant = await db.tenant.create({ data: { userId, name: 'Renter', email: `${randomUUID()}@example.org` } })
  const lease = await db.lease.create({ data: { tenantId: tenant.id, unitId: unit.id, startDate: new Date('2026-01-01'),
    endDate: new Date('2026-12-31'), monthlyRent: '1200.00', status: 'ACTIVE' } })
  const invoice = await db.invoice.create({ data: {
    leaseId: lease.id, tenantId: tenant.id, invoiceNumber: `RENT-${randomUUID()}`, status: 'SENT',
    issueDate: new Date('2026-11-25'), dueDate: new Date('2026-12-01'), period: '2026-12',
    lineItems: { create: { description: 'Rent', chargeType: 'RENT', quantity: 1, unitPrice: '1200.00' } },
  } })
  return { project, profile, unit, lease, invoice }
}

export async function rental() {
  const person = await owner()
  const oak = await property(person.userId, 'Oak')
  const row = await db.transaction.create({ data: { ...person.base, workspaceId: oak.project.id, duplicateHash: randomUUID() } })
  return { ...person, ...oak, row }
}
