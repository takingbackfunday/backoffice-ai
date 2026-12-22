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
    listSets: vi.fn(), createSet: vi.fn(), getSet: vi.fn(), updateSet: vi.fn(),
    previewStatements: vi.fn(), setWaivers: vi.fn(), listSnapshots: vi.fn(),
  }
})

vi.mock('@clerk/nextjs/server', () => ({ auth: mocks.auth }))
vi.mock('@/lib/prisma', () => ({ prisma: {} }))
vi.mock('@/lib/financial-statements/service', () => ({
  FinancialStatementsError: mocks.FinancialStatementsError,
  financialStatements: {
    listSets: mocks.listSets, createSet: mocks.createSet, getSet: mocks.getSet, updateSet: mocks.updateSet,
    previewStatements: mocks.previewStatements, setWaivers: mocks.setWaivers, listSnapshots: mocks.listSnapshots,
  },
}))

import { GET as listSets, POST as createSet } from './route'
import { GET as getSet, PATCH as patchSet } from './[setId]/route'
import { GET as previewSet } from './[setId]/preview/route'
import { PUT as putWaivers } from './[setId]/waivers/route'
import { GET as listSnapshots } from './[setId]/snapshots/route'

const origin = 'https://backoffice.example'
const setBody = { entityName: 'Acme', fiscalYear: 2026, asOfDate: '2026-12-31', accountIds: ['acct-1'] }
const setSummary = (personalWorkspaceIds: string[] = ['pp-1']) => ({
  id: 'set-1', entityName: 'Acme', personalWorkspaceIds, accountIds: ['acct-1'],
})

