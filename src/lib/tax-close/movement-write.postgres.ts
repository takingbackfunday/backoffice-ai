/** Only run via the phase-C config, which requires a disposable loopback *_test DB. */
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import pg from 'pg'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'

vi.mock('@/lib/prisma', async () => {
  const { PrismaPg } = await import('@prisma/adapter-pg')
  const { PrismaClient } = await import('@/generated/prisma/client')
  return { prisma: new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.PHASE_C_TEST_DATABASE_URL! }) }) }
})

import { prisma as db } from '@/lib/prisma'
import { requireActiveAccount } from '@/lib/accounts'
import { acquirePeriodLockGate } from '@/lib/period-locks/guard'
import { allocationBatchService } from './allocation-batches'
import { setTransactionSplits } from '@/lib/ledger/splits-service'
import { deleteOwnedTransactions } from '@/lib/transactions/delete-transactions'
import { MatchedMovementEditError, runMatchedLegShapeEdit } from '@/lib/transactions/movement-edit-guard'
import {
  applyAllocation, applyMovementMatch, confirmMovementMatch, createTaxClose, deleteTaxClose,
  listCloseMovementMatches, lockOwnedClose, proposeCloseMovements, reviewCloseMovements, unmatchMovementMatch, updateTaxClose,
} from './service'
import { buildTaxCloseReport, freezeTaxClose } from './report'
import { raceAtRow } from './race-at-row.postgres-helper'

const url = process.env.PHASE_C_TEST_DATABASE_URL!
beforeAll(async () => {
  const client = new pg.Client({ connectionString: url })
  await client.connect()
  try {
    for (const file of ['period-lock-guard.sql', 'ledger-line-view.sql', 'split-sum-guard.sql']) {
      await client.query(readFileSync(new URL(`../../../docs/sql/${file}`, import.meta.url), 'utf8'))
    }
  } finally { await client.end() }
})
afterAll(() => db.$disconnect())

async function seed() {
  const userId = `movement-${randomUUID()}`
  const bank = await db.institutionSchema.create({ data: { name: userId, country: 'DE', csvMapping: {} } })
  const account = (name: string) => db.account.create({ data: {
    userId, institutionSchemaId: bank.id, name, type: 'CHECKING', currency: 'EUR',
  } })
  const a = await account('Checking')
  const b = await account('Savings')
  const leg = (id: string, accountId: string, amount: string, date: string) => db.transaction.create({ data: {
    id: id + userId, accountId, date: new Date(date), amount, description: 'Transfer', duplicateHash: id + userId, rawData: {},
  } })
  // Lock order (by ID) is deliberately the opposite of the direction of payment.
  const out = await leg('z', a.id, '-500.01', '2025-01-10')
  const credit = await leg('a', b.id, '500.01', '2025-01-11')
  const close = await createTaxClose(userId, { taxYear: 2025, accountIds: [a.id, b.id] })
  const input = { closeId: close.id, expectedUpdatedAt: close.updatedAt, kind: 'TRANSFER' as const,
    fromTransactionId: out.id, toTransactionId: credit.id, matchedCents: 50_001, idempotencyKey: 'apply' }
  return { userId, out, credit, close, input, apply: () => applyMovementMatch(userId, input), leg }
}

let f: Awaited<ReturnType<typeof seed>>
beforeEach(async () => { f = await seed() })
const matches = () => db.movementMatch.findMany({ where: { closeId: f.close.id } })
const revision = async () => (await db.taxClose.findUniqueOrThrow({ where: { id: f.close.id } })).updatedAt.toISOString()
const lockPeriod = () => db.periodLock.create({ data: { userId: f.userId, reason: 'Test', source: 'TEST',
  lockedThroughDate: new Date('2025-01-10') } })
const removeAccount = () => updateTaxClose(f.userId, { closeId: f.close.id, expectedUpdatedAt: f.close.updatedAt,
  accountIds: [f.out.accountId] })

async function review() {
  const { closeId, closeUpdatedAt, matches } = await reviewCloseMovements(f.userId, f.close.id)
  expect(matches).toHaveLength(1)
  const { reviewHash, kind, fromTransactionId, toTransactionId, matchedCents } = matches[0]
  if (!reviewHash) throw new Error('Expected a confirmable pair')
  return { closeId, expectedUpdatedAt: closeUpdatedAt, reviewHash, confirmed: true as const,
    kind, fromTransactionId, toTransactionId, matchedCents }
}

