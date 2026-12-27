/**
 * Phase C validation — disposable Postgres suite.
 *
 * Only included by `vitest.phase-c-postgres.config.ts`, which validates an
 * explicit loopback URL with a `_test` database. Never point this at a
 * shared branch: the suite creates and deletes real rows. Run after
 * `prisma db push`; the suite applies the idempotent `docs/sql` scripts
 * itself: `period-lock-guard.sql`, `ledger-line-view.sql`,
 * `split-sum-guard.sql`.
 *
 * Covers docs/phase-c-design.md decisions 1-7 end to end on a real database:
 *   * zero-activity / balance attestation, exact-cent mismatch saved as
 *     MISMATCHED with the difference, re-stamping from mismatched;
 *   * never overwriting RECONCILED, the reconcile-after-attest trap, locked
 *     periods, and finalized closes;
 *   * bulk attestation skips (activity / non-unverified / statement lines);
 *   * final review counts attested months ready with disclosure, approval
 *     requires the acknowledgement, and a late import re-blocks (decision 2);
 *   * payee merge preview/apply: re-pointing all three relations, vendor
 *     inheritance vs conflict, locked rows, stale previews, idempotent
 *     replay after the sources are deleted, receipt name snapshots, and the
 *     owner-erasure sweep for receipts.
 *   * Slice D3 §7 A2: a €50-mismatch statement period is completed by an
 *     overlapping CSV import (existing `dedup.ts` adds only the missing
 *     −50 row), the read-only preview then recomputes +150 activity, and
 *     repeating the complete file adds zero rows.
 */

import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import pg from 'pg'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/prisma', async () => {
  const { PrismaPg } = await import('@prisma/adapter-pg')
  const { PrismaClient } = await import('@/generated/prisma/client')
  return { prisma: new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.PHASE_C_TEST_DATABASE_URL! }) }) }
})

import { prisma as db } from '@/lib/prisma'
import {
  attestStatementPeriod, bulkAttestZeroActivityPeriods, createTaxClose, getStatementPeriodDetail, reconcileStatementPeriod,
  updateTaxClose, upsertStatementPeriod,
} from './service'
import { processCSV } from '@/lib/csv-processor'
import { importHistory } from '@/lib/dedup'
import { approveFinalTaxClose, freezeTaxClose, getTaxCloseSnapshot, previewFinalTaxClose } from './report'
import {
  applyPayeeMerge, eraseOwnerPayeeMergeReceipts, previewPayeeMerge,
} from '@/lib/payees/merge'

const SQL_FILES = ['period-lock-guard.sql', 'ledger-line-view.sql', 'split-sum-guard.sql']
const day = (value: string) => new Date(`${value}T00:00:00.000Z`)

