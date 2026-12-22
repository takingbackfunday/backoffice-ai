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
    clerkClient: vi.fn(async () => ({ users: { getUser: vi.fn(async () => ({ publicMetadata: {} })) } })),
    FinancialStatementsError,
    listDebts: vi.fn(), createDebt: vi.fn(), updateDebt: vi.fn(),
    getPaymentRule: vi.fn(), upsertPaymentRule: vi.fn(),
    listEscrowEntries: vi.fn(), createEscrowEntry: vi.fn(),
  }
})

vi.mock('@clerk/nextjs/server', () => ({ auth: mocks.auth, clerkClient: mocks.clerkClient }))
vi.mock('@/lib/prisma', () => ({ prisma: {} }))
vi.mock('@/lib/financial-statements/service', () => ({
  FinancialStatementsError: mocks.FinancialStatementsError,
  financialStatements: { listDebts: mocks.listDebts, createDebt: mocks.createDebt, updateDebt: mocks.updateDebt },
}))
vi.mock('@/lib/debts/service', () => ({
  getPaymentRule: mocks.getPaymentRule,
  upsertPaymentRule: mocks.upsertPaymentRule,
  deletePaymentRule: vi.fn(),
}))
vi.mock('@/lib/debts/escrow-server', () => ({
  escrow: { listEscrowEntries: mocks.listEscrowEntries, createEscrowEntry: mocks.createEscrowEntry },
}))

import { GET as listDebts, POST as createDebt } from './route'
import { PATCH as patchDebt } from './[debtId]/route'
import { GET as getRule, PUT as putRule } from './[debtId]/payment-rule/route'
import { GET as listEscrow, POST as createEscrow } from './[debtId]/escrow/route'

const origin = 'https://backoffice.example'
const debtBody = { creditor: 'Bank', kind: 'MORTGAGE' }
const ruleBody = { scheduledPaymentCents: 1000, principalCategoryId: 'pc', interestCategoryId: 'ic' }

