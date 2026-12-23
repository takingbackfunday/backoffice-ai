import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { prisma } from '@/lib/prisma'
import { changeAccount, deleteAccount } from '@/lib/accounts'
import { FINANCE_READ, FINANCE_WRITE } from './finance-access'
import { registerFinanceTools } from './finance-tools'
import { buildFinanceExport } from './finance-report'
import { createTaxClose, getCloseStatus } from '@/lib/tax-close/service'
import { GET, PATCH, DELETE } from '@/app/api/accounts/[id]/route'

// The dedicated accounts-postgres config validates this URL before loading the test.
vi.mock('@/lib/prisma', async () => {
  const { PrismaClient } = await import('@/generated/prisma/client')
  const { PrismaPg } = await import('@prisma/adapter-pg')
  return { prisma: new PrismaClient({ adapter: new PrismaPg({
    connectionString: process.env.ACCOUNTS_TEST_DATABASE_URL!,
  }) }) }
})
vi.mock('@clerk/nextjs/server', () => ({ auth: async () => ({ userId, sessionClaims: { metadata: { role: 'owner' } } }), clerkClient: async () => ({
  users: { getUser: async () => ({ publicMetadata: {} }) },
  idPOAuthAccessToken: { verify: async () => { throw new Error('unused') } },
}) }))
vi.mock('@clerk/mcp-tools/next', async importOriginal => {
  const actual = await importOriginal<typeof import('@clerk/mcp-tools/next')>()
  return { ...actual, isClerkAuthInfo: () => true } as unknown as typeof actual
})

type ToolResult = {
  isError?: boolean
  content: { type: 'text'; text: string }[]
  structuredContent?: Record<string, unknown>
}
type ToolCallback = (args: Record<string, unknown>, ctx: unknown) => Promise<ToolResult>
const tools = new Map<string, ToolCallback>()
const userId = `owner-${randomUUID()}`
const ctx = { http: { authInfo: { scopes: [FINANCE_READ, FINANCE_WRITE], extra: { userId } } } }
const call = (name: string, args: Record<string, unknown>) => tools.get(name)!(args, ctx)
const json = (result: ToolResult) => JSON.parse(result.content[0].text) as Record<string, unknown>

let accountId: string, siblingId: string
const scope = { dateFrom: '2026-01-01', dateTo: '2026-01-31' }
const createTx = (destId: string, amount: string, description: string) =>
  call('create_transaction', { accountId: destId, date: '2026-01-15', amount, description })
const history = async () => ({
  listed: (json(await call('list_transactions', { page: 1, limit: 25, accountId })) as { items: { id: string }[] })
    .items.map(row => row.id),
  summary: (await call('summarize_transactions', { accountId, ...scope })).structuredContent,
  exported: await buildFinanceExport(userId, { accountIds: [accountId], ...scope }),
})

beforeAll(async () => {
  registerFinanceTools({ registerTool: (name: string, _config: unknown, cb: ToolCallback) => tools.set(name, cb) } as never)
  const bank = await prisma.institutionSchema.create({ data: { name: 'Test Bank', country: 'US', csvMapping: {} } })
  const make = () => prisma.account.create({
    data: { userId, name: 'Checking', type: 'CHECKING', currency: 'USD', institutionSchemaId: bank.id },
  })
  accountId = (await make()).id
  siblingId = (await make()).id // same name: identity must stay by ID
})
afterAll(() => prisma.$disconnect())

it('requires a strict versioned mutation and refreshes impact when a dependency appears after review', async () => {
  const { institutionSchemaId } = await prisma.account.findUniqueOrThrow({ where: { id: accountId } })
  const { id } = await prisma.account.create({ data: { userId, institutionSchemaId, name: 'Setup', type: 'CHECKING' } })
  const route = { params: Promise.resolve({ id }) }
  const url = `http://localhost/api/accounts/${id}`
  const review = async () => (await (await GET(new Request(url), route)).json()).data
  const patch = (body: object) => PATCH(new Request(url, { method: 'PATCH', body: JSON.stringify(body) }), route)
  const remove = (query: string) => DELETE(new Request(url + query, { method: 'DELETE' }), route)
  const { updatedAt: expectedUpdatedAt } = await review()
  expect((await patch({ archived: true, name: 'Mixed', expectedUpdatedAt })).status).toBe(400)
  expect((await patch({ name: 'Invalid', userId: 'other', expectedUpdatedAt })).status).toBe(400)
  expect((await remove('')).status).toBe(400)
  expect((await patch({ name: '  Renamed  ', expectedUpdatedAt })).status).toBe(200)
  expect((await remove(`?expectedUpdatedAt=${expectedUpdatedAt}`)).status).toBe(412)
  const current = await review()
  expect(current).toMatchObject({ name: 'Renamed', blockers: [] })
  await prisma.taxClose.create({ data: { userId, taxYear: 2025, accountIds: [id] } })
  expect((await remove(`?expectedUpdatedAt=${current.updatedAt}`)).status).toBe(409)
  expect((await review()).blockers).toEqual([{ label: 'tax close', count: 1 }])
})

