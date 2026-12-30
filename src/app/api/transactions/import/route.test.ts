import { beforeEach, describe, expect, it, vi } from 'vitest'
import { normalizeProjectFields } from '@/lib/project-aliases'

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
  txCategoryFindMany: vi.fn(),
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
  mocks.txCategoryFindMany.mockResolvedValue([])
  const tx = {
    $queryRaw: mocks.txQueryRaw,
    category: { findMany: mocks.txCategoryFindMany },
    payee: { findMany: mocks.payeeFindMany },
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

describe('POST /api/transactions/import auto-suggested category/payee freshness', () => {
  const ruleWith = (extra: Record<string, unknown>, projectId: string | null = 'oak') => [{
    id: 'r', priority: 1, condition: () => true,
    action: () => ({
      ruleId: 'r', ...normalizeProjectFields({ projectId }, 'legacy'),
      categoryName: 'Fees', ...extra,
    }),
  }]

  it('refuses drifted auto-suggestions with 409 despite explicit project and unchanged rule id, writing nothing', async () => {
    // Row 1 still matches current suggestions; row 2 drifted in payeeId. The
    // whole commit must refuse before creating a batch or writing any rows.
    mocks.loadRules.mockResolvedValue(ruleWith({ categoryId: null, payeeId: 'payee-2' }))
    mocks.payeeFindMany.mockResolvedValue([{ id: 'payee-2' }])
    const matching = {
      ...row, autoSuggested: true, projectId: 'oak', suggestedProjectId: 'oak', matchedRuleId: 'r',
      category: 'Fees', categoryId: null, payeeId: 'payee-2',
    }
    const stale = { ...matching, description: 'Second', payeeId: 'payee-1' }

    const res = await POST(new Request('http://localhost/api/transactions/import', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ accountId: 'acct-1', files: [{ filename: 'statement.csv', rows: [matching, stale] }] }),
    }))
    expect(res.status).toBe(409)
    expect(mocks.batchCreate).not.toHaveBeenCalled()
    expect(mocks.createMany).not.toHaveBeenCalled()
    expect(mocks.accountUpdate).not.toHaveBeenCalled()
  })

  it('rejects an edited Payee label even if the suggested ID is unchanged', async () => {
    mocks.loadRules.mockResolvedValue(ruleWith({ categoryName: '', payeeId: 'payee-1' }))
    mocks.payeeFindMany.mockResolvedValue([{ id: 'payee-1', name: 'New label' }])
    expect((await POST(request({
      autoSuggested: true, projectId: null, payeeId: 'payee-1', suggestedPayeeName: 'Old label',
    }))).status).toBe(409)
    expect(mocks.createMany).not.toHaveBeenCalled()
  })

  it('commits reviewed auto-suggestions when current rules still match them, including Payee-only null category', async () => {
    mocks.loadRules.mockResolvedValue(ruleWith({ categoryName: '', payeeId: 'payee-1' }))
    mocks.payeeFindMany.mockResolvedValue([{ id: 'payee-1' }])

    expect((await POST(request({
      autoSuggested: true, projectId: 'oak', category: null, categoryId: null, payeeId: 'payee-1',
    }))).status).toBe(200)
    expect(mocks.createMany.mock.calls[0][0].data[0]).toMatchObject({
      projectId: 'oak', category: null, categoryId: null, payeeId: 'payee-1',
    })
  })

  it('uses the same owner category-name lookup as upload preview for expected categoryId', async () => {
    mocks.loadRules.mockResolvedValue(ruleWith({ categoryName: 'Fees', categoryId: null, payeeId: null }))
    mocks.txCategoryFindMany.mockResolvedValue([{ id: 'cat-fees', name: 'Fees' }])

    expect((await POST(request({
      autoSuggested: true, category: 'Fees', categoryId: 'cat-fees', payeeId: null,
    }))).status).toBe(200)
    expect(mocks.createMany).toHaveBeenCalledTimes(1)

    expect((await POST(request({
      autoSuggested: true, category: 'Fees', categoryId: null, payeeId: null,
    }))).status).toBe(409)
    expect(mocks.createMany).toHaveBeenCalledTimes(1)
  })

  it('keeps explicit choices/clear and never auto-assigns unreviewed values to legacy callers', async () => {
    mocks.loadRules.mockResolvedValue(ruleWith({ categoryId: 'cat-r', payeeId: 'payee-r' }))

    expect((await POST(request({ category: 'Mine', categoryId: 'cat-mine', payeeId: 'payee-mine' }))).status).toBe(200)
    expect(mocks.createMany.mock.calls[0][0].data[0]).toMatchObject({
      category: 'Mine', categoryId: 'cat-mine', payeeId: 'payee-mine',
    })

    expect((await POST(request({ category: null, categoryId: null, payeeId: null }))).status).toBe(200)
    expect(mocks.createMany.mock.calls[1][0].data[0]).toMatchObject({
      category: null, categoryId: null, payeeId: null,
    })

    expect((await POST(request({ suggestedProjectId: 'oak', matchedRuleId: 'r' }))).status).toBe(200)
    expect(mocks.createMany.mock.calls[2][0].data[0]).toMatchObject({
      projectId: 'oak', category: null, categoryId: null, payeeId: null,
    })
  })
})
