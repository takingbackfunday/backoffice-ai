/**
 * Debt payment splits — disposable Postgres suite (Checkpoint C).
 *
 * Only included by `vitest.debt-splits-postgres.config.ts`. Covers: payment
 * rule CRUD + owner isolation, anchored preview from real anchor/payment
 * rows, lease-memo refusal, propose → review → resolve apply through the
 * shared split core (principal lines carry the debtId), stale rejection
 * writing nothing, request-id replay, and discard. R3 escrow: rule-config
 * validation, batch-apply split-linked CONTRIBUTION entries, generic
 * re-split cascade, and the period-lock trigger on EscrowEntry.
 */
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import pg from 'pg'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'

vi.mock('@/lib/prisma', async () => {
  const { PrismaPg } = await import('@prisma/adapter-pg')
  const { PrismaClient } = await import('@/generated/prisma/client')
  return { prisma: new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DEBT_SPLITS_TEST_DATABASE_URL! }) }) }
})

import { prisma as db } from '@/lib/prisma'
import { getTransactionSplits, setTransactionSplits } from '@/lib/ledger/splits-service'
import { applyMovementMatch, createTaxClose } from '@/lib/tax-close/service'
import { raceAtRow } from '@/lib/tax-close/race-at-row.postgres-helper'
import { deletePaymentRule, getPaymentRule, previewForDebt, upsertPaymentRule } from './service'
import { createEscrowService } from './escrow-service'
import { debtSplitBatchStore } from './batch-server'
import { DebtSplitError } from './policy'

const SQL_FILES = ['period-lock-guard.sql', 'ledger-line-view.sql', 'split-sum-guard.sql']
const day = (value: string) => new Date(`${value}T00:00:00.000Z`)

