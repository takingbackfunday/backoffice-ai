import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as XLSX from 'xlsx'
import { money } from '@/lib/money'
import { ledgerLineScopeWhere } from '@/lib/mcp/finance-data'
import { GET, POST } from './route'

const mocks = vi.hoisted(() => {
  class FinanceExportSnapshotError extends Error {
    constructor(message: string, readonly status: number) {
      super(message)
      this.name = 'FinanceExportSnapshotError'
    }
  }
  return {
    auth: vi.fn(), getUser: vi.fn(), listAccounts: vi.fn(), listTransactions: vi.fn(),
    findProject: vi.fn(), createTransaction: vi.fn(), updateTransaction: vi.fn(), runTransaction: vi.fn(),
    saveAccountantHandoff: vi.fn(), FinanceExportSnapshotError,
  }
})
vi.mock('@clerk/nextjs/server', () => ({
  auth: mocks.auth,
  clerkClient: async () => ({ users: { getUser: mocks.getUser } }),
}))
vi.mock('@/lib/finance-export-snapshots/service', () => ({
  FinanceExportSnapshotError: mocks.FinanceExportSnapshotError,
  saveAccountantHandoff: mocks.saveAccountantHandoff,
  XLSX_CONTENT_TYPE: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
}))
vi.mock('@/lib/prisma', () => {
  const prismaMock = {
    $transaction: mocks.runTransaction,
    account: { findMany: mocks.listAccounts },
    transaction: {
      findMany: mocks.listTransactions, create: mocks.createTransaction, update: mocks.updateTransaction,
    },
    project: { findFirst: mocks.findProject },
  }
  return { prisma: prismaMock }
})

const userId = 'user_finance_owner'
const LEGACY_PROJECT_KEY = 'work' + 'spaceId'
const account = { id: 'usd', name: 'USD Main', currency: 'USD', lastImportAt: new Date('2025-02-01T12:00:00Z'), userId }
const category = {
  id: 'cat-sales', name: 'Sales', groupId: 'grp-income', userId,
  group: { name: 'Income', taxType: 'income', scheduleRef: 'C', userId },
}
const row = {
  id: 'tx-1', date: new Date('2025-01-02T00:00:00Z'), amount: money('125.25'), description: 'Deposit',
  categoryId: category.id, category: null, account, workspace: null, workspaceId: null, categoryRef: category,
  invoicePayment: { id: 'payment-1' }, invoicePaymentSuggestions: [], bill: null, _count: { receipts: 1 },
  splits: [],
}

function request(query: string) {
  return GET(new Request(`https://backoffice.cv/api/finance/accountant-export?${query}`))
}

const savedSummary = {
  id: 'snap-1', revision: 1, versionLabel: 'v1', autoLabel: '2025-01-01 → 2025-01-31 · v1',
  label: 'Quarterly pack', scope: { dateFrom: '2025-01-01', dateTo: '2025-01-31', accountIds: ['usd'] },
  rowCount: 1, builderVersion: 'h2b-1', workbookHash: 'd'.repeat(64),
}

function postSave(body: unknown) {
  return POST(new Request('https://backoffice.cv/api/finance/accountant-export', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  }))
}

const saveBody = {
  scope: { dateFrom: '2025-01-01', dateTo: '2025-01-31', accountIds: ['usd'] },
  expectedPreviewHash: 'a'.repeat(64),
  label: 'Quarterly pack',
}

const base = 'dateFrom=2025-01-01&dateTo=2025-01-31&accountId=usd'

