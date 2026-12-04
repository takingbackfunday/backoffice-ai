import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildStatementsPreview } from '@/lib/financial-statements/preview'
import type { StatementsEngineInput } from '@/lib/financial-statements/preview'
import type { PreviewResult, StatementSetSummary } from '@/lib/financial-statements/service'

const mocks = vi.hoisted(() => {
  class FinancialStatementsError extends Error {
    status: number
    code?: string
    constructor(message: string, status = 400, code?: string) {
      super(message)
      this.status = status
      this.code = code
    }
  }
  return {
    FinancialStatementsError,
    listSets: vi.fn(),
    previewStatements: vi.fn(),
    listAnchors: vi.fn(),
    listDebts: vi.fn(),
    listItems: vi.fn(),
    createSet: vi.fn(),
    getSet: vi.fn(),
    updateSet: vi.fn(),
    freezeStatements: vi.fn(),
    getSnapshot: vi.fn(),
    createAnchor: vi.fn(),
    updateAnchor: vi.fn(),
    deleteAnchor: vi.fn(),
    createDebt: vi.fn(),
    updateDebt: vi.fn(),
    deleteDebt: vi.fn(),
    createDebtBalance: vi.fn(),
    deleteDebtBalance: vi.fn(),
    createItem: vi.fn(),
    updateItem: vi.fn(),
    deleteItem: vi.fn(),
  }
})

vi.mock('@/lib/financial-statements/service', () => ({
  FinancialStatementsError: mocks.FinancialStatementsError,
  STATEMENTS_EXPORT_PATH: '/api/finance/statements-export',
  financialStatements: {
    listSets: mocks.listSets,
    previewStatements: mocks.previewStatements,
    listAnchors: mocks.listAnchors,
    listDebts: mocks.listDebts,
    listItems: mocks.listItems,
    createSet: mocks.createSet,
    getSet: mocks.getSet,
    updateSet: mocks.updateSet,
    freezeStatements: mocks.freezeStatements,
    getSnapshot: mocks.getSnapshot,
    createAnchor: mocks.createAnchor,
    updateAnchor: mocks.updateAnchor,
    deleteAnchor: mocks.deleteAnchor,
    createDebt: mocks.createDebt,
    updateDebt: mocks.updateDebt,
    deleteDebt: mocks.deleteDebt,
    createDebtBalance: mocks.createDebtBalance,
    deleteDebtBalance: mocks.deleteDebtBalance,
    createItem: mocks.createItem,
    updateItem: mocks.updateItem,
    deleteItem: mocks.deleteItem,
  },
}))

import {
  createBalanceAnchorTool, createBalanceItemTool, createDebtBalanceTool, createDebtTool,
  createFinancialStatementSetTool, deleteBalanceItemTool, exportFinancialStatementsTool, freezeFinancialStatementsTool,
  listBalanceAnchorsTool, listDebtsTool, listFinancialStatementSetsTool, previewFinancialStatementsTool,
  updateBalanceAnchorTool, updateFinancialStatementSetTool,
} from './financial-statements-data'

const setSummary = (over: Partial<StatementSetSummary> = {}): StatementSetSummary => ({
  id: 'set-1', entityName: 'GMAS Properties', basis: 'CASH', fiscalYear: 2026, asOfDate: '2026-03-31',
  currency: 'USD', accountIds: ['checking'], personalWorkspaceIds: [], comparatives: [], includeDepreciation: true,
  waivers: [], status: 'DRAFT', latestRevision: null, createdAt: '2026-04-01T00:00:00.000Z',
  updatedAt: '2026-04-01T00:00:00.000Z', ...over,
})

