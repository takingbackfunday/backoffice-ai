import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  getSplits: vi.fn(),
  setSplits: vi.fn(),
  unsplit: vi.fn(),
  assertAllowed: vi.fn(),
  enabled: vi.fn(),
}))
vi.mock('@clerk/nextjs/server', () => ({ auth: mocks.auth }))
vi.mock('@/lib/ledger/splits-service', () => ({
  getTransactionSplits: mocks.getSplits,
  setTransactionSplits: mocks.setSplits,
  unsplitTransaction: mocks.unsplit,
  SplitServiceError: class SplitServiceError extends Error {},
}))
vi.mock('@/lib/business-type', () => ({ assertAssignmentsAllowed: mocks.assertAllowed }))
vi.mock('@/lib/ledger/splits-config', () => ({ ledgerSplitsEnabled: mocks.enabled }))

import { DELETE, GET, PUT } from './route'

const state = {
  transactionId: 'tx-1', amountCents: 1000, currency: 'USD', splitRevision: 1,
  splits: [{ id: 's1', lineId: 'tx-1:s1', amountCents: 1000, categoryId: null, workspaceId: 'proj-1', debtId: null, sortOrder: 0, notes: null }],
}
const call = (method: string, url: string, body?: unknown) => (method === 'GET' ? GET : method === 'PUT' ? PUT : DELETE)(
  new Request(url, body === undefined ? undefined : {
    method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  }),
  { params: Promise.resolve({ id: 'tx-1' }) },
)

beforeEach(() => {
  vi.resetAllMocks()
  mocks.auth.mockResolvedValue({ userId: 'user-1' })
  mocks.enabled.mockReturnValue(true)
  mocks.assertAllowed.mockResolvedValue(undefined)
  mocks.getSplits.mockResolvedValue(state)
  mocks.setSplits.mockResolvedValue(state)
  mocks.unsplit.mockResolvedValue({ ...state, splits: [] })
})

describe('/api/transactions/[id]/splits project alias', () => {
  it('emits dual project fields on read', async () => {
    const response = await call('GET', 'http://localhost/api/transactions/tx-1/splits')
    expect(response.status).toBe(200)
    const json = await response.json()
    expect(json.data.splits[0]).toMatchObject({ workspaceId: 'proj-1', projectId: 'proj-1' })
  })

  it('normalizes a nested projectId line to the legacy workspaceId the service expects', async () => {
    const response = await call('PUT', 'http://localhost/api/transactions/tx-1/splits', {
      expectedSplitRevision: 0,
      lines: [{ amountCents: 1000, projectId: 'proj-1' }],
    })
    expect(response.status).toBe(200)
    expect(mocks.assertAllowed).toHaveBeenCalledWith('user-1', ['proj-1'])
    const input = mocks.setSplits.mock.calls[0][2]
    expect(input.lines[0]).toMatchObject({ workspaceId: 'proj-1' })
    expect(input.lines[0]).not.toHaveProperty('projectId')
    const json = await response.json()
    expect(json.data.splits[0]).toMatchObject({ workspaceId: 'proj-1', projectId: 'proj-1' })
  })

  it('preserves explicit null vs omission on nested lines', async () => {
    await call('PUT', 'http://localhost/api/transactions/tx-1/splits', {
      expectedSplitRevision: 0,
      lines: [
        { amountCents: 600, projectId: null },
        { amountCents: 400 },
      ],
    })
    const lines = mocks.setSplits.mock.calls[0][2].lines
    expect(lines[0]).toMatchObject({ workspaceId: null })
    expect(lines[1].workspaceId).toBeUndefined()
    expect(mocks.assertAllowed).toHaveBeenCalledWith('user-1', [])
  })

  it('rejects conflicting nested aliases before the business check or service', async () => {
    const response = await call('PUT', 'http://localhost/api/transactions/tx-1/splits', {
      expectedSplitRevision: 0,
      lines: [{ amountCents: 1000, projectId: 'proj-1', workspaceId: 'other' }],
    })
    expect(response.status).toBe(400)
    expect(mocks.assertAllowed).not.toHaveBeenCalled()
    expect(mocks.setSplits).not.toHaveBeenCalled()
  })

  it('emits dual project fields on unsplit', async () => {
    const response = await call('DELETE', 'http://localhost/api/transactions/tx-1/splits?expectedSplitRevision=1')
    expect(response.status).toBe(200)
    expect(mocks.unsplit).toHaveBeenCalledWith('user-1', 'tx-1', { expectedSplitRevision: 1 })
    const json = await response.json()
    expect(json.data.splits).toEqual([])
  })
})
