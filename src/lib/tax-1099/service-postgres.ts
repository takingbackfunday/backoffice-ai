/**
 * 1099 readiness service — disposable Postgres suite (Checkpoint E).
 *
 * Only included by `vitest.tax1099-postgres.config.ts`, which validates an
 * explicit loopback URL with a `_test` database. Never point this at a
 * shared branch: the suite creates real rows. Run after `prisma db push`;
 * the suite applies the idempotent `docs/sql` guard/view scripts itself.
 *
 * Covers: ledger-line expansion into the report (split parents count once,
 * per-line categories), tax-close account scope vs ALL_ACCOUNTS fallback,
 * card-network exclusion, unlinked-payee review, personal-workspace and
 * wrong-year exclusion, payee→vendor linking, tax-profile updates, TIN
 * seal/last-4 handling, owner-tagged categories + per-payee network
 * overrides, and owner isolation on every surface.
 */
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import pg from 'pg'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'

vi.mock('@/lib/prisma', async () => {
  const { PrismaPg } = await import('@prisma/adapter-pg')
  const { PrismaClient } = await import('@/generated/prisma/client')
  return { prisma: new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.TAX1099_TEST_DATABASE_URL! }) }) }
})

import { prisma as db } from '@/lib/prisma'
import { seal } from '@/lib/bank-import/secret-box'
import { setTransactionSplits } from '@/lib/ledger/splits-service'
import {
  getVendorTaxProfile,
  linkPayeeToVendor,
  listVendorTaxProfiles,
  loadTax1099Report,
  serializeVendorForApp,
  tinLast4Of,
  updateVendorTaxProfile,
} from './service'

const SQL_FILES = ['period-lock-guard.sql', 'ledger-line-view.sql', 'split-sum-guard.sql']
const day = (value: string) => new Date(`${value}T00:00:00.000Z`)

beforeAll(async () => {
  vi.stubEnv('ENCRYPTION_SECRET', 'tax1099-pg-test-secret')
  const client = new pg.Client({ connectionString: process.env.TAX1099_TEST_DATABASE_URL! })
  await client.connect()
  try {
    for (const file of SQL_FILES) {
      await client.query(readFileSync(new URL(`../../../docs/sql/${file}`, import.meta.url), 'utf8'))
    }
  } finally {
    await client.end()
  }
})

