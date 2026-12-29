/**
 * Final-approval pilot validation — disposable Postgres suite.
 *
 * Only included by `vitest.final-approval-postgres.config.ts`, which validates
 * an explicit loopback URL with a `_test` database. Never point this at a
 * shared branch: the suite creates and deletes real rows. Run after
 * `prisma db push`; the suite then applies the idempotent `docs/sql` scripts
 * itself: `period-lock-guard.sql`, `ledger-line-view.sql` and
 * `split-sum-guard.sql`.
 *
 * Validates the pilot flow in `docs/tax-close-final-approval.md` against a
 * real database on a disposable reconciled rental fixture (TY2025, one
 * checking account, one STANDARD property, one $100 rent receipt allocated
 * as RENT_INCOME, twelve RECONCILED statement periods with evidence):
 *   * preview is blocker-free and hash-bound; approval freezes that exact
 *     hash as a non-draft snapshot recording the approving user;
 *   * retrying the same current preview returns the existing snapshot;
 *   * a wrong hash is refused 409 and writes nothing;
 *   * a period without statement evidence blocks approval (no waiver path —
 *     coverage waivers are design-only, see the pilot doc);
 *   * a foreign owner sees 404.
 *
 * The route-level flag gate (`TAX_CLOSE_FINAL_APPROVAL_ENABLED`) is covered
 * by the mocked route suite; this suite proves the service/DB core that a
 * pilot deployment would enable.
 */

import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import pg from 'pg'
import * as XLSX from 'xlsx'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'

vi.mock('@/lib/prisma', async () => {
  const { PrismaPg } = await import('@prisma/adapter-pg')
  const { PrismaClient } = await import('@/generated/prisma/client')
  return { prisma: new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.FINAL_APPROVAL_TEST_DATABASE_URL! }) }) }
})

import { prisma as db } from '@/lib/prisma'
import { approveFinalTaxClose, buildTaxCloseWorkbook, getTaxCloseSnapshot, previewFinalTaxClose } from './report'
import { applyMovementMatch, createTaxClose, deleteTaxClose, updateTaxClose } from './service'
import { raceAtRow } from './race-at-row.postgres-helper'

const SQL_FILES = ['period-lock-guard.sql', 'ledger-line-view.sql', 'split-sum-guard.sql']
const day = (value: string) => new Date(`${value}T00:00:00.000Z`)

