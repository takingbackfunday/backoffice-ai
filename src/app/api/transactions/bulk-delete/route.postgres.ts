/**
 * Bulk/single transaction deletion — disposable Postgres suite (SDD
 * bank-to-books Slice B / C2, §7).
 *
 * Only included by `vitest.bulk-delete-postgres.config.ts`, which validates
 * an explicit loopback URL with a `_test` database. Never point this at a
 * shared branch: the suite creates and deletes real rows. Run after
 * `prisma db push`; the suite then applies the idempotent docs/sql guards
 * itself (`period-lock-guard.sql`, `split-sum-guard.sql`).
 *
 * Covers the C2 gates against the real routes:
 *   * a linked middle row (Bill, and separately every other blocking record
 *     type) refuses the whole selection with `409 BULK_DELETE_BLOCKED` and
 *     zero rows deleted; inactive allocations / cancelled maintenance do
 *     not block;
 *   * voided invoice payments unlink cleanly and their transaction deletes;
 *   * a split/receipt attached after confirmation yields
 *     `409 CONFIRMATION_STALE` with fresh server-side counts;
 *   * clean deletes report the exact deleted count and unlinked receipts;
 *   * foreign/missing ids are indistinguishable `NOT_FOUND` blockers
 *     (bulk never 404s) and single-row DELETE parity is preserved;
 *   * two concurrent bulk deletes of the same rows delete exactly once
 *     (Serializable + one retry), never a 500 or a double delete.
 */

import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import pg from 'pg'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ userId: 'bulk-delete-unset' }))
vi.mock('@clerk/nextjs/server', () => ({
  auth: async () => ({ userId: state.userId, sessionClaims: undefined }),
  clerkClient: async () => ({ users: { getUser: async () => ({ publicMetadata: {} }) } }),
}))
vi.mock('@/lib/prisma', async () => {
  const { PrismaPg } = await import('@prisma/adapter-pg')
  const { PrismaClient } = await import('@/generated/prisma/client')
  return { prisma: new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.BULK_DELETE_TEST_DATABASE_URL! }) }) }
})

import { prisma as db } from '@/lib/prisma'
import { POST } from './route'
import { DELETE } from '../[id]/route'

const SQL_FILES = ['period-lock-guard.sql', 'split-sum-guard.sql']
const day = (value: string) => new Date(`${value}T00:00:00.000Z`)

beforeAll(async () => {
  const client = new pg.Client({ connectionString: process.env.BULK_DELETE_TEST_DATABASE_URL! })
  await client.connect()
  try {
    for (const file of SQL_FILES) {
      await client.query(readFileSync(new URL(`../../../../../docs/sql/${file}`, import.meta.url), 'utf8'))
    }
  } finally {
    await client.end()
  }
})
afterAll(() => db.$disconnect())