it('confirms only once on concurrent retries, records the owner and cannot resurrect an undone pair', async () => {
  const input = await review()
  const confirm = () => confirmMovementMatch(f.userId, input)
  const results = await raceAtRow(url, 'TaxClose', f.close.id, confirm, confirm)
  const rows = await matches()
  expect(rows).toHaveLength(1)
  expect(rows[0].reviewerUserId).toBe(f.userId)
  const after = await revision()
  expect(after > input.expectedUpdatedAt).toBe(true)
  for (const result of results) expect(result).toMatchObject({
    status: 'fulfilled', value: { matchId: rows[0].id, closeUpdatedAt: after },
  })
  await unmatchMovementMatch(f.userId, { closeId: f.close.id, matchId: rows[0].id, expectedUpdatedAt: after })
  await expect(confirm()).rejects.toMatchObject({ status: 409, code: 'STALE_CLOSE' })
  await expect(confirmMovementMatch(f.userId, { ...input, expectedUpdatedAt: await revision() }))
    .rejects.toMatchObject({ status: 409, code: 'STALE_MOVEMENT' })
  expect(await matches()).toEqual([])
})

it('counts a card purchase once after confirming its payment and ignores an out-of-window credit', async () => {
  await db.account.update({ where: { id: f.credit.accountId }, data: { type: 'CREDIT_CARD' } })
  const purchase = await f.leg('purchase', f.credit.accountId, '-500.01', '2025-01-09')
  await applyAllocation(f.userId, {
    closeId: f.close.id, transactionId: purchase.id, expectedRevision: 0, idempotencyKey: randomUUID(),
    lines: [{ treatment: 'expense', amountCents: -50_001 }],
  })
  const input = await review()
  await f.leg('outside', f.credit.accountId, '500.01', '2025-01-16')
  await expect(confirmMovementMatch(f.userId, input)).resolves.toMatchObject({ kind: 'CARD_SETTLEMENT', remainderCents: 0 })
  const report = await buildTaxCloseReport(f.userId, f.close.id)
  expect(report.candidateTaxLines).toEqual({ expenseCents: 50_001, rentIncomeCents: 0 })
  expect(report.bridge.buckets.excluded).toMatchObject({ count: 2, inflowCents: 50_001, outflowCents: 50_001 })
  expect(report.unresolvedItems).toHaveLength(1)
  expect(report.bridge.ties).toBe(true)
})

it('invalidates the review when a refund label appears and exposes the warning on rescan', async () => {
  const input = await review()
  await db.transaction.update({ where: { id: f.credit.id }, data: { category: 'Merchant refund' } })
  await expect(confirmMovementMatch(f.userId, input)).rejects.toMatchObject({ status: 409, code: 'STALE_MOVEMENT' })
  const fresh = await reviewCloseMovements(f.userId, f.close.id)
  expect(fresh.matches[0].refundLabelConflict).toBe(true)
  expect(fresh.matches[0].reviewHash).not.toBe(input.reviewHash)
  expect(await matches()).toEqual([])
})

it.each(['credit', 'debit', 'split', 'memo', 'account', 'date', 'hash'] as const)('rejects stale %s evidence even at the same close revision', async change => {
  const input = await review()
  if (change === 'debit') await f.leg('other', f.out.accountId, '-500.01', '2025-01-16')
  if (change === 'credit' || change === 'split') {
    const other = await f.leg('other', f.credit.accountId, '500.01', '2025-01-15')
    if (change === 'split') await setTransactionSplits(f.userId, other.id, {
      expectedSplitRevision: 0, lines: [{ amountCents: 30_001 }, { amountCents: 20_000 }],
    })
  }
  if (change === 'memo') await db.transaction.update({ where: { id: f.out.id }, data: { description: 'Store refund' } })
  if (change === 'account') await db.account.update({ where: { id: f.credit.accountId }, data: { name: 'Different savings' } })
  if (change === 'date') await db.transaction.update({ where: { id: f.out.id }, data: { date: new Date('2025-01-09') } })
  if (change === 'hash') input.reviewHash = '0'.repeat(64)
  await expect(confirmMovementMatch(f.userId, input)).rejects.toMatchObject({ status: 409, code: 'STALE_MOVEMENT' })
  expect(await matches()).toEqual([])
  expect(await revision()).toBe(input.expectedUpdatedAt)
})

it.each(['locked', 'final'] as const)('withdraws confirmation and refuses the prior scan when %s', async reason => {
  const input = await review()
  if (reason === 'locked') await lockPeriod()
  else {
    const draft = await freezeTaxClose(f.userId, f.close.id)
    await db.closeSnapshot.update({ where: { id: draft.id }, data: { isDraft: false } })
  }
  const fresh = await reviewCloseMovements(f.userId, f.close.id)
  expect(fresh.matches[0]).toMatchObject({ reviewHash: null, blockedReason: expect.any(String) })
  await expect(confirmMovementMatch(f.userId, input)).rejects.toMatchObject({
    status: 409, code: reason === 'locked' ? 'PERIOD_LOCKED' : 'CLOSE_FINALIZED',
  })
  expect(await matches()).toEqual([])
})

