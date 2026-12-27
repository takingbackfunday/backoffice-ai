/**
 * Disposable-PostgreSQL regressions for foreign-project relation masking.
 * Included only by vitest.splits-postgres.config.ts, which requires an explicit
 * loopback URL whose database name ends in _test. All rows are synthetic.
 */
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import pg from 'pg'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'

const authState = vi.hoisted(() => ({ userId: '' }))
vi.mock('@clerk/nextjs/server', () => ({
  auth: async () => ({ userId: authState.userId, sessionClaims: { metadata: { role: 'owner' } } }),
}))
vi.mock('@/lib/role-guard', () => ({ resolveIsTenantRole: async () => false }))
vi.mock('@/lib/prisma', async () => {
  const { PrismaPg } = await import('@prisma/adapter-pg')
  const { PrismaClient } = await import('@/generated/prisma/client')
  return { prisma: new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.SPLITS_TEST_DATABASE_URL! }) }) }
})
vi.mock('@/components/transactions/transaction-table', () => ({ TransactionTable: () => null }))
vi.mock('@/components/layout/sidebar', () => ({ Sidebar: () => null }))
vi.mock('@/components/layout/header', () => ({ Header: () => null }))
vi.mock('@/components/assignment-label', () => ({ AssignmentLabelProvider: () => null }))
vi.mock('@/components/assignment-upgrade', () => ({ AssignmentUpgrade: () => null }))
vi.mock('@/components/receipts/receipts-page-client', () => ({ ReceiptsPageClient: () => null }))
vi.mock('@/components/receipts/email-in-panel', () => ({ EmailInPanel: () => null }))
vi.mock('@/lib/ocr/extract-receipt', () => ({
  extractReceiptData: async () => ({ vendor: 'Synthetic Coffee', date: '2026-06-15', total: 12.5 }),
  extractReceiptDataFromImage: async () => ({ vendor: 'Synthetic Coffee', date: '2026-06-15', total: 12.5 }),
}))
vi.mock('@/lib/ocr/compress-image', () => ({
  compressReceiptImage: async () => ({ buffer: Buffer.from('synthetic-compressed-receipt'), mimeType: 'image/webp' }),
}))
vi.mock('uploadthing/server', () => ({
  UTApi: class {
    async uploadFiles() {
      return { data: { ufsUrl: 'https://example.com/synthetic-thumb.webp' }, error: null }
    }
  },
}))

import { prisma as db } from '@/lib/prisma'
import { GET as listTransactions } from '@/app/api/transactions/route'
import { GET as getTransaction, PATCH as patchTransaction } from '@/app/api/transactions/[id]/route'
import { GET as getSplits } from '@/app/api/transactions/[id]/splits/route'
import { POST as previewRule } from '@/app/api/rules/preview/route'
import TransactionsPage from '@/app/transactions/page'
import { GET as listReceipts } from '@/app/api/receipts/route'
import { PATCH as patchReceipt } from '@/app/api/receipts/[id]/route'
import { POST as retryReceipt } from '@/app/api/receipts/[id]/retry/route'
import { POST as uploadReceipt } from '@/app/api/receipts/upload/route'
import ReceiptsPage from '@/app/receipts/page'
import { getTransactionSplitsTool } from '@/lib/mcp/ledger-splits-data'
import { serializeTransaction, serializeTransactionList, transactionListSelect, transactionSelect } from '@/lib/mcp/finance-data'

const SQL_FILES = ['period-lock-guard.sql', 'ledger-line-view.sql', 'split-sum-guard.sql']
beforeAll(async () => {
  const client = new pg.Client({ connectionString: process.env.SPLITS_TEST_DATABASE_URL! })
  await client.connect()
  try {
    for (const file of SQL_FILES) await client.query(readFileSync(new URL(`../../../docs/sql/${file}`, import.meta.url), 'utf8'))
  } finally {
    await client.end()
  }
})
afterAll(() => db.$disconnect())

type InitialRow = { id: string; splits: { projectId: string | null }[] }

function findPropsWithKey(node: unknown, key: string): Record<string, unknown> | null {
  if (!node || typeof node !== 'object') return null
  const candidate = node as { props?: Record<string, unknown> }
  if (candidate.props && key in candidate.props) return candidate.props
  const children = candidate.props?.children
  if (Array.isArray(children)) {
    for (const child of children) {
      const found = findPropsWithKey(child, key)
      if (found) return found
    }
  }
  return findPropsWithKey(children, key)
}

