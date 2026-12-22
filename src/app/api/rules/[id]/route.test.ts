import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  findFirst: vi.fn(),
  update: vi.fn(),
  updateMany: vi.fn(),
  deleteOne: vi.fn(),
  deleteMany: vi.fn(),
  projectFindFirst: vi.fn(),
  resolveRulePayee: vi.fn(),
  conflictsForSavedRule: vi.fn(),
}))

vi.mock('@clerk/nextjs/server', () => ({ auth: mocks.auth }))
vi.mock('@/lib/prisma', () => ({
  prisma: {
    categorizationRule: {
      findFirst: mocks.findFirst,
      update: mocks.update,
      updateMany: mocks.updateMany,
      delete: mocks.deleteOne,
      deleteMany: mocks.deleteMany,
    },
    project: { findFirst: mocks.projectFindFirst },
  },
}))
vi.mock('@/lib/rules/rule-write', () => ({
  resolveRulePayee: mocks.resolveRulePayee,
  conflictsForSavedRule: mocks.conflictsForSavedRule,
}))
vi.mock('@/lib/business-type', () => ({
  assignmentSelect: {},
  assertAssignmentAllowed: () => {},
  getUserBusinessType: async () => 'freelance',
  BusinessTypeError: class BusinessTypeError extends Error {},
}))

import { PATCH, DELETE } from './route'

const T1 = '2026-12-18T10:00:00.000Z'
const T2 = '2026-12-18T11:00:00.000Z'

type StoredRule = ReturnType<typeof freshRule>
let stored: StoredRule | null

function freshRule() {
  return {
    id: 'rule-1',
    userId: 'owner-1',
    name: 'ACME → Software',
    priority: 50,
    conditions: { all: [{ field: 'description', operator: 'contains', value: 'ACME' }] },
    categoryName: 'Software',
    categoryId: 'cat-1',
    payeeId: null,
    projectId: null as string | null,
    setNotes: null,
    addTags: [] as string[],
    isActive: true,
    createdAt: new Date(T1),
    updatedAt: new Date(T1),
    project: null,
    categoryRef: { id: 'cat-1', name: 'Software', group: { id: 'g1', name: 'Expenses' } },
    payee: null,
  }
}

const patch = (body: unknown) => PATCH(new Request('http://localhost/api/rules/rule-1', {
  method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
}), { params: Promise.resolve({ id: 'rule-1' }) })

const del = (query = '') => DELETE(new Request(`http://localhost/api/rules/rule-1${query}`, {
  method: 'DELETE',
}), { params: Promise.resolve({ id: 'rule-1' }) })

beforeEach(() => {
  vi.resetAllMocks()
  stored = freshRule()
  mocks.auth.mockResolvedValue({ userId: 'owner-1' })
  mocks.findFirst.mockImplementation(async () => stored)
  mocks.update.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => {
    const project = data.projectId === null
      ? null
      : data.projectId ? { id: data.projectId as string, name: 'Acme', userId: 'owner-1' } : stored!.project
    stored = { ...stored!, ...data, project, updatedAt: new Date(T2) } as unknown as StoredRule
    return stored
  })
  mocks.updateMany.mockImplementation(async ({ where, data }: { where: { updatedAt: Date }; data: Record<string, unknown> }) => {
    if (!stored || where.updatedAt.getTime() !== stored.updatedAt.getTime()) return { count: 0 }
    const project = data.projectId === null
      ? null
      : data.projectId ? { id: data.projectId as string, name: 'Acme', userId: 'owner-1' } : stored.project
    stored = { ...stored, ...data, project, updatedAt: new Date(T2) } as unknown as StoredRule
    return { count: 1 }
  })
  mocks.deleteOne.mockImplementation(async () => { stored = null; return freshRule() })
  mocks.deleteMany.mockImplementation(async ({ where }: { where: { updatedAt: Date } }) => {
    if (!stored || where.updatedAt.getTime() !== stored.updatedAt.getTime()) return { count: 0 }
    stored = null
    return { count: 1 }
  })
  mocks.resolveRulePayee.mockResolvedValue({ payeeId: null })
  mocks.conflictsForSavedRule.mockResolvedValue([])
})