async function seed() {
  const token = randomUUID()
  const userId = `tax1099-owner-${token}`
  const foreign = `tax1099-other-${token}`
  const institution = await db.institutionSchema.create({ data: { name: `1099 bank ${token}`, country: 'US', csvMapping: {} } })
  const checking = await db.account.create({ data: { userId, institutionSchemaId: institution.id, name: 'Checking', type: 'CHECKING', currency: 'USD' } })
  const credit = await db.account.create({ data: { userId, institutionSchemaId: institution.id, name: 'Card', type: 'CREDIT_CARD', currency: 'USD' } })
  const [property, personal] = await Promise.all([
    db.workspace.create({ data: { userId, name: 'Maple', slug: `maple-${token}`, type: 'PROPERTY', accountingRole: 'STANDARD' } }),
    db.workspace.create({ data: { userId, name: 'Personal', slug: `personal-${token}`, type: 'OTHER', accountingRole: 'PERSONAL' } }),
  ])
  const repairsGroup = await db.categoryGroup.create({ data: { userId, name: 'Repairs', taxType: 'expense', scheduleRef: 'E' } })
  const suppliesGroup = await db.categoryGroup.create({ data: { userId, name: 'Supplies', taxType: 'expense', scheduleRef: 'E' } })
  const repairCat = await db.category.create({ data: { userId, groupId: repairsGroup.id, name: 'Repairs' } })
  const suppliesCat = await db.category.create({ data: { userId, groupId: suppliesGroup.id, name: 'Supplies' } })

  const vendor = await db.vendor.create({
    data: {
      userId,
      name: 'Acme Repairs',
      taxClassification: 'LLC_SINGLE_MEMBER',
      mailingAddress: '1 Main St',
      taxIdCipher: seal('12-3456789', 'vendor-tin'),
    },
  })
  await db.vendorDocument.create({
    data: { vendorId: vendor.id, fileType: 'W9', fileName: 'acme-w9.pdf', fileUrl: 'https://example.invalid/w9.pdf', uploadedBy: userId },
  })
  const payeeLinked = await db.payee.create({ data: { userId, name: 'Acme Repairs', vendorId: vendor.id } })
  const payeeUnlinked = await db.payee.create({ data: { userId, name: 'Mystery GC' } })

  const tx = (suffix: string, input: {
    accountId: string; date: string; amount: string; categoryId?: string; workspaceId?: string | null; payeeId?: string | null; description?: string
  }) => db.transaction.create({
    data: {
      accountId: input.accountId,
      date: day(input.date),
      amount: input.amount,
      description: input.description ?? `Row ${suffix}`,
      categoryId: input.categoryId ?? null,
      workspaceId: input.workspaceId ?? null,
      payeeId: input.payeeId ?? null,
      duplicateHash: `dup-${token}-${suffix}`,
      rawData: {},
    },
  })

  await tx('ach-repair', { accountId: checking.id, date: '2026-03-15', amount: '-2500.00', categoryId: repairCat.id, workspaceId: property.id, payeeId: payeeLinked.id, description: 'ACH payment repairs' })
  const splitTx = await tx('split', { accountId: checking.id, date: '2026-04-15', amount: '-2000.00', categoryId: repairCat.id, workspaceId: property.id, payeeId: payeeLinked.id, description: 'Split repairs' })
  await tx('supplies', { accountId: checking.id, date: '2026-05-15', amount: '-5000.00', categoryId: suppliesCat.id, workspaceId: property.id, payeeId: payeeLinked.id, description: 'Parts and supplies' })
  await tx('card-repair', { accountId: credit.id, date: '2026-06-15', amount: '-1000.00', categoryId: repairCat.id, workspaceId: property.id, payeeId: payeeLinked.id, description: 'Card repair' })
  await tx('unlinked', { accountId: checking.id, date: '2026-07-15', amount: '-3000.00', categoryId: repairCat.id, workspaceId: property.id, payeeId: payeeUnlinked.id, description: 'Mystery repairs' })
  await tx('last-year', { accountId: checking.id, date: '2025-06-15', amount: '-9999.00', categoryId: repairCat.id, workspaceId: property.id, payeeId: payeeLinked.id, description: 'Prior year repair' })

  await setTransactionSplits(userId, splitTx.id, {
    expectedSplitRevision: 0,
    idempotencyKey: 'tax1099-split',
    lines: [
      { amountCents: -120_000, categoryId: repairCat.id, workspaceId: property.id },
      { amountCents: -80_000, categoryId: repairCat.id, workspaceId: personal.id },
    ],
  })

  const close = await db.taxClose.create({
    data: { userId, workspaceId: property.id, taxYear: 2026, accountIds: [checking.id], status: 'DRAFT' },
  })

  return { token, userId, foreign, checking, credit, property, personal, repairCat, suppliesCat, vendor, payeeLinked, payeeUnlinked, close }
}

let f: Awaited<ReturnType<typeof seed>>
beforeEach(async () => {
  vi.stubEnv('ENCRYPTION_SECRET', 'tax1099-pg-test-secret')
  f = await seed()
})
afterEach(() => vi.unstubAllEnvs())
afterAll(() => db.$disconnect())

it('reports tax-close-scope candidates with split expansion and exclusions applied', async () => {
  const { report, scopeSource } = await loadTax1099Report(f.userId, 2026)
  expect(scopeSource).toBe('TAX_CLOSE')
  expect(report.rows.map((r) => [r.label, r.totalCents, r.status])).toEqual([
    ['Acme Repairs', 370_000, 'READY'],
    ['Mystery GC', 300_000, 'UNLINKED_PAYEE_REVIEW'],
  ])
  // Credit-card line is outside the close account scope; supplies and the
  // personal-workspace split line never count.
  expect(report.totals).toMatchObject({ candidateCents: 670_000, excludedNetworkCents: 0, readyCents: 370_000 })
  expect(report.rows[0].tinStatus).toBe('PRESENT')
})

it('falls back to all accounts and excludes card payments into excludedNetworkCents', async () => {
  await db.taxClose.delete({ where: { id: f.close.id } })
  const { report, scopeSource } = await loadTax1099Report(f.userId, 2026)
  expect(scopeSource).toBe('ALL_ACCOUNTS')
  const vendorRow = report.rows.find((r) => r.vendorId === f.vendor.id)!
  expect(vendorRow.totalCents).toBe(370_000)
  expect(vendorRow.excludedNetworkCents).toBe(100_000)
  expect(vendorRow.status).toBe('READY')
})

it('resolves an unlinked payee after linking, and refuses foreign ids', async () => {
  await linkPayeeToVendor(f.userId, f.payeeUnlinked.id, f.vendor.id)
  const { report } = await loadTax1099Report(f.userId, 2026)
  expect(report.rows).toHaveLength(1)
  expect(report.rows[0]).toMatchObject({ vendorId: f.vendor.id, totalCents: 670_000, status: 'READY' })

  await expect(linkPayeeToVendor(f.userId, f.payeeLinked.id, 'vendor-foreign')).rejects.toThrow(/Vendor not found/)
  await expect(linkPayeeToVendor(f.foreign, f.payeeLinked.id, f.vendor.id)).rejects.toThrow(/Payee not found/)
})