function findInitialRows(node: unknown): InitialRow[] | null {
  if (!node || typeof node !== 'object') return null
  const candidate = node as { props?: { initialRows?: InitialRow[]; children?: unknown } }
  if (candidate.props?.initialRows) return candidate.props.initialRows
  const children = candidate.props?.children
  if (Array.isArray(children)) {
    for (const child of children) {
      const found = findInitialRows(child)
      if (found) return found
    }
  }
  return findInitialRows(children)
}

it('keeps owner-scoped monthly activity identical across SSR and both API pages', async () => {
  const userId = randomUUID()
  authState.userId = userId
  const bank = await db.institutionSchema.create({ data: { name: userId, country: 'DE', csvMapping: {} } })
  const account = await db.account.create({ data: {
    userId, institutionSchemaId: bank.id, name: 'Checking', type: 'CHECKING', currency: 'EUR',
  } })
  const base = { accountId: account.id, amount: '-1.50', rawData: {}, description: 'Coffee' }
  const rows = Array.from({ length: 202 }, (_, i) => ({
    ...base, id: randomUUID(), duplicateHash: randomUUID(),
    date: new Date(i === 201 ? '2026-12-01' : '2026-11-30'),
  }))
  await db.transaction.createMany({ data: rows })
  const transactionId = rows[0].id
  await db.$transaction(async tx => {
    await tx.transaction.update({ where: { id: transactionId }, data: { splitRevision: 1 } })
    await tx.transactionSplit.createMany({ data: ['-1.00', '-0.50'].map((amount, sortOrder) => ({
      transactionId, userId, amount, sortOrder,
    })) })
  })
  const filters = { accountId: account.id, dateFrom: '2026-11-01', dateTo: '2026-11-30' }
  const props = findPropsWithKey(await TransactionsPage({ searchParams: Promise.resolve(filters) }), 'initialRows')
  const totals = [{ currency: 'EUR', netActivity: '-301.50', entryCount: 201 }]
  expect(props).toMatchObject({ initialTotal: 201, initialTotalsByCurrency: totals })
  const pages = await Promise.all(['1', '2'].map(async page => {
    const query = new URLSearchParams({ ...filters, page, pageSize: '200' })
    const response = await listTransactions(new Request(`http://localhost/api/transactions?${query}`))
    const result = await response.json()
    expect(result.meta).toMatchObject({ total: 201, totalsByCurrency: totals })
    return result.data.map((row: InitialRow) => row.id) as string[]
  }))
  expect(pages[0]).toEqual((props?.initialRows as InitialRow[]).map(row => row.id))
  const second = await TransactionsPage({ searchParams: Promise.resolve({ ...filters, page: '2' }) })
  expect(findInitialRows(second)?.map(row => row.id)).toEqual(pages[1])
  expect(pages.flat().sort()).toEqual(rows.slice(0, 201).map(row => row.id).sort())
})

