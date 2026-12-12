import { describe, expect, it, vi } from 'vitest'
import {
  deletePolicy, getPolicy, loadProrationTargets, previewProration, savePolicy,
} from './proration-service'
import { buildScheduleE } from './schedule-e'

function fakeDb(overrides: {
  workspaces?: unknown[]
  policy?: unknown
} = {}) {
  const state = {
    close: { id: 'close-1', taxYear: 2025 },
    policy: overrides.policy ?? null,
    create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({
      id: 'policy-1', revision: 1, updatedAt: new Date('2026-01-01T00:00:00Z'), ...data,
    })),
    update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({
      id: 'policy-1', taxCloseId: 'close-1', userId: 'owner', revision: 2,
      updatedAt: new Date('2026-01-02T00:00:00Z'), ...data,
    })),
    delete: vi.fn(async () => ({})),
  }
  const db = {
    taxClose: { findFirst: vi.fn(async () => state.close) },
    workspace: {
      findMany: vi.fn(async () => overrides.workspaces ?? [
        { id: 'prop-a', type: 'PROPERTY', accountingRole: 'STANDARD',
          propertyProfile: { propertyType: 'RESIDENTIAL', squareFootage: 500, purchaseDate: new Date('2020-01-01T00:00:00Z'), units: [{ squareFootage: 500 }] } },
        { id: 'prop-b', type: 'PROPERTY', accountingRole: 'STANDARD',
          propertyProfile: { propertyType: 'MULTI_FAMILY', squareFootage: null, purchaseDate: null, units: [{ squareFootage: 300 }, { squareFootage: 300 }] } },
      ]),
    },
    overheadProrationPolicy: {
      findUnique: vi.fn(async () => state.policy),
      create: state.create,
      update: state.update,
      delete: state.delete,
    },
  }
  return { db: db as never, state }
}

const input = { method: 'EQUAL' as const, targetWorkspaceIds: ['prop-a', 'prop-b'], timeWeighted: false }

describe('loadProrationTargets', () => {
  it('resolves unit counts, square footage fallbacks and purchase dates', async () => {
    const { db } = fakeDb()
    const targets = await loadProrationTargets(db, 'owner', ['prop-a', 'prop-b'])
    expect(targets).toMatchObject([
      { workspaceId: 'prop-a', unitCount: 1, squareFootage: 500, purchaseDate: '2020-01-01' },
      { workspaceId: 'prop-b', unitCount: 2, squareFootage: 600, purchaseDate: null },
    ])
  })

  it('fails closed on foreign targets and rejects non-standard properties', async () => {
    const { db } = fakeDb({ workspaces: [
      { id: 'other', type: 'OTHER', accountingRole: 'PERSONAL', propertyProfile: null },
    ] })
    await expect(loadProrationTargets(db, 'owner', ['other'])).rejects.toMatchObject({ status: 400 })
    await expect(loadProrationTargets(db, 'owner', ['missing'])).rejects.toMatchObject({ status: 404 })
    await expect(loadProrationTargets(db, 'owner', [])).rejects.toMatchObject({ status: 400 })
  })
})

describe('policy CRUD', () => {
  it('creates at revision 1, then bumps revision and honours expectedRevision CAS', async () => {
    const { db, state } = fakeDb()
    const created = await savePolicy('owner', 'close-1', input, 'owner', db)
    expect(created.revision).toBe(1)
    expect(state.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ taxCloseId: 'close-1', method: 'EQUAL', updatedByUserId: 'owner' }),
    }))

    state.policy = { id: 'policy-1', userId: 'owner', taxCloseId: 'close-1', revision: 1 }
    await expect(savePolicy('owner', 'close-1', { ...input, expectedRevision: 9 }, 'owner', db))
      .rejects.toMatchObject({ status: 409 })
    const updated = await savePolicy('owner', 'close-1', { ...input, expectedRevision: 1 }, 'owner', db)
    expect(updated.revision).toBe(2)
  })

  it('rejects CUSTOM_WEIGHTS without a complete weight map', async () => {
    const { db } = fakeDb()
    await expect(savePolicy('owner', 'close-1', {
      method: 'CUSTOM_WEIGHTS', targetWorkspaceIds: ['prop-a', 'prop-b'], customWeights: { 'prop-a': 1 },
    }, 'owner', db)).rejects.toMatchObject({ status: 400 })
  })

  it('reads and deletes only the owner’s policy', async () => {
    const { db, state } = fakeDb({ policy: {
      id: 'policy-1', userId: 'owner', taxCloseId: 'close-1', revision: 3, method: 'EQUAL',
      targetWorkspaceIds: ['prop-a'], customWeights: null, timeWeighted: true, includeLand: false,
      updatedByUserId: 'owner', updatedAt: new Date('2026-01-01T00:00:00Z'),
    } })
    expect(await getPolicy('owner', 'close-1', db)).toMatchObject({ revision: 3, updatedAt: '2026-01-01T00:00:00.000Z' })
    expect(await deletePolicy('owner', 'close-1', db)).toBe(true)
    expect(state.delete).toHaveBeenCalledWith({ where: { id: 'policy-1' } })
  })
})

describe('previewProration', () => {
  it('simulates an ad-hoc policy against the report pool without writing', async () => {
    const { db, state } = fakeDb()
    const scheduleE = buildScheduleE({
      workspaceRole: id => id === 'overhead' ? 'SHARED_OVERHEAD' : 'STANDARD',
      cashLines: [
        { workspaceId: 'prop-a', treatment: 'rent_income', amountCents: 60_000 },
        { workspaceId: 'prop-b', treatment: 'rent_income', amountCents: 20_000 },
        { workspaceId: 'overhead', treatment: 'expense', amountCents: -8_000, groupName: 'Repairs' },
      ],
    })
    const loadReport = vi.fn(async () => ({ scheduleE })) as never
    const { result, error } = await previewProration('owner', 'close-1', {
      method: 'GROSS_RENT_SHARE', targetWorkspaceIds: ['prop-a', 'prop-b'], timeWeighted: false,
    }, { db, loadReport })
    expect(error).toBeNull()
    expect(result?.allocations.map(allocation => allocation.amountCents)).toEqual([6_000, 2_000])
    expect(state.create).not.toHaveBeenCalled()
    expect(state.update).not.toHaveBeenCalled()
  })

  it('returns a null preview when no policy exists and no override is given', async () => {
    const { db } = fakeDb()
    const loadReport = vi.fn(async () => ({ scheduleE: buildScheduleE({ workspaceRole: () => 'STANDARD', cashLines: [] }) })) as never
    expect(await previewProration('owner', 'close-1', undefined, { db, loadReport }))
      .toEqual({ policy: null, result: null, error: null })
  })
})