function send(handler: (req: Request, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>, url: string, body?: unknown, params: Record<string, string> = {}) {
  return handler(new Request(url, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { origin, cookie: '__session=present', 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }), { params: Promise.resolve(params) })
}

describe('debt routes project alias (Task 4.2)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubEnv('NEXT_PUBLIC_APP_URL', origin)
    vi.stubEnv('FINANCIAL_STATEMENTS_ENABLED', '1')
    vi.stubEnv('LEDGER_SPLITS_ENABLED', '1')
    vi.stubEnv('DEBT_ESCROW_ENABLED', '1')
    mocks.auth.mockResolvedValue({ userId: 'owner', sessionId: 'session', sessionClaims: { metadata: { role: 'owner' } } })
    mocks.createDebt.mockResolvedValue({ id: 'd1', workspaceId: 'proj-1' })
    mocks.updateDebt.mockResolvedValue({ id: 'd1', workspaceId: 'proj-1' })
    mocks.upsertPaymentRule.mockResolvedValue({ id: 'r1', workspaceId: 'proj-1' })
    mocks.createEscrowEntry.mockResolvedValue({ id: 'e1', workspaceId: 'proj-1' })
  })
  afterEach(() => vi.unstubAllEnvs())

  it('POST debt accepts projectId, forwards legacy workspaceId only, echoes both spellings', async () => {
    const res = await send(createDebt as never, `${origin}/api/finance/debts`, { ...debtBody, projectId: 'proj-1' })
    expect(res.status).toBe(201)
    const arg = mocks.createDebt.mock.calls[0][1]
    expect(arg.workspaceId).toBe('proj-1')
    expect(arg).not.toHaveProperty('projectId')
    expect(mocks.createDebt.mock.calls[0][0]).toBe('owner')
    const { data } = await res.json()
    expect(data).toMatchObject({ workspaceId: 'proj-1', projectId: 'proj-1' })
  })

  it('POST debt accepts legacy workspaceId and equal dual fields', async () => {
    for (const extra of [{ workspaceId: 'proj-1' }, { workspaceId: 'proj-1', projectId: 'proj-1' }]) {
      vi.clearAllMocks()
      mocks.createDebt.mockResolvedValue({ id: 'd1', workspaceId: 'proj-1' })
      const res = await send(createDebt as never, `${origin}/api/finance/debts`, { ...debtBody, ...extra })
      expect(res.status).toBe(201)
      expect(mocks.createDebt.mock.calls[0][1].workspaceId).toBe('proj-1')
    }
  })

  it('POST debt rejects conflicting projectId/workspaceId without calling the service', async () => {
    const res = await send(createDebt as never, `${origin}/api/finance/debts`, { ...debtBody, workspaceId: 'a', projectId: 'b' })
    expect(res.status).toBe(400)
    expect((await res.json()).error).toContain('Conflicting assignment fields.')
    expect(mocks.createDebt).not.toHaveBeenCalled()
  })

  it('POST debt preserves explicit null and omission of the assignment', async () => {
    await send(createDebt as never, `${origin}/api/finance/debts`, { ...debtBody, projectId: null })
    let arg = mocks.createDebt.mock.calls.at(-1)![1]
    expect('workspaceId' in arg).toBe(true)
    expect(arg.workspaceId).toBeNull()
    await send(createDebt as never, `${origin}/api/finance/debts`, debtBody)
    arg = mocks.createDebt.mock.calls.at(-1)![1]
    expect(arg).not.toHaveProperty('workspaceId')
  })

  it('GET debts maps both spellings per row, preserving null and nested balances', async () => {
    mocks.listDebts.mockResolvedValue([
      { id: 'd1', workspaceId: 'p1', balances: [{ id: 'b1' }] },
      { id: 'd2', workspaceId: null, balances: [] },
    ])
    const res = await send(listDebts as never, `${origin}/api/finance/debts`)
    const { data } = await res.json()
    expect(data[0]).toMatchObject({ workspaceId: 'p1', projectId: 'p1', balances: [{ id: 'b1' }] })
    expect(data[0].balances[0]).not.toHaveProperty('projectId')
    expect(data[1]).toMatchObject({ workspaceId: null, projectId: null })
  })

  it('PATCH debt accepts projectId and echoes both spellings', async () => {
    const res = await send(patchDebt as never, `${origin}/api/finance/debts/d1`, { projectId: 'proj-1' }, { debtId: 'd1' })
    // PATCH handler reads the JSON body regardless of the helper method.
    expect(res.status).toBe(200)
    expect(mocks.updateDebt.mock.calls[0][2]).toMatchObject({ workspaceId: 'proj-1' })
    expect(mocks.updateDebt.mock.calls[0][2]).not.toHaveProperty('projectId')
    expect((await res.json()).data).toMatchObject({ workspaceId: 'proj-1', projectId: 'proj-1' })
  })

  it('payment-rule PUT accepts projectId, rejects conflicts, GET echoes nested rule or null', async () => {
    const put = (body: unknown) => {
      const handler = putRule as unknown as (req: Request, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>
      return handler(new Request(`${origin}/api/finance/debts/d1/payment-rule`, {
        method: 'PUT', headers: { origin, cookie: '__session=present', 'content-type': 'application/json' }, body: JSON.stringify(body),
      }), { params: Promise.resolve({ debtId: 'd1' }) })
    }
    const okRes = await put({ ...ruleBody, projectId: 'proj-1' })
    expect(okRes.status).toBe(200)
    expect(mocks.upsertPaymentRule.mock.calls[0][2]).toMatchObject({ workspaceId: 'proj-1' })
    expect(mocks.upsertPaymentRule.mock.calls[0][2]).not.toHaveProperty('projectId')
    expect((await okRes.json()).data).toMatchObject({ workspaceId: 'proj-1', projectId: 'proj-1' })

    const bad = await put({ ...ruleBody, workspaceId: 'a', projectId: 'b' })
    expect(bad.status).toBe(400)
    expect(mocks.upsertPaymentRule).toHaveBeenCalledTimes(1)

    mocks.getPaymentRule.mockResolvedValueOnce({ id: 'r1', workspaceId: null })
    const getRes = await send(getRule as never, `${origin}/api/finance/debts/d1/payment-rule`, undefined, { debtId: 'd1' })
    expect((await getRes.json()).data.rule).toMatchObject({ workspaceId: null, projectId: null })
    mocks.getPaymentRule.mockResolvedValueOnce(null)
    const nullRes = await send(getRule as never, `${origin}/api/finance/debts/d1/payment-rule`, undefined, { debtId: 'd1' })
    expect((await nullRes.json()).data.rule).toBeNull()
  })

  it('escrow POST accepts projectId (attended), rejects conflicts; GET maps nested entries', async () => {
    const entry = { date: '2026-01-01', kind: 'CONTRIBUTION', amountCents: 500 }
    const res = await send(createEscrow as never, `${origin}/api/finance/debts/d1/escrow`, { ...entry, projectId: 'proj-1' }, { debtId: 'd1' })
    expect(res.status).toBe(201)
    expect(mocks.createEscrowEntry.mock.calls[0][2]).toMatchObject({ workspaceId: 'proj-1' })
    expect(mocks.createEscrowEntry.mock.calls[0][2]).not.toHaveProperty('projectId')
    expect((await res.json()).data).toMatchObject({ workspaceId: 'proj-1', projectId: 'proj-1' })

    const bad = await send(createEscrow as never, `${origin}/api/finance/debts/d1/escrow`, { ...entry, workspaceId: 'a', projectId: 'b' }, { debtId: 'd1' })
    expect(bad.status).toBe(400)
    expect(mocks.createEscrowEntry).toHaveBeenCalledTimes(1)

    mocks.listEscrowEntries.mockResolvedValue([{ id: 'e1', workspaceId: 'p1' }, { id: 'e2', workspaceId: null }])
    const getRes = await send(listEscrow as never, `${origin}/api/finance/debts/d1/escrow`, undefined, { debtId: 'd1' })
    const { data } = await getRes.json()
    expect(data.entries[0]).toMatchObject({ workspaceId: 'p1', projectId: 'p1' })
    expect(data.entries[1]).toMatchObject({ workspaceId: null, projectId: null })
  })
})
