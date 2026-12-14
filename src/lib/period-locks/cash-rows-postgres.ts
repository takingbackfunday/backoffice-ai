/**
 * Stage A M3 — cash-row mutual exclusion and Invoice/InvoicePayment period locks.
 * Disposable Postgres suite (run via `pnpm test:splits-postgres`): applies the
 * idempotent docs/sql/period-lock-guard.sql triggers itself after db push.
 */
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { PrismaPg } from '@prisma/adapter-pg'
import pg from 'pg'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { PrismaClient } from '@/generated/prisma/client'
import { depositService } from '@/lib/deposits/service'
import { recalcInvoiceStatus } from '@/lib/invoice-status'
import { assertCashRowUnlinked } from '@/lib/cash-row-exclusivity'

const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.SPLITS_TEST_DATABASE_URL! }) })

beforeAll(async () => {
  const client = new pg.Client({ connectionString: process.env.SPLITS_TEST_DATABASE_URL! })
  await client.connect()
  try {
    await client.query(readFileSync(new URL('../../../docs/sql/period-lock-guard.sql', import.meta.url), 'utf8'))
  } finally {
    await client.end()
  }
})

async function seed() {
  const token = randomUUID()
  const userId = `cash-rows-owner-${token}`
  const institution = await db.institutionSchema.create({ data: { name: `Cash rows bank ${token}`, country: 'US', csvMapping: {} } })
  const account = await db.account.create({
    data: { userId, name: 'Checking', type: 'CHECKING', currency: 'USD', institutionSchemaId: institution.id },
  })
  const property = await db.workspace.create({
    data: { userId, name: `Property ${token}`, slug: `property-${token}`, type: 'PROPERTY' },
  })
  const propertyProfile = await db.propertyProfile.create({ data: { workspaceId: property.id, address: '1 Fixture St' } })
  const unit = await db.unit.create({ data: { propertyProfileId: propertyProfile.id, unitLabel: 'A' } })
  const tenant = await db.tenant.create({ data: { userId, name: 'Fixture Tenant', email: `tenant-${token}@example.com` } })
  const lease = await db.lease.create({
    data: {
      unitId: unit.id,
      tenantId: tenant.id,
      status: 'ACTIVE',
      startDate: new Date('2025-01-01T00:00:00Z'),
      endDate: new Date('2026-12-31T00:00:00Z'),
      monthlyRent: '100.00',
      currency: 'USD',
    },
  })
  return { token, userId, account, property, propertyProfile, unit, tenant, lease }
}

async function createInvoice(f: Awaited<ReturnType<typeof seed>>, issueDate: string, dueDate: string, status: 'SENT' | 'DRAFT' = 'SENT') {
  return db.invoice.create({
    data: {
      leaseId: f.lease.id,
      tenantId: f.tenant.id,
      invoiceNumber: `INV-${randomUUID()}`,
      status,
      issueDate: new Date(`${issueDate}T00:00:00Z`),
      dueDate: new Date(`${dueDate}T00:00:00Z`),
      currency: 'USD',
      lineItems: { create: [{ description: 'Rent', quantity: 1, unitPrice: '100.00' }] },
    },
  })
}

async function createCashTx(f: Awaited<ReturnType<typeof seed>>, date: string) {
  return db.transaction.create({
    data: {
      accountId: f.account.id,
      workspaceId: f.property.id,
      date: new Date(`${date}T00:00:00Z`),
      amount: '100.00',
      description: 'Tenant payment',
      duplicateHash: `dup-${randomUUID()}`,
      rawData: {},
    },
  })
}

async function lockThrough(userId: string, date: string) {
  await db.periodLock.create({
    data: { userId, lockedThroughDate: new Date(`${date}T00:00:00Z`), reason: 'Fixture lock', source: 'SETTINGS' },
  })
}

let f: Awaited<ReturnType<typeof seed>>
beforeEach(async () => {
  f = await seed()
  vi.stubEnv('DEPOSIT_LIFECYCLE_ENABLED', '1')
})
afterEach(() => vi.unstubAllEnvs())
afterAll(async () => {
  await db.$disconnect()
})

