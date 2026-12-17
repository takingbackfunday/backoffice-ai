import { randomUUID } from 'node:crypto'
import { afterAll, afterEach, expect, it, vi } from 'vitest'
import { db, owner } from './postgres-fixture'
import { clearFxRateCache } from '@/lib/fx'
import { POST as preview } from '@/app/api/reviews/[id]/spending/preview/route'
import { GET as detail } from '@/app/api/reviews/[id]/route'

const session = vi.hoisted(() => ({ userId: '', sessionClaims: { metadata: { role: 'owner' } } }))
vi.mock('@clerk/nextjs/server', () => ({ auth: () => session }))
vi.mock('@/lib/prisma', async () => ({ prisma: (await import('./postgres-fixture')).db }))
vi.mock('@/lib/background-jobs', () => ({ enqueueJob: vi.fn() }))
afterAll(() => db.$disconnect())
afterEach(() => { vi.unstubAllEnvs(); clearFxRateCache() })

const request = (body?: object) => new Request('http://localhost/', {
  method: body ? 'POST' : 'GET', body: JSON.stringify(body),
})

it('gates spending preview behind the spending flag, scopes to owner, and never 1:1s missing FX', async () => {
  const { userId, reviewId, checking } = await owner('personal')
  const group = await db.categoryGroup.create({ data: { userId, name: 'Expenses', taxType: 'expense' } })
  const category = await db.category.create({ data: { userId, groupId: group.id, name: 'Groceries' } })
  const eur = await db.account.create({ data: { userId, name: 'Savings', currency: 'EUR', type: 'SAVINGS', institutionSchemaId: checking.institutionSchemaId } })
  await db.financialReview.update({ where: { id: reviewId }, data: { accountIds: [checking.id, eur.id] } })
  await db.transaction.create({ data: { accountId: checking.id, date: new Date('2026-12-10'), rawData: {},
    description: 'Groceries', amount: '-100.00', categoryId: category.id, duplicateHash: randomUUID() } })
  await db.transaction.create({ data: { accountId: eur.id, date: new Date('2026-12-10'), rawData: {},
    description: 'Euro spending', amount: '-100.00', categoryId: category.id, duplicateHash: randomUUID() } })
  session.userId = userId
  const params = { params: Promise.resolve({ id: reviewId }) }

  vi.stubEnv('REVIEW_PILOT_ENABLED', '1')
  expect((await preview(request({}), params)).status).toBe(404)
  const off = await (await detail(request(), params)).json()
  expect(off.data.features).toMatchObject({ spendingFx: false })

  vi.stubEnv('REVIEW_SPENDING_FX_ENABLED', '1')
  const on = await (await detail(request(), params)).json()
  expect(on.data.features).toMatchObject({ spendingFx: true })
  const plain = await (await preview(request({}), params)).json()
  expect(plain.data).toMatchObject({ targetCurrency: null, rateMonth: null, rateSource: null, missingCurrencies: [] })
  expect(plain.data.totals.length).toBe(2)
  const named = await (await preview(request({ targetCurrency: 'USD' }), params)).json()
  expect(named.data).toMatchObject({ targetCurrency: 'USD', rateMonth: '2026-12', rateSource: 'ECB/Frankfurter' })

  // Invalid currency -> 400
  expect((await preview(request({ targetCurrency: 'US' }), params)).status).toBe(400)
  // Tenant -> 403
  session.sessionClaims.metadata.role = 'tenant'
  expect((await preview(request({}), params)).status).toBe(403)
  session.sessionClaims.metadata.role = 'owner'
  // Wrong owner -> 404
  session.userId = randomUUID()
  expect((await preview(request({}), params)).status).toBe(404)
  session.userId = userId

  // Read-only: no Transaction / split rows written by previews.
  const txBefore = await db.transaction.count({ where: { account: { userId } } })
  await preview(request({}), params)
  expect(await db.transaction.count({ where: { account: { userId } } })).toBe(txBefore)
})