beforeAll(async () => {
  const client = new pg.Client({ connectionString: process.env.PHASE_C_TEST_DATABASE_URL! })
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
  const userId = `phase-c-owner-${token}`
  const institution = await db.institutionSchema.create({ data: { name: `Phase C bank ${token}`, country: 'US', csvMapping: {} } })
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
  await db.allocationSet.create({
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
  return { token, userId, account, property, incomeGroup, rentCategory, rentTx, close }
}

let f: Awaited<ReturnType<typeof seed>>
beforeEach(async () => {
  f = await seed()
})
afterAll(() => db.$disconnect())

const periodFor = (period: string) => db.statementPeriod.findFirstOrThrow({
  where: { closeId: f.close.id, accountId: f.account.id, period },
})

async function attestAllMonths() {
  const jan = await periodFor('2025-01')
  await attestStatementPeriod(f.userId, {
    periodId: jan.id, kind: 'BALANCE_DECLARED', openingBalanceCents: 0, closingBalanceCents: 10_000,
    note: 'Balances from January statement',
  })
  const bulk = await bulkAttestZeroActivityPeriods(f.userId, {
    closeId: f.close.id, accountIds: [f.account.id], kind: 'ZERO_ACTIVITY', note: 'Owner confirmed no activity',
  })
  expect(bulk.attestedCount).toBe(11)
}

describe('owner-attested statement periods', () => {
  it('stamps a genuinely empty month and exposes the attestation in the detail', async () => {
    const feb = await periodFor('2025-02')
    const result = await attestStatementPeriod(f.userId, {
      periodId: feb.id, kind: 'ZERO_ACTIVITY', note: 'Confirmed empty February',
    })
    expect(result).toMatchObject({ periodId: feb.id, status: 'owner_attested', kind: 'ZERO_ACTIVITY', ledgerNetCents: 0, differenceCents: null })
    expect(result.attestedAt).toBeTruthy()
    const detail = await getStatementPeriodDetail(f.userId, feb.id)
    expect(detail).toMatchObject({
      status: 'owner_attested', attestationKind: 'ZERO_ACTIVITY', attestationNote: 'Confirmed empty February', attestedVia: 'MCP',
    })
    expect(detail.attestedAt).toBeTruthy()
  })

  it('refuses a zero-activity stamp when ledger rows exist, writing nothing', async () => {
    const jan = await periodFor('2025-01')
    await expect(attestStatementPeriod(f.userId, {
      periodId: jan.id, kind: 'ZERO_ACTIVITY', note: 'Was empty, trust me',
    })).rejects.toMatchObject({ status: 409, code: 'ATTESTATION_HAS_ACTIVITY' })
    expect((await periodFor('2025-01')).status).toBe('UNVERIFIED')
  })

  it('stamps a balance attestation only on an exact tie, storing the balances', async () => {
    const jan = await periodFor('2025-01')
    const result = await attestStatementPeriod(f.userId, {
      periodId: jan.id, kind: 'BALANCE_DECLARED', openingBalanceCents: 0, closingBalanceCents: 10_000, note: 'From January statement',
    })
    expect(result).toMatchObject({ status: 'owner_attested', expectedClosingBalanceCents: 10_000, differenceCents: 0 })
    const row = await periodFor('2025-01')
    expect(row.status).toBe('OWNER_ATTESTED')
    expect(Number(row.openingBalance)).toBe(0)
    expect(Number(row.closingBalance)).toBe(100)
    expect(Number(row.statementActivity)).toBe(100)
    expect(row.attestedAt).toBeTruthy()
  })

  it('saves a failed balance attempt as MISMATCHED with the exact difference, then allows a corrected re-stamp (decisions 3+4)', async () => {
    const feb = await periodFor('2025-02')
    const failed = await attestStatementPeriod(f.userId, {
      periodId: feb.id, kind: 'BALANCE_DECLARED', openingBalanceCents: 10_000, closingBalanceCents: 99_900, note: 'From February statement',
    })
    expect(failed).toMatchObject({ status: 'mismatched', expectedClosingBalanceCents: 10_000, declaredClosingBalanceCents: 99_900, differenceCents: 89_900, attestedAt: null })
    const row = await periodFor('2025-02')
    expect(row.status).toBe('MISMATCHED')
    expect(row.attestationKind).toBe('BALANCE_DECLARED')
    expect(row.attestationNote).toBe('From February statement')
    expect(row.attestedAt).toBeNull()
    expect(Number(row.closingBalance)).toBe(999)

    const corrected = await attestStatementPeriod(f.userId, {
      periodId: feb.id, kind: 'BALANCE_DECLARED', openingBalanceCents: 10_000, closingBalanceCents: 10_000, note: 'Corrected from February statement',
    })
    expect(corrected.status).toBe('owner_attested')
    expect((await periodFor('2025-02')).status).toBe('OWNER_ATTESTED')
  })

  it('never overwrites a reconciled period', async () => {
    const mar = await periodFor('2025-03')
    await db.statementPeriod.update({ where: { id: mar.id }, data: { status: 'RECONCILED', sourceEvidence: 'stmt-mar' } })
    await expect(attestStatementPeriod(f.userId, {
      periodId: mar.id, kind: 'ZERO_ACTIVITY', note: 'Confirming March too',
    })).rejects.toMatchObject({ status: 409, code: 'ALREADY_RECONCILED' })
    expect((await periodFor('2025-03')).status).toBe('RECONCILED')
  })

  it('refuses to reconcile over an owner stamp (the silent-erase trap)', async () => {
    const feb = await periodFor('2025-02')
    await attestStatementPeriod(f.userId, { periodId: feb.id, kind: 'ZERO_ACTIVITY', note: 'Confirmed empty February' })
    await expect(reconcileStatementPeriod(f.userId, feb.id))
      .rejects.toMatchObject({ status: 409, code: 'ALREADY_OWNER_ATTESTED' })
    expect((await periodFor('2025-02')).status).toBe('OWNER_ATTESTED')
  })

  it('rejects attestation inside a locked period', async () => {
    await db.periodLock.create({
      data: { userId: f.userId, lockedThroughDate: day('2025-03-31'), reason: 'Test lock', source: 'TEST' },
    })
    const feb = await periodFor('2025-02')
    await expect(attestStatementPeriod(f.userId, {
      periodId: feb.id, kind: 'ZERO_ACTIVITY', note: 'Confirmed empty February',
    })).rejects.toMatchObject({ status: 409, code: 'PERIOD_LOCKED' })
    expect((await periodFor('2025-02')).status).toBe('UNVERIFIED')
  })

  it('refuses attestation on a finalized close', async () => {
    await db.taxClose.update({ where: { id: f.close.id }, data: { status: 'RECONCILED' } })
    const feb = await periodFor('2025-02')
    await expect(attestStatementPeriod(f.userId, {
      periodId: feb.id, kind: 'ZERO_ACTIVITY', note: 'Confirmed empty February',
    })).rejects.toMatchObject({ status: 409, code: 'CLOSE_FINALIZED' })
  })

  it('bulk-stamps empty months with one shared note and skips active ones', async () => {
    const result = await bulkAttestZeroActivityPeriods(f.userId, {
      closeId: f.close.id, accountIds: [f.account.id], kind: 'ZERO_ACTIVITY', note: 'Owner confirmed empty months',
    })
    expect(result).toEqual({
      closeId: f.close.id, attestedCount: 11, skippedWithActivityCount: 1,
      skippedNonUnverifiedCount: 0, skippedWithStatementLinesCount: 0,
    })
    const feb = await periodFor('2025-02')
    expect(feb.status).toBe('OWNER_ATTESTED')
    expect(feb.attestationNote).toBe('Owner confirmed empty months')
    expect((await periodFor('2025-01')).status).toBe('UNVERIFIED')
  })

  it('bulk skips months with statement lines and months already stamped', async () => {
    const jun = await periodFor('2025-06')
    await db.statementLine.create({
      data: { userId: f.userId, periodId: jun.id, date: day('2025-06-05'), amount: '1.00' },
    })
    // Single-stamp path refuses too: a month with statement lines gets reconciled, not stamped empty.
    await expect(attestStatementPeriod(f.userId, {
      periodId: jun.id, kind: 'ZERO_ACTIVITY', note: 'Confirming June is empty',
    })).rejects.toMatchObject({ status: 409, code: 'STATEMENT_LINES_PRESENT' })
    const apr = await periodFor('2025-04')
    await attestStatementPeriod(f.userId, { periodId: apr.id, kind: 'CLOSED_ACCOUNT', note: 'Account closed in April' })
    const result = await bulkAttestZeroActivityPeriods(f.userId, {
      closeId: f.close.id, accountIds: [f.account.id], kind: 'ZERO_ACTIVITY', note: 'Owner confirmed empty months',
    })
    expect(result).toMatchObject({
      attestedCount: 9, skippedWithActivityCount: 1, skippedNonUnverifiedCount: 1, skippedWithStatementLinesCount: 1,
    })
    expect((await periodFor('2025-06')).status).toBe('UNVERIFIED')
  })
})

describe('final review with owner-attested periods', () => {
  it('counts attested months ready, requires the acknowledgement server-side, and embeds coverage in the snapshot', async () => {
    await attestAllMonths()
    const { finalReview } = await previewFinalTaxClose(f.userId, f.close.id)
    expect(finalReview).toMatchObject({
      blockers: [], unreadyPeriods: 0, reconciledCount: 0, ownerAttestedCount: 12,
      previewHash: expect.stringMatching(/^[a-f0-9]{64}$/),
    })
    expect(finalReview.ownerAttestedPeriods).toHaveLength(12)
    expect(finalReview.ownerAttestedPeriods[0]).toMatchObject({ accountName: 'Checking', kind: 'BALANCE_DECLARED' })

    await expect(approveFinalTaxClose(f.userId, f.close.id, finalReview.previewHash!))
      .rejects.toMatchObject({ status: 409, code: 'OWNER_ATTESTED_ACK_REQUIRED' })
    expect(await db.closeSnapshot.count({ where: { closeId: f.close.id, isDraft: false } })).toBe(0)

    const frozen = await approveFinalTaxClose(f.userId, f.close.id, finalReview.previewHash!, { acknowledgeOwnerAttestedPeriods: true })
    expect(frozen.isDraft).toBe(false)
    const snapshot = await getTaxCloseSnapshot(f.userId, frozen.id)
    const sourceVersions = snapshot.sourceVersions as {
      statementCoverage: { reconciledCount: number; ownerAttestedCount: number }
      reconciliation: Record<string, number>
    }
    expect(sourceVersions.statementCoverage).toEqual({ reconciledCount: 0, ownerAttestedCount: 12 })
    expect(sourceVersions.reconciliation.owner_attested).toBe(12)
    expect(sourceVersions.reconciliation.reconciled).toBe(0)
  })

  it('re-blocks at final review when a late import breaks a zero-activity stamp', async () => {
    await attestAllMonths()
    await db.transaction.create({
      data: {
        accountId: f.account.id, date: day('2025-02-05'), amount: '5.00', description: 'Late February item',
        duplicateHash: `dup-${f.token}-late`, rawData: {},
      },
    })
    const { finalReview } = await previewFinalTaxClose(f.userId, f.close.id)
    expect(finalReview.unreadyPeriods).toBe(1)
    expect(finalReview.previewHash).toBeNull()
    expect(finalReview.ownerAttestedCount).toBe(12)
  })
})

describe('payee merge', () => {
  async function seedPayees() {
    const vendorA = await db.vendor.create({ data: { userId: f.userId, name: `Vendor A ${f.token}` } })
    const category = await db.category.create({ data: { userId: f.userId, groupId: f.incomeGroup.id, name: 'Supplies' } })
    const target = await db.payee.create({ data: { userId: f.userId, name: 'Home Depot' } })
    const source1 = await db.payee.create({
      data: { userId: f.userId, name: 'HOME DEPOT #123', vendorId: vendorA.id, defaultCategoryId: category.id },
    })
    const source2 = await db.payee.create({
      data: { userId: f.userId, name: 'Home Depot Store', vendorId: vendorA.id, defaultCategoryId: category.id },
    })
    const tx = (payeeId: string, date: string, amount: string, suffix: string) => db.transaction.create({
      data: { accountId: f.account.id, date: day(date), amount, description: 'Supplies', payeeId, duplicateHash: `dup-${f.token}-${suffix}`, rawData: {} },
    })
    await tx(source1.id, '2025-02-06', '-10.00', 'hd1')
    await tx(source1.id, '2025-03-07', '-20.00', 'hd2')
    await tx(source2.id, '2025-04-08', '-30.00', 'hd3')
    const rule = await db.categorizationRule.create({
      data: { userId: f.userId, name: 'HD rule', conditions: {}, categoryName: 'Supplies', payeeId: source1.id },
    })
    const suggestion = await db.ruleSuggestion.create({
      data: {
        userId: f.userId, conditions: {}, categoryName: 'Supplies', confidence: 'HIGH', impact: 'few rows',
        reasoning: 'looks like supplies', sourceEdits: {}, payeeId: source2.id, payeeName: source2.name,
      },
    })
    return { vendorA, category, target, source1, source2, rule, suggestion }
  }

  it('previews counts, inheritance and a deterministic hash', async () => {
    const { vendorA, category, target, source1, source2 } = await seedPayees()
    const preview = await previewPayeeMerge(f.userId, { targetPayeeId: target.id, sourcePayeeIds: [source1.id, source2.id] })
    expect(preview.previewHash).toMatch(/^[0-9a-f]{64}$/)
    expect(preview).toMatchObject({
      targetPayeeName: 'Home Depot', totalTransactionCount: 3, totalRuleCount: 1, totalSuggestionCount: 1,
      lockedCount: 0, vendorConflict: false, inheritedVendorId: vendorA.id, inheritedDefaultCategoryId: category.id,
    })
    expect(preview.sources).toContainEqual(expect.objectContaining({
      payeeId: source1.id, payeeName: 'HOME DEPOT #123', transactionCount: 2, earliestDate: '2025-02-06', latestDate: '2025-03-07',
    }))
    const reordered = await previewPayeeMerge(f.userId, { targetPayeeId: target.id, sourcePayeeIds: [source2.id, source1.id] })
    expect(reordered.previewHash).toBe(preview.previewHash)
  })

  it('applies atomically: re-points all three relations, inherits, deletes sources, and stores the named receipt', async () => {
    const { vendorA, category, target, source1, source2, rule, suggestion } = await seedPayees()
    const preview = await previewPayeeMerge(f.userId, { targetPayeeId: target.id, sourcePayeeIds: [source1.id, source2.id] })
    const result = await applyPayeeMerge(f.userId, {
      targetPayeeId: target.id, sourcePayeeIds: [source1.id, source2.id],
      expectedPreviewHash: preview.previewHash, idempotencyKey: 'merge-hd-1',
    })
    expect(result).toMatchObject({ mergedCount: 3, replayed: false, targetPayeeName: 'Home Depot' })
    expect(result.sourcePayeeNames.sort()).toEqual(['HOME DEPOT #123', 'Home Depot Store'])

    expect(await db.transaction.count({ where: { payeeId: target.id, account: { userId: f.userId }, description: 'Supplies' } })).toBe(3)
    expect((await db.categorizationRule.findFirstOrThrow({ where: { id: rule.id } })).payeeId).toBe(target.id)
    const suggestionAfter = await db.ruleSuggestion.findFirstOrThrow({ where: { id: suggestion.id } })
    expect(suggestionAfter.payeeId).toBe(target.id)
    expect(suggestionAfter.payeeName).toBe('Home Depot')
    expect(await db.payee.findFirst({ where: { id: source1.id } })).toBeNull()
    expect(await db.payee.findFirst({ where: { id: source2.id } })).toBeNull()
    const targetAfter = await db.payee.findFirstOrThrow({ where: { id: target.id } })
    expect(targetAfter.vendorId).toBe(vendorA.id)
    expect(targetAfter.defaultCategoryId).toBe(category.id)

    const receipt = await db.payeeMergeReceipt.findUniqueOrThrow({
      where: { userId_idempotencyKey: { userId: f.userId, idempotencyKey: 'merge-hd-1' } },
    })
    expect(receipt.mergedCount).toBe(3)
    expect(receipt.targetPayeeName).toBe('Home Depot')
    expect(receipt.sourcePayeeNames.sort()).toEqual(['HOME DEPOT #123', 'Home Depot Store'])
    expect(receipt.sourcePayeeIds.sort()).toEqual([source1.id, source2.id].sort())
  })

  it('replays with the same key and hash after the sources are gone, and refuses the same key with a different hash', async () => {
    const { target, source1, source2 } = await seedPayees()
    const preview = await previewPayeeMerge(f.userId, { targetPayeeId: target.id, sourcePayeeIds: [source1.id, source2.id] })
    const input = {
      targetPayeeId: target.id, sourcePayeeIds: [source1.id, source2.id],
      expectedPreviewHash: preview.previewHash, idempotencyKey: 'merge-replay-1',
    }
    const first = await applyPayeeMerge(f.userId, input)
    const replay = await applyPayeeMerge(f.userId, input)
    expect(replay).toMatchObject({ id: first.id, mergedCount: 3, replayed: true })
    expect(await db.payeeMergeReceipt.count({ where: { userId: f.userId } })).toBe(1)

    await expect(applyPayeeMerge(f.userId, { ...input, expectedPreviewHash: '0'.repeat(64) }))
      .rejects.toMatchObject({ status: 409, code: 'IDEMPOTENCY_CONFLICT' })
  })

  it('refuses a stale preview without writing', async () => {
    const { target, source1, source2 } = await seedPayees()
    const preview = await previewPayeeMerge(f.userId, { targetPayeeId: target.id, sourcePayeeIds: [source1.id, source2.id] })
    await db.transaction.create({
      data: {
        accountId: f.account.id, date: day('2025-05-09'), amount: '-5.00', description: 'Supplies',
        payeeId: source1.id, duplicateHash: `dup-${f.token}-hd-stale`, rawData: {},
      },
    })
    await expect(applyPayeeMerge(f.userId, {
      targetPayeeId: target.id, sourcePayeeIds: [source1.id, source2.id],
      expectedPreviewHash: preview.previewHash, idempotencyKey: 'merge-stale-1',
    })).rejects.toMatchObject({ status: 409, code: 'STALE_PREVIEW' })
    expect(await db.payee.findFirst({ where: { id: source1.id } })).not.toBeNull()
    expect(await db.payeeMergeReceipt.count({ where: { userId: f.userId } })).toBe(0)
  })

  it('refuses conflicting vendor links', async () => {
    const { target, source1, source2 } = await seedPayees()
    const vendorB = await db.vendor.create({ data: { userId: f.userId, name: `Vendor B ${f.token}` } })
    await db.payee.update({ where: { id: source2.id }, data: { vendorId: vendorB.id } })
    const preview = await previewPayeeMerge(f.userId, { targetPayeeId: target.id, sourcePayeeIds: [source1.id, source2.id] })
    expect(preview.vendorConflict).toBe(true)
    await expect(applyPayeeMerge(f.userId, {
      targetPayeeId: target.id, sourcePayeeIds: [source1.id, source2.id],
      expectedPreviewHash: preview.previewHash, idempotencyKey: 'merge-vendor-1',
    })).rejects.toMatchObject({ status: 409, code: 'VENDOR_CONFLICT' })
    expect(await db.payee.findFirst({ where: { id: source1.id } })).not.toBeNull()
  })

  it('refuses merges touching locked-period transactions, naming count and earliest date', async () => {
    const { target, source1, source2 } = await seedPayees()
    await db.periodLock.create({
      data: { userId: f.userId, lockedThroughDate: day('2025-02-28'), reason: 'Test lock', source: 'TEST' },
    })
    const preview = await previewPayeeMerge(f.userId, { targetPayeeId: target.id, sourcePayeeIds: [source1.id, source2.id] })
    expect(preview.lockedCount).toBe(1)
    expect(preview.earliestLockedDate).toBe('2025-02-06')
    await expect(applyPayeeMerge(f.userId, {
      targetPayeeId: target.id, sourcePayeeIds: [source1.id, source2.id],
      expectedPreviewHash: preview.previewHash, idempotencyKey: 'merge-locked-1',
    })).rejects.toMatchObject({ status: 409, code: 'PERIOD_LOCKED' })
  })

  it('returns a uniform not-found for foreign payees', async () => {
    const { target, source1 } = await seedPayees()
    await expect(previewPayeeMerge('foreign-user', { targetPayeeId: target.id, sourcePayeeIds: [source1.id] }))
      .rejects.toMatchObject({ status: 404 })
  })

  it('sweeps receipts on owner erasure, idempotently', async () => {
    const { target, source1, source2 } = await seedPayees()
    const preview = await previewPayeeMerge(f.userId, { targetPayeeId: target.id, sourcePayeeIds: [source1.id, source2.id] })
    await applyPayeeMerge(f.userId, {
      targetPayeeId: target.id, sourcePayeeIds: [source1.id, source2.id],
      expectedPreviewHash: preview.previewHash, idempotencyKey: 'merge-erase-1',
    })
    await expect(eraseOwnerPayeeMergeReceipts(f.userId, db)).resolves.toEqual({ receipts: 1 })
    await expect(eraseOwnerPayeeMergeReceipts(f.userId, db)).resolves.toEqual({ receipts: 0 })
    expect(await db.payeeMergeReceipt.count({ where: { userId: f.userId } })).toBe(0)
  })
})

describe('historical scope locks (archived accounts)', () => {
  const archive = (accountId: string) => db.account.update({ where: { id: accountId }, data: { archivedAt: new Date() } })

  it('creates a close for an archived account, seeding its periods', async () => {
    await archive(f.account.id)
    const close = await createTaxClose(f.userId, { taxYear: 2024, accountIds: [f.account.id] })
    expect(await db.statementPeriod.count({ where: { closeId: close.id, accountId: f.account.id } })).toBe(12)
  })

  it('adds an archived account to an existing close via updateTaxClose', async () => {
    const added = await db.account.create({ data: {
      userId: f.userId, institutionSchemaId: f.account.institutionSchemaId, name: 'Old Savings', type: 'SAVINGS', currency: 'USD',
    } })
    await archive(added.id)
    const current = await db.taxClose.findUniqueOrThrow({ where: { id: f.close.id } })
    const result = await updateTaxClose(f.userId, {
      closeId: f.close.id, expectedUpdatedAt: current.updatedAt.toISOString(), accountIds: [f.account.id, added.id],
    })
    expect(result.addedAccountIds).toEqual([added.id])
    expect(result.seededPeriods).toBe(12)
  })

  it('freezes identical hashes before and after archiving the close account', async () => {
    const first = await freezeTaxClose(f.userId, f.close.id)
    await archive(f.account.id)
    const second = await freezeTaxClose(f.userId, f.close.id)
    expect(second.contentHash).toBe(first.contentHash)
  })

  it('blocks close creation while the account row is locked elsewhere', async () => {
    const client = new pg.Client({ connectionString: process.env.PHASE_C_TEST_DATABASE_URL! })
    await client.connect()
    try {
      await client.query('BEGIN')
      await client.query('SELECT id FROM "Account" WHERE id = $1 FOR UPDATE', [f.account.id])
      let settled = false
      const pending = createTaxClose(f.userId, { taxYear: 2024, accountIds: [f.account.id] })
        .then(() => { settled = true }, () => { settled = true })
      await new Promise(resolve => setTimeout(resolve, 300))
      expect(settled).toBe(false)
      await client.query('ROLLBACK')
      await pending
      expect(settled).toBe(true)
    } finally {
      await client.end().catch(() => undefined)
    }
  }, 15_000)
})

describe('Slice D3 A2 — overlapping CSV import completed by dedup, then live preview', () => {
  const febRange = { gte: day('2025-02-01'), lt: day('2025-03-01') }

  function csvRows(csv: string) {
    const result = processCSV(csv, {
      dateCol: 'Date', descCol: 'Description', amountCol: 'Amount', amountSign: 'normal',
    }, f.account.id)
    expect(result.errors).toEqual([])
    return result.rows
  }

  // The dedup commit core of POST /api/transactions/import (route.ts:130-205):
  // history snapshot → reconcile the complete file → allocate fresh rows →
  // createMany skipDuplicates. Rules/categorization/jobs are orthogonal to
  // duplicate detection and intentionally out of this scenario.
  async function commitImport(rows: ReturnType<typeof csvRows>) {
    return db.$transaction(async tx => {
      const history = await importHistory(tx, f.account.id, rows)
      const candidates = history.reconcile(rows)
      const fresh = candidates.filter(row => !row.isDuplicate)
      const allocated = history.allocate(fresh)
      const { count } = allocated.length
        ? await tx.transaction.createMany({
            data: allocated.map(row => ({
              accountId: f.account.id,
              date: row.date,
              amount: row.amount,
              description: row.description,
              duplicateHash: row.duplicateHash,
              rawData: row.rawData,
              tags: [],
            })),
            skipDuplicates: true,
          })
        : { count: 0 }
      return { candidates, count }
    })
  }

  const febTransactions = () => db.transaction.findMany({
    where: { accountId: f.account.id, date: febRange },
    orderBy: [{ date: 'asc' }, { id: 'asc' }],
  })

  it('adds only the missing −50 on overlap, previews +150 activity, then repeats with zero duplicates', async () => {
    const feb = await periodFor('2025-02')
    await upsertStatementPeriod(f.userId, {
      closeId: f.close.id, accountId: f.account.id, period: '2025-02',
      openingBalanceCents: 100_000, closingBalanceCents: 115_000,
      sourceEvidence: 'february-statement.pdf',
      lines: [
        { date: '2025-02-05', amountCents: 20_000, reference: 'top-up' },
        { date: '2025-02-20', amountCents: -5_000, reference: 'fee' },
      ],
      timingItems: [],
    })
    // upsert seeds stored statementActivity at 0.00 on create — the €50
    // mismatch below must be visible only through the live recomputation.
    expect(Number((await periodFor('2025-02')).statementActivity)).toBe(0)

    const partialCsv = 'Date,Description,Amount\n2025-02-05,Top-up credit,200.00\n'
    const completeCsv = `${partialCsv}2025-02-20,Bank fee,-50.00\n`

    const first = await commitImport(csvRows(partialCsv))
    expect(first.count).toBe(1)
    expect((await febTransactions()).map(tx => tx.description)).toEqual(['Top-up credit'])

    // Pre-seeded mismatch: statement activity +150 (live from lines) vs
    // ledger +200 — the −50 fee line is statement-only, unexplained +50.
    const before = await getStatementPeriodDetail(f.userId, feb.id)
    expect(before).toMatchObject({ status: 'unverified', statementActivityCents: 15_000 })
    expect(before.preview).toMatchObject({
      basis: 'bank_comparison', status: 'mismatched', storedStatus: 'unverified',
      staleAgainstStoredStatus: true, statementProvided: true,
      statementActivityCents: 15_000, ledgerActivityCents: 20_000, balanceTies: true,
      unexplainedDifferenceCents: 5_000, unmatchedLedgerEntryIds: [], unexplainedLedgerEntryIds: [],
    })
    expect(before.preview.matches).toEqual([
      { statementLineId: expect.any(String), ledgerEntryId: before.ledgerEntries[0].id },
    ])
    expect(before.preview.unmatchedStatementLineIds).toHaveLength(1)
    expect(before.preview.reasons).toEqual(expect.arrayContaining([
      'unmatched_statement_lines', 'unexplained_difference',
    ]))
    // The preview is read-only: stored status/activity are untouched.
    expect((await periodFor('2025-02')).status).toBe('UNVERIFIED')
    expect(Number((await periodFor('2025-02')).statementActivity)).toBe(0)

    // Overlapping complete file: dedup adds only the missing −50 row.
    const overlap = await commitImport(csvRows(completeCsv))
    expect(overlap.candidates.map(candidate => ({
      description: candidate.description,
      isDuplicate: candidate.isDuplicate,
      existingCount: candidate.existingCount,
    }))).toEqual([
      { description: 'Top-up credit', isDuplicate: true, existingCount: 1 },
      { description: 'Bank fee', isDuplicate: false, existingCount: 0 },
    ])
    expect(overlap.count).toBe(1)
    const febTxs = await febTransactions()
    expect(febTxs.map(tx => tx.description)).toEqual(['Top-up credit', 'Bank fee'])
    expect(febTxs.map(tx => Number(tx.amount))).toEqual([200, -50])

    // Return + preview: activity updates to +150 and both lines match.
    const after = await getStatementPeriodDetail(f.userId, feb.id)
    expect(after.statementActivityCents).toBe(15_000)
    expect(after.preview).toMatchObject({
      basis: 'bank_comparison', status: 'reconciled', storedStatus: 'unverified',
      staleAgainstStoredStatus: true, statementActivityCents: 15_000, ledgerActivityCents: 15_000,
      balanceTies: true, unexplainedDifferenceCents: 0,
      unmatchedStatementLineIds: [], unmatchedLedgerEntryIds: [], unexplainedLedgerEntryIds: [],
      reasons: [],
    })
    expect(after.preview.matches).toHaveLength(2)
    // Still read-only: the stored period was not silently reconciled by a GET.
    expect((await periodFor('2025-02')).status).toBe('UNVERIFIED')

    // Repeating the complete file adds zero rows (hashes are stable).
    const totalBeforeRepeat = await db.transaction.count({ where: { accountId: f.account.id } })
    const repeatRows = csvRows(completeCsv)
    expect(repeatRows.map(row => row.duplicateHash)).toEqual(
      csvRows(completeCsv).map(row => row.duplicateHash),
    )
    const repeat = await commitImport(repeatRows)
    expect(repeat.candidates.map(candidate => candidate.isDuplicate)).toEqual([true, true])
    expect(repeat.candidates.map(candidate => candidate.existingCount)).toEqual([1, 1])
    expect(repeat.count).toBe(0)
    expect(await db.transaction.count({ where: { accountId: f.account.id } })).toBe(totalBeforeRepeat)
    expect(await febTransactions()).toHaveLength(2)

    const repeated = await getStatementPeriodDetail(f.userId, feb.id)
    expect(repeated.preview).toMatchObject({
      status: 'reconciled', statementActivityCents: 15_000, ledgerActivityCents: 15_000,
    })
    expect(repeated.preview.matches).toHaveLength(2)
  })
})