beforeAll(async () => {
  const client = new pg.Client({ connectionString: process.env.FINAL_APPROVAL_TEST_DATABASE_URL! })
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
  const userId = `final-approval-owner-${token}`
  const institution = await db.institutionSchema.create({ data: { name: `Final approval bank ${token}`, country: 'US', csvMapping: {} } })
  const account = await db.account.create({ data: { userId, institutionSchemaId: institution.id, name: 'Checking', type: 'CHECKING', currency: 'USD' } })
  const property = await db.project.create({
    data: { userId, name: 'Maple', slug: `maple-${token}`, type: 'PROPERTY', accountingRole: 'STANDARD' },
  })
  const incomeGroup = await db.categoryGroup.create({ data: { userId, name: 'Rental income', taxType: 'income', scheduleRef: 'E' } })
  const rentCategory = await db.category.create({ data: { userId, groupId: incomeGroup.id, name: 'Rents received' } })
  const rentTx = await db.transaction.create({
    data: {
      accountId: account.id, date: day('2025-01-10'), amount: '100.00', description: 'January rent',
      categoryId: rentCategory.id, projectId: property.id, duplicateHash: `dup-${token}-rent`, rawData: {},
    },
  })

  const close = await createTaxClose(userId, { taxYear: 2025, accountIds: [account.id], filingOwner: 'Fixture owner' })

  const periods = await db.statementPeriod.findMany({ where: { closeId: close.id }, orderBy: { period: 'asc' } })
  for (const [index, period] of periods.entries()) {
    const opening = index === 0 ? '0.00' : '100.00'
    await db.statementPeriod.update({
      where: { id: period.id },
      data: {
        status: 'RECONCILED', sourceEvidence: `statement-${period.period}`,
        openingBalance: opening, closingBalance: '100.00',
        statementActivity: index === 0 ? '100.00' : '0.00',
      },
    })
    if (index === 0) {
      await db.statementLine.create({
        data: {
          userId, periodId: period.id, date: rentTx.date, amount: '100.00',
          transactionId: rentTx.id, evidenceRef: `statement-${period.period}`,
        },
      })
    }
  }

  const set = await db.allocationSet.create({
    data: {
      userId, closeId: close.id, transactionId: rentTx.id, version: 1, isActive: true,
      currency: 'USD', sourceAmount: '100.00',
      lines: {
        create: [{
          userId, amount: '100.00', treatment: 'RENT_INCOME', projectId: property.id,
          filingOwner: 'Fixture owner', evidenceRef: 'rent-roll', sortOrder: 0,
        }],
      },
    },
  })
  return { token, userId, account, property, rentTx, close, set }
}

let f: Awaited<ReturnType<typeof seed>>
beforeEach(async () => {
  f = await seed()
})
afterAll(() => db.$disconnect())

const snapshotCount = () => db.closeSnapshot.count({ where: { closeId: f.close.id } })

it('previews, approves and freezes the exact reviewed hash on a reconciled rental close', async () => {
  const { finalReview } = await previewFinalTaxClose(f.userId, f.close.id)
  expect(finalReview).toMatchObject({ blockers: [], unreadyPeriods: 0, previewHash: expect.stringMatching(/^[a-f0-9]{64}$/) })
  expect(await snapshotCount()).toBe(0)

  const frozen = await approveFinalTaxClose(f.userId, f.close.id, finalReview.previewHash!)
  expect(frozen).toMatchObject({ isDraft: false, createdByUserId: f.userId, contentHash: finalReview.previewHash })
  expect(await snapshotCount()).toBe(1)

  const stored = await getTaxCloseSnapshot(f.userId, frozen.id)
  expect(stored).toMatchObject({ isDraft: false, createdByUserId: f.userId, contentHash: finalReview.previewHash })
  const workbook = XLSX.read(buildTaxCloseWorkbook(stored), { type: 'buffer' })
  expect(workbook.SheetNames).toContain('Summary')
  const summary = XLSX.utils.sheet_to_json<(string | number)[]>(workbook.Sheets.Summary, { header: 1 })
  expect(summary).toContainEqual(['Rent income', 100])

  // Retrying the same current preview returns the existing snapshot.
  const retried = await approveFinalTaxClose(f.userId, f.close.id, finalReview.previewHash!)
  expect(retried.id).toBe(frozen.id)
  expect(await snapshotCount()).toBe(1)
})

it('refuses a wrong preview hash with 409 and writes no snapshot', async () => {
  await expect(approveFinalTaxClose(f.userId, f.close.id, '0'.repeat(64)))
    .rejects.toMatchObject({ status: 409 })
  expect(await snapshotCount()).toBe(0)
})

it('blocks approval while a statement period has no evidence (no waiver path)', async () => {
  await db.statementPeriod.updateMany({
    where: { closeId: f.close.id, period: '2025-02' },
    data: { sourceEvidence: null },
  })
  const { finalReview } = await previewFinalTaxClose(f.userId, f.close.id)
  expect(finalReview.previewHash).toBeNull()
  expect(finalReview.unreadyPeriods).toBe(1)
  expect(finalReview.blockers).toEqual([expect.stringContaining('missing or do not reconcile')])
  await expect(approveFinalTaxClose(f.userId, f.close.id, '0'.repeat(64)))
    .rejects.toMatchObject({ status: 409 })
  expect(await snapshotCount()).toBe(0)
})

it('isolates owners: a foreign user gets 404 and writes nothing', async () => {
  const foreign = `final-approval-other-${f.token}`
  await expect(previewFinalTaxClose(foreign, f.close.id)).rejects.toMatchObject({ status: 404 })
  await expect(approveFinalTaxClose(foreign, f.close.id, '0'.repeat(64))).rejects.toMatchObject({ status: 404 })
  expect(await snapshotCount()).toBe(0)
})

// The allocations already exclude both legs. Matching them changes the
// reviewed evidence without changing the totals or introducing blockers.
async function addTransfer() {
  const { userId, account, close, token } = f
  const partner = await db.account.create({ data: { userId, institutionSchemaId: account.institutionSchemaId,
    name: 'Savings', type: 'SAVINGS', currency: 'USD' } })
  await updateTaxClose(userId, { closeId: close.id, expectedUpdatedAt: close.updatedAt, accountIds: [account.id, partner.id] })
  const legs: string[] = []
  for (const [accountId, amount, balance] of [[account.id, '-40.00', '60.00'], [partner.id, '40.00', '40.00']]) {
    const leg = await db.transaction.create({ data: { accountId, date: day('2025-01-15'), amount,
      description: 'Transfer', duplicateHash: `${token}-${accountId}`, rawData: {} } })
    legs.push(leg.id)
    const where = { closeId: close.id, accountId }
    const january = await db.statementPeriod.findFirstOrThrow({ where: { ...where, period: '2025-01' } })
    await db.statementPeriod.update({ where: { id: january.id }, data: {
      status: 'RECONCILED', sourceEvidence: 'January', closingBalance: balance, statementActivity: balance,
    } })
    await db.statementLine.create({ data: { userId, periodId: january.id, date: leg.date, amount,
      transactionId: leg.id, evidenceRef: 'January' } })
    await db.statementPeriod.updateMany({ where: { ...where, period: { gt: '2025-01' } }, data: {
      status: 'RECONCILED', sourceEvidence: 'No activity', openingBalance: balance, closingBalance: balance,
    } })
    await db.allocationSet.create({ data: { userId, closeId: close.id, transactionId: leg.id, version: 1,
      isActive: true, currency: 'USD', sourceAmount: amount,
      lines: { create: [{ userId, amount, treatment: 'EXCLUDED', evidenceRef: 'Transfer', sortOrder: 0 }] },
    } })
  }
  const current = await db.taxClose.findUniqueOrThrow({ where: { id: close.id }, select: { updatedAt: true } })
  return () => applyMovementMatch(userId, { closeId: close.id, expectedUpdatedAt: current.updatedAt.toISOString(),
    kind: 'TRANSFER', fromTransactionId: legs[0], toTransactionId: legs[1], matchedCents: 4000, idempotencyKey: token })
}

async function validHash() {
  const { finalReview } = await previewFinalTaxClose(f.userId, f.close.id)
  expect(finalReview).toMatchObject({ blockers: [], unreadyPeriods: 0, previewHash: expect.stringMatching(/^[a-f0-9]{64}$/) })
  return finalReview.previewHash!
}

for (const approvalFirst of [false, true]) {
  it(`approval vs updateTaxClose (approvalFirst=${approvalFirst})`, async () => {
    const hash = await validHash()
    const update = () => updateTaxClose(f.userId, {
      closeId: f.close.id, expectedUpdatedAt: f.close.updatedAt, filingOwner: 'Changed owner after preview',
    })
    const approve = () => approveFinalTaxClose(f.userId, f.close.id, hash)
    const [first, second] = await raceAtRow(process.env.FINAL_APPROVAL_TEST_DATABASE_URL!, 'TaxClose', f.close.id,
      approvalFirst ? approve : update, approvalFirst ? update : approve)
    expect(first).toMatchObject({ status: 'fulfilled' })
    expect(second).toMatchObject({ status: 'rejected', reason: { status: 409 } })
    const row = await db.taxClose.findUniqueOrThrow({ where: { id: f.close.id } })
    expect(row.filingOwner).toBe(approvalFirst ? 'Fixture owner' : 'Changed owner after preview')
    expect(await snapshotCount()).toBe(approvalFirst ? 1 : 0)
  })
}

for (const lockThrough of [false, true]) {
  for (const approvalFirst of [false, true]) {
    it.each(['match', 'delete'] as const)(`approval vs %s (approvalFirst=${approvalFirst}, lockThrough=${lockThrough})`, async operation => {
      vi.stubEnv('PERIOD_LOCKS_ENABLED', '1')
      try {
        const { userId, close } = f
        const other = operation === 'match' ? await addTransfer() : () => deleteTaxClose(userId, close.id)
        const hash = await validHash()
        const approve = () => approveFinalTaxClose(userId, close.id, hash, { lockThrough })
        const [winner, loser] = await raceAtRow(process.env.FINAL_APPROVAL_TEST_DATABASE_URL!, 'TaxClose', close.id,
          approvalFirst ? approve : other, approvalFirst ? other : approve)
        const deleted = !approvalFirst && operation === 'delete'
        const matched = !approvalFirst && operation === 'match'
        expect(winner).toMatchObject({ status: 'fulfilled', value: approvalFirst
          ? { isDraft: false, contentHash: hash, createdByUserId: userId }
          : deleted ? { id: close.id, deleted: true } : { closeId: close.id, matchedCents: 4000 } })
        expect(loser).toMatchObject({ status: 'rejected', reason: { status: deleted ? expect.toBeOneOf([404, 409]) : 409 } })
        if (approvalFirst && operation === 'delete') expect(loser).toMatchObject({ reason: { message: expect.stringContaining('frozen snapshots') } })
        if (approvalFirst && operation === 'match') expect(loser).toMatchObject({ reason: { code: 'CLOSE_FINALIZED' } })
        expect(await snapshotCount()).toBe(approvalFirst ? 1 : 0)
        expect(await db.movementMatch.count({ where: { closeId: close.id } })).toBe(matched ? 1 : 0)
        const lock = await db.periodLock.findUnique({ where: { userId } })
        expect(lock?.lockedThroughDate ?? null).toEqual(approvalFirst && lockThrough ? day('2025-12-31') : null)
        if (matched) expect(await validHash()).not.toBe(hash)
        if (deleted) {
          expect(await db.taxClose.findUnique({ where: { id: close.id } })).toBeNull()
          expect(await db.statementPeriod.count({ where: { closeId: close.id } })).toBe(0)
          expect(await db.allocationSet.count({ where: { closeId: close.id } })).toBe(0)
        }
      } finally { vi.unstubAllEnvs() }
    })
  }
}
