import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FilePreviewMeta } from '@/types'
import { normalizeProjectFields } from '@/lib/project-aliases'

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  accountFindFirst: vi.fn(),
  transactionFindMany: vi.fn(),
  projectFindMany: vi.fn(),
  categoryFindMany: vi.fn(),
  payeeFindMany: vi.fn(),
  batchFindMany: vi.fn(),
  lineGroupBy: vi.fn(),
  lockedThrough: vi.fn(),
  loadUserRules: vi.fn(),
}))

vi.mock('@clerk/nextjs/server', () => ({ auth: mocks.auth }))
vi.mock('@/lib/role-guard', () => ({ resolveIsTenantRole: async () => false }))
vi.mock('@/lib/prisma', () => ({
  prisma: {
    account: { findFirst: mocks.accountFindFirst },
    transaction: { findMany: mocks.transactionFindMany },
    project: { findMany: mocks.projectFindMany },
    category: { findMany: mocks.categoryFindMany },
    payee: { findMany: mocks.payeeFindMany },
    sourceStatementBatch: { findMany: mocks.batchFindMany },
    sourceStatementLine: { groupBy: mocks.lineGroupBy },
  },
}))
vi.mock('@/lib/period-locks/guard', () => ({ lockedThrough: mocks.lockedThrough }))
vi.mock('@/lib/rules/user-rules', () => ({ loadUserRules: mocks.loadUserRules }))
vi.mock('@/lib/business-type', () => ({
  assignmentSelect: { id: true },
  getUserBusinessType: async () => 'personal',
}))
vi.mock('@/lib/domain/review-pilot', () => ({
  requireReviewPilot: () => undefined,
  statementIntervalCoverageEnabled: () => false,
}))

import { POST } from './route'

const MAPPING = { dateCol: 'Date', descCol: 'Description', amountCol: 'Amount', amountSign: 'normal' }
const OBSERVED_CSV = 'Date,Description,Amount\n2026-12-10,Coffee,-12.50\n2026-12-15,Books,-20.00'
const DECLARED_CSV = [
  'Description,,Summary Amt.',
  'Beginning balance as of 2026-12-01,,"1,000.00"',
  'Ending balance as of 2026-12-31,,"967.50"',
  '',
  'Date,Description,Amount',
  '2026-12-10,Coffee,-12.50',
  '2026-12-15,Books,-20.00',
].join('\n')

type UploadResponse = { data: unknown[]; meta: { perFile: FilePreviewMeta[] }; error: string | null }

function request(files: { filename: string; csvText: string; source?: string }[]) {
  return new Request('http://localhost/api/upload', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ accountId: 'acct-1', mapping: MAPPING, files }),
  })
}

async function previewOk(files: { filename: string; csvText: string; source?: string }[]) {
  const res = await POST(request(files))
  const body = (await res.clone().json()) as UploadResponse
  expect(res.status, body.error ?? '').toBe(200)
  return body
}