function send(handler: (req: Request, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>, url: string, body?: unknown, params: Record<string, string> = {}, method?: string) {
  return handler(new Request(url, {
    method: method ?? (body === undefined ? 'GET' : 'POST'),
    headers: { origin, cookie: '__session=present', 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }), { params: Promise.resolve(params) })
}

describe('statement routes project alias (Task 4.2)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubEnv('NEXT_PUBLIC_APP_URL', origin)
    vi.stubEnv('FINANCIAL_STATEMENTS_ENABLED', '1')
    mocks.auth.mockResolvedValue({ userId: 'owner', sessionId: 'session' })
    mocks.createSet.mockResolvedValue(setSummary())
    mocks.getSet.mockResolvedValue(setSummary())
    mocks.updateSet.mockResolvedValue(setSummary())
    mocks.setWaivers.mockResolvedValue(setSummary())
  })
  afterEach(() => vi.unstubAllEnvs())

  it('POST set accepts personalProjectIds, forwards personalWorkspaceIds only, echoes both spellings', async () => {
    const res = await send(createSet as never, `${origin}/api/finance/statements`, { ...setBody, personalProjectIds: ['pp-1', 'pp-2'] })
    expect(res.status).toBe(201)
    const arg = mocks.createSet.mock.calls[0][1]
    expect(arg.personalWorkspaceIds).toEqual(['pp-1', 'pp-2'])
    expect(arg).not.toHaveProperty('personalProjectIds')
    expect(mocks.createSet.mock.calls[0][0]).toBe('owner')
    const { data } = await res.json()
    expect(data.personalWorkspaceIds).toEqual(['pp-1'])
    expect(data.personalProjectIds).toEqual(['pp-1'])
  })

  it('POST set accepts legacy and equal dual arrays; omission stays omitted', async () => {
    for (const extra of [
      { personalWorkspaceIds: ['pp-1'] },
      { personalWorkspaceIds: ['pp-1'], personalProjectIds: ['pp-1'] },
    ]) {
      vi.clearAllMocks()
      mocks.auth.mockResolvedValue({ userId: 'owner', sessionId: 'session' })
      mocks.createSet.mockResolvedValue(setSummary())
      const res = await send(createSet as never, `${origin}/api/finance/statements`, { ...setBody, ...extra })
      expect(res.status).toBe(201)
      expect(mocks.createSet.mock.calls[0][1].personalWorkspaceIds).toEqual(['pp-1'])
    }
    await send(createSet as never, `${origin}/api/finance/statements`, setBody)
    expect(mocks.createSet.mock.calls.at(-1)![1]).not.toHaveProperty('personalWorkspaceIds')
  })

  it('POST set rejects conflicting personal arrays without calling the service', async () => {
    const res = await send(createSet as never, `${origin}/api/finance/statements`, {
      ...setBody, personalWorkspaceIds: ['a'], personalProjectIds: ['b'],
    })
    expect(res.status).toBe(400)
    expect((await res.json()).error).toContain('Conflicting assignment fields.')
    expect(mocks.createSet).not.toHaveBeenCalled()
  })

  it('GET sets and GET one set echo both personal spellings', async () => {
    mocks.listSets.mockResolvedValue([setSummary(['pp-1']), setSummary([])])
    const list = await send(listSets as never, `${origin}/api/finance/statements`)
    const { data } = await list.json()
    expect(data[0]).toMatchObject({ personalWorkspaceIds: ['pp-1'], personalProjectIds: ['pp-1'] })
    expect(data[1]).toMatchObject({ personalWorkspaceIds: [], personalProjectIds: [] })

    const one = await send(getSet as never, `${origin}/api/finance/statements/set-1`, undefined, { setId: 'set-1' })
    expect((await one.json()).data).toMatchObject({ personalWorkspaceIds: ['pp-1'], personalProjectIds: ['pp-1'] })
  })

  it('PATCH set accepts personalProjectIds as a change, keeps empty-body rejection, echoes both', async () => {
    const res = await send(patchSet as never, `${origin}/api/finance/statements/set-1`, { personalProjectIds: ['pp-9'] }, { setId: 'set-1' })
    expect(res.status).toBe(200)
    expect(mocks.updateSet.mock.calls[0][2].personalWorkspaceIds).toEqual(['pp-9'])
    expect(mocks.updateSet.mock.calls[0][2]).not.toHaveProperty('personalProjectIds')
    expect((await res.json()).data.personalProjectIds).toEqual(['pp-1'])

    const empty = await send(patchSet as never, `${origin}/api/finance/statements/set-1`, {}, { setId: 'set-1' })
    expect(empty.status).toBe(400)
    expect(mocks.updateSet).toHaveBeenCalledTimes(1)
  })

  it('preview maps nested live DTOs but leaves the snapshot-shaped preview object untouched', async () => {
    const preview = {
      scope: { personalWorkspaceIds: ['pp-1'] },
      classified: [{ workspaceId: 'p9', amountCents: 1 }],
      balanceSheet: { fixedAssets: [{ workspaceId: 'p9' }] },
    }
    mocks.previewStatements.mockResolvedValue({
      set: setSummary(),
      preview,
      anchors: [{ id: 'a1' }],
      debts: [{ id: 'd1', workspaceId: 'p1' }],
      items: [{ id: 'i1', workspaceId: null }],
      improvementSuggestions: [{ workspaceId: 'p2', amountCents: 5 }],
      roleSuggestions: [],
      notes: [],
    })
    const res = await send(previewSet as never, `${origin}/api/finance/statements/set-1/preview`, undefined, { setId: 'set-1' })
    expect(res.headers.get('Cache-Control')).toBe('private, no-store')
    const { data } = await res.json()
    expect(data.set).toMatchObject({ personalWorkspaceIds: ['pp-1'], personalProjectIds: ['pp-1'] })
    expect(data.debts[0]).toMatchObject({ workspaceId: 'p1', projectId: 'p1' })
    expect(data.items[0]).toMatchObject({ workspaceId: null, projectId: null })
    expect(data.improvementSuggestions[0]).toMatchObject({ workspaceId: 'p2', projectId: 'p2' })
    expect(data.preview).toEqual(preview)
    expect(data.preview.classified[0]).not.toHaveProperty('projectId')
    expect(data.preview.scope).not.toHaveProperty('personalProjectIds')
  })

  it('waivers PUT echoes both personal spellings on the returned set', async () => {
    const res = await send(putWaivers as never, `${origin}/api/finance/statements/set-1/waivers`,
      { waivers: [{ code: 'UNCLASSIFIED', subjectKey: 'k', explanation: 'reviewed' }] }, { setId: 'set-1' }, 'PUT')
    expect(res.status).toBe(200)
    expect((await res.json()).data).toMatchObject({ personalWorkspaceIds: ['pp-1'], personalProjectIds: ['pp-1'] })
  })

  it('snapshots pass stored JSON and hashes through verbatim', async () => {
    const stored = [{
      id: 'snap-1', setId: 'set-1', revision: 2, contentHash: 'abc123', isDraft: false,
      attestation: { name: 'Samuel', title: 'Owner', workspaceId: 'stored-keep' },
      createdAt: '2026-01-01T00:00:00.000Z',
    }]
    mocks.listSnapshots.mockResolvedValue(stored)
    const res = await send(listSnapshots as never, `${origin}/api/finance/statements/set-1/snapshots`, undefined, { setId: 'set-1' })
    const { data } = await res.json()
    expect(data).toEqual(stored)
    expect(data[0].attestation).not.toHaveProperty('projectId')
    expect(data[0].attestation).not.toHaveProperty('personalProjectIds')
  })
})