it('rejects a foreign owner, foreign leg and wrong close without revealing the pair', async () => {
  const input = await review()
  const other = await seed()
  await expect(reviewCloseMovements(other.userId, input.closeId)).rejects.toMatchObject({ status: 404 })
  await expect(confirmMovementMatch(other.userId, input)).rejects.toMatchObject({ status: 404 })
  await expect(confirmMovementMatch(f.userId, { ...input, toTransactionId: other.credit.id })).rejects.toMatchObject({ status: 404 })
  await expect(confirmMovementMatch(f.userId, { ...input, closeId: other.close.id })).rejects.toMatchObject({ status: 404 })
  expect(await matches()).toEqual([])
})

const allocate = (treatment: 'expense' | 'excluded', expectedRevision = 0) => applyAllocation(f.userId, {
  closeId: f.close.id, transactionId: f.out.id, expectedRevision, idempotencyKey: randomUUID(),
  lines: [{ treatment, amountCents: -50_001 }],
})

it('refuses competing allocations in either order without rewriting a reviewed exclusion', async () => {
  const before = await review()
  await allocate('expense')
  await expect(confirmMovementMatch(f.userId, before)).rejects.toMatchObject({ status: 409, code: 'ALLOCATION_CONFLICT' })
  expect((await reviewCloseMovements(f.userId, f.close.id)).matches[0].reviewHash).toBeNull()
  const excluded = await allocate('excluded', 1)
  await confirmMovementMatch(f.userId, await review())
  await expect(allocate('expense', 2)).rejects.toMatchObject({ status: 409, code: 'MATCHED_MOVEMENT' })
  expect(await db.allocationSet.findMany({ where: { closeId: f.close.id, isActive: true }, select: { id: true } }))
    .toEqual([{ id: excluded.setId }])
})

it.each([false, true])('cannot commit a competing allocation alongside confirmation (allocation queued first: %s)', async allocationFirst => {
  const input = await review()
  const confirm = () => confirmMovementMatch(f.userId, input)
  const expense = () => allocate('expense')
  const results = await raceAtRow(url, 'TaxClose', f.close.id, allocationFirst ? expense : confirm, allocationFirst ? confirm : expense)
  expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1)
  expect(results.find(result => result.status === 'rejected')).toMatchObject({ reason: { status: 409 } })
  const active = await db.allocationSet.count({ where: { closeId: f.close.id, isActive: true } })
  expect(active + (await matches()).length).toBe(1)
})

it.each([false, true])('serializes a competing CSV credit with confirmation (import first: %s)', async importFirst => {
  const input = await review()
  const confirm = () => confirmMovementMatch(f.userId, input)
  const accountId = f.credit.accountId
  // Mirror the import route's period gate, account lock and lastImportAt update.
  const importCredit = () => db.$transaction(async tx => {
    await acquirePeriodLockGate(tx, f.userId, false)
    await requireActiveAccount(tx, f.userId, accountId)
    await tx.transaction.create({ data: {
      accountId, duplicateHash: randomUUID(), date: f.credit.date, amount: f.credit.amount,
      description: 'Separate credit', rawData: {},
    } })
    await tx.account.update({ where: { id: accountId }, data: { lastImportAt: new Date() } })
  })
  const results = await raceAtRow(url, 'Account', accountId, importFirst ? importCredit : confirm, importFirst ? confirm : importCredit)
  expect(results[importFirst ? 0 : 1].status).toBe('fulfilled')
  if (importFirst) expect(results[1]).toMatchObject({ status: 'rejected', reason: { status: 409, code: 'STALE_MOVEMENT' } })
  else expect(results[0]).toMatchObject({ status: 'fulfilled', value: { toTransactionId: f.credit.id } })
  expect(await matches()).toHaveLength(importFirst ? 0 : 1)
})