function observedBatch() {
  return {
    id: 'batch-1',
    createdAt: new Date('2026-12-20T10:00:00.000Z'),
    declaredPeriodStart: null,
    declaredPeriodEnd: null,
    inputCount: 2,
    insertedCount: 2,
    matchedExistingCount: 0,
    sourceOnlyCount: 0,
    completeness: 'COMPLETE',
    currency: 'USD',
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubEnv('SOURCE_STATEMENT_CHECK_ENABLED', '1')
  vi.stubEnv('ENCRYPTION_SECRET', 'synthetic-upload-route-test-secret')
  mocks.auth.mockResolvedValue({ userId: 'user-1', sessionClaims: { metadata: { role: 'owner' } } })
  mocks.accountFindFirst.mockResolvedValue({
    id: 'acct-1', userId: 'user-1', name: 'Checking', currency: 'USD', archivedAt: null,
  })
  mocks.transactionFindMany.mockResolvedValue([])
  mocks.projectFindMany.mockResolvedValue([])
  mocks.categoryFindMany.mockResolvedValue([])
  mocks.loadUserRules.mockResolvedValue([])
  mocks.lockedThrough.mockResolvedValue(null)
  mocks.batchFindMany.mockResolvedValue([])
  mocks.lineGroupBy.mockResolvedValue([])
})

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('POST /api/upload replacement candidates', () => {
  it('attaches observed-span candidates newest-first when the exact span matches', async () => {
    mocks.batchFindMany.mockResolvedValue([observedBatch()])
    mocks.lineGroupBy.mockResolvedValue([{
      batchId: 'batch-1',
      _min: { date: new Date('2026-12-10T00:00:00.000Z') },
      _max: { date: new Date('2026-12-15T00:00:00.000Z') },
    }])

    const body = await previewOk([{ filename: 'statement.csv', csvText: OBSERVED_CSV, source: 'csv' }])
    const [file] = body.meta.perFile
    expect(file.sourceScope).toEqual({
      basis: 'OBSERVED_SPAN', from: '2026-12-10', to: '2026-12-15', rowCount: 2, currency: 'USD',
    })
    expect(file.replacementCandidates).toEqual([{
      batchId: 'batch-1',
      createdAt: '2026-12-20T10:00:00.000Z',
      basis: 'OBSERVED_SPAN',
      from: '2026-12-10',
      to: '2026-12-15',
      inputCount: 2,
      insertedCount: 2,
      matchedExistingCount: 0,
      sourceOnlyCount: 0,
      completeness: 'COMPLETE',
      currency: 'USD',
    }])
    expect(mocks.batchFindMany).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        accountId: 'acct-1', currency: 'USD', supersededBy: null, basis: 'OBSERVED_SPAN',
        declaredPeriodStart: null, declaredPeriodEnd: null,
      },
      orderBy: { createdAt: 'desc' },
    }))
    expect(mocks.lineGroupBy).toHaveBeenCalledWith(expect.objectContaining({
      by: ['batchId'],
      where: { accountId: 'acct-1', batchId: { in: ['batch-1'] } },
    }))
  })

  it('attaches declared-period candidates without an observed-span lookup', async () => {
    mocks.batchFindMany.mockResolvedValue([{
      ...observedBatch(),
      declaredPeriodStart: new Date('2026-12-01T00:00:00.000Z'),
      declaredPeriodEnd: new Date('2026-12-31T00:00:00.000Z'),
    }])

    const body = await previewOk([{ filename: 'statement.csv', csvText: DECLARED_CSV, source: 'csv' }])
    const [file] = body.meta.perFile
    expect(file.sourceScope).toEqual({
      basis: 'DECLARED_PERIOD', from: '2026-12-01', to: '2026-12-31', rowCount: 2, currency: 'USD',
    })
    expect(file.replacementCandidates?.[0]).toMatchObject({
      batchId: 'batch-1', basis: 'DECLARED_PERIOD', from: '2026-12-01', to: '2026-12-31',
    })
    expect(mocks.batchFindMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ basis: 'DECLARED_PERIOD' }),
    }))
    expect(mocks.lineGroupBy).not.toHaveBeenCalled()
  })

  it('attaches nothing when no predecessor matches the exact observed span', async () => {
    mocks.batchFindMany.mockResolvedValue([observedBatch()])
    mocks.lineGroupBy.mockResolvedValue([{
      batchId: 'batch-1',
      _min: { date: new Date('2026-12-09T00:00:00.000Z') },
      _max: { date: new Date('2026-12-15T00:00:00.000Z') },
    }])

    const body = await previewOk([{ filename: 'statement.csv', csvText: OBSERVED_CSV, source: 'csv' }])
    expect(body.meta.perFile[0]).not.toHaveProperty('sourceScope')
    expect(body.meta.perFile[0]).not.toHaveProperty('replacementCandidates')
  })

  it('stays byte-identical with the flag off: no candidate query and no new keys', async () => {
    vi.stubEnv('SOURCE_STATEMENT_CHECK_ENABLED', '0')
    const body = await previewOk([{ filename: 'statement.csv', csvText: OBSERVED_CSV, source: 'csv' }])
    expect(body.meta.perFile[0]).not.toHaveProperty('sourceScope')
    expect(body.meta.perFile[0]).not.toHaveProperty('replacementCandidates')
    expect(body.meta.perFile[0]).not.toHaveProperty('sourceManifest')
    expect(mocks.batchFindMany).not.toHaveBeenCalled()
  })

  it('is ineligible for excel, multi-file, locked-row and internally inconsistent previews', async () => {
    const excel = await previewOk([{ filename: 'sheet.xlsx', csvText: OBSERVED_CSV, source: 'excel' }])
    expect(excel.meta.perFile[0]).not.toHaveProperty('replacementCandidates')
    expect(mocks.batchFindMany).not.toHaveBeenCalled()

    const multi = await previewOk([
      { filename: 'a.csv', csvText: OBSERVED_CSV, source: 'csv' },
      { filename: 'b.csv', csvText: OBSERVED_CSV, source: 'csv' },
    ])
    expect(multi.meta.perFile[0]).not.toHaveProperty('replacementCandidates')
    expect(mocks.batchFindMany).not.toHaveBeenCalled()

    mocks.lockedThrough.mockResolvedValue('2026-12-10')
    const locked = await previewOk([{ filename: 'statement.csv', csvText: OBSERVED_CSV, source: 'csv' }])
    expect(locked.meta.perFile[0]).not.toHaveProperty('replacementCandidates')
    expect(mocks.batchFindMany).not.toHaveBeenCalled()
    mocks.lockedThrough.mockResolvedValue(null)

    const inconsistent = DECLARED_CSV.replace('967.50', '999.00')
    const mismatch = await previewOk([{ filename: 'statement.csv', csvText: inconsistent, source: 'csv' }])
    expect(mismatch.meta.perFile[0]).not.toHaveProperty('replacementCandidates')
    expect(mocks.batchFindMany).not.toHaveBeenCalled()
  })
})