describe('accountant export route', () => {
  beforeEach(async () => {
    vi.resetAllMocks()
    const { prisma: prismaMock } = await import('@/lib/prisma')
    mocks.runTransaction.mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) => fn(prismaMock))
    mocks.auth.mockResolvedValue({ userId })
    mocks.getUser.mockResolvedValue({ publicMetadata: {} })
    mocks.listAccounts.mockResolvedValue([account])
    mocks.listTransactions.mockResolvedValue([row])
    mocks.findProject.mockResolvedValue({ id: 'project-1', accountingRole: 'STANDARD' })
    mocks.saveAccountantHandoff.mockResolvedValue(savedSummary)
  })

  it('requires a Clerk session and rejects tenant users without querying finance data', async () => {
    mocks.auth.mockResolvedValueOnce({ userId: null })
    const anonymous = await request(base)
    expect(anonymous.status).toBe(401)
    expect(anonymous.headers.get('cache-control')).toBe('no-store')
    expect(await anonymous.json()).toEqual({ data: null, error: 'Unauthorized' })

    mocks.getUser.mockResolvedValueOnce({ publicMetadata: { role: 'tenant' } })
    const tenant = await request(base)
    expect(tenant.status).toBe(403)
    expect(tenant.headers.get('cache-control')).toBe('no-store')
    expect(await tenant.json()).toEqual({ data: null, error: 'Forbidden' })
    expect(mocks.listAccounts).not.toHaveBeenCalled()
    expect(mocks.listTransactions).not.toHaveBeenCalled()
  })

  it('returns a private, no-store XLSX attachment with the fixed filename', async () => {
    const response = await request(base)
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    expect(response.headers.get('content-disposition')).toBe(
      'attachment; filename="backoffice-accountant-2025-01-01-to-2025-01-31.xlsx"',
    )
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    expect(response.headers.get('x-content-type-options')).toBe('nosniff')

    const workbook = XLSX.read(new Uint8Array(await response.arrayBuffer()), { type: 'array' })
    expect(workbook.SheetNames).toEqual([
      'Transactions', 'Summary', 'Category by Month', 'Project by Category', 'Project by Month', 'Coverage', 'Exceptions',
    ])
    const summary = XLSX.utils.sheet_to_json<Record<string, unknown>>(workbook.Sheets.Summary, { defval: '' })
    expect(summary).toContainEqual(expect.objectContaining({
      'Rollup type': 'all', Currency: 'USD', Inflow: 125.25, Outflow: 0, Net: 125.25, Count: 1,
    }))
    const categoryByMonth = XLSX.utils.sheet_to_json<unknown[]>(workbook.Sheets['Category by Month'], { header: 1 })
    expect(categoryByMonth).toContainEqual(['Sales', 125.25, 125.25])

    const call = mocks.listTransactions.mock.calls[0][0]
    expect(call.take).toBe(10_001)
    expect(call.where).toEqual({
      account: { userId }, accountId: { in: ['usd'] },
      date: { gte: new Date('2025-01-01T00:00:00Z'), lte: new Date('2025-01-31T23:59:59.999Z') },
    })
    expect(mocks.createTransaction).not.toHaveBeenCalled()
    expect(mocks.updateTransaction).not.toHaveBeenCalled()
  })

  it.each([
    ['unknown parameter', `${base}&token=secret`],
    ['duplicate scalar parameter', `dateFrom=2025-01-01&${base}`],
    ['missing account', 'dateFrom=2025-01-01&dateTo=2025-01-31'],
    ['project and unassigned', `${base}&projectId=project-1&unassigned=true`],
    ['legacy and unassigned', `${base}&workspaceId=p&unassigned=true`],
    ['conflicting projects', `${base}&workspaceId=p&projectId=q`],
    ['empty legacy project', `${base}&workspaceId=`],
    ['duplicate legacy project', `${base}&workspaceId=p&workspaceId=q`],
    ['invalid unassigned value', `${base}&unassigned=false`],
    ['reversed dates', 'dateFrom=2025-02-01&dateTo=2025-01-31&accountId=usd'],
    ['duplicate account IDs', `${base}&accountId=usd`],
    ['range over 366 days', 'dateFrom=2025-01-01&dateTo=2026-01-02&accountId=usd'],
  ])('rejects malformed query: %s', async (_label, query) => {
    const response = await request(query)
    expect(response.status).toBe(400)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect((await response.json()).data).toBeNull()
    expect(mocks.listTransactions).not.toHaveBeenCalled()
  })

  it('uses the same not-found response for foreign or missing accounts and projects', async () => {
    mocks.listAccounts.mockResolvedValueOnce([])
    const missingAccount = await request(base)
    expect(missingAccount.status).toBe(404)
    expect(missingAccount.headers.get('cache-control')).toBe('no-store')
    expect(await missingAccount.json()).toEqual({ data: null, error: 'Record not found.' })
    expect(mocks.listTransactions).not.toHaveBeenCalled()

    mocks.findProject.mockResolvedValueOnce(null)
    const missingProject = await request(`${base}&projectId=foreign-project`)
    expect(missingProject.status).toBe(404)
    expect(missingProject.headers.get('cache-control')).toBe('no-store')
    expect(await missingProject.json()).toEqual({ data: null, error: 'Record not found.' })
    expect(mocks.listTransactions).not.toHaveBeenCalled()
  })

  it.each(['workspaceId=project-1', 'projectId=project-1&workspaceId=project-1'])('scopes workbook lines by %s', async query => {
    expect((await request(`${base}&${query}`)).status).toBe(200)
    expect(mocks.findProject).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'project-1', userId } }))
    expect(mocks.listTransactions.mock.calls[0][0].where.AND).toEqual(ledgerLineScopeWhere({ projectId: 'project-1' }))
  })

  it('accepts the unassigned project filter and preserves it in the scope', async () => {
    const response = await request(`${base}&unassigned=true`)
    expect(response.status).toBe(200)
    const where = mocks.listTransactions.mock.calls[0][0].where
    expect(where.AND).toEqual(ledgerLineScopeWhere({ projectId: null }))
    expect(where.workspaceId).toBeUndefined()
    expect(mocks.findProject).not.toHaveBeenCalled()
  })

  it('withholds shared split-parent fields and import coverage on a project-filtered export', async () => {
    const splitProject = { id: 'project-1', name: 'Main Street', userId }
    const otherProject = { id: 'project-2', name: 'Other Project', userId }
    mocks.listTransactions.mockResolvedValue([{
      ...row,
      id: 'tx-split',
      userId,
      description: 'Shared split description',
      amount: money('-10.00'),
      categoryId: null,
      categoryRef: null,
      invoicePayment: { id: 'payment-1' },
      invoicePaymentSuggestions: [{ id: 'suggestion-1' }],
      bill: { id: 'bill-1' },
      _count: { receipts: 2 },
      splits: [
        {
          id: 'split-1', userId, amount: money('-6.00'), categoryId: category.id,
          projectId: 'project-1', sortOrder: 0, category, project: splitProject,
        },
        {
          id: 'split-2', userId, amount: money('-4.00'), categoryId: category.id,
          projectId: 'project-2', sortOrder: 1, category, project: otherProject,
        },
      ],
    }])

    const response = await request(`${base}&projectId=project-1`)
    expect(response.status).toBe(200)

    const workbook = XLSX.read(new Uint8Array(await response.arrayBuffer()), { type: 'array' })
    const transactions = XLSX.utils.sheet_to_json<Record<string, unknown>>(workbook.Sheets.Transactions, { defval: '' })
    expect(transactions).toHaveLength(1)
    expect(transactions[0]).toMatchObject({
      'Transaction ID': 'tx-split',
      'Signed amount': -6,
      Description: '',
      'Project ID': 'project-1',
      'Invoice payment': '',
      'Pending invoice match': '',
      Bill: '',
      'Receipt count': '',
    })
    expect(JSON.stringify(transactions)).not.toContain('Shared split description')

    const exceptions = XLSX.utils.sheet_to_json<Record<string, unknown>>(workbook.Sheets.Exceptions, { defval: '' })
    expect(exceptions).not.toContainEqual(expect.objectContaining({ 'Exception code': 'PENDING_INVOICE_MATCH' }))

    const coverageRows = XLSX.utils.sheet_to_json<unknown[]>(workbook.Sheets.Coverage, { header: 1, defval: '' })
    expect(coverageRows.flat()).toContain('Selected lines only; account completeness not assessed.')
    const coverageHeaderIndex = coverageRows.findIndex(cells => cells.includes('Last import at'))
    expect(coverageHeaderIndex).toBeGreaterThan(-1)
    const lastImportColumn = coverageRows[coverageHeaderIndex].indexOf('Last import at')
    expect(coverageRows[coverageHeaderIndex + 1]?.[lastImportColumn]).toBe('')
  })

  it('exports a restricted business-only workbook with no personal or unresolved leakage', async () => {
    const projectFor = (id: string, name: string, accountingRole: string) => ({ id, name, userId, accountingRole })
    mocks.listTransactions.mockResolvedValue([
      {
        ...row, id: 'biz-standard', amount: money('100.00'), description: 'Business sale',
        project: projectFor('biz-standard', 'Business Standard', 'STANDARD'), projectId: 'biz-standard',
      },
      {
        ...row, id: 'biz-overhead', amount: money('-10.00'), description: 'Overhead cost',
        project: projectFor('biz-overhead', 'Shared Overhead', 'SHARED_OVERHEAD'), projectId: 'biz-overhead',
      },
      {
        ...row, id: 'personal-line', amount: money('-33.33'), description: 'PERSONAL_LEAK_MEMO',
        project: projectFor('personal-1', 'PERSONAL_LEAK_PROJECT', 'PERSONAL'), projectId: 'personal-1',
      },
      {
        ...row, id: 'null-line', amount: money('-5.55'), description: 'UNRESOLVED_LEAK_MEMO',
        project: null, projectId: null,
      },
      {
        ...row, id: 'unattributed-line', amount: money('7.77'), description: 'Unattributed entry',
        project: projectFor('unattributed-1', 'UNATTRIBUTED_LEAK_PROJECT', 'UNATTRIBUTED'), projectId: 'unattributed-1',
      },
    ])

    const response = await request(`${base}&businessOnly=true`)
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    expect(response.headers.get('cache-control')).toBe('private, no-store')

    const workbook = XLSX.read(new Uint8Array(await response.arrayBuffer()), { type: 'array' })
    expect(workbook.SheetNames).toEqual([
      'Transactions', 'Summary', 'Category by Month', 'Project by Category', 'Project by Month', 'Coverage', 'Exceptions',
    ])
    const transactions = XLSX.utils.sheet_to_json<Record<string, unknown>>(workbook.Sheets.Transactions, { defval: '' })
    expect(transactions.map(entry => [entry['Transaction ID'], entry['Signed amount'], entry['Project ID']])).toEqual([
      ['biz-standard', 100, 'biz-standard'],
      ['biz-overhead', -10, 'biz-overhead'],
    ])

    const coverageRows = XLSX.utils.sheet_to_json<unknown[]>(workbook.Sheets.Coverage, { header: 1, defval: '' })
    const coverageFlat = coverageRows.flat()
    expect(coverageFlat).toContain(
      'Business scope includes owned standard (including archived) and shared overhead projects only; personal and unresolved lines are excluded.',
    )
    expect(coverageFlat).toContain('Selected lines only; account completeness not assessed.')
    expect(coverageFlat).toContain('Business scope (standard and shared overhead projects)')
    const coverageHeaderIndex = coverageRows.findIndex(cells => cells.includes('Last import at'))
    expect(coverageHeaderIndex).toBeGreaterThan(-1)
    const lastImportColumn = coverageRows[coverageHeaderIndex].indexOf('Last import at')
    expect(coverageRows[coverageHeaderIndex + 1]?.[lastImportColumn]).toBe('')

    const cellValues: unknown[] = []
    for (const name of workbook.SheetNames) {
      for (const [address, cell] of Object.entries(workbook.Sheets[name])) {
        if (address.startsWith('!')) continue
        expect(cell).not.toHaveProperty('f')
        cellValues.push(cell.v)
      }
    }
    const serialized = JSON.stringify(cellValues)
    for (const leaked of [
      'PERSONAL_LEAK_MEMO', 'PERSONAL_LEAK_PROJECT', 'UNRESOLVED_LEAK_MEMO', 'UNATTRIBUTED_LEAK_PROJECT',
      'unresolvedByCurrency', 'personal-line', 'null-line', 'unattributed-line',
    ]) {
      expect(serialized).not.toContain(leaked)
    }
    for (const leakedAmount of ['-33.33', '-5.55', '7.77']) {
      expect(cellValues).not.toContain(leakedAmount)
    }
    expect(cellValues).not.toContain(-33.33)
    expect(cellValues).not.toContain(-5.55)
    expect(cellValues).not.toContain(7.77)
  })

  it.each([
    ['false value', `${base}&businessOnly=false`],
    ['numeric value', `${base}&businessOnly=1`],
    ['empty value', `${base}&businessOnly=`],
    ['repeated true', `${base}&businessOnly=true&businessOnly=true`],
    ['combined with unassigned', `${base}&businessOnly=true&unassigned=true`],
  ])('rejects a malformed businessOnly scope before querying: %s', async (_label, query) => {
    const response = await request(query)
    expect(response.status).toBe(400)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect((await response.json()).data).toBeNull()
    expect(mocks.listAccounts).not.toHaveBeenCalled()
    expect(mocks.listTransactions).not.toHaveBeenCalled()
    expect(mocks.findProject).not.toHaveBeenCalled()
  })

  it('rejects businessOnly with a personal project with 400 and a missing project with 404', async () => {
    mocks.findProject.mockResolvedValue({ id: 'personal-1', accountingRole: 'PERSONAL' })
    const personal = await request(`${base}&businessOnly=true&projectId=personal-1`)
    expect(personal.status).toBe(400)
    expect(personal.headers.get('cache-control')).toBe('no-store')
    expect(await personal.json()).toEqual({
      data: null, error: 'businessOnly cannot be combined with a personal or unattributed project.',
    })
    expect(mocks.listTransactions).not.toHaveBeenCalled()

    mocks.findProject.mockResolvedValue(null)
    mocks.listTransactions.mockClear()
    const missing = await request(`${base}&businessOnly=true&projectId=missing`)
    expect(missing.status).toBe(404)
    expect(missing.headers.get('cache-control')).toBe('no-store')
    expect(await missing.json()).toEqual({ data: null, error: 'Record not found.' })
    expect(mocks.listTransactions).not.toHaveBeenCalled()
  })

  it('accepts businessOnly intersected with an owned STANDARD project', async () => {
    mocks.listTransactions.mockResolvedValue([{
      ...row, id: 'scoped-biz', amount: money('42.00'), description: 'Scoped business',
      project: { id: 'project-1', name: 'Main Street', userId, accountingRole: 'STANDARD' }, projectId: 'project-1',
    }])

    const response = await request(`${base}&businessOnly=true&projectId=project-1`)
    expect(response.status).toBe(200)
    expect(mocks.findProject).toHaveBeenCalledWith({
      where: { id: 'project-1', userId }, select: { id: true, accountingRole: true },
    })

    const workbook = XLSX.read(new Uint8Array(await response.arrayBuffer()), { type: 'array' })
    const transactions = XLSX.utils.sheet_to_json<Record<string, unknown>>(workbook.Sheets.Transactions, { defval: '' })
    expect(transactions.map(entry => [entry['Transaction ID'], entry['Signed amount'], entry['Project ID']])).toEqual([
      ['scoped-biz', 42, 'project-1'],
    ])
    const coverageRows = XLSX.utils.sheet_to_json<unknown[]>(workbook.Sheets.Coverage, { header: 1, defval: '' })
    expect(coverageRows.flat()).toContain('Business scope · Project project-1')
  })

  it('POST saves a preview-hash-bound handoff and returns 201 metadata only', async () => {
    const response = await postSave(saveBody)
    expect(response.status).toBe(201)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(await response.json()).toEqual({ data: savedSummary })
    expect(mocks.saveAccountantHandoff).toHaveBeenCalledWith(userId, {
      scope: saveBody.scope,
      expectedPreviewHash: saveBody.expectedPreviewHash,
      label: 'Quarterly pack',
    })
  })

  it('POST converts unassigned:true in the scope to projectId:null before saving', async () => {
    const response = await postSave({ ...saveBody, scope: { ...saveBody.scope, unassigned: true } })
    expect(response.status).toBe(201)
    expect(mocks.saveAccountantHandoff).toHaveBeenCalledWith(userId, expect.objectContaining({
      scope: { ...saveBody.scope, projectId: null },
    }))
  })

  it('POST rejects unassigned:false in the scope with 400 without calling the service', async () => {
    const response = await postSave({ ...saveBody, scope: { ...saveBody.scope, unassigned: false } })
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ data: null, error: 'unassigned must be true when supplied.' })
    expect(mocks.saveAccountantHandoff).not.toHaveBeenCalled()
  })

  it('POST canonicalizes the deprecated legacy project alias in the nested scope before saving', async () => {
    const response = await postSave({
      ...saveBody, scope: { ...saveBody.scope, [LEGACY_PROJECT_KEY]: 'project-1' },
    })
    expect(response.status).toBe(201)
    expect(mocks.saveAccountantHandoff).toHaveBeenCalledWith(userId, expect.objectContaining({
      scope: { ...saveBody.scope, projectId: 'project-1' },
    }))
  })

  it('POST rejects conflicting legacy alias and projectId values with 400 without calling the service', async () => {
    const response = await postSave({
      ...saveBody,
      scope: { ...saveBody.scope, projectId: 'project-1', [LEGACY_PROJECT_KEY]: 'project-2' },
    })
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ data: null, error: 'Conflicting assignment fields.' })
    expect(mocks.saveAccountantHandoff).not.toHaveBeenCalled()
  })

  it('POST maps a stale preview to 409 with the service message', async () => {
    mocks.saveAccountantHandoff.mockRejectedValueOnce(
      new mocks.FinanceExportSnapshotError('Books changed since preview — refresh and try again.', 409),
    )
    const response = await postSave(saveBody)
    expect(response.status).toBe(409)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(await response.json()).toEqual({
      data: null, error: 'Books changed since preview — refresh and try again.',
    })
  })

  it('POST maps other snapshot statuses exactly (413 oversize)', async () => {
    mocks.saveAccountantHandoff.mockRejectedValueOnce(
      new mocks.FinanceExportSnapshotError('Export workbook is too large to save. Choose a shorter period or fewer accounts.', 413),
    )
    const response = await postSave(saveBody)
    expect(response.status).toBe(413)
    expect((await response.json()).error).toContain('too large to save')
  })

  it('POST requires a Clerk session and rejects tenant users without calling the service', async () => {
    mocks.auth.mockResolvedValueOnce({ userId: null })
    const anonymous = await postSave(saveBody)
    expect(anonymous.status).toBe(401)
    expect(await anonymous.json()).toEqual({ data: null, error: 'Unauthorized' })

    mocks.getUser.mockResolvedValueOnce({ publicMetadata: { role: 'tenant' } })
    const tenant = await postSave(saveBody)
    expect(tenant.status).toBe(403)
    expect(await tenant.json()).toEqual({ data: null, error: 'Forbidden' })
    expect(mocks.saveAccountantHandoff).not.toHaveBeenCalled()
  })

  it.each([
    ['missing expectedPreviewHash', { scope: saveBody.scope }],
    ['missing scope', { expectedPreviewHash: saveBody.expectedPreviewHash }],
    ['scope without accountIds', { ...saveBody, scope: { dateFrom: '2025-01-01', dateTo: '2025-01-31' } }],
    ['non-string expectedPreviewHash', { ...saveBody, expectedPreviewHash: 42 }],
    ['non-string label', { ...saveBody, label: 42 }],
    ['unknown top-level key', { ...saveBody, token: 'secret' }],
    ['userId in body', { ...saveBody, userId: 'attacker' }],
  ])('POST rejects invalid bodies with 400 without calling the service: %s', async (_label, body) => {
    const response = await postSave(body)
    expect(response.status).toBe(400)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect((await response.json()).data).toBeNull()
    expect(mocks.saveAccountantHandoff).not.toHaveBeenCalled()
  })

  it('POST rejects malformed JSON with 400', async () => {
    const response = await postSave('{not json')
    expect(response.status).toBe(400)
    expect(mocks.saveAccountantHandoff).not.toHaveBeenCalled()
  })

  it('leaves the live GET download unchanged alongside POST', async () => {
    const response = await request(base)
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe(
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    )
    expect(response.headers.get('content-disposition')).toBe(
      'attachment; filename="backoffice-accountant-2025-01-01-to-2025-01-31.xlsx"',
    )
    expect(response.headers.get('cache-control')).toBe('private, no-store')
  })
})