it('applies tax-profile updates and seals TINs with last-4 display only', async () => {
  const updated = await updateVendorTaxProfile(f.userId, f.vendor.id, { taxClassification: 'C_CORP' })
  expect(updated).toMatchObject({ taxClassification: 'C_CORP', tinStatus: 'PRESENT' })
  expect(JSON.stringify(updated)).not.toContain('3456789')

  const { report } = await loadTax1099Report(f.userId, 2026)
  expect(report.rows.find((r) => r.vendorId === f.vendor.id)?.status).toBe('EXEMPT')
  await expect(updateVendorTaxProfile(f.foreign, f.vendor.id, { isAttorney: true })).rejects.toThrow(/Vendor not found/)

  expect(tinLast4Of({ taxId: null, taxIdCipher: seal('98-7654321', 'vendor-tin') })).toBe('4321')
  expect(tinLast4Of({ taxId: '12-3456789', taxIdCipher: null })).toBe('6789')
  const serialized = serializeVendorForApp({ id: f.vendor.id, taxId: '12-3456789', taxIdCipher: 'cipher-text' })
  expect(serialized).not.toHaveProperty('taxId')
  expect(serialized).not.toHaveProperty('taxIdCipher')
})

it('lists and reads vendor tax profiles with TIN presence only, isolating owners', async () => {
  const listed = await listVendorTaxProfiles(f.userId, { skip: 0, take: 10 })
  expect(listed).toEqual([expect.objectContaining({
    id: f.vendor.id, name: 'Acme Repairs', taxClassification: 'LLC_SINGLE_MEMBER',
    is1099Trackable: true, tinStatus: 'PRESENT',
  })])
  expect(listed[0]).not.toHaveProperty('mailingAddress')
  expect(JSON.stringify(listed)).not.toContain('3456789')
  expect(JSON.stringify(listed)).not.toContain('1 Main St')

  const profile = await getVendorTaxProfile(f.userId, f.vendor.id)
  expect(profile).toMatchObject({ id: f.vendor.id, mailingAddress: '1 Main St', tinStatus: 'PRESENT' })
  expect(JSON.stringify(profile)).not.toContain('3456789')

  expect(await listVendorTaxProfiles(f.foreign, { skip: 0, take: 10 })).toEqual([])
  await expect(getVendorTaxProfile(f.foreign, f.vendor.id)).rejects.toThrow(/Vendor not found/)
})

it('honours owner-tagged categories and per-payee network overrides', async () => {
  const group = await db.categoryGroup.create({ data: { userId: f.userId, name: `1099 tagged ${f.token}`, taxType: 'expense', scheduleRef: 'C' } })
  const taggedCat = await db.category.create({ data: { userId: f.userId, groupId: group.id, name: 'Contract labor', is1099Trackable: true } })
  await db.transaction.create({
    data: {
      accountId: f.checking.id, date: day('2026-08-15'), amount: '-700.00', description: 'Contract labor',
      categoryId: taggedCat.id, workspaceId: f.property.id, payeeId: f.payeeLinked.id,
      duplicateHash: `dup-${f.token}-tagged`, rawData: {},
    },
  })

  const tagged = await loadTax1099Report(f.userId, 2026)
  expect(tagged.report.rows.find((r) => r.vendorId === f.vendor.id)?.totalCents).toBe(440_000)

  await db.payee.update({ where: { id: f.payeeLinked.id }, data: { networkDisposition: 'NETWORK' } })
  const excluded = await loadTax1099Report(f.userId, 2026)
  expect(excluded.report.rows.find((r) => r.vendorId === f.vendor.id)).toMatchObject({ totalCents: 0, excludedNetworkCents: 440_000 })
  expect(excluded.report.totals.candidateCents).toBe(300_000)

  await db.payee.update({ where: { id: f.payeeLinked.id }, data: { networkDisposition: 'REPORTABLE' } })
  await db.taxClose.delete({ where: { id: f.close.id } })
  const rescued = await loadTax1099Report(f.userId, 2026)
  expect(rescued.report.rows.find((r) => r.vendorId === f.vendor.id)).toMatchObject({ totalCents: 540_000, excludedNetworkCents: 0 })
})

it('isolates owners: a foreign user sees an empty report', async () => {
  const { report, scopeSource, accountIds } = await loadTax1099Report(f.foreign, 2026)
  expect(scopeSource).toBe('ALL_ACCOUNTS')
  expect(accountIds).toEqual([])
  expect(report.rows).toEqual([])
})