const engineInput: StatementsEngineInput = {
  scope: {
    entityName: 'GMAS Properties', basis: 'CASH', fiscalYear: 2026, asOfDate: '2026-03-31', currency: 'USD',
    accountIds: ['checking'], personalWorkspaceIds: [], comparatives: [], includeDepreciation: false,
  },
  today: '2026-04-10',
  accounts: [{ id: 'checking', name: 'Business Checking', kind: 'CASH', currency: 'USD' }],
  groups: [{ id: 'g-rent', name: 'Rental income', sortOrder: 0, taxType: 'income', scheduleRef: 'E' }],
  rows: [{
    transactionId: 'rent', accountId: 'checking', workspaceId: null, date: '2026-01-05', amountCents: 250_000,
    description: 'January rent', legacyLabel: null,
    category: { id: 'c-rent', name: 'Rents received', statementRole: null, groupId: 'g-rent', groupName: 'Rental income', groupTaxType: 'income' },
  }],
  balanceRows: [{ transactionId: 'rent', accountId: 'checking', date: '2026-01-05', amountCents: 250_000 }],
  anchors: [
    { id: 'ck-o', accountId: 'checking', date: '2025-12-31', balanceCents: 0, source: 'STATEMENT', evidence: null },
    { id: 'ck-d', accountId: 'checking', date: '2026-03-31', balanceCents: 250_000, source: 'STATEMENT', evidence: null },
  ],
  debts: [], balanceItems: [], properties: [], leases: [],
  waivers: [{ code: 'COVERAGE_GAP', subjectKey: 'checking', explanation: 'Zero-activity months confirmed.', byUserId: 'owner', at: '2026-04-01T00:00:00.000Z' }],
}

const previewResult = (): PreviewResult => ({
  set: setSummary(),
  preview: buildStatementsPreview(engineInput),
  roleSuggestions: [], improvementSuggestions: [], notes: [],
  anchors: [], debts: [], items: [],
})