it.each([false, true])('rejects overlapping batch and match writes (batch queued first: %s)', async batchFirst => {
  vi.stubEnv('CLOSE_VELOCITY_ENABLED', '1')
  try {
    const { userId, close, out } = f
    const project = await db.project.create({ data: { userId, name: 'Rental', slug: 'test-rental', type: 'PROPERTY' } })
    const group = await db.categoryGroup.create({ data: { userId, name: 'Expenses', taxType: 'expense' } })
    const category = await db.category.create({ data: { userId, groupId: group.id, name: 'Insurance' } })
    await db.transaction.update({ where: { id: out.id }, data: { projectId: project.id, categoryId: category.id } })
    const service = allocationBatchService(db)
    const batch = await service.propose(userId, {
      closeId: close.id, requestId: randomUUID(), selection: [out.id], ownerMap: { [project.id]: 'Fixture owner' },
    })
    const { reviewVersion } = await service.review(userId, close.id, batch.id)
    const apply = () => service.resolve(userId, close.id, batch.id, reviewVersion, 'apply')
    const input = await review()
    const confirm = () => confirmMovementMatch(userId, input)
    const results = await raceAtRow(url, 'Transaction', out.id, batchFirst ? apply : confirm, batchFirst ? confirm : apply)
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1)
    expect(results.find(result => result.status === 'rejected')).toMatchObject({ reason: { status: 409 } })
    const active = await db.allocationSet.count({ where: { closeId: close.id, isActive: true } })
    expect(active + (await matches()).length).toBe(1)
  } finally { vi.unstubAllEnvs() }
})

it.each([false, true])('serializes date edits with confirmation (edit first: %s)', async editFirst => {
  const input = await review()
  const confirm = () => confirmMovementMatch(f.userId, input)
  const edit = () => runMatchedLegShapeEdit(f.userId, f.out.id, tx => tx.transaction.update({
    where: { id: f.out.id }, data: { date: new Date('2025-01-09') },
  }))
  const [winner, loser] = await raceAtRow(url, 'Transaction', f.out.id, editFirst ? edit : confirm, editFirst ? confirm : edit)
  expect(winner.status).toBe('fulfilled')
  expect(loser).toMatchObject({ status: 'rejected', reason: { status: 409, code: editFirst ? 'STALE_MOVEMENT' : 'MATCHED_MOVEMENT' } })
  expect(await matches()).toHaveLength(editFirst ? 0 : 1)
})

it('returns one persisted match for simultaneous retries and advances the edit token only on creation', async () => {
  const results = await raceAtRow(url, 'TaxClose', f.close.id, f.apply, f.apply)
  const rows = await matches()
  expect(rows).toHaveLength(1)
  for (const result of results) expect(result).toMatchObject({ status: 'fulfilled', value: { matchId: rows[0].id, matchedCents: 50_001 } })
  const after = await revision()
  expect(after > f.close.updatedAt).toBe(true)
  await expect(removeAccount()).rejects.toMatchObject({ status: 409, code: 'STALE_CLOSE' })
  await lockPeriod()
  await db.taxClose.update({ where: { id: f.close.id }, data: { status: 'RECONCILED' } })
  const finalized = await revision()
  expect(await f.apply()).toMatchObject({ matchId: rows[0].id })
  expect(await revision()).toBe(finalized)
  expect(await matches()).toEqual(rows)
})

it('refuses concurrent leg reuse, while allowing the same pair in a separate close', async () => {
  const other = await f.leg('m', f.credit.accountId, '500.01', '2025-01-12')
  const [first, second] = await raceAtRow(url, 'TaxClose', f.close.id, f.apply,
    () => applyMovementMatch(f.userId, { ...f.input, toTransactionId: other.id, idempotencyKey: 'other' }))
  const rows = await matches()
  expect(rows).toHaveLength(1)
  expect(first).toMatchObject({ status: 'fulfilled', value: { matchId: rows[0].id, toTransactionId: f.credit.id } })
  expect(second).toMatchObject({ status: 'rejected', reason: { status: 409, message: 'A movement leg is already matched.' } })
  const next = await createTaxClose(f.userId, { taxYear: 2025, accountIds: f.close.accountIds })
  const repeated = await applyMovementMatch(f.userId, {
    ...f.input, closeId: next.id, expectedUpdatedAt: next.updatedAt,
  })
  expect(repeated.matchId).not.toBe(rows[0].id)
  expect(await db.movementMatch.count({ where: { userId: f.userId } })).toBe(2)
})

it.each([true, false])('a split and a movement can never share a leg (match first: %s)', async matchFirst => {
  const split = () => setTransactionSplits(f.userId, f.out.id, {
    expectedSplitRevision: 0, lines: [{ amountCents: -30_001 }, { amountCents: -20_000 }],
  })
  const [winner, loser] = await raceAtRow(url, 'Transaction', f.out.id, matchFirst ? f.apply : split, matchFirst ? split : f.apply)
  expect(winner).toMatchObject({ status: 'fulfilled' })
  expect(loser).toMatchObject({ status: 'rejected', reason: { status: 409, code: matchFirst ? 'MATCHED_MOVEMENT' : 'HAS_SPLITS' } })
  const row = await db.transaction.findUniqueOrThrow({ where: { id: f.out.id }, include: { splits: { orderBy: { sortOrder: 'asc' } } } })
  expect(row.splitRevision).toBe(matchFirst ? 0 : 1)
  expect(row.splits.map(s => s.amount.toFixed(2))).toEqual(matchFirst ? [] : ['-300.01', '-200.00'])
  expect(await matches()).toHaveLength(matchFirst ? 1 : 0)
  if (!matchFirst) expect((await proposeCloseMovements(f.userId, f.close.id)).matches).toEqual([])
})

