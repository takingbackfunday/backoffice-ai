import { beforeEach, describe, expect, it, vi } from 'vitest'
import { getReviewProgress, saveReviewProgress, setReviewStage } from './review-progress-data'

const { findFirst, createMany, updateMany } = vi.hoisted(() => ({ findFirst: vi.fn(), createMany: vi.fn(), updateMany: vi.fn() }))
vi.mock('@/lib/prisma', () => ({ prisma: { taxClose: { findFirst }, taxCloseReviewProgress: { createMany, updateMany } } }))

const state = { items: [], completedStages: ['scope'] as ['scope'] }

describe('review progress storage', () => {
  beforeEach(() => vi.resetAllMocks())

  it('does not initialize storage on read, and rejects unowned writes', async () => {
    findFirst.mockResolvedValueOnce({ reviewProgress: null }).mockResolvedValueOnce(null)
    await expect(getReviewProgress('owner', 'close')).resolves.toEqual({ revision: 0, state: { items: [], completedStages: [] } })
    await expect(saveReviewProgress('other', 'close', { revision: 0, state })).rejects.toMatchObject({ status: 404 })
    expect(findFirst).toHaveBeenLastCalledWith(expect.objectContaining({ where: { id: 'close', userId: 'other' } }))
    expect(createMany).not.toHaveBeenCalled()
    expect(updateMany).not.toHaveBeenCalled()
  })

  it('initializes once and detects a competing first write', async () => {
    findFirst.mockResolvedValue({ reviewProgress: null })
    createMany.mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 })
    await expect(saveReviewProgress('owner', 'close', { revision: 0, state })).resolves.toEqual({ revision: 1, state })
    await expect(saveReviewProgress('owner', 'close', { revision: 0, state })).rejects.toMatchObject({ status: 409 })
    expect(createMany).toHaveBeenCalledWith({ data: [{ closeId: 'close', revision: 1, state }], skipDuplicates: true })
  })

  it('updates only the expected revision for the owner', async () => {
    findFirst.mockResolvedValue({ reviewProgress: { revision: 1, state } })
    updateMany.mockResolvedValue({ count: 0 })
    await expect(saveReviewProgress('owner', 'close', { revision: 0, state })).rejects.toMatchObject({ status: 409 })
    expect(updateMany).not.toHaveBeenCalled()
    await expect(saveReviewProgress('owner', 'close', { revision: 1, state })).rejects.toMatchObject({ status: 409 })
    expect(updateMany).toHaveBeenCalledWith({ where: { closeId: 'close', revision: 1, close: { userId: 'owner' } }, data: { revision: 2, state } })
  })
})

describe('setReviewStage', () => {
  beforeEach(() => vi.resetAllMocks())

  const row = (status: 'open' | 'later' | 'answered' | 'preparer') => ({
    id: '11111111-1111-4111-8111-111111111111', stage: 'scope', property: 'Rental', title: 'Confirm owner',
    current: '', proposed: '', note: '', status,
  })

  it('marks a stage reviewed and bumps the revision', async () => {
    findFirst.mockResolvedValue({ reviewProgress: { revision: 1, state: { items: [], completedStages: [] } } })
    updateMany.mockResolvedValue({ count: 1 })
    const saved = await setReviewStage('owner', 'close', { stage: 'scope', reviewed: true, revision: 1 })
    expect(saved).toMatchObject({ revision: 2, nextStage: 'rent' })
    expect(saved.stages.find(stage => stage.id === 'scope')).toMatchObject({ reviewed: true })
    expect(updateMany).toHaveBeenCalledWith({
      where: { closeId: 'close', revision: 1, close: { userId: 'owner' } },
      data: { revision: 2, state: { items: [], completedStages: ['scope'] } },
    })
  })

  it('reopens a reviewed stage without touching its items', async () => {
    findFirst.mockResolvedValue({ reviewProgress: { revision: 2, state: { items: [row('answered')], completedStages: ['scope'] } } })
    updateMany.mockResolvedValue({ count: 1 })
    const saved = await setReviewStage('owner', 'close', { stage: 'scope', reviewed: false, revision: 2 })
    expect(saved).toMatchObject({ revision: 3, nextStage: 'scope' })
    expect(saved.stages.find(stage => stage.id === 'scope')).toMatchObject({ reviewed: false })
  })

  it('refuses to review a stage with pending items and a stale revision', async () => {
    findFirst.mockResolvedValue({ reviewProgress: { revision: 1, state: { items: [row('open')], completedStages: [] } } })
    await expect(setReviewStage('owner', 'close', { stage: 'scope', reviewed: true, revision: 1 }))
      .rejects.toMatchObject({ status: 409 })
    await expect(setReviewStage('owner', 'close', { stage: 'rent', reviewed: true, revision: 0 }))
      .rejects.toMatchObject({ status: 409 })
    expect(updateMany).not.toHaveBeenCalled()
  })
})