it('nulls foreign project relations on live read DTOs while preserving owned values and safe controls', async () => {
  const ownerId = `masking-owner-${randomUUID()}`
  const victimId = `masking-victim-${randomUUID()}`
  authState.userId = ownerId
  const institution = await db.institutionSchema.create({ data: { name: 'Synthetic masking bank', country: 'US', csvMapping: {} } })
  const account = await db.account.create({ data: {
    userId: ownerId, institutionSchemaId: institution.id, name: 'Synthetic owner account', type: 'CHECKING', currency: 'USD',
  } })
  const ownedProject = await db.project.create({ data: {
    userId: ownerId, name: 'Owned synthetic project', slug: `owned-${randomUUID()}`, type: 'PROPERTY',
  } })
  const foreignProject = await db.project.create({ data: {
    userId: victimId, name: 'Victim Secret Synthetic', slug: `foreign-${randomUUID()}`, type: 'PROPERTY', description: 'synthetic foreign description',
  } })
  const parent = await db.transaction.create({ data: {
    accountId: account.id, projectId: foreignProject.id, duplicateHash: randomUUID(), date: new Date('2026-06-15T00:00:00.000Z'),
    amount: '-12.50', description: 'Synthetic ACME foreign parent', rawData: {}, tags: [],
  } })
  const splitParent = await db.transaction.create({ data: {
    accountId: account.id, duplicateHash: randomUUID(), date: new Date('2026-06-16T00:00:00.000Z'), amount: '-20.00',
    description: 'Synthetic split parent', rawData: {}, tags: [],
  } })
  await db.$transaction(async tx => {
    await tx.transaction.update({ where: { id: splitParent.id }, data: { projectId: null, categoryId: null, splitRevision: 1 } })
    await tx.transactionSplit.createMany({ data: [
      { transactionId: splitParent.id, userId: ownerId, sortOrder: 0, amount: '-12.50', projectId: foreignProject.id },
      { transactionId: splitParent.id, userId: ownerId, sortOrder: 1, amount: '-7.50', projectId: ownedProject.id },
    ] })
  })

  const listResponse = await listTransactions(new Request('http://localhost/api/transactions'))
  const listJson = await listResponse.json()
  expect(listResponse.status).toBe(200)
  const listedParent = listJson.data.find((row: InitialRow) => row.id === parent.id)
  const listedSplit = listJson.data.find((row: InitialRow) => row.id === splitParent.id)
  const redacted = { projectId: null, workspaceId: null, project: null, workspace: null }
  expect(listedParent).toMatchObject(redacted)
  expect(listedSplit.splits[0]).toMatchObject(redacted)
  expect(listedSplit.splits[1]).toMatchObject({ projectId: ownedProject.id, workspaceId: ownedProject.id })
  expect(JSON.stringify(listJson)).not.toContain('Victim Secret Synthetic')
  expect(JSON.stringify(listJson)).not.toContain(foreignProject.id)

  const patchResponse = await patchTransaction(new Request(`http://localhost/api/transactions/${parent.id}`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ notes: 'synthetic notes edit' }),
  }), { params: Promise.resolve({ id: parent.id }) })
  const patchJson = await patchResponse.json()
  expect(patchResponse.status).toBe(200)
  expect(patchJson.data).toMatchObject(redacted)
  expect(JSON.stringify(patchJson)).not.toContain(foreignProject.id)

  const splitResponse = await getSplits(new Request(`http://localhost/api/transactions/${splitParent.id}/splits`), {
    params: Promise.resolve({ id: splitParent.id }),
  })
  const splitJson = await splitResponse.json()
  expect(splitResponse.status).toBe(200)
  expect(splitJson.data.splits[0]).toMatchObject({ projectId: null, workspaceId: null })
  expect(splitJson.data.splits[1]).toMatchObject({ projectId: ownedProject.id, workspaceId: ownedProject.id })

  const mcpSplits = await getTransactionSplitsTool(ownerId, { transactionId: splitParent.id })
  expect(mcpSplits.splits[0].workspaceId).toBeNull()
  expect(mcpSplits.splits[1].workspaceId).toBe(ownedProject.id)

  const ruleResponse = await previewRule(new Request('http://localhost/api/rules/preview', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
      conditions: { op: 'and', defs: [{ field: 'description', operator: 'contains', value: 'Synthetic ACME' }] },
    }),
  }))
  const ruleJson = await ruleResponse.json()
  expect(ruleResponse.status).toBe(200)
  expect(ruleJson.data[0]).toMatchObject({ projectName: null, workspaceName: null })
  expect(JSON.stringify(ruleJson)).not.toContain('Victim Secret Synthetic')

  const assignmentResponse = await getTransaction(new Request(`http://localhost/api/transactions/${parent.id}`), {
    params: Promise.resolve({ id: parent.id }),
  })
  expect(assignmentResponse.status).toBe(409)
  expect(await assignmentResponse.json()).toMatchObject({ code: 'INVALID_REFERENCE' })

  const mcpRow = await db.transaction.findUniqueOrThrow({ where: { id: parent.id }, select: transactionSelect })
  expect(serializeTransaction(ownerId, mcpRow)).toMatchObject({ projectId: null, projectName: null })
  const mcpListRow = await db.transaction.findUniqueOrThrow({ where: { id: splitParent.id }, select: transactionListSelect(ownerId) })
  const mcpList = serializeTransactionList(ownerId, mcpListRow)
  expect(mcpList.splits[0]).toMatchObject({ projectId: null, projectName: null })
  expect(mcpList.splits[1]).toMatchObject({ projectId: ownedProject.id })

  const page = await TransactionsPage({ searchParams: Promise.resolve({}) })
  const initialRows = findInitialRows(page)
  const ssrParent = initialRows?.find(row => row.id === parent.id)
  const ssrSplit = initialRows?.find(row => row.id === splitParent.id)
  expect(ssrParent).toMatchObject({ projectId: null, project: null })
  expect(ssrSplit?.splits[0]).toMatchObject({ projectId: null, project: null })
  expect(ssrSplit?.splits[1]).toMatchObject({ projectId: ownedProject.id })
  expect(JSON.stringify(initialRows)).not.toContain('Victim Secret Synthetic')
  expect(JSON.stringify(initialRows)).not.toContain(foreignProject.id)
}, 30_000)