beforeAll(async () => {
  const client = new pg.Client({ connectionString: process.env.DEBT_SPLITS_TEST_DATABASE_URL! })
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
  const userId = `debt-owner-${token}`
  const foreign = `debt-other-${token}`
  const institution = await db.institutionSchema.create({ data: { name: `Debt bank ${token}`, country: 'US', csvMapping: {} } })
  const account = await db.account.create({ data: { userId, institutionSchemaId: institution.id, name: 'Checking', type: 'CHECKING', currency: 'USD' } })
  const property = await db.project.create({ data: { userId, name: 'Maple', slug: `maple-${token}`, type: 'PROPERTY' } })
  const principalGroup = await db.categoryGroup.create({ data: { userId, name: 'Debt payments', taxType: 'expense', scheduleRef: 'E' } })
  const interestGroup = await db.categoryGroup.create({ data: { userId, name: 'Mortgage interest', taxType: 'expense', scheduleRef: 'E' } })
  const principalCat = await db.category.create({ data: { userId, groupId: principalGroup.id, name: 'Loan principal', statementRole: 'LOAN_PRINCIPAL' } })
  const interestCat = await db.category.create({ data: { userId, groupId: interestGroup.id, name: 'Mortgage interest' } })
  const escrowCat = await db.category.create({ data: { userId, groupId: interestGroup.id, name: 'Mortgage escrow', statementRole: 'ESCROW' } })
  const foreignCat = await db.category.create({
    data: {
      userId: foreign,
      groupId: (await db.categoryGroup.create({ data: { userId: foreign, name: 'Foreign' } })).id,
      name: 'Foreign',
    },
  })
  const debt = await db.debt.create({
    data: { userId, projectId: property.id, creditor: 'First Bank', kind: 'VEHICLE', interestRatePct: '6.125', monthlyPayment: '1000.00' },
  })
  await db.debtBalance.createMany({
    data: [
      { debtId: debt.id, date: day('2026-01-01'), balance: '120000.00' },
      { debtId: debt.id, date: day('2026-04-01'), balance: '118831.55' },
    ],
  })
  const pay = (suffix: string, date: string, description = 'Vehicle loan payment') => db.transaction.create({
    data: {
      accountId: account.id, date: day(date), amount: '-1000.00', description,
      categoryId: principalCat.id, projectId: property.id,
      duplicateHash: `dup-${token}-${suffix}`, rawData: {},
    },
  })
  const payments = [
    await pay('p1', '2026-01-15'),
    await pay('p2', '2026-02-15'),
    await pay('p3', '2026-03-15'),
  ]
  return { token, userId, foreign, account, property, principalCat, interestCat, escrowCat, foreignCat, debt, payments }
}

let f: Awaited<ReturnType<typeof seed>>
beforeEach(async () => {
  f = await seed()
})
afterEach(() => vi.unstubAllEnvs())
afterAll(() => db.$disconnect())

function ruleInput() {
  return {
    matchAccountId: f.account.id,
    scheduledPaymentCents: 100_000,
    principalCategoryId: f.principalCat.id,
    interestCategoryId: f.interestCat.id,
    workspaceId: f.property.id,
  }
}

it('upserts, reads and deletes the payment rule with owner isolation', async () => {
  const created = await upsertPaymentRule(f.userId, f.debt.id, ruleInput())
  expect(created).toMatchObject({ debtId: f.debt.id, scheduledPayment: '1000.00', isActive: true })
  expect(await getPaymentRule(f.userId, f.debt.id)).toMatchObject({ id: created.id })
  const omitted = { ...ruleInput(), workspaceId: undefined }
  expect(await upsertPaymentRule(f.userId, f.debt.id, omitted)).toMatchObject({ workspaceId: f.property.id })
  expect(await upsertPaymentRule(f.userId, f.debt.id, { ...omitted, workspaceId: null })).toMatchObject({ workspaceId: null })

  await expect(getPaymentRule(f.foreign, f.debt.id)).rejects.toMatchObject({ status: 404 })
  await expect(upsertPaymentRule(f.userId, f.debt.id, { ...ruleInput(), principalCategoryId: f.foreignCat.id }))
    .rejects.toMatchObject({ status: 404 })
  await expect(upsertPaymentRule(f.userId, f.debt.id, {
    scheduledPaymentCents: 100_000,
    principalCategoryId: f.principalCat.id,
    interestCategoryId: f.interestCat.id,
  })).rejects.toMatchObject({ status: 400 })

  await deletePaymentRule(f.userId, f.debt.id)
  expect(await getPaymentRule(f.userId, f.debt.id)).toBeNull()
})

it('previews anchored principal/interest from DB anchors and payments', async () => {
  await upsertPaymentRule(f.userId, f.debt.id, ruleInput())
  const { preview } = await previewForDebt(db, f.userId, f.debt.id)
  expect(preview.mode).toBe('ANCHORED')
  expect(preview.window).toMatchObject({ principalCents: 116_845, paymentsCents: 300_000, interestCents: 183_155 })
  expect(preview.payments.map((p) => p.interestCents)).toEqual([61_250, 61_052, 60_853])
  expect(preview.payments.map((p) => p.principalCents)).toEqual([38_750, 38_948, 39_147])
})

it('refuses the preview when a matched payment mentions a lease', async () => {
  await upsertPaymentRule(f.userId, f.debt.id, ruleInput())
  await db.transaction.create({
    data: {
      accountId: f.account.id, date: day('2026-02-20'), amount: '-500.00', description: 'Equipment lease payment',
      duplicateHash: `dup-${f.token}-lease`, rawData: {},
    },
  })
  await expect(previewForDebt(db, f.userId, f.debt.id)).rejects.toThrow(/lease/i)
})

it('refuses to expose or reseal a debt assignment when its project is no longer owned', async () => {
  await upsertPaymentRule(f.userId, f.debt.id, ruleInput())
  const propose = () => debtSplitBatchStore.propose(f.userId, { requestId: randomUUID(), debtId: f.debt.id })
  const { id } = await propose()
  const original = await debtSplitBatchStore.review(f.userId, id)
  await db.project.update({ where: { id: f.property.id }, data: { userId: f.foreign } })
  await expect(debtSplitBatchStore.review(f.userId, id)).rejects.toMatchObject({ status: 404 })
  await expect(debtSplitBatchStore.resolve(f.userId, id, original.reviewVersion, 'apply')).rejects.toThrow()
  expect(await db.transactionSplit.count({ where: { userId: f.userId } })).toBe(0)
  expect(await db.escrowEntry.count({ where: { userId: f.userId } })).toBe(0)
  await expect(propose()).rejects.toMatchObject({ status: 409 })
  expect(await db.debtSplitBatch.findUniqueOrThrow({ where: { id } })).toMatchObject({
    payload: original.payload, reviewVersion: original.reviewVersion, state: 'PENDING',
  })
})

it('proposes, reviews and applies splits through the shared split core', async () => {
  await upsertPaymentRule(f.userId, f.debt.id, ruleInput())
  const requestId = randomUUID()
  const receipt = await debtSplitBatchStore.propose(f.userId, { requestId, debtId: f.debt.id })
  expect(receipt).toMatchObject({ status: 'pending', debtId: f.debt.id, selectedCount: 3, changedCount: 3 })

  // Idempotent replay: same request id returns the same batch.
  const replay = await debtSplitBatchStore.propose(f.userId, { requestId, debtId: f.debt.id })
  expect(replay.id).toBe(receipt.id)

  const review = await debtSplitBatchStore.review(f.userId, receipt.id)
  expect(review.isStale).toBe(false)
  expect(review.payload.rows).toHaveLength(3)

  const applied = await debtSplitBatchStore.resolve(f.userId, receipt.id, review.reviewVersion, 'apply')
  expect(applied.status).toBe('applied')

  const state = await getTransactionSplits(f.userId, f.payments[0].id)
  expect(state.splitRevision).toBe(1)
  expect(state.splits).toEqual([
    expect.objectContaining({ amountCents: -38_750, categoryId: f.principalCat.id, debtId: f.debt.id }),
    expect.objectContaining({ amountCents: -61_250, categoryId: f.interestCat.id, debtId: null }),
  ])
  // Parent cleared while split (shared split semantics).
  expect(state.splits.length).toBe(2)
})

it.each([
  { matchFirst: true, priorLock: true }, { matchFirst: false, priorLock: true },
  { matchFirst: true, priorLock: false }, { matchFirst: false, priorLock: false },
])('serializes a debt batch against a match on its last payment %o', async ({ matchFirst, priorLock }) => {
  const { userId, account, debt } = f
  // Exercise both first-use contention on the guard's epoch row and the case
  // where that row already exists and cannot itself force a retry.
  if (priorLock) await db.periodLock.create({ data: { userId, lockedThroughDate: day('2025-12-31'), source: 'TEST', reason: 'Prior year' } })
  await upsertPaymentRule(userId, debt.id, ruleInput())
  const { id } = await debtSplitBatchStore.propose(userId, { requestId: randomUUID(), debtId: debt.id })
  const { payload, reviewVersion } = await debtSplitBatchStore.review(userId, id)
  expect(payload.rows).toHaveLength(3)
  const payment = payload.rows[2].transactionId
  const partner = await db.account.create({ data: { userId, institutionSchemaId: account.institutionSchemaId,
    name: 'Savings', type: 'SAVINGS', currency: 'USD' } })
  const credit = await db.transaction.create({ data: { accountId: partner.id, amount: '1000.00', date: day('2026-03-15'),
    description: 'Transfer', duplicateHash: randomUUID(), rawData: {} } })
  const close = await createTaxClose(userId, { taxYear: 2026, accountIds: [account.id, partner.id] })
  const match = () => applyMovementMatch(userId, { closeId: close.id, expectedUpdatedAt: close.updatedAt,
    kind: 'TRANSFER', fromTransactionId: payment, toTransactionId: credit.id, matchedCents: 100_000, idempotencyKey: 'match' })
  const split = () => debtSplitBatchStore.resolve(userId, id, reviewVersion, 'apply')
  const [winner, loser] = await raceAtRow(process.env.DEBT_SPLITS_TEST_DATABASE_URL!, 'Transaction', payment,
    matchFirst ? match : split, matchFirst ? split : match)
  expect(winner).toMatchObject({ status: 'fulfilled' })
  expect(loser).toMatchObject({ status: 'rejected', reason: { status: 409, code: matchFirst ? 'MATCHED_MOVEMENT' : 'HAS_SPLITS' } })
  expect((await db.debtSplitBatch.findUniqueOrThrow({ where: { id } })).state).toBe(matchFirst ? 'PENDING' : 'APPLIED')
  expect(await db.movementMatch.count({ where: { closeId: close.id } })).toBe(matchFirst ? 1 : 0)
  for (const row of payload.rows) {
    const state = await getTransactionSplits(userId, row.transactionId)
    expect(state.splitRevision).toBe(matchFirst ? 0 : 1)
    expect(state.splits).toHaveLength(matchFirst ? 0 : 2)
  }
})

it('rejects a stale batch on resolve and writes nothing', async () => {
  await upsertPaymentRule(f.userId, f.debt.id, ruleInput())
  const receipt = await debtSplitBatchStore.propose(f.userId, { requestId: randomUUID(), debtId: f.debt.id })
  const review = await debtSplitBatchStore.review(f.userId, receipt.id)

  await db.transaction.update({ where: { id: f.payments[0].id }, data: { amount: '-1001.00' } })

  const staleReview = await debtSplitBatchStore.review(f.userId, receipt.id)
  expect(staleReview.isStale).toBe(true)
  await expect(debtSplitBatchStore.resolve(f.userId, receipt.id, review.reviewVersion, 'apply'))
    .rejects.toMatchObject({ status: 409 })
  const state = await getTransactionSplits(f.userId, f.payments[0].id)
  expect(state).toMatchObject({ splitRevision: 0, splits: [] })
  expect(await debtSplitBatchStore.status(f.userId, receipt.id)).toMatchObject({ status: 'pending' })
})

it('proposes owner-entered fixed splits in FIXED mode and applies them', async () => {
  await upsertPaymentRule(f.userId, f.debt.id, ruleInput())
  const fixedSplits = f.payments.map((p, i) => ({
    transactionId: p.id,
    principalCents: 90_000 - i * 100,
    interestCents: 10_000 + i * 100,
  }))
  const receipt = await debtSplitBatchStore.propose(f.userId, { requestId: randomUUID(), debtId: f.debt.id, fixedSplits })
  const review = await debtSplitBatchStore.review(f.userId, receipt.id)
  expect(review.isStale).toBe(false)
  expect(review.payload.meta.mode).toBe('FIXED')
  expect(review.payload.meta.fixedSplits).toEqual(fixedSplits.map((split) => ({ ...split, escrowCents: 0 })))

  const applied = await debtSplitBatchStore.resolve(f.userId, receipt.id, review.reviewVersion, 'apply')
  expect(applied.status).toBe('applied')
  const state = await getTransactionSplits(f.userId, f.payments[1].id)
  expect(state.splits).toEqual([
    expect.objectContaining({ amountCents: -89_900, categoryId: f.principalCat.id, debtId: f.debt.id }),
    expect.objectContaining({ amountCents: -10_100, categoryId: f.interestCat.id, debtId: null }),
  ])
})

it('refuses fixed splits that do not sum to the payment, and works with no rate or anchors', async () => {
  await upsertPaymentRule(f.userId, f.debt.id, ruleInput())
  const bad = f.payments.map((p) => ({ transactionId: p.id, principalCents: 90_000, interestCents: 9_999 }))
  await expect(debtSplitBatchStore.propose(f.userId, { requestId: randomUUID(), debtId: f.debt.id, fixedSplits: bad }))
    .rejects.toThrow(/must sum to the payment amount exactly/)

  await db.debtBalance.deleteMany({ where: { debtId: f.debt.id } })
  await db.debt.update({ where: { id: f.debt.id }, data: { interestRatePct: null } })
  const good = f.payments.map((p) => ({ transactionId: p.id, principalCents: 80_000, interestCents: 20_000 }))
  const { preview } = await previewForDebt(db, f.userId, f.debt.id, { fixedSplits: good })
  expect(preview.mode).toBe('FIXED')
  expect(preview.totals).toMatchObject({ principalCents: 240_000, interestCents: 60_000 })
  await expect(previewForDebt(db, f.userId, f.debt.id)).rejects.toThrow(/interest rate/)
})

it('discards without writing, and hides foreign batches', async () => {
  await upsertPaymentRule(f.userId, f.debt.id, ruleInput())
  const receipt = await debtSplitBatchStore.propose(f.userId, { requestId: randomUUID(), debtId: f.debt.id })
  const review = await debtSplitBatchStore.review(f.userId, receipt.id)
  const discarded = await debtSplitBatchStore.resolve(f.userId, receipt.id, review.reviewVersion, 'discard')
  expect(discarded.status).toBe('discarded')
  expect(await getTransactionSplits(f.userId, f.payments[0].id)).toMatchObject({ splits: [] })
  await expect(debtSplitBatchStore.review(f.foreign, receipt.id)).rejects.toBeInstanceOf(DebtSplitError)
  await expect(debtSplitBatchStore.review(f.foreign, receipt.id)).rejects.toMatchObject({ status: 404 })
})

// ── R3 PITI escrow ───────────────────────────────────────────────────────────

function escrowRuleInput() {
  return {
    ...ruleInput(),
    escrowMode: 'FIXED_MONTHLY' as const,
    scheduledEscrowCents: 20_000,
    escrowCategoryId: f.escrowCat.id,
  }
}

it('validates escrow rule config on upsert (R3)', async () => {
  await expect(upsertPaymentRule(f.userId, f.debt.id, {
    ...ruleInput(), escrowMode: 'FIXED_MONTHLY', scheduledEscrowCents: 20_000,
  })).rejects.toMatchObject({ status: 400 })
  await expect(upsertPaymentRule(f.userId, f.debt.id, {
    ...ruleInput(), escrowMode: 'FIXED_MONTHLY', escrowCategoryId: f.escrowCat.id,
  })).rejects.toMatchObject({ status: 400 })
  await expect(upsertPaymentRule(f.userId, f.debt.id, {
    ...ruleInput(), escrowMode: 'FIXED_MONTHLY', scheduledEscrowCents: 0, escrowCategoryId: f.escrowCat.id,
  })).rejects.toMatchObject({ status: 400 })
  await expect(upsertPaymentRule(f.userId, f.debt.id, {
    ...escrowRuleInput(), escrowCategoryId: f.foreignCat.id,
  })).rejects.toMatchObject({ status: 404 })

  const created = await upsertPaymentRule(f.userId, f.debt.id, escrowRuleInput())
  expect(created).toMatchObject({
    escrowMode: 'FIXED_MONTHLY', scheduledEscrowCents: 20_000, escrowCategoryId: f.escrowCat.id,
  })
})

it('batch apply with escrow writes split-linked CONTRIBUTION entries (R3)', async () => {
  vi.stubEnv('LEDGER_SPLITS_ENABLED', '1')
  vi.stubEnv('DEBT_ESCROW_ENABLED', '1')
  await upsertPaymentRule(f.userId, f.debt.id, escrowRuleInput())

  // Anchored preview carves escrow first: principal stays anchor-derived,
  // interest is the remainder of payment − escrow.
  const { preview } = await previewForDebt(db, f.userId, f.debt.id)
  expect(preview.payments.map((p) => p.escrowCents)).toEqual([20_000, 20_000, 20_000])
  expect(preview.payments.map((p) => p.principalCents)).toEqual([38_884, 38_948, 39_013])
  expect(preview.totals).toMatchObject({ principalCents: 116_845, escrowCents: 60_000, paymentsCents: 300_000 })

  const receipt = await debtSplitBatchStore.propose(f.userId, { requestId: randomUUID(), debtId: f.debt.id })
  const review = await debtSplitBatchStore.review(f.userId, receipt.id)
  expect(review.isStale).toBe(false)
  expect(review.payload.meta).toMatchObject({ escrowMode: 'FIXED_MONTHLY', scheduledEscrowCents: 20_000 })

  const applied = await debtSplitBatchStore.resolve(f.userId, receipt.id, review.reviewVersion, 'apply')
  expect(applied.status).toBe('applied')

  const state = await getTransactionSplits(f.userId, f.payments[0].id)
  const escrowLine = state.splits.find((line) => line.categoryId === f.escrowCat.id)
  expect(state.splits).toHaveLength(3)
  expect(escrowLine).toMatchObject({ amountCents: -20_000, debtId: f.debt.id })

  const entries = await db.escrowEntry.findMany({ where: { userId: f.userId, debtId: f.debt.id }, orderBy: { date: 'asc' } })
  expect(entries).toHaveLength(3)
  for (const entry of entries) {
    expect(entry).toMatchObject({
      kind: 'CONTRIBUTION', provenance: 'SPLIT_APPLY', projectId: f.property.id, currency: 'USD',
    })
    expect(entry.amount.toFixed(2)).toBe('200.00')
    expect(entry.sourceSplitId).not.toBeNull()
  }
  expect(entries[0].sourceSplitId).toBe(escrowLine!.id)
})

it('generic re-split cascade-deletes the linked escrow entry, leaving no orphans (R3)', async () => {
  vi.stubEnv('LEDGER_SPLITS_ENABLED', '1')
  vi.stubEnv('DEBT_ESCROW_ENABLED', '1')
  await upsertPaymentRule(f.userId, f.debt.id, escrowRuleInput())
  const receipt = await debtSplitBatchStore.propose(f.userId, { requestId: randomUUID(), debtId: f.debt.id })
  const review = await debtSplitBatchStore.review(f.userId, receipt.id)
  await debtSplitBatchStore.resolve(f.userId, receipt.id, review.reviewVersion, 'apply')

  const before = await db.escrowEntry.findMany({ where: { userId: f.userId, debtId: f.debt.id } })
  expect(before).toHaveLength(3)
  const linkedToFirst = before.find((entry) => entry.date.toISOString().startsWith('2026-01-15'))!

  const resplit = await setTransactionSplits(f.userId, f.payments[0].id, {
    expectedSplitRevision: 1,
    idempotencyKey: `resplit-${f.token}`,
    lines: [
      { amountCents: -60_000, categoryId: f.principalCat.id },
      { amountCents: -40_000, categoryId: f.interestCat.id },
    ],
  })
  expect(resplit.splitRevision).toBe(2)

  const after = await db.escrowEntry.findMany({ where: { userId: f.userId, debtId: f.debt.id } })
  expect(after).toHaveLength(2)
  expect(after.map((entry) => entry.id)).not.toContain(linkedToFirst.id)
  expect(await db.escrowEntry.findFirst({ where: { sourceSplitId: linkedToFirst.sourceSplitId! } })).toBeNull()

  // No orphaned entries: every survivor still points at a live split line.
  const liveSplitIds = new Set((await db.transactionSplit.findMany({ where: { userId: f.userId }, select: { id: true } })).map((row) => row.id))
  for (const entry of after) expect(liveSplitIds.has(entry.sourceSplitId!)).toBe(true)
})

it('period-lock guard and trigger reject locked-period escrow inserts (R3)', async () => {
  vi.stubEnv('LEDGER_SPLITS_ENABLED', '1')
  vi.stubEnv('DEBT_ESCROW_ENABLED', '1')
  await db.periodLock.create({ data: {
    userId: f.userId, lockedThroughDate: day('2026-01-31'), reason: 'Fixture lock', source: 'TEST',
  } })

  const service = createEscrowService(db)
  await expect(service.createEscrowEntry(f.userId, f.debt.id, {
    date: '2026-01-15', kind: 'TAX_DISBURSEMENT', amountCents: 10_000,
  })).rejects.toMatchObject({ status: 409, code: 'PERIOD_LOCKED' })

  // A direct write bypassing the service must still fail inside the trigger.
  await expect(db.escrowEntry.create({ data: {
    userId: f.userId, debtId: f.debt.id, projectId: f.property.id,
    date: day('2026-01-15'), kind: 'TAX_DISBURSEMENT', amount: '100.00', currency: 'USD', provenance: 'APP',
  } })).rejects.toThrow(/PERIOD_LOCKED:2026-01-15/)
  expect(await db.escrowEntry.count({ where: { userId: f.userId } })).toBe(0)

  // The lock is date-scoped: a February entry records fine.
  const february = await service.createEscrowEntry(f.userId, f.debt.id, {
    date: '2026-02-15', kind: 'TAX_DISBURSEMENT', amountCents: 10_000,
  })
  expect(february).toMatchObject({ kind: 'TAX_DISBURSEMENT', amountCents: 10_000 })
})

it('servicer balance anchors upsert per date, compare in the rollforward, and obey the period lock (ES-R4)', async () => {
  vi.stubEnv('LEDGER_SPLITS_ENABLED', '1')
  vi.stubEnv('DEBT_ESCROW_ENABLED', '1')
  const service = createEscrowService(db)

  const before = await service.getEscrowRollforward(f.userId, f.debt.id, 2026)
  const anchor = await service.upsertEscrowAnchor(f.userId, f.debt.id, {
    date: '2026-12-31', balanceCents: before.closingCents, evidence: 'Servicer escrow analysis',
  })
  expect(anchor).toMatchObject({ debtId: f.debt.id, date: '2026-12-31', balanceCents: before.closingCents })

  // Same-date re-record corrects the stated balance instead of duplicating the row.
  const corrected = await service.upsertEscrowAnchor(f.userId, f.debt.id, {
    date: '2026-12-31', balanceCents: before.closingCents + 1,
  })
  expect(corrected.id).toBe(anchor.id)
  expect(await db.escrowBalanceAnchor.count({ where: { userId: f.userId, debtId: f.debt.id } })).toBe(1)

  const after = await service.getEscrowRollforward(f.userId, f.debt.id, 2026)
  expect(after.latestAnchorComparison).toMatchObject({
    anchorId: anchor.id, date: '2026-12-31', computedBalanceCents: before.closingCents,
    mismatchCents: -1, matches: false,
  })
  expect(after.anchorComparisons).toHaveLength(1)

  // A lock through 2026-01-31 blocks anchors in that window at both the
  // service layer and the Postgres trigger.
  await db.periodLock.create({ data: {
    userId: f.userId, lockedThroughDate: day('2026-01-31'), reason: 'Fixture lock', source: 'TEST',
  } })
  await expect(service.upsertEscrowAnchor(f.userId, f.debt.id, {
    date: '2026-01-15', balanceCents: 0,
  })).rejects.toMatchObject({ status: 409, code: 'PERIOD_LOCKED' })
  await expect(db.escrowBalanceAnchor.create({ data: {
    userId: f.userId, debtId: f.debt.id, date: day('2026-01-15'), balance: '0.00',
  } })).rejects.toThrow(/PERIOD_LOCKED:2026-01-15/)

  await expect(service.deleteEscrowAnchor(f.userId, f.debt.id, anchor.id)).resolves.toEqual({ id: anchor.id, deleted: true })
  expect(await db.escrowBalanceAnchor.count({ where: { userId: f.userId } })).toBe(0)
})

it('live serializers mask corrupt foreign project links without rewriting stored rows (B5)', async () => {
  const foreignProject = await db.project.create({
    data: { userId: f.foreign, name: 'Foreign synthetic', slug: `foreign-${f.token}`, type: 'PROPERTY' },
  })

  // Payment rule: owned at write time, then the stored link is corrupted.
  await upsertPaymentRule(f.userId, f.debt.id, ruleInput())
  await db.debtPaymentRule.update({ where: { debtId: f.debt.id }, data: { projectId: foreignProject.id } })
  const maskedRule = await getPaymentRule(f.userId, f.debt.id)
  expect(maskedRule?.workspaceId).toBeNull()
  expect(JSON.stringify(maskedRule)).not.toContain(foreignProject.id)
  expect((await db.debtPaymentRule.findUniqueOrThrow({ where: { debtId: f.debt.id } })).projectId).toBe(foreignProject.id)

  // Escrow entries + rollforward: corrupt both the entry link and the debt link.
  const escrow = createEscrowService(db)
  const entry = await escrow.createEscrowEntry(f.userId, f.debt.id, {
    date: '2026-02-01', kind: 'TAX_DISBURSEMENT', amountCents: 10_000,
  })
  expect(entry.workspaceId).toBe(f.property.id)
  await db.escrowEntry.update({ where: { id: entry.id }, data: { projectId: foreignProject.id } })
  await db.debt.update({ where: { id: f.debt.id }, data: { projectId: foreignProject.id } })

  const listed = await escrow.listEscrowEntries(f.userId, { debtId: f.debt.id })
  expect(await escrow.listEscrowEntries(f.userId, { workspaceId: foreignProject.id })).toEqual([])
  expect(listed.find(row => row.id === entry.id)?.workspaceId).toBeNull()
  expect(JSON.stringify(listed)).not.toContain(foreignProject.id)
  expect((await db.escrowEntry.findUniqueOrThrow({ where: { id: entry.id } })).projectId).toBe(foreignProject.id)

  const roll = await escrow.getEscrowRollforward(f.userId, f.debt.id, 2026)
  expect(roll.workspaceId).toBeNull()
  expect(roll.entries.find(row => row.id === entry.id)?.workspaceId).toBeNull()
  expect(roll.disbursementsCents).toBe(10_000)
})