for (const bulk of [false, true]) {
  it.each([true, false])(`never orphans a movement on deletion (bulk=${bulk}, match first: %s)`, async matchFirst => {
    // An existing epoch prevents the first-use trigger insert from masking
    // stale reads of the movement table in the Serializable delete.
    await db.periodLock.create({ data: { userId: f.userId, reason: 'Prior year', source: 'TEST', lockedThroughDate: new Date('2024-12-31') } })
    const ids = bulk ? [f.credit.id, f.out.id] : [f.out.id]
    const del = () => deleteOwnedTransactions(db, f.userId, ids, bulk ? { splitCount: 0, receiptCount: 0 } : false)
    const [first, second] = await raceAtRow(url, 'Transaction', ids[0], matchFirst ? f.apply : del, matchFirst ? del : f.apply)
    const [applied, deleted] = matchFirst ? [first, second] : [second, first]
    const rows = await matches()
    const remaining = await db.transaction.count({ where: { id: { in: [f.out.id, f.credit.id] } } })
    if (matchFirst) {
      expect(rows).toHaveLength(1)
      expect(applied).toMatchObject({ status: 'fulfilled', value: { matchId: rows[0].id } })
      expect(deleted).toMatchObject({ status: 'fulfilled', value: { ok: false,
        blockers: expect.arrayContaining(ids.map(id => expect.objectContaining({ id, code: 'LINKED_MOVEMENT_MATCH' }))) } })
      expect(remaining).toBe(2)
    } else {
      expect(applied).toMatchObject({ status: 'rejected', reason: { status: 404 } })
      expect(deleted).toMatchObject({ status: 'fulfilled', value: { ok: true, deletedIds: ids } })
      expect(rows).toEqual([])
      expect(remaining).toBe(2 - ids.length)
    }
  })
}

it.each([true, false])('account removal and matching cannot both commit (match first: %s)', async matchFirst => {
  const [first, second] = await raceAtRow(url, 'TaxClose', f.close.id,
    matchFirst ? f.apply : removeAccount, matchFirst ? removeAccount : f.apply)
  expect(first).toMatchObject({ status: 'fulfilled' })
  expect(second).toMatchObject({ status: 'rejected', reason: matchFirst
    ? { status: 409, code: 'STALE_CLOSE' } : { status: 400, message: 'Transaction is not in this close.' } })
  const close = await db.taxClose.findUniqueOrThrow({ where: { id: f.close.id } })
  expect(close.accountIds.includes(f.credit.accountId)).toBe(matchFirst)
  expect(await matches()).toHaveLength(matchFirst ? 1 : 0)
})

it.each([true, false])('close deletion cascades only the match, never the ledger (match first: %s)', async matchFirst => {
  const del = () => deleteTaxClose(f.userId, f.close.id)
  const [first, second] = await raceAtRow(url, 'TaxClose', f.close.id, matchFirst ? f.apply : del, matchFirst ? del : f.apply)
  expect(matchFirst ? second : first).toMatchObject({ status: 'fulfilled', value: { deleted: true } })
  expect(matchFirst ? first : second).toMatchObject(matchFirst
    ? { status: 'fulfilled', value: { matchId: expect.any(String) } } : { status: 'rejected', reason: { status: 404 } })
  expect(await matches()).toEqual([])
  expect(await db.transaction.count({ where: { id: { in: [f.out.id, f.credit.id] } } })).toBe(2)
})

it.each([false, true])('refreshes a stale snapshot after waiting for a period lock (prior lock: %s)', async prior => {
  const { userId, close } = f
  const data = { userId, reason: 'Test', source: 'TEST', lockedThroughDate: new Date('2025-01-10') }
  if (prior) await db.periodLock.create({ data: { ...data, lockedThroughDate: new Date('2024-12-31') } })
  const lock = () => db.$transaction(async tx => {
    await tx.periodLock.upsert({ where: { userId }, create: data, update: { lockedThroughDate: data.lockedThroughDate } })
    // The period trigger holds the exclusive gate. Pause before commit
    // without ever modifying the close row or creating a final snapshot.
    await lockOwnedClose(tx, userId, close.id)
  })
  const [locked, applied] = await raceAtRow(url, 'TaxClose', close.id, lock, f.apply)
  expect(locked).toMatchObject({ status: 'fulfilled' })
  expect(applied).toMatchObject({ status: 'rejected', reason: { status: 409, code: 'PERIOD_LOCKED', date: '2025-01-10' } })
  expect(await matches()).toEqual([])
  expect(await revision()).toBe(close.updatedAt)
})

