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

import { prisma as db } from '@/lib/prisma'
import { GET as listTransactions } from '@/app/api/transactions/route'
import { GET as getTransaction, PATCH as patchTransaction } from '@/app/api/transactions/[id]/route'
import { GET as getSplits } from '@/app/api/transactions/[id]/splits/route'
import { POST as previewRule } from '@/app/api/rules/preview/route'
import TransactionsPage from '@/app/transactions/page'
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
