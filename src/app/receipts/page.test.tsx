import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  projectFindMany: vi.fn(),
  transactionFindFirst: vi.fn(),
  receiptFindFirst: vi.fn(),
  clientProps: [] as Array<Record<string, unknown>>,
}))

vi.mock('@clerk/nextjs/server', () => ({ auth: mocks.auth }))
vi.mock('next/navigation', () => ({ redirect: vi.fn() }))
vi.mock('@/components/layout/sidebar', () => ({ Sidebar: () => null }))
vi.mock('@/components/layout/header', () => ({ Header: () => null }))
vi.mock('@/components/receipts/email-in-panel', () => ({ EmailInPanel: () => null }))
vi.mock('@/components/receipts/receipts-page-client', () => ({
  ReceiptsPageClient: (props: Record<string, unknown>) => {
    mocks.clientProps.push(props)
    return null
  },
}))
vi.mock('@/lib/inbound-receipts/config', () => ({ inboundReceiptsEnabled: () => false }))
vi.mock('@/lib/prisma', () => ({
  prisma: {
    project: { findMany: mocks.projectFindMany },
    transaction: { findFirst: mocks.transactionFindFirst },
    receipt: { findFirst: mocks.receiptFindFirst },
  },
}))

import ReceiptsPage from './page'

type SearchParams = Parameters<typeof ReceiptsPage>[0]['searchParams']

function render(params: Record<string, string | string[] | undefined>) {
  return ReceiptsPage({ searchParams: Promise.resolve(params) as SearchParams })
    .then((node) => renderToStaticMarkup(node as React.ReactElement))
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.clientProps.length = 0
  mocks.auth.mockResolvedValue({ userId: 'u1' })
  mocks.projectFindMany.mockResolvedValue([])
  mocks.transactionFindFirst.mockResolvedValue({ id: 'tx-1' })
  mocks.receiptFindFirst.mockResolvedValue({ id: 'receipt-1', transactionId: 'tx-1' })
})

describe('ReceiptsPage exact-link SSR validation (D4)', () => {
  it('passes a validated exact pair and returnTo through to the client', async () => {
    const html = await render({
      transactionId: 'tx-1',
      receiptId: 'receipt-1',
      returnTo: '/transactions?accountId=acc-1&dateFrom=2026-12-01&dateTo=2026-12-31',
    })
    expect(html).not.toContain('role="alert"')
    expect(mocks.transactionFindFirst).toHaveBeenCalledWith({
      where: { id: 'tx-1', account: { userId: 'u1' } },
      select: { id: true },
    })
    expect(mocks.receiptFindFirst).toHaveBeenCalledWith({
      where: { id: 'receipt-1', userId: 'u1' },
      select: { id: true, transactionId: true },
    })
    expect(mocks.clientProps).toHaveLength(1)
    expect(mocks.clientProps[0]).toMatchObject({
      initialTransactionId: 'tx-1',
      initialReceiptId: 'receipt-1',
      returnTo: '/transactions?accountId=acc-1&dateFrom=2026-12-01&dateTo=2026-12-31',
    })
  })

  it('renders an alert for a foreign transactionId and never mounts the unfiltered client', async () => {
    mocks.transactionFindFirst.mockResolvedValue(null)
    const html = await render({ transactionId: 'tx-foreign' })
    expect(html).toContain('role="alert"')
    expect(html).toContain('href="/receipts"')
    expect(mocks.clientProps).toHaveLength(0)
    expect(mocks.receiptFindFirst).not.toHaveBeenCalled()
  })

  it('renders an alert for a foreign receiptId and never mounts the unfiltered client', async () => {
    mocks.receiptFindFirst.mockResolvedValue(null)
    const html = await render({ receiptId: 'receipt-foreign' })
    expect(html).toContain('role="alert"')
    expect(mocks.clientProps).toHaveLength(0)
  })

  it('renders an alert when receiptId is attached to a different transaction than transactionId', async () => {
    mocks.receiptFindFirst.mockResolvedValue({ id: 'receipt-1', transactionId: 'tx-other' })
    const html = await render({ transactionId: 'tx-1', receiptId: 'receipt-1' })
    expect(html).toContain('role="alert"')
    expect(mocks.clientProps).toHaveLength(0)
  })

  it('renders an alert for a repeated transactionId before any ownership lookup', async () => {
    const html = await render({ transactionId: ['tx-1', 'tx-2'] })
    expect(html).toContain('role="alert"')
    expect(mocks.transactionFindFirst).not.toHaveBeenCalled()
    expect(mocks.clientProps).toHaveLength(0)
  })

  it('drops an invalid returnTo but keeps the exact scope', async () => {
    const html = await render({
      transactionId: 'tx-1',
      returnTo: '/transactions?accountId=acc-1&returnTo=/review/review-1',
    })
    expect(html).not.toContain('role="alert"')
    expect(mocks.clientProps).toHaveLength(1)
    expect(mocks.clientProps[0]).toMatchObject({ initialTransactionId: 'tx-1' })
    expect(mocks.clientProps[0].returnTo).toBeUndefined()
  })

  it('mounts the unfiltered client when no exact-link params are present', async () => {
    const html = await render({})
    expect(html).not.toContain('role="alert"')
    expect(mocks.transactionFindFirst).not.toHaveBeenCalled()
    expect(mocks.receiptFindFirst).not.toHaveBeenCalled()
    expect(mocks.clientProps).toHaveLength(1)
    expect(mocks.clientProps[0].initialTransactionId).toBeUndefined()
    expect(mocks.clientProps[0].initialReceiptId).toBeUndefined()
  })
})
