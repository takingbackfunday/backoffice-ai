import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  transactionUpdateMany: vi.fn(),
  splitUpdateMany: vi.fn(),
  suggestionDeleteMany: vi.fn(),
  ruleDeleteMany: vi.fn(),
  categoryDeleteMany: vi.fn(),
  groupDeleteMany: vi.fn(),
  prefFindUnique: vi.fn(),
  prefUpdate: vi.fn(),
  seed: vi.fn(),
}))

vi.mock('@clerk/nextjs/server', () => ({ auth: mocks.auth }))
vi.mock('@/lib/prisma', () => ({
  prisma: {
    transaction: { updateMany: mocks.transactionUpdateMany },
    transactionSplit: { updateMany: mocks.splitUpdateMany },
    ruleSuggestion: { deleteMany: mocks.suggestionDeleteMany },
    categorizationRule: { deleteMany: mocks.ruleDeleteMany },
    category: { deleteMany: mocks.categoryDeleteMany },
    categoryGroup: { deleteMany: mocks.groupDeleteMany },
    userPreference: { findUnique: mocks.prefFindUnique, update: mocks.prefUpdate },
  },
}))
vi.mock('@/lib/seed-categories', () => ({ seedDefaultCategories: mocks.seed }))
vi.mock('@/lib/log', () => ({ logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() } }))

import { POST } from './route'

beforeEach(() => {
  vi.clearAllMocks()
  mocks.auth.mockResolvedValue({ userId: 'u1', sessionClaims: { metadata: { role: 'owner' } } })
  for (const fn of [
    mocks.transactionUpdateMany, mocks.splitUpdateMany, mocks.suggestionDeleteMany,
    mocks.ruleDeleteMany, mocks.categoryDeleteMany, mocks.groupDeleteMany,
  ]) fn.mockResolvedValue({ count: 0 })
  mocks.prefFindUnique.mockResolvedValue({ businessType: 'property', data: { businessType: 'both', displayName: 'X' } })
  mocks.seed.mockResolvedValue(undefined)
})

describe('POST /api/setup/reset-categories keeps the typed choice (T30)', () => {
  it('resets categories for the stored type without clearing or modifying the businessType', async () => {
    const res = await POST()
    expect(res.status).toBe(200)
    expect(mocks.prefUpdate).not.toHaveBeenCalled()
    expect(mocks.seed).toHaveBeenCalledWith('u1', expect.anything(), 'property')
    expect((await res.json()).data).toEqual({ reset: true, businessType: 'property' })
  })

  it('does not seed and keeps null when the owner is unresolved', async () => {
    mocks.prefFindUnique.mockResolvedValue({ businessType: null, data: { businessType: 'both' } })
    const res = await POST()
    expect(res.status).toBe(200)
    expect(mocks.prefUpdate).not.toHaveBeenCalled()
    expect(mocks.seed).not.toHaveBeenCalled()
    expect((await res.json()).data).toEqual({ reset: true, businessType: null })
  })
})