describe('PATCH /api/rules/[id] updatedAt CAS', () => {
  it('keeps the unconditional update for callers that send no revision', async () => {
    const res = await patch({ isActive: false })
    expect(res.status).toBe(200)
    expect(mocks.update).toHaveBeenCalledTimes(1)
    expect(mocks.updateMany).not.toHaveBeenCalled()
    const json = await res.json()
    expect(json.data.isActive).toBe(false)
    expect(json.data.updatedAt).toBe(T2)
  })

  it('applies the update through an updatedAt compare-and-swap when the revision matches', async () => {
    const res = await patch({ isActive: false, expectedUpdatedAt: T1 })
    expect(res.status).toBe(200)
    expect(mocks.update).not.toHaveBeenCalled()
    expect(mocks.updateMany).toHaveBeenCalledTimes(1)
    const call = mocks.updateMany.mock.calls[0][0]
    expect(call.where).toEqual({ id: 'rule-1', userId: 'owner-1', updatedAt: new Date(T1) })
    expect(call.data).toEqual({ isActive: false })
    const json = await res.json()
    expect(json.data.isActive).toBe(false)
    expect(json.data.updatedAt).toBe(T2)
  })

  it('rejects a stale revision with 409 STALE_RULE and writes nothing', async () => {
    const res = await patch({ isActive: false, expectedUpdatedAt: T2 })
    expect(res.status).toBe(409)
    expect(mocks.update).not.toHaveBeenCalled()
    expect(mocks.updateMany).not.toHaveBeenCalled()
    expect(stored!.isActive).toBe(true)
    const json = await res.json()
    expect(json.error).toMatch(/changed elsewhere/)
    expect(json.meta).toEqual({ code: 'STALE_RULE', currentUpdatedAt: T1 })
    expect(json.data.id).toBe('rule-1')
    expect(json.data.updatedAt).toBe(T1)
  })

  it('returns 409 when a concurrent edit lands between the check and the CAS write', async () => {
    mocks.updateMany.mockImplementationOnce(async () => {
      stored = { ...stored!, isActive: false, updatedAt: new Date(T2) } as StoredRule
      return { count: 0 }
    })
    const res = await patch({ name: 'Renamed locally', expectedUpdatedAt: T1 })
    expect(res.status).toBe(409)
    const json = await res.json()
    expect(json.meta.code).toBe('STALE_RULE')
    expect(json.meta.currentUpdatedAt).toBe(T2)
    // The concurrent edit survives; the stale rename was never applied.
    expect(stored!.name).toBe('ACME → Software')
    expect(stored!.isActive).toBe(false)
  })

  it('rejects an unparseable revision before writing', async () => {
    const res = await patch({ isActive: false, expectedUpdatedAt: 'not-a-date' })
    expect(res.status).toBe(400)
    expect(mocks.update).not.toHaveBeenCalled()
    expect(mocks.updateMany).not.toHaveBeenCalled()
    expect(stored!.isActive).toBe(true)
  })

  it('does not leak the expectedUpdatedAt field into the stored rule', async () => {
    await patch({ isActive: false, expectedUpdatedAt: T1 })
    expect(stored).not.toHaveProperty('expectedUpdatedAt')
  })
})

