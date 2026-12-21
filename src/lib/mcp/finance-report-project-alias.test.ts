import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ledgerLineScopeWhere } from './finance-data'

const mocks = vi.hoisted(() => ({
  listAccounts: vi.fn(),
  listTransactions: vi.fn(),
  findProject: vi.fn(),
}))
vi.mock('@/lib/prisma', () => ({ prisma: {
  account: { findMany: mocks.listAccounts },
  transaction: { findMany: mocks.listTransactions },
  project: { findFirst: mocks.findProject },
} }))

import { buildFinanceExport, parseFinanceExportScope } from './finance-report'

const userId = 'user_finance_owner'
const base = { dateFrom: '2025-01-01', dateTo: '2025-01-31', accountIds: ['acct-1'] }

describe('finance export scope: deprecated workspaceId alias', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    mocks.listAccounts.mockResolvedValue([
      { id: 'acct-1', name: 'Main', currency: 'USD', lastImportAt: null },
    ])
    mocks.listTransactions.mockResolvedValue([])
    mocks.findProject.mockResolvedValue({ id: 'proj-1' })
  })

  it('canonicalizes workspaceId to projectId and drops the alias key', () => {
    const scope = parseFinanceExportScope({ ...base, workspaceId: 'proj-1' })
    expect(scope.projectId).toBe('proj-1')
    expect(scope).not.toHaveProperty('workspaceId')
  })

  it('preserves the unassigned semantics of an explicit null alias', () => {
    const scope = parseFinanceExportScope({ ...base, workspaceId: null })
    expect(scope.projectId).toBeNull()
    expect(scope).not.toHaveProperty('workspaceId')
  })

  it('accepts projectId alone, both equal, and neither (REST-shaped input)', () => {
    expect(parseFinanceExportScope({ ...base, projectId: 'proj-1' }).projectId).toBe('proj-1')
    expect(parseFinanceExportScope({ ...base, projectId: 'proj-1', workspaceId: 'proj-1' }).projectId).toBe('proj-1')
    expect(parseFinanceExportScope({ ...base, projectId: null, workspaceId: null }).projectId).toBeNull()
    const neither = parseFinanceExportScope(base)
    expect(neither).not.toHaveProperty('projectId')
    expect(neither).not.toHaveProperty('workspaceId')
  })

  it.each([
    ['string vs string', { projectId: 'proj-1', workspaceId: 'proj-2' }],
    ['null project vs string alias', { projectId: null, workspaceId: 'proj-1' }],
    ['string project vs null alias', { projectId: 'proj-1', workspaceId: null }],
  ] as const)('rejects conflicting values (%s) before any query', (_label, fields) => {
    expect(() => parseFinanceExportScope({ ...base, ...fields }))
      .toThrow(/Conflicting assignment fields\./)
    expect(mocks.listAccounts).not.toHaveBeenCalled()
    expect(mocks.listTransactions).not.toHaveBeenCalled()
  })

  it('builds the same canonical scope, where clause and download path for either spelling', async () => {
    const viaAlias = await buildFinanceExport(userId, { ...base, workspaceId: 'proj-1' })
    const aliasWhere = mocks.listTransactions.mock.calls.at(-1)![0].where
    const viaCanonical = await buildFinanceExport(userId, { ...base, projectId: 'proj-1' })
    const canonicalWhere = mocks.listTransactions.mock.calls.at(-1)![0].where

    expect(viaAlias.scope).toEqual(viaCanonical.scope)
    expect(viaAlias.scope).toMatchObject({ projectId: 'proj-1' })
    expect(viaAlias.downloadPath).toBe(viaCanonical.downloadPath)
    expect(viaAlias.downloadPath).toContain('projectId=proj-1')
    expect(aliasWhere).toEqual(canonicalWhere)
    expect(aliasWhere.AND).toEqual(ledgerLineScopeWhere({ projectId: 'proj-1' }))
    expect(mocks.findProject).toHaveBeenCalledWith({
      where: { id: 'proj-1', userId }, select: { id: true },
    })
  })

  it('keeps the null (unassigned) scope canonical for the alias spelling', async () => {
    const dataset = await buildFinanceExport(userId, { ...base, workspaceId: null })
    expect(dataset.scope.projectId).toBeNull()
    expect(dataset.downloadPath).toContain('unassigned=true')
    const where = mocks.listTransactions.mock.calls.at(-1)![0].where
    expect(where.AND).toEqual(ledgerLineScopeWhere({ projectId: null }))
    expect(mocks.findProject).not.toHaveBeenCalled()
  })
})
