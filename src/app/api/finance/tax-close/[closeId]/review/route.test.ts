import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GET, PUT } from './route'
import { TaxCloseServiceError } from '@/lib/tax-close/service'

const mocks = vi.hoisted(() => ({
  auth: vi.fn(), getReviewProgress: vi.fn(), saveReviewProgress: vi.fn(),
  loadLiveReview: vi.fn(), assertStageHasNoLiveBlockers: vi.fn(),
}))
vi.mock('@clerk/nextjs/server', () => ({ auth: mocks.auth }))
vi.mock('@/lib/prisma', () => ({ prisma: {} }))
vi.mock('@/lib/tax-close/review-progress-data', () => ({
  getReviewProgress: mocks.getReviewProgress, saveReviewProgress: mocks.saveReviewProgress,
}))
vi.mock('@/lib/tax-close/review-live-data', () => ({
  loadLiveReview: mocks.loadLiveReview, assertStageHasNoLiveBlockers: mocks.assertStageHasNoLiveBlockers,
}))

const origin = 'https://backoffice.example'
const emptyState = { items: [], completedStages: [] as string[] }

function send(body: unknown) {
  return PUT(new Request(`${origin}/api/finance/tax-close/close-1/review`, {
    method: 'PUT', headers: { origin, cookie: '__session=present', 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }), { params: Promise.resolve({ closeId: 'close-1' }) })
}

function read() {
  return GET(new Request(`${origin}/api/finance/tax-close/close-1/review`, {
    headers: { cookie: '__session=present' },
  }), { params: Promise.resolve({ closeId: 'close-1' }) })
}

describe('review progress route', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubEnv('NEXT_PUBLIC_APP_URL', origin)
    mocks.auth.mockResolvedValue({ userId: 'owner', sessionId: 'session' })
    mocks.loadLiveReview.mockResolvedValue({ stages: [], totalPending: 0, readyForHandoff: true })
  })
  afterEach(() => vi.unstubAllEnvs())

  it('returns saved progress together with the live per-stage blockers', async () => {
    mocks.getReviewProgress.mockResolvedValue({ revision: 1, state: emptyState })
    mocks.loadLiveReview.mockResolvedValue({
      stages: [{ stage: 'scope', pending: 1, blockers: ['Missing owner'], evidence: [] }],
      totalPending: 1, readyForHandoff: false,
    })
    const res = await read()
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({
      data: { revision: 1, state: emptyState, live: { totalPending: 1, stages: [{ stage: 'scope', pending: 1 }] } },
    })
  })

  it('gates a newly-reviewed stage on the live books before saving', async () => {
    mocks.getReviewProgress.mockResolvedValue({ revision: 1, state: emptyState })
    mocks.saveReviewProgress.mockResolvedValue({ revision: 2, state: { items: [], completedStages: ['scope'] } })
    const res = await send({ revision: 1, state: { items: [], completedStages: ['scope'] } })
    expect(res.status).toBe(200)
    expect(mocks.loadLiveReview).toHaveBeenCalledWith('owner', 'close-1')
    expect(mocks.assertStageHasNoLiveBlockers).toHaveBeenCalledWith(expect.anything(), 'scope')
    expect(mocks.saveReviewProgress).toHaveBeenCalledWith('owner', 'close-1', {
      revision: 1, state: { items: [], completedStages: ['scope'] },
    })
  })

  it('does not re-gate a stage that was already reviewed', async () => {
    mocks.getReviewProgress.mockResolvedValue({ revision: 2, state: { items: [], completedStages: ['scope'] } })
    mocks.saveReviewProgress.mockResolvedValue({ revision: 3, state: emptyState })
    const res = await send({ revision: 2, state: emptyState })
    expect(res.status).toBe(200)
    expect(mocks.loadLiveReview).not.toHaveBeenCalled()
    expect(mocks.assertStageHasNoLiveBlockers).not.toHaveBeenCalled()
  })

  it('returns a 409 tagged live_blockers and writes nothing when a live blocker stands', async () => {
    mocks.getReviewProgress.mockResolvedValue({ revision: 1, state: emptyState })
    mocks.loadLiveReview.mockResolvedValue({
      stages: [{ stage: 'scope', pending: 1, blockers: ['Missing owner'], evidence: [] }],
      totalPending: 1, readyForHandoff: false,
    })
    mocks.assertStageHasNoLiveBlockers.mockImplementation(() => {
      throw new TaxCloseServiceError('Stage has 1 live blocker(s); resolve them before marking it reviewed. Missing owner', 409, 'live_blockers')
    })
    const res = await send({ revision: 1, state: { items: [], completedStages: ['scope'] } })
    expect(res.status).toBe(409)
    expect(await res.json()).toMatchObject({
      data: null, error: expect.stringContaining('live blocker'), meta: { code: 'live_blockers' },
    })
    expect(mocks.saveReviewProgress).not.toHaveBeenCalled()
  })
})
