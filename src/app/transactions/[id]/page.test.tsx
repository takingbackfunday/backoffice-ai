import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, expect, it, vi } from 'vitest'
import TransactionDetailPage from './page'

const mocks = vi.hoisted(() => ({ auth: vi.fn(), find: vi.fn() }))
vi.mock('@clerk/nextjs/server', () => ({ auth: mocks.auth }))
vi.mock('@/lib/prisma', () => ({ prisma: { transaction: { findFirst: mocks.find } } }))
vi.mock('next/navigation', () => ({
  notFound: () => { throw new Error('Missing') },
  redirect: () => { throw new Error('Sign in') },
}))
vi.mock('@/components/layout/page-shell', () => ({ PageShell: ({ children }: { children: React.ReactNode }) => children }))

const read = (searchParams: { billId?: string | string[]; workOrderId?: string } = {}) =>
  TransactionDetailPage({ params: Promise.resolve({ id: 'entry' }), searchParams: Promise.resolve(searchParams) })

beforeEach(() => {
  vi.clearAllMocks()
  mocks.auth.mockResolvedValue({ userId: 'owner', sessionClaims: { metadata: { role: 'owner' } } })
  mocks.find.mockResolvedValue({
    date: new Date('2026-12-01'), amount: -45, description: 'Plumber',
    account: { name: 'Checking', currency: 'GBP' }, payee: { userId: 'other', name: 'Foreign Payee' },
    bill: { id: 'bill', userId: 'owner', issueDate: new Date('2026-11-30'), billNumber: 'B123', amount: 45,
      workOrder: { id: 'order', userId: 'owner', title: 'Fix pipe' } },
  })
})

it('opens only the requested linked records and never substitutes another bill or work order', async () => {
  const plain = renderToStaticMarkup(await read())
  expect(mocks.find).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'entry', account: { userId: 'owner' } } }))
  expect(plain).not.toMatch(/Foreign Payee|B123|Fix pipe/)
  const linked = renderToStaticMarkup(await read({ billId: 'bill', workOrderId: 'order' }))
  expect(linked).toContain('B123')
  expect(linked).toContain('Fix pipe')
  await expect(read({ billId: 'old-bill' })).rejects.toThrow('Missing')
  await expect(read({ billId: 'bill', workOrderId: 'old-order' })).rejects.toThrow('Missing')
  mocks.find.mockResolvedValueOnce({ bill: { id: 'bill', userId: 'other' } })
  await expect(read({ billId: 'bill' })).rejects.toThrow('Missing')
})

it('rejects tenant sessions and ambiguous links before a transaction lookup', async () => {
  mocks.auth.mockResolvedValueOnce({ userId: 'tenant', sessionClaims: { metadata: { role: 'tenant' } } })
  await expect(read()).rejects.toThrow('Missing')
  await expect(read({ workOrderId: 'order' })).rejects.toThrow('Missing')
  await expect(read({ billId: ['bill', 'other'] })).rejects.toThrow('Missing')
  expect(mocks.find).not.toHaveBeenCalled()
})