it.each(['debit', 'credit'])('blocks either locked leg (%s) without advancing the revision', async side => {
  if (side === 'credit') {
    await db.transaction.update({ where: { id: f.out.id }, data: { date: new Date('2025-01-11') } })
    await db.transaction.update({ where: { id: f.credit.id }, data: { date: new Date('2025-01-10') } })
  }
  await lockPeriod()
  await expect(f.apply()).rejects.toMatchObject({ status: 409, code: 'PERIOD_LOCKED', date: '2025-01-10' })
  expect(await matches()).toEqual([])
  expect(await revision()).toBe(f.close.updatedAt)
})

it('asks for a refresh instead of freezing a stale draft behind a match', async () => {
  const [match, draft] = await raceAtRow(url, 'TaxClose', f.close.id, f.apply, () => freezeTaxClose(f.userId, f.close.id))
  expect(match).toMatchObject({ status: 'fulfilled' })
  expect(draft).toMatchObject({ status: 'rejected', reason: { status: 409, message: expect.stringContaining('Reload') } })
  expect(await matches()).toHaveLength(1)
  expect(await db.closeSnapshot.count({ where: { closeId: f.close.id } })).toBe(0)
})

it('checks the tax year before applying and preserves signed partial cents on replay', async () => {
  const update = (date: string) => db.transaction.update({ where: { id: f.out.id }, data: { date: new Date(date), amount: '-510.02' } })
  const apply = () => applyMovementMatch(f.userId, { ...f.input, remainderCents: -1001 })
  await update('2024-12-31')
  await expect(apply()).rejects.toMatchObject({ status: 400, message: 'Transaction is outside this tax year.' })
  expect(await revision()).toBe(f.close.updatedAt)
  await update('2025-01-01')
  const result = await apply()
  expect(result).toMatchObject({ matchedCents: 50_001, remainderCents: -1001 })
  expect(await apply()).toEqual(result)
  expect(await matches()).toHaveLength(1)
})

it.each(['status', 'snapshot', 'draft'])('respects finalization by %s and leaves stored snapshot bytes intact', async kind => {
  if (kind === 'status') await db.taxClose.update({ where: { id: f.close.id }, data: { status: 'RECONCILED' } })
  else {
    const draft = await freezeTaxClose(f.userId, f.close.id)
    if (kind === 'snapshot') await db.closeSnapshot.update({ where: { id: draft.id }, data: { isDraft: false } })
  }
  const snapshots = async () => JSON.stringify(await db.closeSnapshot.findMany({ where: { closeId: f.close.id } }))
  const before = await snapshots()
  if (kind === 'draft') await expect(f.apply()).resolves.toMatchObject({ matchedCents: 50_001 })
  else await expect(f.apply()).rejects.toMatchObject({ status: 409, code: 'CLOSE_FINALIZED' })
  expect(await matches()).toHaveLength(kind === 'draft' ? 1 : 0)
  expect(await snapshots()).toBe(before)
})

it('masks missing and foreign legs and closes with the same refusal', async () => {
  const foreign = await seed()
  for (const override of [{ closeId: foreign.close.id }, { fromTransactionId: foreign.out.id }, { toTransactionId: 'missing' }]) {
    await expect(applyMovementMatch(f.userId, { ...f.input, ...override })).rejects.toMatchObject({ status: 404, message: 'Record not found.' })
  }
  expect(await matches()).toEqual([])
  expect(await revision()).toBe(f.close.updatedAt)
})

it('lists saved match legs and the current revision only for the owner', async () => {
  const applied = await f.apply()
  const view = await listCloseMovementMatches(f.userId, f.close.id)
  expect(view).toMatchObject({
    closeId: f.close.id, closeUpdatedAt: await revision(), editable: true, lockedThroughDate: null,
    matches: [{
      id: applied.matchId, kind: 'TRANSFER', matchedCents: 50_001, remainderCents: 0,
      fromLeg: { transactionId: f.out.id, accountName: 'Checking', accountReference: `#${f.out.accountId.slice(-6)}`,
        date: '2025-01-10', description: 'Transfer', amountCents: -50_001, currency: 'EUR' },
      toLeg: { transactionId: f.credit.id, accountName: 'Savings', accountReference: `#${f.credit.accountId.slice(-6)}`,
        date: '2025-01-11', description: 'Transfer', amountCents: 50_001, currency: 'EUR' },
    }],
  })
  const foreign = await seed()
  await expect(listCloseMovementMatches(foreign.userId, f.close.id)).rejects.toMatchObject({ status: 404 })
  await expect(listCloseMovementMatches(f.userId, foreign.close.id)).rejects.toMatchObject({ status: 404 })
})

