/**
 * Disposable-PostgreSQL regressions for allocation destination ownership.
 * Included only by vitest.allocation-batches-postgres.config.ts, which requires
 * an explicit loopback URL whose database name ends in _test. Fixtures are
 * synthetic; never point this suite at a shared or production database.
 */
import { randomUUID } from 'node:crypto'
import { afterAll, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/prisma', async () => {
  const { PrismaPg } = await import('@prisma/adapter-pg')
  const { PrismaClient } = await import('@/generated/prisma/client')
  return { prisma: new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.ALLOCATION_BATCH_TEST_DATABASE_URL! }) }) }
})

import { prisma as db } from '@/lib/prisma'
import { applyAllocation, listCloseTransactions, previewAllocation } from './service'

afterAll(() => db.$disconnect())

async function seed() {
  const token = randomUUID()
  const userId = `allocation-security-owner-${token}`
  const foreignUserId = `allocation-security-foreign-${token}`
  const institution = await db.institutionSchema.create({ data: { name: `Allocation security ${token}`, country: 'US', csvMapping: {} } })
  const account = await db.account.create({ data: {
    userId, institutionSchemaId: institution.id, name: 'Synthetic checking', type: 'CHECKING', currency: 'USD',
  } })
  const ownedProject = await db.project.create({ data: {
    userId, name: 'Owned synthetic property', slug: `owned-${token}`, type: 'PROPERTY',
  } })
  const foreignProject = await db.project.create({ data: {
    userId: foreignUserId, name: 'Foreign synthetic property', slug: `foreign-${token}`, type: 'PROPERTY',
  } })
  const close = await db.taxClose.create({ data: { userId, taxYear: 2026, accountIds: [account.id] } })
  const transaction = await db.transaction.create({ data: {
    accountId: account.id, duplicateHash: randomUUID(), date: new Date('2026-06-15T00:00:00.000Z'),
    amount: '100.00', description: 'Synthetic allocation security row', rawData: {},
  } })
  return { userId, closeId: close.id, transactionId: transaction.id, ownedProject, foreignProject }
}

type Fixture = Awaited<ReturnType<typeof seed>>
const line = (projectId?: string | null, amountCents = 10_000) => ({
  amountCents,
  treatment: 'rent_income' as const,
  ...(projectId === undefined ? {} : { workspaceId: projectId }),
})
const input = (fixture: Fixture, projectId?: string | null) => ({
  closeId: fixture.closeId,
  transactionId: fixture.transactionId,
  lines: [line(projectId)],
})
const apply = (fixture: Fixture, projectId?: string | null, idempotencyKey = randomUUID()) =>
  applyAllocation(fixture.userId, { ...input(fixture, projectId), expectedRevision: 0, idempotencyKey })

