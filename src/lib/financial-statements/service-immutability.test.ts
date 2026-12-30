/**
 * RD-2 statement immutability prerequisite (Decision 1).
 *
 * An ISSUED set (or a set with any issued snapshot) must not be silently
 * demoted back to DRAFT or force-deleted through the ordinary service paths:
 * `updateSet`, `saveVarianceNotes` and `setWaivers` refuse edits, and
 * `deleteSet` refuses even with `force: true` when an issued snapshot exists.
 * Draft-only sets keep the previous behaviour (force-delete and edits still work).
 */
import { describe, expect, it, vi } from 'vitest'
import { FinancialStatementsError, createFinancialStatementsService } from './service'

const day = (value: string) => new Date(`${value}T00:00:00Z`)

function setRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'set-1', userId: 'owner', entityName: 'Synthetic LLC', basis: 'CASH', fiscalYear: 2026,
    asOfDate: day('2026-01-31'), currency: 'USD',
    accountIds: ['acc-1'],
    personalProjectIds: [],
    comparatives: [], includeDepreciation: false, waivers: [], varianceNotes: [],
    status: 'DRAFT' as const,
    createdAt: day('2026-02-01'), updatedAt: day('2026-02-01'),
    snapshots: [],
    _count: { snapshots: 0 },
    ...overrides,
  }
}

/**
 * Minimal fake Prisma client covering the paths `deleteSet`, `updateSet`,
 * `saveVarianceNotes` and `setWaivers` touch. Mutations are recorded on the
 * shared row so tests can prove refused operations changed nothing.
 */
function fakeDb(row: ReturnType<typeof setRow>, options: { issuedSnapshots?: number } = {}) {
  const update = vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
    Object.assign(row, data)
    return row
  })
  const updateMany = vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
    Object.assign(row, data)
    return { count: 1 }
  })
  const snapshotDeleteMany = vi.fn(async () => ({ count: row._count.snapshots }))
  const setDeleteMany = vi.fn(async () => ({ count: 1 }))
  const snapshotCount = vi.fn(async () => options.issuedSnapshots ?? 0)

  const setModel = {
    findFirst: vi.fn(async () => row),
    update,
    updateMany,
    deleteMany: setDeleteMany,
  }
  const snapshotModel = {
    count: snapshotCount,
    deleteMany: snapshotDeleteMany,
  }
  const txn = {
    financialStatementSet: setModel,
    financialStatementSnapshot: snapshotModel,
    account: { findMany: vi.fn(async () => [{ id: 'acc-1', currency: 'USD' }]) },
    project: { findMany: vi.fn(async () => []) },
    $queryRaw: vi.fn(async () => [{ id: 'acc-1' }]),
  }
  const db = {
    financialStatementSet: setModel,
    financialStatementSnapshot: snapshotModel,
    $transaction: vi.fn(async (callback: (tx: typeof txn) => Promise<unknown>) => callback(txn)),
  }
  return { db, txn, update, updateMany, snapshotDeleteMany, setDeleteMany, snapshotCount }
}

describe('deleteSet with issued snapshots (RD-2)', () => {
  it('refuses force-delete when an issued snapshot exists and deletes nothing', async () => {
    const row = setRow({ status: 'ISSUED', _count: { snapshots: 1 } })
    const fake = fakeDb(row, { issuedSnapshots: 1 })
    const service = createFinancialStatementsService(fake.db as never)

    await expect(service.deleteSet('owner', 'set-1', { force: true })).rejects.toMatchObject({
      status: 409,
      message: expect.stringContaining('cannot be force-deleted'),
    })
    await expect(service.deleteSet('owner', 'set-1', { force: true })).rejects.toThrow(FinancialStatementsError)
    expect(fake.snapshotDeleteMany).not.toHaveBeenCalled()
    expect(fake.setDeleteMany).not.toHaveBeenCalled()
    expect(row.status).toBe('ISSUED')
    expect(row._count.snapshots).toBe(1)
  })

  it('refuses non-force delete of an issued set with the immutability error, not a force hint', async () => {
    const row = setRow({ status: 'ISSUED', _count: { snapshots: 1 } })
    const fake = fakeDb(row, { issuedSnapshots: 1 })
    const service = createFinancialStatementsService(fake.db as never)

    await expect(service.deleteSet('owner', 'set-1')).rejects.toMatchObject({
      status: 409,
      message: expect.stringContaining('erasure'),
    })
    expect(fake.setDeleteMany).not.toHaveBeenCalled()
  })

  it('still force-deletes a set with only draft snapshots opted in via force', async () => {
    const row = setRow({ _count: { snapshots: 2 } })
    const fake = fakeDb(row, { issuedSnapshots: 0 })
    const service = createFinancialStatementsService(fake.db as never)

    await expect(service.deleteSet('owner', 'set-1')).rejects.toMatchObject({ status: 409 })
    expect(fake.setDeleteMany).not.toHaveBeenCalled()

    await expect(service.deleteSet('owner', 'set-1', { force: true }))
      .resolves.toEqual({ id: 'set-1', deleted: true })
    expect(fake.snapshotDeleteMany).toHaveBeenCalledTimes(1)
    expect(fake.setDeleteMany).toHaveBeenCalledTimes(1)
  })
})

