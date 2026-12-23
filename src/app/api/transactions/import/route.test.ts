import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  accountFindFirst: vi.fn(),
  categoryFindMany: vi.fn(),
  payeeFindMany: vi.fn(),
  existingFindMany: vi.fn(),
  loadRules: vi.fn(),
  checkAssignments: vi.fn(),
  runTransaction: vi.fn(),
  batchCreate: vi.fn(),
  batchUpdate: vi.fn(),
  batchDelete: vi.fn(),
  createMany: vi.fn(),
  importedFindMany: vi.fn(),
  accountUpdate: vi.fn(),
  enqueueJob: vi.fn(),
  txQueryRaw: vi.fn(),
  profileUpsert: vi.fn(),
  logWarn: vi.fn(),
  logError: vi.fn(),
  verifyRowHashes: vi.fn(),
  scrubForeignRefs: vi.fn(),
}))

vi.mock('@clerk/nextjs/server', () => ({ auth: mocks.auth }))
vi.mock('@/lib/rules/user-rules', () => ({ loadUserRules: mocks.loadRules }))
vi.mock('@/lib/business-type', () => ({
  assertAssignmentsAllowed: mocks.checkAssignments,
  assignmentSelect: { id: true, name: true, type: true, accountingRole: true, isActive: true },
  getUserBusinessType: async () => 'property',
}))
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
vi.mock('@/lib/log', () => ({ logger: { warn: mocks.logWarn, error: mocks.logError, info: vi.fn(), debug: vi.fn() } }))

import { POST } from './route'

const row = {
  date: '2025-01-15T00:00:00.000Z', amount: -12.5, description: 'Coffee',
  duplicateHash: 'hash-1', rawData: {},
}

function request(extra: Record<string, unknown> = {}, fileExtra: Record<string, unknown> = {}) {
  return new Request('http://localhost/api/transactions/import', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ accountId: 'acct-1', filename: 'statement.csv', ...fileExtra, rows: [{ ...row, ...extra }] }),
  })
}