describe('allocation destination ownership on PostgreSQL', () => {
  it.each(['foreign', 'nonexistent'] as const)('rejects a %s destination in preview and apply without writes', async kind => {
    const fixture = await seed()
    const projectId = kind === 'foreign' ? fixture.foreignProject.id : randomUUID()
    await expect(previewAllocation(fixture.userId, input(fixture, projectId))).rejects.toMatchObject({ status: 404, message: 'Record not found.' })
    await expect(apply(fixture, projectId)).rejects.toMatchObject({ status: 404, message: 'Record not found.' })
    expect(await db.allocationSet.count({ where: { closeId: fixture.closeId } })).toBe(0)
  })

  it.each(['invalid-sum', 'stale-revision'] as const)('returns 404 for a foreign destination with %s', async fault => {
    const fixture = await seed()
    const request = input(fixture, fixture.foreignProject.id)
    if (fault === 'invalid-sum') request.lines[0].amountCents = 1
    await expect(previewAllocation(fixture.userId, request)).rejects.toMatchObject({ status: 404, message: 'Record not found.' })
    await expect(applyAllocation(fixture.userId, {
      ...request,
      expectedRevision: fault === 'stale-revision' ? 99 : 0,
      idempotencyKey: randomUUID(),
    })).rejects.toMatchObject({ status: 404, message: 'Record not found.' })
    expect(await db.allocationSet.count({ where: { closeId: fixture.closeId } })).toBe(0)
  })

  it('persists an owned destination and returns it in preview', async () => {
    const fixture = await seed()
    const preview = await previewAllocation(fixture.userId, input(fixture, fixture.ownedProject.id))
    expect(preview.proposed.propertyTotals).toEqual([expect.objectContaining({ workspaceId: fixture.ownedProject.id })])
    const result = await apply(fixture, fixture.ownedProject.id)
    const stored = await db.allocationLine.findFirstOrThrow({ where: { setId: result.setId } })
    expect(stored).toMatchObject({ userId: fixture.userId, projectId: fixture.ownedProject.id })
  })

  it.each([null, undefined] as const)('preserves %s as an unassigned destination', async projectId => {
    const fixture = await seed()
    const preview = await previewAllocation(fixture.userId, input(fixture, projectId))
    expect(preview.proposed.propertyTotals).toEqual([])
    const result = await apply(fixture, projectId)
    const stored = await db.allocationLine.findFirstOrThrow({ where: { setId: result.setId } })
    expect(stored.projectId).toBeNull()
  })

  it('rejects a mixed owned/foreign set atomically', async () => {
    const fixture = await seed()
    const mixed = {
      closeId: fixture.closeId,
      transactionId: fixture.transactionId,
      lines: [line(fixture.ownedProject.id, 4_000), line(fixture.foreignProject.id, 6_000)],
    }
    await expect(previewAllocation(fixture.userId, mixed)).rejects.toMatchObject({ status: 404 })
    await expect(applyAllocation(fixture.userId, { ...mixed, expectedRevision: 0, idempotencyKey: randomUUID() })).rejects.toMatchObject({ status: 404 })
    expect(await db.allocationSet.count({ where: { closeId: fixture.closeId } })).toBe(0)
  })

  it('commits only one competing revision and reports a conflict for the other', async () => {
    const fixture = await seed()
    const results = await Promise.allSettled([apply(fixture, fixture.ownedProject.id), apply(fixture, null)])
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1)
    expect(results.find(result => result.status === 'rejected')).toMatchObject({ reason: { status: 409 } })
    expect(await db.allocationSet.count({ where: { closeId: fixture.closeId } })).toBe(1)
  })

  it('replays a valid stored set without writing twice or trusting the replay payload', async () => {
    const fixture = await seed()
    const key = randomUUID()
    const first = await apply(fixture, fixture.ownedProject.id, key)
    const replay = await applyAllocation(fixture.userId, {
      ...input(fixture, fixture.foreignProject.id), expectedRevision: 0, idempotencyKey: key,
    })
    expect(replay.setId).toBe(first.setId)
    expect(replay.lines[0]).toMatchObject({ workspaceId: fixture.ownedProject.id })
    expect(await db.allocationSet.count({ where: { closeId: fixture.closeId } })).toBe(1)
  })

  it('refuses to echo a legacy foreign stored line on replay or active preview', async () => {
    const fixture = await seed()
    const key = randomUUID()
    await db.allocationSet.create({ data: {
      userId: fixture.userId,
      closeId: fixture.closeId,
      transactionId: fixture.transactionId,
      currency: 'USD',
      sourceAmount: '100.00',
      idempotencyKey: key,
      lines: { create: {
        userId: fixture.userId,
        amount: '100.00',
        treatment: 'RENT_INCOME',
        projectId: fixture.foreignProject.id,
      } },
    } })
    await expect(applyAllocation(fixture.userId, {
      ...input(fixture, null), expectedRevision: 0, idempotencyKey: key,
    })).rejects.toMatchObject({ status: 404, message: 'Record not found.' })
    await expect(previewAllocation(fixture.userId, input(fixture, null))).rejects.toMatchObject({ status: 404, message: 'Record not found.' })
    expect(await db.allocationSet.count({ where: { closeId: fixture.closeId } })).toBe(1)
  })

  it('nulls foreign IDs in close transaction split and allocation DTOs', async () => {
    const fixture = await seed()
    await db.$transaction(async tx => {
      await tx.transaction.update({ where: { id: fixture.transactionId }, data: { projectId: null, categoryId: null, splitRevision: 1 } })
      await tx.transactionSplit.createMany({ data: [
        { transactionId: fixture.transactionId, userId: fixture.userId, sortOrder: 0, amount: '60.00', projectId: fixture.foreignProject.id },
        { transactionId: fixture.transactionId, userId: fixture.userId, sortOrder: 1, amount: '40.00', projectId: fixture.ownedProject.id },
      ] })
    })
    await db.allocationSet.create({ data: {
      userId: fixture.userId,
      closeId: fixture.closeId,
      transactionId: fixture.transactionId,
      currency: 'USD',
      sourceAmount: '100.00',
      lines: { create: [
        { userId: fixture.userId, amount: '60.00', treatment: 'RENT_INCOME', projectId: fixture.foreignProject.id, sortOrder: 0 },
        { userId: fixture.userId, amount: '40.00', treatment: 'EXPENSE', projectId: fixture.ownedProject.id, sortOrder: 1 },
      ] },
    } })

    const page = await listCloseTransactions(fixture.userId, fixture.closeId)
    const item = page.items.find(row => row.id === fixture.transactionId)
    expect(item?.splits.map(split => split.workspaceId)).toEqual([null, fixture.ownedProject.id])
    expect(item?.allocation?.lines.map(line => line.workspaceId)).toEqual([null, fixture.ownedProject.id])
  })
})
