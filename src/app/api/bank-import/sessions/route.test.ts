import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  accountFindFirst: vi.fn(),
  runTransaction: vi.fn(),
  txQueryRaw: vi.fn(),
  txAccountUpdate: vi.fn(),
  txSessionFindFirst: vi.fn(),
  txSessionCreate: vi.fn(),
  appendEvent: vi.fn(),
  appendTrace: vi.fn(),
  wakeWorker: vi.fn(),
}))

vi.mock('@clerk/nextjs/server', () => ({ auth: mocks.auth }))
vi.mock('@/lib/prisma', () => ({ prisma: {
  account: { findFirst: mocks.accountFindFirst },
  $transaction: mocks.runTransaction,
} }))
vi.mock('@/lib/bank-import/sessions', () => ({
  appendEvent: mocks.appendEvent,
  appendTrace: mocks.appendTrace,
  SESSION_TTL_MS: 20 * 60_000,
}))
vi.mock('@/lib/bank-import/wake-worker', () => ({ wakeWorker: mocks.wakeWorker }))
vi.mock('@/lib/agent/usage', () => ({ checkDailyBudget: vi.fn(async () => ({ ok: true })) }))

import { POST } from './route'

const account = { id: 'acct-1', userId: 'user_owner', archivedAt: null, institution: { name: 'N26' } }
const lockedRow = (archivedAt: Date | null) => ({
  id: 'acct-1', name: 'Checking', currency: 'EUR', type: 'CHECKING',
  institutionSchemaId: 'inst-1', lastImportAt: null, archivedAt, updatedAt: new Date(),
})

function request() {
  const today = new Date().toISOString().slice(0, 10)
  return new Request('http://localhost/api/bank-import/sessions', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      accountId: 'acct-1', dateFrom: today, dateTo: today, today,
      rememberBrowser: true, accountHint: '1234',
    }),
  })
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.stubEnv('BANK_IMPORT_ENABLED', '1')
  vi.stubEnv('BANK_IMPORT_ENABLED_USER_IDS', 'user_owner')
  mocks.auth.mockResolvedValue({ userId: 'user_owner' })
  mocks.accountFindFirst.mockResolvedValue(account)
  mocks.txSessionFindFirst.mockResolvedValue(null)
  mocks.txSessionCreate.mockResolvedValue({ id: 'session-1', status: 'QUEUED' })
  mocks.txAccountUpdate.mockResolvedValue({})
  mocks.txQueryRaw
    .mockResolvedValueOnce([{ acquired: 1 }])
    .mockResolvedValue([{ ...lockedRow(null) }])
  const tx = {
    $queryRaw: mocks.txQueryRaw,
    account: { update: mocks.txAccountUpdate },
    bankImportSession: { findFirst: mocks.txSessionFindFirst, create: mocks.txSessionCreate },
  }
  mocks.runTransaction.mockImplementation(async (cb: (db: typeof tx) => unknown) => cb(tx))
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

describe('POST /api/bank-import/sessions archive guard', () => {
  it('creates the session and hint under the account lock when the account stays active', async () => {
    const response = await POST(request())
    expect(response.status).toBe(201)
    await expect(response.clone().json()).resolves.toMatchObject({ data: { id: 'session-1' } })
    const [lockQuery] = mocks.txQueryRaw.mock.calls[0]
    expect(String(lockQuery[0])).toContain('pg_advisory_xact_lock')
    expect(mocks.txAccountUpdate).toHaveBeenCalledWith({
      where: { id: 'acct-1' }, data: { bankAccountHint: '1234' },
    })
    expect(mocks.txSessionCreate).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ accountId: 'acct-1', bankKey: 'n26' }),
    }))
    expect(mocks.wakeWorker).toHaveBeenCalledWith('session-1')
  })

  it('rejects a stale request when the account was archived after the picker read', async () => {
    mocks.txQueryRaw.mockReset()
    mocks.txQueryRaw.mockResolvedValueOnce([{ acquired: 1 }])
      .mockResolvedValue([{ ...lockedRow(new Date()) }])
    const response = await POST(request())
    expect(response.status).toBe(409)
    await expect(response.clone().json()).resolves.toMatchObject({ code: 'ACCOUNT_ARCHIVED' })
    expect(mocks.txSessionCreate).not.toHaveBeenCalled()
    expect(mocks.txAccountUpdate).not.toHaveBeenCalled()
    expect(mocks.wakeWorker).not.toHaveBeenCalled()
  })

  it('returns the in-progress session when one already exists under the lock', async () => {
    mocks.txSessionFindFirst.mockResolvedValue({ id: 'existing' })
    const response = await POST(request())
    expect(response.status).toBe(409)
    await expect(response.clone().json()).resolves.toMatchObject({ data: { id: 'existing' } })
    expect(mocks.txSessionCreate).not.toHaveBeenCalled()
    expect(mocks.txAccountUpdate).not.toHaveBeenCalled()
  })
})