it('unmatches an editable match, bumps the revision and fails closed on stale or repeated replay', async () => {
  const applied = await f.apply()
  const before = await revision()
  const result = await unmatchMovementMatch(f.userId, { closeId: f.close.id, matchId: applied.matchId, expectedUpdatedAt: before })
  expect(result).toMatchObject({ matchId: applied.matchId, closeId: f.close.id, deleted: true })
  expect(result.closeUpdatedAt > before).toBe(true)
  expect(await matches()).toEqual([])
  expect(await revision()).toBe(result.closeUpdatedAt)
  await expect(unmatchMovementMatch(f.userId, { closeId: f.close.id, matchId: applied.matchId, expectedUpdatedAt: before }))
    .rejects.toMatchObject({ status: 409, code: 'STALE_CLOSE' })
  await expect(unmatchMovementMatch(f.userId, { closeId: f.close.id, matchId: applied.matchId, expectedUpdatedAt: result.closeUpdatedAt }))
    .rejects.toMatchObject({ status: 404, message: 'Record not found.' })
  expect(await matches()).toEqual([])
  expect(await revision()).toBe(result.closeUpdatedAt)
})

it('refuses a delayed apply retry after unmatch, then accepts a fresh match with the current revision', async () => {
  const applied = await f.apply()
  const beforeUndo = await revision()
  const undone = await unmatchMovementMatch(f.userId, { closeId: f.close.id, matchId: applied.matchId, expectedUpdatedAt: beforeUndo })
  expect(await matches()).toEqual([])

  await expect(f.apply()).rejects.toMatchObject({ status: 409, code: 'STALE_CLOSE' })
  expect(await matches()).toEqual([])
  expect(await revision()).toBe(undone.closeUpdatedAt)

  const fresh = await applyMovementMatch(f.userId, {
    ...f.input, expectedUpdatedAt: undone.closeUpdatedAt,
  })
  expect(fresh.matchId).not.toBe(applied.matchId)
  expect(fresh.closeUpdatedAt > undone.closeUpdatedAt).toBe(true)
  expect(await matches()).toHaveLength(1)
  expect(await revision()).toBe(fresh.closeUpdatedAt)
})

it('refuses a match against a revision superseded by another close edit, then accepts the returned revision', async () => {
  const edited = await updateTaxClose(f.userId, {
    closeId: f.close.id, expectedUpdatedAt: f.close.updatedAt, filingOwner: 'Synthetic owner',
  })
  expect(edited.updatedAt > f.close.updatedAt).toBe(true)
  await expect(f.apply()).rejects.toMatchObject({ status: 409, code: 'STALE_CLOSE' })
  expect(await matches()).toEqual([])

  const applied = await applyMovementMatch(f.userId, { ...f.input, expectedUpdatedAt: edited.updatedAt })
  expect(applied.closeUpdatedAt > edited.updatedAt).toBe(true)
  expect(await revision()).toBe(applied.closeUpdatedAt)
  expect(await matches()).toHaveLength(1)
})

it('requires the current revision for a new match but replays an existing match without one', async () => {
  const withoutRevision = { ...f.input, expectedUpdatedAt: undefined }
  await expect(applyMovementMatch(f.userId, withoutRevision)).rejects.toMatchObject({ status: 409, code: 'STALE_CLOSE' })
  expect(await matches()).toEqual([])
  await expect(applyMovementMatch(f.userId, { ...f.input, expectedUpdatedAt: '2000-01-01T00:00:00.000Z' }))
    .rejects.toMatchObject({ status: 409, code: 'STALE_CLOSE' })
  expect(await matches()).toEqual([])
  const created = await f.apply()
  expect(await applyMovementMatch(f.userId, withoutRevision)).toMatchObject({ matchId: created.matchId })
  expect(await applyMovementMatch(f.userId, { ...f.input, expectedUpdatedAt: '2000-01-01T00:00:00.000Z' }))
    .toMatchObject({ matchId: created.matchId })
  expect(await matches()).toHaveLength(1)
})