async function seed() {
  const token = randomUUID().replace(/-/g, '')
  const userId = `bulkdelete-${token}`
  const foreign = `bulkdelete-foreign-${token}`
  const institution = await db.institutionSchema.create({ data: { name: `Delete bank ${token}`, country: 'US', csvMapping: {} } })
  const account = await db.account.create({ data: { userId, institutionSchemaId: institution.id, name: 'Checking', type: 'CHECKING', currency: 'USD' } })
  const foreignAccount = await db.account.create({ data: { userId: foreign, institutionSchemaId: institution.id, name: 'Foreign', type: 'CHECKING', currency: 'USD' } })
  const project = await db.project.create({ data: { userId, name: 'Fixture property', slug: `bulkdelete-${token}`, type: 'PROPERTY' } })
  const profile = await db.propertyProfile.create({ data: { projectId: project.id, address: 'Fixture address' } })
  const unit = await db.unit.create({ data: { propertyProfileId: profile.id, unitLabel: 'Fixture unit' } })
  const tenant = await db.tenant.create({ data: { userId, name: 'Fixture tenant', email: `tenant-${token}@example.invalid` } })
  const lease = await db.lease.create({ data: {
    unitId: unit.id, tenantId: tenant.id, status: 'ACTIVE',
    startDate: day('2026-01-01'), endDate: day('2026-12-31'), monthlyRent: '100.00', securityDeposit: '100.00',
  } })
  const vendor = await db.vendor.create({ data: { userId, name: 'Fixture vendor' } })
  const close = await db.taxClose.create({ data: { userId, taxYear: 2026, accountIds: [account.id] } })
  const period = await db.statementPeriod.create({ data: {
    userId, closeId: close.id, accountId: account.id, period: '2026-01', currency: 'USD',
    openingBalance: '0.00', closingBalance: '0.00',
  } })
  const debt = await db.debt.create({ data: { userId, creditor: 'Fixture bank', kind: 'TERM_LOAN' } })
  // The period-lock guard resolves an Invoice owner via lease/tenant (or
  // client profile); a bare invoice is rejected ("Invoice owner could not
  // be resolved"), so link the lease and tenant, both owned by `userId`.
  const invoice = await db.invoice.create({ data: {
    invoiceNumber: `BD-${token}`, dueDate: day('2026-01-31'), leaseId: lease.id, tenantId: tenant.id,
  } })

  const makeTx = (suffix: string, data: {
    date?: string
    amount?: string
    accountId?: string
    withSplits?: boolean
  } = {}) => db.transaction.create({ data: {
    accountId: data.accountId ?? account.id,
    date: day(data.date ?? '2026-01-15'),
    amount: data.amount ?? '-10.00',
    description: `Entry ${suffix}`,
    duplicateHash: `bd-${token}-${suffix}`,
    rawData: {},
    ...(data.withSplits ? { splits: { create: [
      { userId, amount: '-60.00', sortOrder: 0 },
      { userId, amount: '-40.00', sortOrder: 1 },
    ] } } : {}),
  } })

  return { token, userId, foreign, account, foreignAccount, project, unit, lease, vendor, close, period, debt, invoice, makeTx }
}

let f: Awaited<ReturnType<typeof seed>>
beforeEach(async () => {
  f = await seed()
})

const bulkDelete = (body: unknown, userId = f.userId) => {
  state.userId = userId
  return POST(new Request('http://localhost/api/transactions/bulk-delete', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  }))
}

const singleDelete = (id: string, userId = f.userId) => {
  state.userId = userId
  return DELETE(new Request(`http://localhost/api/transactions/${id}`, { method: 'DELETE' }), {
    params: Promise.resolve({ id }),
  })
}

const exists = async (id: string) => Boolean(await db.transaction.findUnique({ where: { id }, select: { id: true } }))