it('transaction project filters, name search and SSR counts never match foreign projects', async () => {
  const ownerId = `scope-owner-${randomUUID()}`
  const victimId = `scope-victim-${randomUUID()}`
  authState.userId = ownerId
  const token = randomUUID().slice(0, 8)
  const institution = await db.institutionSchema.create({ data: { name: 'Synthetic scope bank', country: 'US', csvMapping: {} } })
  const account = await db.account.create({ data: {
    userId: ownerId, institutionSchemaId: institution.id, name: 'Synthetic scope account', type: 'CHECKING', currency: 'USD',
  } })
  const ownedProject = await db.project.create({ data: {
    userId: ownerId, name: `OwnedAlpha${token}`, slug: `owned-alpha-${randomUUID()}`, type: 'PROPERTY',
  } })
  const foreignProject = await db.project.create({ data: {
    userId: victimId, name: `VictimBeta${token}`, slug: `foreign-beta-${randomUUID()}`, type: 'PROPERTY',
  } })
  const ownedUnattributed = await db.project.create({ data: {
    userId: ownerId, name: 'Owned Unattributed Synthetic', slug: `owned-unattr-${randomUUID()}`, type: 'PROPERTY', accountingRole: 'UNATTRIBUTED',
  } })
  const foreignUnattributed = await db.project.create({ data: {
    userId: victimId, name: 'Foreign Unattributed Synthetic', slug: `foreign-unattr-${randomUUID()}`, type: 'PROPERTY', accountingRole: 'UNATTRIBUTED',
  } })
  const mkTx = (extra: { projectId?: string | null; description: string; amount?: string }) =>
    db.transaction.create({ data: {
      accountId: account.id, duplicateHash: randomUUID(), date: new Date('2026-06-15T00:00:00.000Z'),
      amount: extra.amount ?? '-10.00', description: extra.description, rawData: {}, tags: [],
      ...(extra.projectId !== undefined ? { projectId: extra.projectId } : {}),
    } })
  const ownedStd = await mkTx({ projectId: ownedProject.id, description: 'Synthetic owned standard row' })
  const foreignStd = await mkTx({ projectId: foreignProject.id, description: 'Synthetic foreign standard row' })
  const ownedUnattrTx = await mkTx({ projectId: ownedUnattributed.id, description: 'Synthetic owned unattributed row' })
  const foreignUnattrTx = await mkTx({ projectId: foreignUnattributed.id, description: 'Synthetic foreign unattributed row' })
  const nullTx = await mkTx({ description: 'Synthetic physically unassigned row' })
  const splitParentOwned = await mkTx({ description: 'Synthetic split parent owned line', amount: '-20.00' })
  const splitParentForeign = await mkTx({ description: 'Synthetic split parent foreign line', amount: '-20.00' })
  const splitParentNull = await mkTx({ description: 'Synthetic split parent null line', amount: '-20.00' })
  await db.$transaction(async tx => {
    for (const parent of [splitParentOwned, splitParentForeign, splitParentNull]) {
      await tx.transaction.update({ where: { id: parent.id }, data: { projectId: null, categoryId: null, splitRevision: 1 } })
    }
    await tx.transactionSplit.create({ data: {
      transactionId: splitParentOwned.id, userId: ownerId, sortOrder: 0, amount: '-20.00', projectId: ownedProject.id,
    } })
    await tx.transactionSplit.create({ data: {
      transactionId: splitParentForeign.id, userId: ownerId, sortOrder: 0, amount: '-20.00', projectId: foreignProject.id,
    } })
    await tx.transactionSplit.create({ data: {
      transactionId: splitParentNull.id, userId: ownerId, sortOrder: 0, amount: '-20.00', projectId: null,
    } })
  })

  const list = async (qs: string) => {
    const res = await listTransactions(new Request(`http://localhost/api/transactions${qs}`))
    expect(res.status).toBe(200)
    return res.json()
  }

  // Foreign project-id filter (canonical and legacy alias): zero rows, zero count.
  for (const qs of [`?projectId=${foreignProject.id}`, `?workspaceId=${foreignProject.id}`]) {
    const json = await list(qs)
    expect(json.meta.total).toBe(0)
    expect(json.data).toEqual([])
  }

  // Owned project-id filter matches the direct row and the split parent that
  // carries an owned line, but not the foreign-linked rows.
  const ownedJson = await list(`?projectId=${ownedProject.id}`)
  const ownedIds = ownedJson.data.map((row: { id: string }) => row.id)
  expect(ownedJson.meta.total).toBe(2)
  expect(ownedIds).toContain(ownedStd.id)
  expect(ownedIds).toContain(splitParentOwned.id)
  expect(ownedIds).not.toContain(foreignStd.id)
  expect(ownedIds).not.toContain(splitParentForeign.id)

  // Global search must not match a foreign project's name...
  const foreignSearch = await list(`?search=${encodeURIComponent(foreignProject.name)}`)
  expect(foreignSearch.meta.total).toBe(0)
  expect(foreignSearch.data).toEqual([])
  expect(JSON.stringify(foreignSearch)).not.toContain(foreignStd.id)

  // ...while an owned project's name still finds its transaction.
  const ownedSearch = await list(`?search=${encodeURIComponent(ownedProject.name)}`)
  expect(ownedSearch.data.map((row: { id: string }) => row.id)).toEqual([ownedStd.id])

  // Unassigned keeps legit behaviour (null rows, owned UNATTRIBUTED rows and
  // null split lines) without admitting foreign projects of any role.
  const unassigned = await list('?projectId=unassigned')
  const unassignedIds = unassigned.data.map((row: { id: string }) => row.id)
  expect(unassignedIds).toContain(nullTx.id)
  expect(unassignedIds).toContain(ownedUnattrTx.id)
  expect(unassignedIds).toContain(splitParentNull.id)
  expect(unassignedIds).not.toContain(foreignStd.id)
  expect(unassignedIds).not.toContain(foreignUnattrTx.id)
  expect(unassignedIds).not.toContain(splitParentForeign.id)
  expect(unassignedIds).not.toContain(ownedStd.id)
  expect(unassignedIds).not.toContain(splitParentOwned.id)

  // The legacy alias keeps working for the unassigned filter too.
  const unassignedAlias = await list('?workspaceId=unassigned')
  expect(unassignedAlias.data.map((row: { id: string }) => row.id)).toContain(ownedUnattrTx.id)
  expect(unassignedAlias.data.map((row: { id: string }) => row.id)).not.toContain(foreignUnattrTx.id)

  // SSR applies the same owner-scoped filter to rows and the total.
  const foreignPage = await TransactionsPage({ searchParams: Promise.resolve({ projectId: foreignProject.id }) })
  expect(findInitialRows(foreignPage)).toEqual([])
  expect(findPropsWithKey(foreignPage, 'initialTotal')?.initialTotal).toBe(0)
  expect(JSON.stringify(foreignPage)).not.toContain(`VictimBeta${token}`)

  const ownedPage = await TransactionsPage({ searchParams: Promise.resolve({ workspaceId: ownedProject.id }) })
  const ownedSsrIds = (findInitialRows(ownedPage) ?? []).map(row => row.id)
  expect(ownedSsrIds).toContain(ownedStd.id)
  expect(ownedSsrIds).toContain(splitParentOwned.id)
  expect(ownedSsrIds).not.toContain(foreignStd.id)
  expect(findPropsWithKey(ownedPage, 'initialTotal')?.initialTotal).toBe(2)
}, 30_000)

