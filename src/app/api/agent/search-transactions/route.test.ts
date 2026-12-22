import { expect, it, vi } from 'vitest'
import { POST } from './route'

const chat = vi.hoisted(() => vi.fn())
vi.mock('@clerk/nextjs/server', () => ({ auth: async () => ({ userId: 'owner' }) }))
vi.mock('@/lib/role-guard', () => ({ resolveIsTenantRole: async () => false }))
vi.mock('@/lib/agent/usage', () => ({ checkDailyBudget: async () => ({ ok: true }), recordAgentUsage: vi.fn() }))
vi.mock('@/lib/llm/openrouter', () => ({ DEEPSEEK_MODEL: 'test', openrouterChat: chat }))
vi.mock('@/lib/prisma', () => {
  const empty = { findMany: async () => [] }
  return { prisma: {
    categoryGroup: empty, payee: empty, account: empty,
    project: { findMany: async ({ where }: { where: { userId: string } }) =>
      where.userId === 'owner' ? [{ id: 'p', name: 'Client' }] : [] },
    transaction: { aggregate: async () => ({ _min: {}, _max: {} }) },
  } }
})

async function search(filters: object) {
  chat.mockResolvedValueOnce(JSON.stringify({ filters }))
  return POST(new Request('http://localhost/search', { method: 'POST', body: JSON.stringify({ query: 'client' }) }))
}

it.each([{ projectId: 'p' }, { workspaceId: 'p' }, { projectId: 'p', workspaceId: 'p' }])(
  'returns both project filters for %j', async filters => {
    const response = await search({ ...filters, amountMin: 10, dateFrom: null, amountMax: null })
    expect((await response.json()).data.filters).toMatchObject({
      projectId: 'p', workspaceId: 'p', amountMin: '10', dateFrom: '', amountMax: '',
    })
  })

it.each([{ projectId: 'foreign' }, { projectId: null, workspaceId: 'p' }, { projectId: '', workspaceId: 'p' }])(
  'refuses to broaden invalid project filters %j', async filters => {
    expect((await search(filters)).status).toBe(400)
  })