it('runs the registered-tool lifecycle: active write, archive, stale-ID rejection, restore, guarded delete', async () => {
  const first = await createTx(accountId, '100.00', 'Archive lifecycle receipt')
  expect(first.isError).not.toBe(true)
  expect(json(first)).toMatchObject({ accountId, amount: '100.00', currency: 'USD' })

  const close = await createTaxClose(userId, { taxYear: 2026, accountIds: [accountId] })
  const readiness = await getCloseStatus(userId, close.id)
  expect(readiness.periods).toHaveLength(12)
  const before = await history()
  expect(before.listed).toHaveLength(1)
  expect(before.summary).toMatchObject({ currencies: [{ currency: 'USD', inflow: '100.00', outflow: '0.00', net: '100.00', count: 1 }] })
  expect(before.exported.rows.map(row => [row.id, row.accountId, row.amount])).toEqual([[before.listed[0], accountId, '100.00']])
  expect(before.exported.coverage).toMatchObject([{ accountId, accountName: 'Checking', rowCount: 1 }])

  await changeAccount(prisma, userId, accountId, { archived: true })
  const listedAccounts = (await call('list_accounts', { page: 1, limit: 100 })).structuredContent!.items as { id: string; isActive: boolean }[]
  expect(listedAccounts.find(a => a.id === accountId)?.isActive).toBe(false)
  expect(listedAccounts.find(a => a.id === siblingId)?.isActive).toBe(true)

  // The cached archived ID is rejected at the tool boundary and writes nothing.
  const stale = await createTx(accountId, '5.00', 'Must not land')
  expect(stale.isError).toBe(true)
  expect(stale.content[0].text).toContain('Restore this account in Bank Accounts first.')
  expect(await prisma.transaction.count({ where: { accountId } })).toBe(1)

  // The same-name sibling is a different destination and still works.
  expect((await createTx(siblingId, '40.00', 'Sibling receipt')).isError).not.toBe(true)

  // History is unchanged by archiving: same rows, totals and export coverage.
  async function expectSameHistory() {
    const after = await history()
    expect(after.listed).toEqual(before.listed)
    expect(after.summary).toEqual(before.summary)
    expect(after.exported.rows).toEqual(before.exported.rows)
    expect(after.exported.currencies).toEqual(before.exported.currencies)
    expect(after.exported.coverage).toEqual(before.exported.coverage)
    expect(await getCloseStatus(userId, close.id)).toEqual(readiness)
  }
  await expectSameHistory()

  await changeAccount(prisma, userId, accountId, { archived: false })
  await expectSameHistory()
  expect((await createTx(accountId, '5.00', 'After restore')).isError).not.toBe(true)
  expect(await prisma.transaction.count({ where: { accountId } })).toBe(2)

  // Guarded delete: an account with transactions is blocked; a pristine one goes,
  // and writes against its cached ID then fail as missing.
  const fresh = async (id: string) => (await prisma.account.findUniqueOrThrow({ where: { id } })).updatedAt.toISOString()
  await expect(deleteAccount(prisma, userId, accountId, await fresh(accountId)))
    .rejects.toMatchObject({ status: 409, code: 'ACCOUNT_BLOCKED' })
  const spare = await prisma.account.create({
    data: { userId, name: 'Spare', type: 'SAVINGS', currency: 'USD', institutionSchemaId: (await prisma.account.findUniqueOrThrow({ where: { id: accountId } })).institutionSchemaId },
  })
  await deleteAccount(prisma, userId, spare.id, await fresh(spare.id))
  expect(await prisma.account.findUnique({ where: { id: spare.id } })).toBeNull()
  const gone = await createTx(spare.id, '5.00', 'Deleted destination')
  expect(gone.isError).toBe(true)
  expect(gone.content[0].text).toContain('Record not found.')
})
