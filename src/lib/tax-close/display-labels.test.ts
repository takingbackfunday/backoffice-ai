import { beforeEach, describe, expect, it, vi } from 'vitest'
import { allocationDisplayLabels } from './display-labels'

const mocks = vi.hoisted(() => ({
  account: vi.fn(), category: vi.fn(), workspace: vi.fn(), transaction: vi.fn(),
}))

vi.mock('@/lib/prisma', () => ({ prisma: {
  account: { findMany: mocks.account },
  category: { findMany: mocks.category },
  workspace: { findMany: mocks.workspace },
  transaction: { findMany: mocks.transaction },
} }))

describe('allocationDisplayLabels', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.account.mockResolvedValue([{ id: 'account-1', name: 'Business checking' }])
    mocks.category.mockResolvedValue([{ id: 'category-1', name: 'Property tax' }])
    mocks.workspace.mockResolvedValue([{ id: 'project-1', name: 'Duplex' }])
    mocks.transaction.mockResolvedValue([{ id: 'transaction-1', description: 'COUNTY TAX PAYMENT' }])
  })

  it('resolves each ID kind to its owner-facing name', async () => {
    const labels = await allocationDisplayLabels('owner-1', {
      accountIds: ['account-1'], categoryIds: ['category-1'], projectIds: ['project-1'], transactionIds: ['transaction-1'],
    })
    expect(labels.account.get('account-1')).toBe('Business checking')
    expect(labels.category.get('category-1')).toBe('Property tax')
    expect(labels.project.get('project-1')).toBe('Duplex')
    expect(labels.transaction.get('transaction-1')).toBe('COUNTY TAX PAYMENT')
  })

  it('scopes every lookup to the owner and the requested IDs', async () => {
    await allocationDisplayLabels('owner-1', { accountIds: ['account-1'], transactionIds: ['transaction-1'] })
    expect(mocks.account).toHaveBeenCalledWith({ where: { userId: 'owner-1', id: { in: ['account-1'] } }, select: { id: true, name: true } })
    expect(mocks.category).toHaveBeenCalledWith({ where: { userId: 'owner-1', id: { in: [] } }, select: { id: true, name: true } })
    expect(mocks.transaction).toHaveBeenCalledWith({ where: { id: { in: ['transaction-1'] }, account: { userId: 'owner-1' } }, select: { id: true, description: true } })
  })

  it('returns empty maps when nothing resolves', async () => {
    mocks.account.mockResolvedValue([])
    mocks.category.mockResolvedValue([])
    mocks.workspace.mockResolvedValue([])
    mocks.transaction.mockResolvedValue([])
    const labels = await allocationDisplayLabels('owner-1', {
      accountIds: ['missing'], categoryIds: ['missing'], projectIds: ['missing'], transactionIds: ['missing'],
    })
    expect(labels.account.size).toBe(0)
    expect(labels.category.size).toBe(0)
    expect(labels.project.size).toBe(0)
    expect(labels.transaction.size).toBe(0)
  })
})