describe('PATCH /api/rules/[id] project assignment aliases', () => {
  beforeEach(() => {
    mocks.projectFindFirst.mockImplementation(async ({ where }: { where: { id: string; userId: string } }) =>
      where.userId === 'owner-1' && where.id === 'proj-1' ? { id: 'proj-1', name: 'Acme' } : null)
  })

  it('accepts the canonical projectId and emits dual project/workspace output', async () => {
    const res = await patch({ projectId: 'proj-1' })
    expect(res.status).toBe(200)
    expect(stored!.projectId).toBe('proj-1')
    const json = await res.json()
    expect(json.data.projectId).toBe('proj-1')
    expect(json.data.workspaceId).toBe('proj-1')
    expect(json.data.project).toEqual({ id: 'proj-1', name: 'Acme' })
    expect(json.data.workspace).toEqual({ id: 'proj-1', name: 'Acme' })
    expect(json.data.project).not.toHaveProperty('userId')
  })

  it('masks a foreign assignment on pause without rewriting it', async () => {
    stored = {
      ...stored!,
      projectId: 'proj-foreign',
      project: { id: 'proj-foreign', name: 'Victim Secret', userId: 'other-owner' },
    } as unknown as StoredRule
    const res = await patch({ isActive: false })
    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.data.isActive).toBe(false)
    expect(json.data.projectId).toBeNull()
    expect(json.data.project).toBeNull()
    expect(JSON.stringify(json)).not.toContain('Victim Secret')
    expect(JSON.stringify(json)).not.toContain('proj-foreign')
    expect(stored!.projectId).toBe('proj-foreign')
  })

  it('masks a foreign assignment in the 409 stale payload', async () => {
    stored = {
      ...stored!,
      projectId: 'proj-foreign',
      project: { id: 'proj-foreign', name: 'Victim Secret', userId: 'other-owner' },
    } as unknown as StoredRule
    const res = await patch({ isActive: false, expectedUpdatedAt: T2 })
    expect(res.status).toBe(409)
    expect(mocks.update).not.toHaveBeenCalled()
    const json = await res.json()
    expect(json.data.projectId).toBeNull()
    expect(json.data.project).toBeNull()
    expect(JSON.stringify(json)).not.toContain('Victim Secret')
    expect(JSON.stringify(json)).not.toContain('proj-foreign')
  })

  it('still accepts the legacy workspaceId alias for older clients', async () => {
    const res = await patch({ workspaceId: 'proj-1' })
    expect(res.status).toBe(200)
    expect(stored!.projectId).toBe('proj-1')
    const json = await res.json()
    expect(json.data).toMatchObject({ projectId: 'proj-1', workspaceId: 'proj-1' })
  })

  it('accepts both spellings when they agree', async () => {
    const res = await patch({ projectId: 'proj-1', workspaceId: 'proj-1' })
    expect(res.status).toBe(200)
    expect(stored!.projectId).toBe('proj-1')
  })

  it('rejects conflicting projectId/workspaceId values without writing', async () => {
    const res = await patch({ projectId: 'proj-1', workspaceId: 'proj-other' })
    expect(res.status).toBe(400)
    const json = await res.json()
    expect(json.error).toMatch(/conflict/i)
    expect(mocks.update).not.toHaveBeenCalled()
    expect(mocks.updateMany).not.toHaveBeenCalled()
    expect(stored!.projectId).toBeNull()
  })

  it('clears the assignment on explicit null projectId', async () => {
    stored = { ...stored!, projectId: 'proj-1' } as StoredRule
    const res = await patch({ projectId: null })
    expect(res.status).toBe(200)
    expect(stored!.projectId).toBeNull()
    const json = await res.json()
    expect(json.data).toMatchObject({ projectId: null, workspaceId: null })
  })

  it('rejects a project the caller does not own (Phase 3.1 ownership check, canonical field)', async () => {
    const res = await patch({ projectId: 'proj-unowned' })
    expect(res.status).toBe(400)
    const json = await res.json()
    expect(json.error).toMatch(/not found|does not belong/i)
    expect(mocks.update).not.toHaveBeenCalled()
    expect(mocks.projectFindFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: 'proj-unowned', userId: 'owner-1' }),
    }))
  })

  it('emits dual project/workspace keys on the 409 stale-rule payload', async () => {
    const res = await patch({ isActive: false, expectedUpdatedAt: T2 })
    expect(res.status).toBe(409)
    const json = await res.json()
    expect(json.data).toMatchObject({ projectId: null, workspaceId: null, project: null, workspace: null })
  })
})

describe('DELETE /api/rules/[id] updatedAt CAS', () => {
  it('keeps the unconditional delete for callers that send no revision', async () => {
    const res = await del()
    expect(res.status).toBe(200)
    expect(mocks.deleteOne).toHaveBeenCalledTimes(1)
    expect(mocks.deleteMany).not.toHaveBeenCalled()
    expect(stored).toBeNull()
  })

  it('deletes through an updatedAt compare-and-swap when the revision matches', async () => {
    const res = await del(`?expectedUpdatedAt=${encodeURIComponent(T1)}`)
    expect(res.status).toBe(200)
    expect(mocks.deleteOne).not.toHaveBeenCalled()
    expect(mocks.deleteMany).toHaveBeenCalledWith({
      where: { id: 'rule-1', userId: 'owner-1', updatedAt: new Date(T1) },
    })
    expect(stored).toBeNull()
  })

  it('rejects a stale revision with 409 STALE_RULE and keeps the rule', async () => {
    const res = await del(`?expectedUpdatedAt=${encodeURIComponent(T2)}`)
    expect(res.status).toBe(409)
    expect(mocks.deleteOne).not.toHaveBeenCalled()
    expect(mocks.deleteMany).not.toHaveBeenCalled()
    expect(stored).not.toBeNull()
    const json = await res.json()
    expect(json.meta).toEqual({ code: 'STALE_RULE', currentUpdatedAt: T1 })
    expect(json.data.id).toBe('rule-1')
  })

  it('rejects an unparseable revision before deleting', async () => {
    const res = await del('?expectedUpdatedAt=nope')
    expect(res.status).toBe(400)
    expect(mocks.deleteOne).not.toHaveBeenCalled()
    expect(mocks.deleteMany).not.toHaveBeenCalled()
    expect(stored).not.toBeNull()
  })
})