function filesRequest(fileExtra: Record<string, unknown> = {}, rowExtra: Record<string, unknown> = {}) {
  return new Request('http://localhost/api/transactions/import', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      accountId: 'acct-1',
      files: [{ filename: 'statement.csv', ...fileExtra, rows: [{ ...row, ...rowExtra }] }],
    }),
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.auth.mockResolvedValue({ userId: 'user-1' })
  mocks.accountFindFirst.mockResolvedValue({ id: 'acct-1', userId: 'user-1', archivedAt: null })
  mocks.txQueryRaw.mockResolvedValue([{ name: 'Checking', currency: 'USD', archivedAt: null }])
  mocks.profileUpsert.mockResolvedValue({ id: 'profile-1' })
  mocks.categoryFindMany.mockResolvedValue([])
  mocks.payeeFindMany.mockResolvedValue([])
  mocks.existingFindMany.mockResolvedValue([])
  mocks.loadRules.mockResolvedValue([])
  mocks.batchCreate.mockResolvedValue({ id: 'batch-1' })
  mocks.batchUpdate.mockResolvedValue({})
  mocks.batchDelete.mockResolvedValue({})
  mocks.createMany.mockResolvedValue({ count: 1 })
  mocks.importedFindMany.mockResolvedValue([{ id: 'tx-1', ...row }])
  mocks.accountUpdate.mockResolvedValue({})
  mocks.enqueueJob.mockResolvedValue('job-1')
  mocks.scrubForeignRefs.mockImplementation((rows: unknown[]) => ({ rows, scrubbed: 0 }))
  const tx = {
    $queryRaw: mocks.txQueryRaw,
    importProfile: { upsert: mocks.profileUpsert },
    importBatch: { create: mocks.batchCreate, update: mocks.batchUpdate, delete: mocks.batchDelete },
    transaction: {
      createMany: mocks.createMany,
      findMany: (input: { where: { accountId?: string } }) =>
        input.where.accountId ? mocks.existingFindMany(input) : mocks.importedFindMany(input),
    },
    account: { update: mocks.accountUpdate },
    project: { findMany: vi.fn(async () => [{ id: 'oak', name: 'Oak', type: 'PROPERTY', accountingRole: 'STANDARD', isActive: true }]) },
  }
  mocks.runTransaction.mockImplementation(async (cb: (db: typeof tx) => unknown) => cb(tx))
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
    mocks.existingFindMany.mockResolvedValue([row])
    const response = await POST(request())
    expect(response.status).toBe(200)
    await expect(response.clone().json()).resolves.toMatchObject({ data: { imported: 0 } })
    expect(mocks.accountUpdate).not.toHaveBeenCalled()
  })

  it('keeps an explicit clear separate from a validated rule suggestion', async () => {
    mocks.loadRules.mockResolvedValue([{ id: 'r', priority: 1, condition: () => true,
      action: () => ({ ruleId: 'r', workspaceId: 'oak' }) }])
    expect((await POST(request({ suggestedProjectId: 'oak', projectId: null }))).status).toBe(200)
    expect(mocks.createMany.mock.calls[0][0].data[0].projectId).toBeNull()
    expect((await POST(request({ suggestedProjectId: 'oak' }))).status).toBe(200)
    expect(mocks.checkAssignments).toHaveBeenCalledWith('user-1', ['oak'], expect.anything())
    expect(mocks.createMany.mock.calls[1][0].data[0].projectId).toBe('oak')
  })

  it('requires a new preview when a rule destination disappears', async () => {
    expect((await POST(request({ suggestedProjectId: 'oak' }))).status).toBe(409)
    expect(mocks.createMany).not.toHaveBeenCalled()
  })

  it.each([{ workspaceId: 'oak' }, { projectId: 'oak', workspaceId: 'oak' }])(
    'persists the legacy row alias %j as canonical projectId',
    async extra => {
      expect((await POST(request(extra))).status).toBe(200)
      expect(mocks.checkAssignments).toHaveBeenCalledWith('user-1', ['oak'], expect.anything())
      expect(mocks.createMany.mock.calls[0][0].data[0].projectId).toBe('oak')
    },
  )

  it('rejects conflicting row aliases before touching storage', async () => {
    const response = await POST(request({ projectId: 'oak', workspaceId: 'other' }))
    expect(response.status).toBe(400)
    expect(mocks.createMany).not.toHaveBeenCalled()
    expect(mocks.runTransaction).not.toHaveBeenCalled()
  })

  it('keeps an explicit workspaceId clear separate from the file default and rule suggestion', async () => {
    mocks.loadRules.mockResolvedValue([{ id: 'r', priority: 1, condition: () => true,
      action: () => ({ ruleId: 'r', workspaceId: 'oak' }) }])
    expect((await POST(filesRequest(
      { defaultProjectId: 'oak' },
      { suggestedProjectId: 'oak', workspaceId: null },
    ))).status).toBe(200)
    expect(mocks.createMany.mock.calls[0][0].data[0].projectId).toBeNull()
  })

  describe.each([
    { shape: 'files', send: filesRequest },
    { shape: 'filename + rows', send: (file: Record<string, unknown>, entry = {}) => request(entry, file) },
  ])('$shape', ({ send }) => {
    it.each([{ defaultProjectId: 'oak' }, { defaultWorkspaceId: 'oak' }])(
      'validates and persists %j unless the row explicitly clears it', async file => {
        expect((await POST(send(file))).status).toBe(200)
        expect(mocks.checkAssignments).toHaveBeenCalledWith('user-1', ['oak'], expect.anything())
        expect(mocks.createMany.mock.calls[0][0].data[0].projectId).toBe('oak')
        expect((await POST(send(file, { projectId: null }))).status).toBe(200)
        expect(mocks.createMany.mock.calls[1][0].data[0].projectId).toBeNull()
      },
    )

    it.each(['other', null])('rejects conflicting file-default aliases (%s) before storage', async other => {
      const response = await POST(send({ defaultProjectId: 'oak', defaultWorkspaceId: other }))
      expect(response.status).toBe(400)
      expect(mocks.runTransaction).not.toHaveBeenCalled()
    })
  })

  it('rejects a misplaced top-level default alongside files', async () => {
    expect((await POST(request({}, { files: [{ filename: 'a.csv', rows: [row] }], defaultProjectId: 'oak' }))).status).toBe(400)
    expect(mocks.runTransaction).not.toHaveBeenCalled()
  })

  it('accepts a legacy suggested alias and rejects a conflicting suggested pair', async () => {
    mocks.loadRules.mockResolvedValue([{ id: 'r', priority: 1, condition: () => true,
      action: () => ({ ruleId: 'r', workspaceId: 'oak' }) }])
    expect((await POST(request({ suggestedWorkspaceId: 'oak' }))).status).toBe(200)
    expect(mocks.createMany.mock.calls[0][0].data[0].projectId).toBe('oak')

    mocks.createMany.mockClear()
    const response = await POST(request({ suggestedProjectId: 'oak', suggestedWorkspaceId: 'other' }))
    expect(response.status).toBe(400)
    expect(mocks.createMany).not.toHaveBeenCalled()
  })

  it('rejects an account archived before commit without opening the import transaction', async () => {
    mocks.accountFindFirst.mockResolvedValue({ id: 'acct-1', userId: 'user-1', archivedAt: new Date() })
    const response = await POST(request())
    expect(response.status).toBe(409)
    await expect(response.clone().json()).resolves.toMatchObject({ code: 'ACCOUNT_ARCHIVED' })
    expect(mocks.runTransaction).not.toHaveBeenCalled()
    expect(mocks.createMany).not.toHaveBeenCalled()
  })

  it('rejects an account archived after the preview under the commit lock', async () => {
    // Pre-transaction read still sees an active account; the locked row does not.
    mocks.txQueryRaw.mockResolvedValue([{ name: 'Checking', currency: 'USD', archivedAt: new Date() }])
    const response = await POST(request())
    expect(response.status).toBe(409)
    await expect(response.clone().json()).resolves.toMatchObject({ code: 'ACCOUNT_ARCHIVED' })
    expect(mocks.createMany).not.toHaveBeenCalled()
    expect(mocks.batchCreate).not.toHaveBeenCalled()
  })

  it('does not retarget the saved profile when the account is archived after commit', async () => {
    const active = { name: 'Checking', currency: 'USD', archivedAt: null }
    const archived = { name: 'Checking', currency: 'USD', archivedAt: new Date() }
    mocks.txQueryRaw.mockResolvedValueOnce([active]).mockResolvedValueOnce([archived])
    const response = await POST(request({}, {
      profile: { headers: ['Date', 'Description', 'Amount'], mapping: { dateCol: 'Date' }, source: 'csv' },
    }))
    expect(response.status).toBe(200)
    await expect(response.clone().json()).resolves.toMatchObject({ data: { imported: 1 } })
    expect(mocks.profileUpsert).not.toHaveBeenCalled()
    expect(mocks.logWarn).toHaveBeenCalledWith('import', 'profile not saved for archived account (non-critical)', { userId: 'user-1' })
    expect(mocks.logError).not.toHaveBeenCalledWith('import', 'profile upsert failed (non-critical)', expect.anything())
  })

  it('saves the profile under the account lock when the account stays active', async () => {
    const response = await POST(request({}, {
      profile: { headers: ['Date', 'Description', 'Amount'], mapping: { dateCol: 'Date' }, source: 'csv' },
    }))
    expect(response.status).toBe(200)
    expect(mocks.profileUpsert).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({ accountId: 'acct-1', source: 'csv' }),
    }))
  })
})