describe('bulk delete against disposable Postgres', () => {
  it('deletes three clean rows with the exact count envelope', async () => {
    const [a, b, c] = await Promise.all([f.makeTx('a'), f.makeTx('b'), f.makeTx('c')])

    const response = await bulkDelete({ ids: [a.id, b.id, c.id] })
    const json = await response.json()

    expect(response.status).toBe(200)
    expect(json).toEqual({
      data: { deletedCount: 3, deletedIds: [a.id, b.id, c.id], unlinkedReceiptCount: 0 },
      error: null,
    })
    expect(await Promise.all([a, b, c].map(row => exists(row.id)))).toEqual([false, false, false])
  })

  it('refuses the whole selection when the middle row is linked to a bill', async () => {
    const [a, b, c] = await Promise.all([f.makeTx('a'), f.makeTx('b'), f.makeTx('c')])
    await db.bill.create({ data: {
      userId: f.userId, vendorId: f.vendor.id, source: 'MANUAL',
      amount: '-10.00', issueDate: day('2026-01-15'), transactionId: b.id,
    } })

    const response = await bulkDelete({ ids: [a.id, b.id, c.id], confirmCascade: { splitCount: 0, receiptCount: 0 } })
    const json = await response.json()

    expect(response.status).toBe(409)
    expect(json.meta).toEqual({ code: 'BULK_DELETE_BLOCKED' })
    expect(json.data.deletedCount).toBe(0)
    expect(json.data.blockers).toEqual([
      { id: b.id, code: 'LINKED_BILL', message: 'Linked to a bill. Unlink or correct the bill first.' },
    ])
    expect(await Promise.all([a, b, c].map(row => exists(row.id)))).toEqual([true, true, true])
  })

  it('rolls back with zero deletions and no voided-payment unlink when another row blocks', async () => {
    const voided = await f.makeTx('voided')
    const blocked = await f.makeTx('blocked')
    const payment = await db.invoicePayment.create({ data: {
      invoiceId: f.invoice.id, transactionId: voided.id, amount: '-10.00',
      paidDate: day('2026-01-15'), voidedAt: day('2026-01-16'),
    } })
    await db.bill.create({ data: {
      userId: f.userId, vendorId: f.vendor.id, source: 'MANUAL',
      amount: '-10.00', issueDate: day('2026-01-15'), transactionId: blocked.id,
    } })

    const response = await bulkDelete({ ids: [voided.id, blocked.id] })

    expect(response.status).toBe(409)
    expect(await exists(voided.id)).toBe(true)
    expect(await exists(blocked.id)).toBe(true)
    expect(await db.invoicePayment.findUniqueOrThrow({ where: { id: payment.id } })).toMatchObject({ transactionId: voided.id })
  })

  it('unlinks a voided invoice payment, drops its suggestions, and deletes its row', async () => {
    const row = await f.makeTx('voided')
    const payment = await db.invoicePayment.create({ data: {
      invoiceId: f.invoice.id, transactionId: row.id, amount: '-10.00',
      paidDate: day('2026-01-15'), voidedAt: day('2026-01-16'),
    } })
    await db.invoicePaymentSuggestion.create({ data: {
      userId: f.userId, transactionId: row.id, invoiceId: f.invoice.id,
      confidence: 'high', reasoning: 'fixture', status: 'PENDING',
    } })

    const response = await bulkDelete({ ids: [row.id] })

    expect(response.status).toBe(200)
    expect(await exists(row.id)).toBe(false)
    expect(await db.invoicePayment.findUniqueOrThrow({ where: { id: payment.id } })).toMatchObject({ transactionId: null })
    expect(await db.invoicePaymentSuggestion.count({ where: { transactionId: row.id } })).toBe(0)
  })

  it('blocks an active invoice payment but not its voided sibling', async () => {
    const active = await f.makeTx('active')
    await db.invoicePayment.create({ data: {
      invoiceId: f.invoice.id, transactionId: active.id, amount: '-10.00', paidDate: day('2026-01-15'),
    } })

    const response = await bulkDelete({ ids: [active.id] })
    const json = await response.json()

    expect(response.status).toBe(409)
    expect(json.data.blockers).toEqual([
      { id: active.id, code: 'LINKED_INVOICE_PAYMENT', message: 'Linked to an active invoice payment. Void the payment first.' },
    ])
    expect(await exists(active.id)).toBe(true)
  })

  it('blocks a security deposit event link', async () => {
    const row = await f.makeTx('deposit')
    await db.securityDepositEvent.create({ data: {
      userId: f.userId, leaseId: f.lease.id, projectId: f.project.id, kind: 'HELD',
      date: day('2026-01-15'), amount: '100.00', transactionId: row.id,
    } })

    const response = await bulkDelete({ ids: [row.id] })
    const json = await response.json()

    expect(response.status).toBe(409)
    expect(json.data.blockers).toEqual([
      { id: row.id, code: 'LINKED_DEPOSIT', message: 'Linked to a security deposit event.' },
    ])
    expect(await exists(row.id)).toBe(true)
  })

  it('blocks rows inside the locked period and allows later rows', async () => {
    const locked = await f.makeTx('locked', { date: '2026-01-10' })
    const open = await f.makeTx('open', { date: '2026-02-01' })
    await db.periodLock.create({ data: {
      userId: f.userId, lockedThroughDate: day('2026-01-31'), reason: 'Fixture lock', source: 'TEST',
    } })

    const blocked = await bulkDelete({ ids: [locked.id, open.id] })
    const blockedJson = await blocked.json()
    expect(blocked.status).toBe(409)
    expect(blockedJson.data.blockers).toEqual([expect.objectContaining({ id: locked.id, code: 'PERIOD_LOCKED', date: '2026-01-10' })])
    expect(await exists(locked.id)).toBe(true)
    expect(await exists(open.id)).toBe(true)

    const allowed = await bulkDelete({ ids: [open.id] })
    expect(allowed.status).toBe(200)
    expect(await exists(open.id)).toBe(false)
  })

  it('blocks both legs of a Tax Close movement match', async () => {
    const from = await f.makeTx('from')
    const to = await f.makeTx('to', { amount: '10.00' })
    await db.movementMatch.create({ data: {
      userId: f.userId, closeId: f.close.id, kind: 'TRANSFER',
      fromTransactionId: from.id, toTransactionId: to.id, matchedAmount: '10.00',
    } })

    const response = await bulkDelete({ ids: [from.id, to.id] })
    const json = await response.json()

    expect(response.status).toBe(409)
    expect(json.data.blockers.map((b: { id: string; code: string }) => [b.id, b.code])).toEqual([
      [from.id, 'LINKED_MOVEMENT_MATCH'],
      [to.id, 'LINKED_MOVEMENT_MATCH'],
    ])
    expect(await exists(from.id)).toBe(true)
    expect(await exists(to.id)).toBe(true)
  })

  it('blocks an active allocation but allows an inactive one', async () => {
    const active = await f.makeTx('alloc-active')
    const inactive = await f.makeTx('alloc-inactive')
    await db.allocationSet.create({ data: {
      userId: f.userId, closeId: f.close.id, transactionId: active.id,
      currency: 'USD', sourceAmount: active.amount, isActive: true,
    } })
    await db.allocationSet.create({ data: {
      userId: f.userId, closeId: f.close.id, transactionId: inactive.id,
      currency: 'USD', sourceAmount: inactive.amount, isActive: false,
    } })

    const blocked = await bulkDelete({ ids: [active.id, inactive.id] })
    const blockedJson = await blocked.json()
    expect(blocked.status).toBe(409)
    expect(blockedJson.data.blockers).toEqual([
      { id: active.id, code: 'LINKED_ALLOCATION', message: 'Has an active Tax Close allocation.' },
    ])

    const allowed = await bulkDelete({ ids: [inactive.id] })
    expect(allowed.status).toBe(200)
    expect(await exists(inactive.id)).toBe(false)
    expect(await exists(active.id)).toBe(true)
  })

  it('blocks a statement line link and a timing item clearance', async () => {
    const statementRow = await f.makeTx('statement')
    const timingRow = await f.makeTx('timing')
    await db.statementLine.create({ data: {
      userId: f.userId, periodId: f.period.id, date: day('2026-01-15'), amount: '-10.00', transactionId: statementRow.id,
    } })
    await db.timingItem.create({ data: {
      userId: f.userId, periodId: f.period.id, amount: '-10.00', reason: 'fixture', clearedTransactionId: timingRow.id,
    } })

    const response = await bulkDelete({ ids: [statementRow.id, timingRow.id] })
    const json = await response.json()

    expect(response.status).toBe(409)
    expect(json.data.blockers).toEqual([
      { id: statementRow.id, code: 'LINKED_STATEMENT_LINE', message: 'Linked to a Tax Close statement line.' },
      { id: timingRow.id, code: 'LINKED_TIMING_ITEM', message: 'Referenced by a Tax Close timing item.' },
    ])
    expect(await exists(statementRow.id)).toBe(true)
    expect(await exists(timingRow.id)).toBe(true)
  })

  it('blocks a fixed asset source link', async () => {
    const row = await f.makeTx('asset')
    const asset = await db.fixedAsset.create({ data: {
      userId: f.userId, name: 'Fixture asset', assetClass: 'LAND', method: 'NONE', convention: 'NONE',
      placedInServiceDate: day('2026-01-01'), costBasis: '100.00', provenance: 'APP',
    } })
    await db.fixedAssetSource.create({ data: {
      fixedAssetId: asset.id, userId: f.userId, lineKey: row.id, transactionId: row.id, amount: '10.00',
    } })

    const response = await bulkDelete({ ids: [row.id] })
    const json = await response.json()

    expect(response.status).toBe(409)
    expect(json.data.blockers).toEqual([
      { id: row.id, code: 'LINKED_FIXED_ASSET', message: 'Linked to a fixed asset record.' },
    ])
    expect(await exists(row.id)).toBe(true)
  })

  it('blocks an escrow reserve entry tied to a split line', async () => {
    const row = await f.makeTx('escrow', { amount: '-100.00', withSplits: true })
    const split = await db.transactionSplit.findFirstOrThrow({ where: { transactionId: row.id }, orderBy: { sortOrder: 'asc' } })
    await db.escrowEntry.create({ data: {
      userId: f.userId, debtId: f.debt.id, date: day('2026-01-15'), kind: 'CONTRIBUTION',
      amount: '60.00', currency: 'USD', sourceSplitId: split.id, provenance: 'SPLIT_APPLY',
    } })

    const response = await bulkDelete({ ids: [row.id], confirmCascade: { splitCount: 2, receiptCount: 0 } })
    const json = await response.json()

    expect(response.status).toBe(409)
    expect(json.data.blockers).toEqual([
      { id: row.id, code: 'LINKED_ESCROW', message: 'Has split lines tied to an escrow reserve entry.' },
    ])
    expect(await exists(row.id)).toBe(true)
  })

  it('blocks an active maintenance request but allows a cancelled one', async () => {
    const active = await f.makeTx('maint-active')
    const cancelled = await f.makeTx('maint-cancelled')
    await db.maintenanceRequest.create({ data: {
      unitId: f.unit.id, title: 'Fixture leak', description: 'Fixture', status: 'OPEN', transactionId: active.id,
    } })
    await db.maintenanceRequest.create({ data: {
      unitId: f.unit.id, title: 'Fixture leak', description: 'Fixture', status: 'CANCELLED', transactionId: cancelled.id,
    } })

    const blocked = await bulkDelete({ ids: [active.id] })
    const blockedJson = await blocked.json()
    expect(blocked.status).toBe(409)
    expect(blockedJson.data.blockers).toEqual([
      { id: active.id, code: 'LINKED_MAINTENANCE', message: 'Linked to a maintenance request.' },
    ])

    const allowed = await bulkDelete({ ids: [cancelled.id] })
    expect(allowed.status).toBe(200)
    expect(await exists(cancelled.id)).toBe(false)
  })

  it('blocks a pending property change intent', async () => {
    const row = await f.makeTx('pending-change')
    await db.propertyChangeIntent.create({ data: {
      userId: f.userId, transactionId: row.id, fingerprint: `fp-${f.token}`, payloadVersion: 1,
      reviewVersion: `rv-${f.token}`, payload: {}, state: 'PENDING',
      expiresAt: day('2027-01-01'), purgeAt: day('2027-02-01'),
    } })

    const response = await bulkDelete({ ids: [row.id] })
    const json = await response.json()

    expect(response.status).toBe(409)
    expect(json.data.blockers).toEqual([
      { id: row.id, code: 'LINKED_PENDING_CHANGE', message: 'Has a pending property reassignment.' },
    ])
    expect(await exists(row.id)).toBe(true)
  })

  it('reports foreign and missing ids as indistinguishable NOT_FOUND blockers, deleting nothing', async () => {
    const owned = await f.makeTx('owned')
    const foreignRow = await f.makeTx('foreign', { accountId: f.foreignAccount.id })

    const response = await bulkDelete({ ids: [owned.id, foreignRow.id, 'missing-row'] })
    const json = await response.json()

    expect(response.status).toBe(409)
    expect(json.meta).toEqual({ code: 'BULK_DELETE_BLOCKED' })
    expect(json.data.blockers).toEqual([
      { id: foreignRow.id, code: 'NOT_FOUND', message: 'Transaction not found or no longer exists.' },
      { id: 'missing-row', code: 'NOT_FOUND', message: 'Transaction not found or no longer exists.' },
    ])
    expect(await exists(owned.id)).toBe(true)
    expect(await exists(foreignRow.id)).toBe(true)
  })

  it('requires fresh confirmation after a second-tab split/receipt attach, then deletes exactly once', async () => {
    const row = await f.makeTx('cascade', { amount: '-100.00', withSplits: true })

    // First confirmation attempt happens before any receipt is attached:
    // the row has splits, so a missing confirmation is already stale.
    const missing = await bulkDelete({ ids: [row.id] })
    const missingJson = await missing.json()
    expect(missing.status).toBe(409)
    expect(missingJson.meta).toEqual({ code: 'CONFIRMATION_STALE' })
    expect(missingJson.data.cascadeCounts).toEqual({ splitCount: 2, receiptCount: 0 })

    // A second tab attaches a receipt after the dialog opened with {2, 0}.
    const receipt = await db.receipt.create({ data: {
      userId: f.userId, transactionId: row.id, status: 'READY',
      originalHash: `receipt-${f.token}`, originalSizeKb: 1, mimeType: 'application/pdf',
    } })
    const stale = await bulkDelete({ ids: [row.id], confirmCascade: { splitCount: 2, receiptCount: 0 } })
    const staleJson = await stale.json()
    expect(stale.status).toBe(409)
    expect(staleJson.meta).toEqual({ code: 'CONFIRMATION_STALE' })
    expect(staleJson.data).toMatchObject({ deletedCount: 0, cascadeCounts: { splitCount: 2, receiptCount: 1 } })
    expect(await exists(row.id)).toBe(true)

    const confirmed = await bulkDelete({ ids: [row.id], confirmCascade: { splitCount: 2, receiptCount: 1 } })
    const confirmedJson = await confirmed.json()
    expect(confirmed.status).toBe(200)
    expect(confirmedJson.data).toEqual({ deletedCount: 1, deletedIds: [row.id], unlinkedReceiptCount: 1 })
    expect(await exists(row.id)).toBe(false)
    expect(await db.transactionSplit.count({ where: { transactionId: row.id } })).toBe(0)
    expect(await db.receipt.findUniqueOrThrow({ where: { id: receipt.id } })).toMatchObject({ transactionId: null })
  })

  it('deletes a full 200-row selection within the transaction timeout', async () => {
    await db.transaction.createMany({ data: Array.from({ length: 200 }, (_, i) => ({
      accountId: f.account.id,
      date: day('2026-01-15'),
      amount: '-10.00',
      description: `Bulk ${i}`,
      duplicateHash: `bd-${f.token}-bulk-${i}`,
      rawData: {},
    })) })
    const ids = (await db.transaction.findMany({
      where: { accountId: f.account.id }, select: { id: true }, orderBy: { duplicateHash: 'asc' },
    })).map(row => row.id)
    expect(ids).toHaveLength(200)

    const started = Date.now()
    const response = await bulkDelete({ ids })
    const json = await response.json()

    expect(response.status).toBe(200)
    expect(json.data).toMatchObject({ deletedCount: 200, unlinkedReceiptCount: 0 })
    expect(json.data.deletedIds).toHaveLength(200)
    expect(Date.now() - started).toBeLessThan(30_000)
    expect(await db.transaction.count({ where: { accountId: f.account.id } })).toBe(0)
  })

  it('is safe when account ownership changes simultaneously with the delete', async () => {
    const [a, b] = await Promise.all([f.makeTx('own-a'), f.makeTx('own-b')])

    // Either serializable outcome is safe: the delete commits first (rows
    // gone, still the original owner's deletion), or the ownership transfer
    // commits first and the delete aborts/retries into NOT_FOUND blockers
    // with every row intact. Never a 500, never a foreign deletion.
    const [response] = await Promise.all([
      bulkDelete({ ids: [a.id, b.id] }),
      db.account.update({ where: { id: f.account.id }, data: { userId: f.foreign } }),
    ])
    const json = await response.json()

    expect([200, 409]).toContain(response.status)
    const remaining = await db.transaction.count({ where: { id: { in: [a.id, b.id] } } })
    if (response.status === 200) {
      expect(remaining).toBe(0)
    } else {
      expect(remaining).toBe(2)
      expect(json.data.blockers).toEqual([
        { id: a.id, code: 'NOT_FOUND', message: 'Transaction not found or no longer exists.' },
        { id: b.id, code: 'NOT_FOUND', message: 'Transaction not found or no longer exists.' },
      ])
      // And the new owner can now delete them under their own ownership.
      const adopted = await bulkDelete({ ids: [a.id, b.id] }, f.foreign)
      expect(adopted.status).toBe(200)
      expect(await db.transaction.count({ where: { id: { in: [a.id, b.id] } } })).toBe(0)
    }
  })

  it('deletes exactly once under two concurrent bulk deletes of the same rows', async () => {
    const [a, b] = await Promise.all([f.makeTx('race-a'), f.makeTx('race-b')])

    const [first, second] = await Promise.all([
      bulkDelete({ ids: [a.id, b.id] }),
      bulkDelete({ ids: [a.id, b.id] }),
    ])
    const statuses = [first.status, second.status].sort()

    expect(statuses).toEqual([200, 409])
    expect(await exists(a.id)).toBe(false)
    expect(await exists(b.id)).toBe(false)
  })
})