it('receipt list, detail, retry, upload and SSR never match or disclose a foreign project', async () => {
  const ownerId = `receipt-owner-${randomUUID()}`
  const victimId = `receipt-victim-${randomUUID()}`
  authState.userId = ownerId
  const ownedProject = await db.project.create({ data: {
    userId: ownerId, name: 'Owned Receipt Synthetic', slug: `owned-receipt-${randomUUID()}`, type: 'CLIENT', isActive: true,
  } })
  const foreignProject = await db.project.create({ data: {
    userId: victimId, name: 'Victim Receipt Secret', slug: `foreign-receipt-${randomUUID()}`, type: 'CLIENT',
  } })
  const mkReceipt = (extra: {
    projectId?: string | null
    status?: 'READY' | 'FAILED'
    thumbnailUrl?: string
    extractedData?: { vendor: string; total: number }
  }) =>
    db.receipt.create({ data: {
      userId: ownerId, status: extra.status ?? 'READY', originalHash: randomUUID(), originalSizeKb: 1, mimeType: 'image/jpeg',
      ...(extra.projectId !== undefined ? { projectId: extra.projectId } : {}),
      ...(extra.thumbnailUrl !== undefined ? { thumbnailUrl: extra.thumbnailUrl } : {}),
      ...(extra.extractedData !== undefined ? { extractedData: extra.extractedData } : {}),
    } })
  const ownedReceipt = await mkReceipt({ projectId: ownedProject.id })
  const foreignLinkedReceipt = await mkReceipt({ projectId: foreignProject.id })
  const unassignedReceipt = await mkReceipt({ projectId: null })
  const redacted = { projectId: null, workspaceId: null, project: null, workspace: null }

  const list = async (qs = '') => {
    const res = await listReceipts(new Request(`http://localhost/api/receipts${qs}`))
    expect(res.status).toBe(200)
    return res.json()
  }

  // Unfiltered: the caller's own receipts are listed, the foreign link is
  // masked in canonical and legacy fields, and nothing foreign leaks.
  const allJson = await list()
  const byId = (rows: Array<{ id: string }>) => new Map(rows.map(row => [row.id, row]))
  const rows = byId(allJson.data)
  expect(rows.get(foreignLinkedReceipt.id)).toMatchObject(redacted)
  expect(rows.get(unassignedReceipt.id)).toMatchObject(redacted)
  expect(rows.get(ownedReceipt.id)).toMatchObject({
    projectId: ownedProject.id,
    workspaceId: ownedProject.id,
    project: { id: ownedProject.id, name: 'Owned Receipt Synthetic' },
    workspace: { id: ownedProject.id, name: 'Owned Receipt Synthetic' },
  })
  expect(rows.get(ownedReceipt.id)).not.toHaveProperty('project.userId')
  expect(JSON.stringify(allJson)).not.toContain('Victim Receipt Secret')
  expect(JSON.stringify(allJson)).not.toContain(foreignProject.id)
  expect(JSON.stringify(allJson)).not.toContain(victimId)

  // Project filters (canonical and legacy) are owner-scoped at query level.
  expect((await list(`?projectId=${foreignProject.id}`)).data).toEqual([])
  expect((await list(`?workspaceId=${foreignProject.id}`)).data).toEqual([])
  const ownedFiltered = await list(`?projectId=${ownedProject.id}`)
  expect(ownedFiltered.data.map((row: { id: string }) => row.id)).toEqual([ownedReceipt.id])
  const ownedAlias = await list(`?workspaceId=${ownedProject.id}`)
  expect(ownedAlias.data.map((row: { id: string }) => row.id)).toEqual([ownedReceipt.id])

  // Detail PATCH that does not touch the assignment still masks the link.
  const patchRes = await patchReceipt(new Request(`http://localhost/api/receipts/${foreignLinkedReceipt.id}`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ confirmed: true }),
  }), { params: Promise.resolve({ id: foreignLinkedReceipt.id }) })
  expect(patchRes.status).toBe(200)
  const patchJson = await patchRes.json()
  expect(patchJson.data).toMatchObject(redacted)
  expect(JSON.stringify(patchJson)).not.toContain('Victim Receipt Secret')
  expect(JSON.stringify(patchJson)).not.toContain(foreignProject.id)

  // Assigning the owned project via the legacy alias is preserved.
  const assignRes = await patchReceipt(new Request(`http://localhost/api/receipts/${unassignedReceipt.id}`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ workspaceId: ownedProject.id }),
  }), { params: Promise.resolve({ id: unassignedReceipt.id }) })
  expect(assignRes.status).toBe(200)
  expect(await assignRes.json()).toMatchObject({ data: { projectId: ownedProject.id, workspaceId: ownedProject.id } })

  // Retry responses mask foreign links and preserve owned ones.
  const failedForeign = await mkReceipt({
    projectId: foreignProject.id, status: 'FAILED', thumbnailUrl: 'https://example.com/synthetic-retry.jpg',
    extractedData: { vendor: 'Synthetic Retry Vendor', total: 1.01 },
  })
  const retryForeign = await retryReceipt(new Request(`http://localhost/api/receipts/${failedForeign.id}/retry`, { method: 'POST' }), {
    params: Promise.resolve({ id: failedForeign.id }),
  })
  expect(retryForeign.status).toBe(200)
  const retryForeignJson = await retryForeign.json()
  expect(retryForeignJson.data).toMatchObject(redacted)
  expect(JSON.stringify(retryForeignJson)).not.toContain(foreignProject.id)

  const failedOwned = await mkReceipt({
    projectId: ownedProject.id, status: 'FAILED', thumbnailUrl: 'https://example.com/synthetic-retry-owned.jpg',
    extractedData: { vendor: 'Synthetic Retry Vendor Two', total: 2.02 },
  })
  const retryOwned = await retryReceipt(new Request(`http://localhost/api/receipts/${failedOwned.id}/retry`, { method: 'POST' }), {
    params: Promise.resolve({ id: failedOwned.id }),
  })
  expect(retryOwned.status).toBe(200)
  const retryOwnedJson = await retryOwned.json()
  expect(retryOwnedJson.data).toMatchObject({
    projectId: ownedProject.id,
    workspaceId: ownedProject.id,
    project: { id: ownedProject.id, name: 'Owned Receipt Synthetic' },
  })
  expect(retryOwnedJson.data.project).not.toHaveProperty('userId')

  // Upload: foreign assignment is rejected before creation; owned and
  // explicitly unassigned uploads keep their legitimate shapes.
  const image = `data:image/jpeg;base64,${Buffer.from('fake-image-bytes-for-receipt-upload-test-padding-padding-padding').toString('base64')}`
  const upload = (body: Record<string, unknown>) => uploadReceipt(new Request('http://localhost/api/receipts/upload', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ image, ...body }),
  }))
  const before = await db.receipt.count({ where: { userId: ownerId } })
  const foreignUpload = await upload({ projectId: foreignProject.id })
  expect(foreignUpload.status).toBe(400)
  expect(await db.receipt.count({ where: { userId: ownerId } })).toBe(before)

  const ownedUpload = await upload({ workspaceId: ownedProject.id })
  expect(ownedUpload.status).toBe(200)
  const ownedUploadJson = await ownedUpload.json()
  expect(ownedUploadJson.data).toMatchObject({
    projectId: ownedProject.id,
    workspaceId: ownedProject.id,
    project: { id: ownedProject.id, name: 'Owned Receipt Synthetic' },
  })
  expect(ownedUploadJson.data.project).not.toHaveProperty('userId')
  expect(JSON.stringify(ownedUploadJson)).not.toContain(victimId)

  const unassignedUpload = await upload({ projectId: null, force: true })
  expect(unassignedUpload.status).toBe(200)
  expect(await unassignedUpload.json()).toMatchObject({ data: redacted })

  // SSR: a foreign filter id resolves no name and lists no foreign project;
  // the caller's own project filter resolves its name as before.
  const foreignPage = await ReceiptsPage({ searchParams: Promise.resolve({ projectId: foreignProject.id }) })
  const foreignProps = findPropsWithKey(foreignPage, 'filterName')
  expect(foreignProps?.filterName).toBeUndefined()
  expect((foreignProps?.projects as Array<{ id: string }>).map(p => p.id)).not.toContain(foreignProject.id)
  expect(JSON.stringify(foreignPage)).not.toContain('Victim Receipt Secret')

  const ownedPage = await ReceiptsPage({ searchParams: Promise.resolve({ workspaceId: ownedProject.id }) })
  expect(findPropsWithKey(ownedPage, 'filterName')?.filterName).toBe('Owned Receipt Synthetic')
}, 30_000)