describe('financial statements MCP data', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubEnv('FINANCIAL_STATEMENTS_ENABLED', '1')
    vi.stubEnv('FINANCIAL_STATEMENTS_ENABLED_USER_IDS', undefined)
  })
  afterEach(() => vi.unstubAllEnvs())

  it('is hidden (404) when the flag is off or the allow-list excludes the caller', async () => {
    vi.stubEnv('FINANCIAL_STATEMENTS_ENABLED', '0')
    await expect(listFinancialStatementSetsTool('owner')).rejects.toMatchObject({ status: 404 })
    vi.stubEnv('FINANCIAL_STATEMENTS_ENABLED', '1')
    vi.stubEnv('FINANCIAL_STATEMENTS_ENABLED_USER_IDS', 'someone-else')
    await expect(listFinancialStatementSetsTool('owner')).rejects.toMatchObject({ status: 404 })
  })

  it('lists sets with no raw rows and no ledger detail', async () => {
    mocks.listSets.mockResolvedValue([setSummary()])
    const result = await listFinancialStatementSetsTool('owner')
    expect(result.nextPage).toBeNull()
    expect(result.items[0]).toMatchObject({ id: 'set-1', entityName: 'GMAS Properties', latestRevision: null })
    expect(JSON.stringify(result)).not.toContain('description')
  })

  it('previews readiness, statements and attribution with fixed-2 string amounts', async () => {
    mocks.previewStatements.mockResolvedValue(previewResult())
    const result = await previewFinancialStatementsTool('owner', { setId: 'set-1' }) as Record<string, unknown>
    expect(result.ready).toBe(true)
    expect((result.steps as unknown[])).toHaveLength(5)
    const statement = result.incomeStatement as Record<string, unknown>
    expect(statement.netIncomeCents).toBe('2500.00')
    const sheet = result.balanceSheet as Record<string, unknown>
    expect((sheet.attribution as Record<string, unknown>).totalCents).toBe('0.00')
    expect((sheet.netAssetsCents)).toBe('2500.00')
    const buckets = result.bucketTotals as Record<string, unknown>
    expect(buckets.REVENUE).toBe('2500.00')
    expect(Object.values(buckets).every(value => typeof value === 'string')).toBe(true)
    expect(result).not.toHaveProperty('classified')
    expect(JSON.stringify(result)).not.toContain('"amountCents":250000')
  })

  it('returns anchors, debts and items as data with fixed-2 amounts', async () => {
    mocks.listAnchors.mockResolvedValue([{ id: 'a1', accountId: 'checking', date: '2026-03-31', balanceCents: 250_000, source: 'STATEMENT', evidence: 'Mar statement', createdAt: 'x' }])
    const anchors = await listBalanceAnchorsTool('owner', {})
    expect(anchors.items[0]).toMatchObject({ balance: '2500.00', evidence: 'Mar statement' })
    expect(anchors.items[0]).not.toHaveProperty('balanceCents')

    mocks.listDebts.mockResolvedValue([{ id: 'd1', creditor: 'Bank', kind: 'MORTGAGE', originalAmountCents: 500_000_000, monthlyPaymentCents: 120_000, balances: [] }])
    const debts = await listDebtsTool('owner')
    expect((debts.items[0] as Record<string, unknown>).originalAmount).toBe('5000000.00')
    expect((debts.items[0] as Record<string, unknown>)).not.toHaveProperty('originalAmountCents')
  })

  it('writes anchors as owner-declared with fixed-2 balances', async () => {
    mocks.createAnchor.mockResolvedValue({ id: 'a1', accountId: 'checking', date: '2026-11-30', balanceCents: 123_456, source: 'OWNER_DECLARED', evidence: null })
    const created = await createBalanceAnchorTool('owner', { accountId: 'checking', date: '2026-11-30', balance: '1234.56' })
    expect(created).toMatchObject({ id: 'a1', balance: '1234.56', source: 'OWNER_DECLARED' })
    expect(created).not.toHaveProperty('balanceCents')
    expect(mocks.createAnchor).toHaveBeenCalledWith('owner', {
      accountId: 'checking', date: '2026-11-30', balanceCents: 123_456, source: 'OWNER_DECLARED', evidence: undefined,
    })
  })

  it('re-records anchor balance edits as owner-declared and rejects empty updates', async () => {
    mocks.updateAnchor.mockResolvedValue({ id: 'a1', accountId: 'checking', date: '2026-11-30', balanceCents: 200_000, source: 'OWNER_DECLARED', evidence: null })
    await updateBalanceAnchorTool('owner', { id: 'a1', balance: '2000.00' })
    expect(mocks.updateAnchor).toHaveBeenCalledWith('owner', 'a1', { balanceCents: 200_000, source: 'OWNER_DECLARED' })

    await updateBalanceAnchorTool('owner', { id: 'a1', evidence: 'rechecked' })
    expect(mocks.updateAnchor).toHaveBeenLastCalledWith('owner', 'a1', { evidence: 'rechecked' })

    await expect(updateBalanceAnchorTool('owner', { id: 'a1' })).rejects.toMatchObject({ message: 'Provide at least one change.' })
  })

  it('creates debts and debt balances with decimal-string money', async () => {
    mocks.createDebt.mockResolvedValue({
      id: 'd1', creditor: 'Bank', kind: 'MORTGAGE', workspaceId: null, currency: 'USD',
      originalAmountCents: 50_000_000, originationDate: null, interestRatePct: 6.25,
      monthlyPaymentCents: 120_000, maturityDate: null, collateral: null,
      status: 'CURRENT', toBeRefinanced: false, balances: [],
    })
    const debt = await createDebtTool('owner', { creditor: 'Bank', kind: 'MORTGAGE', originalAmount: '500000.00', monthlyPayment: '1200.00' })
    expect(debt).toMatchObject({ originalAmount: '500000.00', monthlyPayment: '1200.00' })
    expect(debt).not.toHaveProperty('originalAmountCents')
    expect(mocks.createDebt).toHaveBeenCalledWith('owner', expect.objectContaining({ originalAmountCents: 50_000_000, monthlyPaymentCents: 120_000 }))

    mocks.createDebtBalance.mockResolvedValue({ id: 'b1', debtId: 'd1', date: '2026-11-30', balanceCents: 18_500_000, evidence: null })
    const balance = await createDebtBalanceTool('owner', { debtId: 'd1', date: '2026-11-30', balance: '185000.00' })
    expect(balance).toMatchObject({ debtId: 'd1', balance: '185000.00' })
    expect(mocks.createDebtBalance).toHaveBeenCalledWith('owner', 'd1', { date: '2026-11-30', balanceCents: 18_500_000, evidence: undefined })
  })

  it('creates and deletes balance items with fixed-2 amounts', async () => {
    mocks.createItem.mockResolvedValue({ id: 'i1', workspaceId: 'w1', kind: 'FIXED_ASSET_COST', label: 'Purchase price', date: '2025-01-15', amountCents: 25_000_000, evidence: null })
    const created = await createBalanceItemTool('owner', { kind: 'FIXED_ASSET_COST', label: 'Purchase price', date: '2025-01-15', amount: '250000.00', workspaceId: 'w1' })
    expect(created).toMatchObject({ amount: '250000.00' })
    expect(created).not.toHaveProperty('amountCents')

    mocks.deleteItem.mockResolvedValue({ id: 'i1', deleted: true })
    const deleted = await deleteBalanceItemTool('owner', { id: 'i1' })
    expect(deleted).toEqual({ id: 'i1', deleted: true })
    expect(mocks.deleteItem).toHaveBeenCalledWith('owner', 'i1')
  })

  it('creates idempotently by natural key and rejects stale updates', async () => {
    mocks.listSets.mockResolvedValue([setSummary()])
    const idempotent = await createFinancialStatementSetTool('owner', {
      entityName: 'GMAS Properties', fiscalYear: 2026, asOfDate: '2026-03-31', accountIds: ['checking'],
    })
    expect(idempotent.idempotent).toBe(true)
    expect(mocks.createSet).not.toHaveBeenCalled()

    mocks.listSets.mockResolvedValue([])
    mocks.createSet.mockResolvedValue(setSummary({ id: 'set-2' }))
    const created = await createFinancialStatementSetTool('owner', {
      entityName: 'GMAS Properties', fiscalYear: 2026, asOfDate: '2026-03-31', accountIds: ['checking'],
    })
    expect(created).toMatchObject({ id: 'set-2', idempotent: false })

    mocks.getSet.mockResolvedValue(setSummary({ updatedAt: '2026-04-02T00:00:00.000Z' }))
    await expect(updateFinancialStatementSetTool('owner', {
      setId: 'set-1', entityName: 'New name', expectedUpdatedAt: '2026-04-01T00:00:00.000Z',
    })).rejects.toMatchObject({ status: 409 })
    expect(mocks.updateSet).not.toHaveBeenCalled()
  })

  it('freezes drafts only and never issues', async () => {
    mocks.freezeStatements.mockResolvedValue({
      id: 'snap-1', setId: 'set-1', revision: 1, contentHash: 'h', isDraft: true,
      attestation: null, createdAt: '2026-12-03T00:00:00.000Z',
      downloadPath: '/api/finance/statements-export?snapshotId=snap-1&format=pdf',
    })
    const frozen = await freezeFinancialStatementsTool('owner', { setId: 'set-1' })
    expect(frozen).toMatchObject({ snapshotId: 'snap-1', isDraft: true })
    expect(mocks.freezeStatements).toHaveBeenCalledWith('owner', 'set-1', { createdByUserId: 'owner', isDraft: undefined })
  })

  it('exports totals and a relative path only', async () => {
    const preview = previewResult().preview
    mocks.getSnapshot.mockResolvedValue({
      id: 'snap-1', revision: 1, contentHash: 'h', isDraft: false, createdAt: new Date('2026-12-03T00:00:00Z'),
      attestation: { name: 'Samuel', title: 'Owner' },
      payload: { incomeStatement: preview.incomeStatement, balanceSheet: preview.balanceSheet },
    })
    const exported = await exportFinancialStatementsTool('owner', { snapshotId: 'snap-1' })
    expect(exported.downloadPath).toContain('snapshotId=snap-1')
    expect(exported.totals).toMatchObject({ netIncome: '2500.00', totalAssets: '2500.00', unreconciledDifference: '0.00' })
    expect(JSON.stringify(exported)).not.toContain('pdf bytes')
  })
})
