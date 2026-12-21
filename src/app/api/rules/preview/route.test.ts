import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  transactionFindMany: vi.fn(),
}))

vi.mock('@clerk/nextjs/server', () => ({ auth: mocks.auth }))
vi.mock('@/lib/prisma', () => ({
  prisma: { transaction: { findMany: mocks.transactionFindMany } },
}))

import { POST } from './route'

beforeEach(() => {
  vi.resetAllMocks()
  mocks.auth.mockResolvedValue({ userId: 'owner-1' })
  mocks.transactionFindMany.mockResolvedValue([
    {
      id: 'tx-1',
      date: new Date('2026-12-18T10:00:00.000Z'),
      description: 'ACME invoice',
      amount: '12.50',
      account: { currency: 'EUR', name: 'Main' },
      category: 'Software',
      payee: { name: 'Acme' },
      project: { id: 'proj-1', name: 'Acme', type: 'CLIENT', accountingRole: 'STANDARD', isActive: true, userId: 'owner-1' },
      notes: null,
      tags: [],
    },
    {
      id: 'tx-2',
      date: new Date('2026-12-18T10:00:00.000Z'),
      description: 'ACME subscription',
      amount: '-3.00',
      account: { currency: 'EUR', name: 'Main' },
      category: null,
      payee: null,
      project: null,
      notes: null,
      tags: [],
    },
  ])
})

const post = () => POST(new Request('http://localhost/api/rules/preview', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    conditions: { op: 'and', defs: [{ field: 'description', operator: 'contains', value: 'ACME' }] },
  }),
}))

describe('POST /api/rules/preview dual project names', () => {
  it('emits projectName beside the legacy workspaceName (including nulls)', async () => {
    const res = await post()
    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.meta.matchCount).toBe(2)
    expect(json.data).toMatchObject([
      { id: 'tx-1', projectName: 'Acme', workspaceName: 'Acme' },
      { id: 'tx-2', projectName: null, workspaceName: null },
    ])
  })

  it('nulls foreign project names in both mirrors without disclosing the relation', async () => {
    mocks.transactionFindMany.mockResolvedValue([{
      id: 'tx-foreign', date: new Date('2026-12-18T10:00:00.000Z'), description: 'ACME foreign',
      amount: '12.50', account: { currency: 'EUR', name: 'Main' }, category: null, payee: null,
      project: { id: 'proj-foreign', name: 'Victim Secret', type: 'CLIENT', accountingRole: 'STANDARD', isActive: true, userId: 'other-owner' },
      notes: null, tags: [],
    }])
    const res = await post()
    const json = await res.json()
    expect(res.status).toBe(200)
    expect(json.data).toMatchObject([{ id: 'tx-foreign', projectName: null, workspaceName: null }])
    expect(JSON.stringify(json)).not.toContain('Victim Secret')
    expect(JSON.stringify(json)).not.toContain('proj-foreign')
  })
})