describe('POST /api/upload auto-suggestion markers', () => {
  it('names only owned Payees and normalizes a payee-only rule category to null', async () => {
    mocks.payeeFindMany.mockResolvedValueOnce([{ id: 'payee-1', name: 'Plumber' }]).mockResolvedValueOnce([])
    mocks.loadUserRules.mockResolvedValue([{
      id: 'rule-payee', priority: 1, condition: () => true,
      action: () => ({ ruleId: 'rule-payee', categoryName: '', payeeId: 'payee-1', ...normalizeProjectFields({ projectId: null }, 'legacy'), confidence: 'high' }),
    }])
    const body = await previewOk([{ filename: 'a.csv', csvText: 'Date,Description,Amount\n2026-12-10,Transfer,-10', source: 'csv' }])
    expect(body.data[0]).toMatchObject({
      payeeId: 'payee-1',
      suggestedPayeeId: 'payee-1',
      suggestedPayeeName: 'Plumber',
      suggestedCategory: null,
    })
    const missing = await previewOk([{ filename: 'a.csv', csvText: OBSERVED_CSV, source: 'csv' }])
    expect(missing.data[0]).toMatchObject({ payeeId: null, suggestedPayeeId: null, suggestedPayeeName: null })
  })

  it('marks unmatched rows as auto-suggested with null targets', async () => {
    const body = await previewOk([{ filename: 'a.csv', csvText: OBSERVED_CSV, source: 'csv' }])
    expect(body.data).toHaveLength(2)
    for (const row of body.data as Record<string, unknown>[]) {
      expect(row).toMatchObject({ payeeId: null, suggestedPayeeId: null, suggestedCategory: null })
    }
  })
})
