import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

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
    auth: vi.fn(),
    FinancialStatementsError,
    listItems: vi.fn(), createItem: vi.fn(), updateItem: vi.fn(),
  }
})

vi.mock('@clerk/nextjs/server', () => ({ auth: mocks.auth }))
vi.mock('@/lib/prisma', () => ({ prisma: {} }))
vi.mock('@/lib/financial-statements/service', () => ({
  FinancialStatementsError: mocks.FinancialStatementsError,
  financialStatements: { listItems: mocks.listItems, createItem: mocks.createItem, updateItem: mocks.updateItem },
}))

import { GET as listItems, POST as createItem } from './route'
import { PATCH as patchItem } from './[id]/route'

const origin = 'https://backoffice.example'
const itemBody = { kind: 'OTHER_ASSET', label: 'Prepaid', date: '2026-01-01', amountCents: 1000 }

function send(handler: (req: Request, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>, url: string, body?: unknown, params: Record<string, string> = {}) {
  return handler(new Request(url, {
    headers: { origin, cookie: '__session=present', 'content-type': 'application/json' },
    ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
  }), { params: Promise.resolve(params) })
}

describe('balance-item routes project alias (Task 4.2)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubEnv('NEXT_PUBLIC_APP_URL', origin)
    vi.stubEnv('FINANCIAL_STATEMENTS_ENABLED', '1')
    mocks.auth.mockResolvedValue({ userId: 'owner', sessionId: 'session' })
    mocks.createItem.mockResolvedValue({ id: 'i1', workspaceId: 'proj-1' })
    mocks.updateItem.mockResolvedValue({ id: 'i1', workspaceId: 'proj-1' })
  })
  afterEach(() => vi.unstubAllEnvs())

  it('POST accepts projectId, forwards only workspaceId to the service, echoes both spellings', async () => {
    const res = await send(createItem as never, `${origin}/api/finance/balance-items`, { ...itemBody, projectId: 'proj-1' })
    expect(res.status).toBe(201)
    const arg = mocks.createItem.mock.calls[0][1]
    expect(arg).toMatchObject({ workspaceId: 'proj-1' })
    expect(arg).not.toHaveProperty('projectId')
    expect(mocks.createItem.mock.calls[0][0]).toBe('owner')
    expect((await res.json()).data).toMatchObject({ workspaceId: 'proj-1', projectId: 'proj-1' })
  })

  it('POST accepts legacy and equal dual fields, rejects conflicts without calling the service', async () => {
    for (const extra of [{ workspaceId: 'proj-1' }, { workspaceId: 'proj-1', projectId: 'proj-1' }]) {
      vi.clearAllMocks()
      mocks.createItem.mockResolvedValue({ id: 'i1', workspaceId: 'proj-1' })
      mocks.auth.mockResolvedValue({ userId: 'owner', sessionId: 'session' })
      const res = await send(createItem as never, `${origin}/api/finance/balance-items`, { ...itemBody, ...extra })
      expect(res.status).toBe(201)
    }
    vi.clearAllMocks()
    mocks.auth.mockResolvedValue({ userId: 'owner', sessionId: 'session' })
    const bad = await send(createItem as never, `${origin}/api/finance/balance-items`, { ...itemBody, workspaceId: 'a', projectId: 'b' })
    expect(bad.status).toBe(400)
    expect((await bad.json()).error).toContain('Conflicting assignment fields.')
    expect(mocks.createItem).not.toHaveBeenCalled()
  })

  it('POST preserves explicit projectId null and assignment omission', async () => {
    await send(createItem as never, `${origin}/api/finance/balance-items`, { ...itemBody, projectId: null })
    let arg = mocks.createItem.mock.calls.at(-1)![1]
    expect('workspaceId' in arg).toBe(true)
    expect(arg.workspaceId).toBeNull()
    await send(createItem as never, `${origin}/api/finance/balance-items`, itemBody)
    arg = mocks.createItem.mock.calls.at(-1)![1]
    expect(arg).not.toHaveProperty('workspaceId')
  })

  it('GET maps both spellings per row, preserving null', async () => {
    mocks.listItems.mockResolvedValue([{ id: 'i1', workspaceId: 'p1' }, { id: 'i2', workspaceId: null }])
    const res = await send(listItems as never, `${origin}/api/finance/balance-items`)
    const { data } = await res.json()
    expect(data[0]).toMatchObject({ workspaceId: 'p1', projectId: 'p1' })
    expect(data[1]).toMatchObject({ workspaceId: null, projectId: null })
  })

  it('PATCH accepts projectId and echoes both spellings; explicit null clears', async () => {
    const res = await send(patchItem as never, `${origin}/api/finance/balance-items/i1`, { projectId: null }, { id: 'i1' })
    expect(res.status).toBe(200)
    const arg = mocks.updateItem.mock.calls[0][2]
    expect('workspaceId' in arg).toBe(true)
    expect(arg.workspaceId).toBeNull()
    expect(arg).not.toHaveProperty('projectId')
  })
})
