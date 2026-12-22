import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ auth: vi.fn(), findFirst: vi.fn(), update: vi.fn(), match: vi.fn(), projectFindFirst: vi.fn(), splitCount: vi.fn(), prefFindUnique: vi.fn(), commit: vi.fn(), preview: vi.fn() }))
vi.mock('@clerk/nextjs/server', () => ({ auth: mocks.auth }))
vi.mock('@/lib/prisma', () => ({ prisma: {
  transaction: { findFirst: mocks.findFirst, update: mocks.update },
  transactionSplit: { count: mocks.splitCount },
  project: { findFirst: mocks.projectFindFirst },
  userPreference: { findUnique: mocks.prefFindUnique },
} }))
vi.mock('@/lib/invoice-matching', () => ({ matchInvoicePayments: mocks.match }))
vi.mock('@/lib/domain/assignment', () => ({ commitAssignment: mocks.commit, previewAssignment: mocks.preview }))

import { PATCH } from './route'

const originalDate = new Date('2026-10-09T00:00:00.000Z')
let storedDate: Date
const patch = (body: unknown) => PATCH(new Request('http://localhost/api/transactions/synthetic-row', {
  method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
}), { params: Promise.resolve({ id: 'synthetic-row' }) })

beforeEach(() => {
  vi.resetAllMocks()
  storedDate = originalDate
  mocks.auth.mockResolvedValue({ userId: 'synthetic-owner' })
  mocks.findFirst.mockResolvedValue({ id: 'synthetic-row', date: storedDate, projectId: null })
  mocks.projectFindFirst.mockResolvedValue({ id: 'proj-1', userId: 'synthetic-owner', isActive: true, accountingRole: 'STANDARD', type: 'CLIENT' })
  mocks.splitCount.mockResolvedValue(0)
  mocks.prefFindUnique.mockResolvedValue({ businessType: 'freelance' })
  mocks.commit.mockResolvedValue({ actionType: 'ASSIGNMENT_SET', before: { projectId: null }, after: { projectId: 'proj-1' } })
  mocks.update.mockImplementation(async ({ data }) => {
    storedDate = data.date ?? storedDate
    return { id: 'synthetic-row', date: storedDate }
  })
})

describe('PATCH transaction calendar date with mocked storage', () => {
  it.each(['2026-03-08', '2026-11-01', '2024-02-29', '2027-01-01'])('persists %s at UTC midnight without changing the day', async day => {
    const timestamp = `${day}T00:00:00.000Z`
    const response = await patch({ date: timestamp })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ data: { id: 'synthetic-row', date: timestamp }, error: null })
    expect(storedDate.toISOString()).toBe(timestamp)
    expect(mocks.findFirst).toHaveBeenCalledExactlyOnceWith({ where: { id: 'synthetic-row', account: { userId: 'synthetic-owner' } } })
    expect(mocks.update.mock.calls[0][0].data.date).toEqual(new Date(timestamp))
    expect(mocks.match).not.toHaveBeenCalled()
  })

  it.each(['not-a-date', '2026-03-08', '2026-02-30T00:00:00.000Z', '', null])('rejects an invalid date (%s) before touching storage', async date => {
    const response = await patch({ date })
    expect(response.status).toBe(400)
    expect(mocks.findFirst).not.toHaveBeenCalled()
    expect(mocks.update).not.toHaveBeenCalled()
    expect(storedDate).toEqual(originalDate)
  })

  it('does not clear the date when another field is patched', async () => {
    const response = await patch({ notes: 'Synthetic note' })
    expect(response.status).toBe(200)
    expect(mocks.update.mock.calls[0][0].data).toEqual({ notes: 'Synthetic note' })
    expect(storedDate).toEqual(originalDate)
  })

  it('rejects unauthenticated edits without looking up a transaction', async () => {
    mocks.auth.mockResolvedValue({ userId: null })
    expect((await patch({ date: '2026-03-08T00:00:00.000Z' })).status).toBe(401)
    expect(mocks.findFirst).not.toHaveBeenCalled()
    expect(mocks.update).not.toHaveBeenCalled()
  })

  it('cannot persist a date on a transaction outside the owner scope', async () => {
    mocks.findFirst.mockResolvedValue(null)
    expect((await patch({ date: '2026-03-08T00:00:00.000Z' })).status).toBe(400)
    expect(mocks.findFirst.mock.calls[0][0].where.account).toEqual({ userId: 'synthetic-owner' })
    expect(mocks.update).not.toHaveBeenCalled()
    expect(storedDate).toEqual(originalDate)
  })

  it.each([{ workspaceId: 'proj-1' }, { projectId: null }, { workspaceId: null, projectId: 'other' },
    { notes: 'Mixed', projectId: null, previewVersion: 'v', idempotencyKey: crypto.randomUUID() }])(
    'refuses a mixed or unconfirmed assignment, including legacy aliases: %j', async body => {
    expect((await patch(body)).status).toBe(400)
    expect(mocks.update).not.toHaveBeenCalled()
    expect(mocks.match).not.toHaveBeenCalled()
  })

  const confirm = (extra: Record<string, unknown>) => ({
    previewVersion: 'preview-1', idempotencyKey: crypto.randomUUID(), ...extra,
  })

  it.each([{ workspaceId: 'proj-1' }, { projectId: 'proj-1' }, { projectId: 'proj-1', workspaceId: 'proj-1' }])(
    'normalizes the assignment alias %j to canonical projectId before commit',
    async extra => {
      const response = await patch(confirm(extra))
      expect(response.status).toBe(200)
      const input = mocks.commit.mock.calls[0][3]
      expect(input).toMatchObject({ projectId: 'proj-1', previewVersion: 'preview-1' })
      expect(input).not.toHaveProperty('workspaceId')
      expect(mocks.update).not.toHaveBeenCalled()
    },
  )

  it('preserves an explicit workspaceId null as a clear', async () => {
    expect((await patch(confirm({ workspaceId: null }))).status).toBe(200)
    expect(mocks.commit.mock.calls[0][3]).toMatchObject({ projectId: null })
  })

  it('rejects conflicting assignment aliases before commit', async () => {
    const response = await patch(confirm({ projectId: 'proj-1', workspaceId: 'other' }))
    expect(response.status).toBe(400)
    expect(mocks.commit).not.toHaveBeenCalled()
    expect(mocks.update).not.toHaveBeenCalled()
  })

  it('emits dual workspace fields on an ordinary edit', async () => {
    mocks.update.mockResolvedValueOnce({
      id: 'synthetic-row', date: storedDate, projectId: 'proj-1', project: { id: 'proj-1', name: 'Client A', userId: 'synthetic-owner' },
    })
    const response = await patch({ notes: 'Synthetic note' })
    expect(response.status).toBe(200)
    await expect(response.clone().json()).resolves.toMatchObject({
      data: { projectId: 'proj-1', workspaceId: 'proj-1', workspace: { id: 'proj-1' } },
    })
  })

  it('nulls a foreign relation on an ordinary edit without disclosing it', async () => {
    mocks.update.mockResolvedValueOnce({
      id: 'synthetic-row', date: storedDate, projectId: 'proj-foreign',
      project: { id: 'proj-foreign', name: 'Victim Secret', userId: 'other-owner' },
    })
    const response = await patch({ notes: 'Synthetic note' })
    const json = await response.json()
    expect(response.status).toBe(200)
    expect(json.data).toMatchObject({ projectId: null, workspaceId: null, project: null, workspace: null })
    expect(JSON.stringify(json)).not.toContain('Victim Secret')
    expect(JSON.stringify(json)).not.toContain('proj-foreign')
  })
})