describe('updateSet on an issued set (RD-2)', () => {
  it('refuses the edit and leaves status and fields untouched', async () => {
    const row = setRow({ status: 'ISSUED', entityName: 'Issued LLC', includeDepreciation: false })
    const fake = fakeDb(row)
    const service = createFinancialStatementsService(fake.db as never)

    await expect(service.updateSet('owner', 'set-1', { entityName: 'Renamed LLC', includeDepreciation: true }))
      .rejects.toMatchObject({
        status: 409,
        message: expect.stringContaining('immutable'),
      })
    expect(fake.update).not.toHaveBeenCalled()
    expect(row.status).toBe('ISSUED')
    expect(row.entityName).toBe('Issued LLC')
    expect(row.includeDepreciation).toBe(false)
  })

  it('still edits a draft set and keeps it in DRAFT', async () => {
    const row = setRow({ status: 'DRAFT' })
    const fake = fakeDb(row)
    const service = createFinancialStatementsService(fake.db as never)

    const updated = await service.updateSet('owner', 'set-1', { entityName: 'Renamed LLC' })
    expect(updated.entityName).toBe('Renamed LLC')
    expect(updated.status).toBe('DRAFT')
    expect(row.entityName).toBe('Renamed LLC')
  })
})

describe('saveVarianceNotes on an issued set (RD-2)', () => {
  const input = {
    expectedUpdatedAt: day('2026-02-01').toISOString(),
    notes: [{ lineKey: 'revenue-rent', column: 'CURRENT' as const, text: 'Explained by the signed lease.' }],
  }

  it('refuses the save and leaves status and notes untouched', async () => {
    const row = setRow({ status: 'ISSUED', varianceNotes: [] })
    const fake = fakeDb(row)
    const service = createFinancialStatementsService(fake.db as never)

    await expect(service.saveVarianceNotes('owner', 'set-1', input)).rejects.toMatchObject({
      status: 409,
      message: expect.stringContaining('immutable'),
    })
    expect(fake.updateMany).not.toHaveBeenCalled()
    expect(row.status).toBe('ISSUED')
    expect(row.varianceNotes).toEqual([])
  })

  it('still saves variance notes on a draft set', async () => {
    const row = setRow({ status: 'DRAFT', varianceNotes: [] })
    const fake = fakeDb(row)
    const service = createFinancialStatementsService(fake.db as never)

    await expect(service.saveVarianceNotes('owner', 'set-1', input))
      .resolves.toMatchObject({ savedCount: 1 })
    expect(row.status).toBe('DRAFT')
    expect(row.varianceNotes).toHaveLength(1)
  })
})

describe('setWaivers on an issued set (RD-2)', () => {
  const existingWaivers = [{
    code: 'TRANSFER_RESIDUAL' as const, subjectKey: 'transfers',
    explanation: 'Money moved to a personal account; documented in note 4.',
    byUserId: 'owner', at: day('2026-02-01').toISOString(),
  }]
  const waivers = [{
    ...existingWaivers[0], explanation: 'Updated explanation for the transfer.',
  }]

  it('refuses the waivers and leaves status and waivers untouched', async () => {
    const row = setRow({ status: 'ISSUED', waivers: existingWaivers })
    const fake = fakeDb(row)
    const service = createFinancialStatementsService(fake.db as never)

    await expect(service.setWaivers('owner', 'set-1', waivers)).rejects.toMatchObject({
      status: 409,
      message: expect.stringContaining('immutable'),
    })
    expect(fake.update).not.toHaveBeenCalled()
    expect(row.status).toBe('ISSUED')
    expect(row.waivers).toEqual(existingWaivers)
  })

  it('still sets waivers on a draft set and keeps it in DRAFT', async () => {
    const row = setRow({ status: 'DRAFT', waivers: [] })
    const fake = fakeDb(row)
    const service = createFinancialStatementsService(fake.db as never)

    const updated = await service.setWaivers('owner', 'set-1', waivers)
    expect(fake.update).toHaveBeenCalledTimes(1)
    expect(updated.waivers).toEqual(waivers)
    expect(updated.status).toBe('DRAFT')
    expect(row.status).toBe('DRAFT')
    expect(row.waivers).toEqual(waivers)
  })
})