describe('single DELETE parity against disposable Postgres', () => {
  it('deletes with the legacy 200 envelope and skips cascade confirmation', async () => {
    const row = await f.makeTx('single', { amount: '-100.00', withSplits: true })
    await db.receipt.create({ data: {
      userId: f.userId, transactionId: row.id, status: 'READY',
      originalHash: `single-receipt-${f.token}`, originalSizeKb: 1, mimeType: 'application/pdf',
    } })

    const response = await singleDelete(row.id)

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ data: { deleted: true }, error: null })
    expect(await exists(row.id)).toBe(false)
  })

  it("preserves 400 'Transaction not found' for missing and foreign rows", async () => {
    const foreignRow = await f.makeTx('single-foreign', { accountId: f.foreignAccount.id })

    const missing = await singleDelete('missing-row')
    expect(missing.status).toBe(400)
    expect(await missing.json()).toEqual({ data: null, error: 'Transaction not found' })

    const foreign = await singleDelete(foreignRow.id)
    expect(foreign.status).toBe(400)
    expect(await foreign.json()).toEqual({ data: null, error: 'Transaction not found' })
    expect(await exists(foreignRow.id)).toBe(true)
  })

  it('returns the blocker envelope for a linked bill and a locked period', async () => {
    const billed = await f.makeTx('single-billed')
    await db.bill.create({ data: {
      userId: f.userId, vendorId: f.vendor.id, source: 'MANUAL',
      amount: '-10.00', issueDate: day('2026-01-15'), transactionId: billed.id,
    } })
    const billedResponse = await singleDelete(billed.id)
    const billedJson = await billedResponse.json()
    expect(billedResponse.status).toBe(409)
    expect(billedJson).toEqual({
      data: { blockers: [{ id: billed.id, code: 'LINKED_BILL', message: 'Linked to a bill. Unlink or correct the bill first.' }] },
      error: 'Linked to a bill. Unlink or correct the bill first.',
      meta: { code: 'LINKED_BILL' },
    })
    expect(await exists(billed.id)).toBe(true)

    const locked = await f.makeTx('single-locked', { date: '2026-01-10' })
    await db.periodLock.create({ data: {
      userId: f.userId, lockedThroughDate: day('2026-01-31'), reason: 'Fixture lock', source: 'TEST',
    } })
    const lockedResponse = await singleDelete(locked.id)
    const lockedJson = await lockedResponse.json()
    expect(lockedResponse.status).toBe(409)
    expect(lockedJson.meta).toEqual({ code: 'PERIOD_LOCKED' })
    expect(lockedJson.data.blockers).toEqual([
      expect.objectContaining({ id: locked.id, code: 'PERIOD_LOCKED', date: '2026-01-10' }),
    ])
    expect(await exists(locked.id)).toBe(true)
  })
})