describe('InvoicePayment period locks (T29)', () => {
  it('refuses an InvoicePayment paid inside a locked period', async () => {
    const invoice = await createInvoice(f, '2025-12-01', '2025-12-15')
    await lockThrough(f.userId, '2025-12-31')
    const err = await db.invoicePayment.create({
      data: { invoiceId: invoice.id, amount: '100.00', paidDate: new Date('2025-12-20T00:00:00Z') },
    }).catch((error: unknown) => error)
    expect(String((err as Error)?.message)).toContain('PERIOD_LOCKED:2025-12-20')
    expect(await db.invoicePayment.count({ where: { invoiceId: invoice.id } })).toBe(0)
  })

  it('allows an open-period payment to update status on a locked-period invoice (no over-blocking)', async () => {
    const invoice = await createInvoice(f, '2025-12-01', '2025-12-15')
    await lockThrough(f.userId, '2025-12-31')

    // Payment in the open period (2026-01-10) is allowed.
    await db.invoicePayment.create({
      data: { invoiceId: invoice.id, amount: '100.00', paidDate: new Date('2026-01-10T00:00:00Z') },
    })

    // tx-aware recalc updates only status/updatedAt -> field-change exemption allows it.
    await db.$transaction(async tx => recalcInvoiceStatus(tx, invoice.id))
    expect((await db.invoice.findUniqueOrThrow({ where: { id: invoice.id } })).status).toBe('PAID')

    // Reminder/notes-only updates are also exempt from the lock.
    await db.invoice.update({
      where: { id: invoice.id },
      data: { notes: 'Reminder sent', reminderSentAt: new Date('2026-01-11T00:00:00Z') },
    })

    // Changing a lock-relevant date on the locked-period invoice is refused.
    const err = await db.invoice.update({
      where: { id: invoice.id },
      data: { dueDate: new Date('2025-12-20T00:00:00Z') },
    }).catch((error: unknown) => error)
    expect(String((err as Error)?.message)).toContain('PERIOD_LOCKED:2025-12-01')
  })

  it('allows notes-only edits on a locked InvoicePayment but refuses amount changes', async () => {
    const invoice = await createInvoice(f, '2026-02-01', '2026-02-15')
    const payment = await db.invoicePayment.create({
      data: { invoiceId: invoice.id, amount: '100.00', paidDate: new Date('2026-02-05T00:00:00Z') },
    })
    await lockThrough(f.userId, '2026-02-28')

    await db.invoicePayment.update({ where: { id: payment.id }, data: { notes: 'Receipt note' } })

    const err = await db.invoicePayment.update({
      where: { id: payment.id },
      data: { amount: '90.00' },
    }).catch((error: unknown) => error)
    expect(String((err as Error)?.message)).toContain('PERIOD_LOCKED:2026-02-05')
  })
})

describe('cash-row mutual exclusion (T06)', () => {
  it('refuses creating a deposit when the transaction is already linked to an InvoicePayment', async () => {
    const tx = await createCashTx(f, '2026-01-05')
    const invoice = await createInvoice(f, '2026-01-01', '2026-01-15')
    await db.invoicePayment.create({
      data: { invoiceId: invoice.id, amount: '100.00', paidDate: new Date('2026-01-05T00:00:00Z'), transactionId: tx.id },
    })

    await expect(depositService(db).create(f.userId, {
      kind: 'HELD', date: '2026-01-05', amount: '100.00', transactionId: tx.id, leaseId: f.lease.id, confirmedRefundable: true,
    })).rejects.toMatchObject({ status: 409, code: 'CASH_ROW_ALREADY_LINKED' })

    expect(await db.securityDepositEvent.count({ where: { transactionId: tx.id } })).toBe(0)
  })

  it('refuses creating a deposit when the transaction is already linked to a Bill', async () => {
    const tx = await createCashTx(f, '2026-01-05')
    const vendor = await db.vendor.create({ data: { userId: f.userId, name: 'Fixture Vendor' } })
    await db.bill.create({
      data: {
        userId: f.userId,
        workspaceId: f.property.id,
        vendorId: vendor.id,
        amount: '100.00',
        issueDate: new Date('2026-01-05T00:00:00Z'),
        transactionId: tx.id,
      },
    })

    await expect(depositService(db).create(f.userId, {
      kind: 'HELD', date: '2026-01-05', amount: '100.00', transactionId: tx.id, leaseId: f.lease.id, confirmedRefundable: true,
    })).rejects.toMatchObject({ status: 409, code: 'CASH_ROW_ALREADY_LINKED' })
    expect(await db.securityDepositEvent.count({ where: { transactionId: tx.id } })).toBe(0)
  })

  it('refuses a second SecurityDepositEvent on the same transaction', async () => {
    const tx = await createCashTx(f, '2026-01-05')
    await depositService(db).create(f.userId, {
      kind: 'HELD', date: '2026-01-05', amount: '100.00', transactionId: tx.id, leaseId: f.lease.id, confirmedRefundable: true,
    })
    await expect(depositService(db).create(f.userId, {
      kind: 'HELD', date: '2026-01-05', amount: '100.00', transactionId: tx.id, leaseId: f.lease.id, confirmedRefundable: true,
    })).rejects.toMatchObject({ status: 409, code: 'CASH_ROW_ALREADY_LINKED' })
    expect(await db.securityDepositEvent.count({ where: { transactionId: tx.id } })).toBe(1)
  })

  it('ignores voided InvoicePayment rows in the exclusivity check', async () => {
    const tx = await createCashTx(f, '2026-01-05')
    const invoice = await createInvoice(f, '2026-01-01', '2026-01-15')
    await db.invoicePayment.create({
      data: {
        invoiceId: invoice.id, amount: '100.00', paidDate: new Date('2026-01-05T00:00:00Z'),
        transactionId: tx.id, voidedAt: new Date('2026-01-06T00:00:00Z'),
      },
    })
    await expect(db.$transaction(t => assertCashRowUnlinked(t, tx.id))).resolves.toBeUndefined()
  })
})