it('allows unmatch in NEEDS_REVIEW and masks foreign, wrong-close and missing matches', async () => {
  const applied = await f.apply()
  await db.taxClose.update({ where: { id: f.close.id }, data: { status: 'NEEDS_REVIEW' } })
  const token = await revision()
  const foreign = await seed()
  await expect(unmatchMovementMatch(foreign.userId, { closeId: f.close.id, matchId: applied.matchId, expectedUpdatedAt: token }))
    .rejects.toMatchObject({ status: 404, message: 'Record not found.' })
  await expect(unmatchMovementMatch(f.userId, { closeId: foreign.close.id, matchId: applied.matchId, expectedUpdatedAt: token }))
    .rejects.toMatchObject({ status: 404, message: 'Record not found.' })
  await expect(unmatchMovementMatch(f.userId, { closeId: f.close.id, matchId: 'missing', expectedUpdatedAt: token }))
    .rejects.toMatchObject({ status: 404, message: 'Record not found.' })
  expect(await matches()).toHaveLength(1)
  expect(await revision()).toBe(token)
  await expect(unmatchMovementMatch(f.userId, { closeId: f.close.id, matchId: applied.matchId, expectedUpdatedAt: token }))
    .resolves.toMatchObject({ matchId: applied.matchId, deleted: true })
})

it.each(['status', 'snapshot'])('refuses unmatch in a finalized close by %s without deleting or bumping', async kind => {
  const applied = await f.apply()
  if (kind === 'status') await db.taxClose.update({ where: { id: f.close.id }, data: { status: 'RECONCILED' } })
  else {
    const draft = await freezeTaxClose(f.userId, f.close.id)
    await db.closeSnapshot.update({ where: { id: draft.id }, data: { isDraft: false } })
  }
  const token = await revision()
  await expect(unmatchMovementMatch(f.userId, { closeId: f.close.id, matchId: applied.matchId, expectedUpdatedAt: token }))
    .rejects.toMatchObject({ status: 409, code: 'CLOSE_FINALIZED' })
  expect(await matches()).toHaveLength(1)
  expect(await revision()).toBe(token)
})

it.each(['debit', 'credit'])('refuses unmatch when the %s leg date is locked without deleting or bumping', async side => {
  if (side === 'credit') {
    await db.transaction.update({ where: { id: f.out.id }, data: { date: new Date('2025-01-11') } })
    await db.transaction.update({ where: { id: f.credit.id }, data: { date: new Date('2025-01-10') } })
  }
  const applied = await f.apply()
  const token = await revision()
  await lockPeriod()
  await expect(unmatchMovementMatch(f.userId, { closeId: f.close.id, matchId: applied.matchId, expectedUpdatedAt: token }))
    .rejects.toMatchObject({ status: 409, code: 'PERIOD_LOCKED', date: '2025-01-10' })
  expect(await matches()).toHaveLength(1)
  expect(await revision()).toBe(token)
})

for (const editFirst of [true, false]) {
  it(`serializes an atomic matched-leg amount edit with a concurrent match (edit first: ${editFirst})`, async () => {
    const edit = () => runMatchedLegShapeEdit(f.userId, f.out.id, tx => tx.transaction.update({
      where: { id: f.out.id }, data: { amount: '-400.00' },
    }))
    const [first, second] = await raceAtRow(url, 'Transaction', f.out.id, editFirst ? edit : f.apply, editFirst ? f.apply : edit)
    const [edited, applied] = editFirst ? [first, second] : [second, first]
    if (editFirst) {
      expect(edited).toMatchObject({ status: 'fulfilled' })
      expect(applied).toMatchObject({ status: 'rejected', reason: { status: 400, message: 'matchedCents must equal the smaller leg.' } })
      expect(await matches()).toEqual([])
      expect((await db.transaction.findUniqueOrThrow({ where: { id: f.out.id } })).amount.toFixed(2)).toBe('-400.00')
    } else {
      expect(applied).toMatchObject({ status: 'fulfilled', value: { matchId: expect.any(String) } })
      expect(edited).toMatchObject({ status: 'rejected', reason: { status: 409, code: 'MATCHED_MOVEMENT' } })
      if (edited.status === 'rejected') expect(edited.reason).toBeInstanceOf(MatchedMovementEditError)
      expect(await matches()).toHaveLength(1)
      expect((await db.transaction.findUniqueOrThrow({ where: { id: f.out.id } })).amount.toFixed(2)).toBe('-500.01')
    }
  })
}

it('refuses an atomic shape edit on an active matched leg without changing the row', async () => {
  await f.apply()
  await expect(runMatchedLegShapeEdit(f.userId, f.out.id, tx => tx.transaction.update({
    where: { id: f.out.id }, data: { amount: '-400.00' },
  }))).rejects.toMatchObject({ status: 409, code: 'MATCHED_MOVEMENT' })
  expect((await db.transaction.findUniqueOrThrow({ where: { id: f.out.id } })).amount.toFixed(2)).toBe('-500.01')
  expect(await matches()).toHaveLength(1)
})
