import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  accountFindFirst: vi.fn(),
  categoryFindMany: vi.fn(),
  payeeFindMany: vi.fn(),
  existingFindMany: vi.fn(),
  runTransaction: vi.fn(),
  batchCreate: vi.fn(),
  batchUpdate: vi.fn(),
  batchDelete: vi.fn(),
  createMany: vi.fn(),
  importedFindMany: vi.fn(),
  accountUpdate: vi.fn(),
  enqueueJob: vi.fn(),
  verifyRowHashes: vi.fn(),
  scrubForeignRefs: vi.fn(),
}))

vi.mock('@clerk/nextjs/server', () => ({ auth: mocks.auth }))
vi.mock('@/lib/prisma', () => ({ prisma: {
  account: { findFirst: mocks.accountFindFirst },
  category: { findMany: mocks.categoryFindMany },
  payee: { findMany: mocks.payeeFindMany },
  transaction: { findMany: mocks.existingFindMany },
  $transaction: mocks.runTransaction,
} }))
vi.mock('@/lib/period-locks/guard', () => ({
  acquirePeriodLockGate: vi.fn(async () => undefined),
  lockedThrough: vi.fn(async () => null),
  splitLockedRows: (rows: unknown[]) => ({ unlocked: rows, lockedRows: { count: 0, firstDate: null, lastDate: null } }),
}))
vi.mock('@/lib/import-rows', () => ({
  verifyRowHashes: mocks.verifyRowHashes,
  scrubForeignRefs: mocks.scrubForeignRefs,
  ImportHashMismatchError: class ImportHashMismatchError extends Error {},
}))
vi.mock('@/lib/background-jobs', () => ({ enqueueJob: mocks.enqueueJob }))
vi.mock('@/lib/log', () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() } }))

import { POST } from './route'

const row = {
  date: '2025-01-15T00:00:00.000Z', amount: -12.5, description: 'Coffee',
  duplicateHash: 'hash-1', rawData: {},
}

function request() {
  return new Request('http://localhost/api/transactions/import', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ accountId: 'acct-1', filename: 'statement.csv', rows: [row] }),
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.auth.mockResolvedValue({ userId: 'user-1' })
  mocks.accountFindFirst.mockResolvedValue({ id: 'acct-1', userId: 'user-1' })
  mocks.categoryFindMany.mockResolvedValue([])
  mocks.payeeFindMany.mockResolvedValue([])
  mocks.existingFindMany.mockResolvedValue([])
  mocks.batchCreate.mockResolvedValue({ id: 'batch-1' })
  mocks.batchUpdate.mockResolvedValue({})
  mocks.batchDelete.mockResolvedValue({})
  mocks.createMany.mockResolvedValue({ count: 1 })
  mocks.importedFindMany.mockResolvedValue([{ id: 'tx-1' }])
  mocks.accountUpdate.mockResolvedValue({})
  mocks.enqueueJob.mockResolvedValue('job-1')
  mocks.scrubForeignRefs.mockImplementation((rows: unknown[]) => ({ rows, scrubbed: 0 }))
  const tx = {
    importBatch: { create: mocks.batchCreate, update: mocks.batchUpdate, delete: mocks.batchDelete },
    transaction: { createMany: mocks.createMany, findMany: mocks.importedFindMany },
    account: { update: mocks.accountUpdate },
  }
  mocks.runTransaction.mockImplementation(async (cb: (tx: typeof tx) => unknown) => cb(tx))
})

describe('POST /api/transactions/import lastImportAt sync (MX-R1.4c)', () => {
  it('advances Account.lastImportAt when rows are imported', async () => {
    const response = await POST(request())
    expect(response.status).toBe(200)
    await expect(response.clone().json()).resolves.toMatchObject({ data: { imported: 1 } })
    expect(mocks.accountUpdate).toHaveBeenCalledTimes(1)
    expect(mocks.accountUpdate).toHaveBeenCalledWith({
      where: { id: 'acct-1' }, data: { lastImportAt: expect.any(Date) },
    })
  })

  it('leaves lastImportAt untouched when every row is a duplicate', async () => {
    mocks.existingFindMany.mockResolvedValue([{ duplicateHash: 'hash-1' }])
    const response = await POST(request())
    expect(response.status).toBe(200)
    await expect(response.clone().json()).resolves.toMatchObject({ data: { imported: 0 } })
    expect(mocks.accountUpdate).not.toHaveBeenCalled()
  })
})
