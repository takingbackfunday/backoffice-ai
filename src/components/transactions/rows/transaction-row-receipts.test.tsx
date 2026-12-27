import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { TransactionWithRelations } from '@/types'

const nav = vi.hoisted(() => ({
  pathname: vi.fn(),
  searchParams: vi.fn(),
}))

vi.mock('next/navigation', async () => {
  const actual = await vi.importActual<typeof import('next/navigation')>('next/navigation')
  return { ...actual, usePathname: nav.pathname, useSearchParams: nav.searchParams }
})

import { TransactionRow } from './transaction-row'

const ACCOUNT_MONTH = 'accountId=acc-1&dateFrom=2026-12-01&dateTo=2026-12-31'

function fixtureRow(receipts: { id: string }[]): TransactionWithRelations {
  return {
    id: 'tx-1',
    accountId: 'acc-1',
    date: '2026-12-02T00:00:00.000Z',
    amount: '12.50',
    description: 'Coffee',
    notes: 'oat latte',
    category: null,
    categoryId: null,
    categoryRef: null,
    payeeId: null,
    payee: null,
    projectId: null,
    project: null,
    splits: [],
    receipts,
    account: { id: 'acc-1', name: 'Checking', currency: 'EUR', institution: null },
  } as unknown as TransactionWithRelations
}

function renderRow(receipts: { id: string }[]): string {
  return renderToStaticMarkup(
    <table><tbody>
      <TransactionRow
        row={fixtureRow(receipts)}
        editingRowId={null}
        editingRowInitialField={null}
        savingIds={new Set()}
        errorIds={new Set()}
        deletingIds={new Set()}
        selectedIds={new Set()}
        selectMode={false}
        makeRuleSnap={null}
        showMakeRuleEditor={false}
        lastEditedRowId={null}
        projects={[]}
        categoryGroups={[]}
        payees={[]}
        accounts={[]}
        startEdit={vi.fn()}
        exitRowEdit={vi.fn()}
        commitEdit={vi.fn()}
        setPayees={vi.fn()}
        toggleRow={vi.fn()}
        setMakeRuleSnap={vi.fn()}
        setShowMakeRuleEditor={vi.fn()}
        setLastEditedRowId={vi.fn()}
        handleApplyComplete={vi.fn()}
        payeeExitGuardRef={{ current: null }}
        dateDraftRef={{ current: null }}
      />
    </tbody></table>,
  )
}

/** The receipt link href as a URL, with static-markup `&amp;` escapes undone. */
function receiptHref(html: string): URL | null {
  const match = html.match(/href="([^"]*\/receipts\?[^"]*)"/)
  return match ? new URL(match[1].replaceAll('&amp;', '&'), 'http://localhost') : null
}

beforeEach(() => {
  vi.clearAllMocks()
  nav.pathname.mockReturnValue('/transactions')
  nav.searchParams.mockReturnValue(new URLSearchParams(`${ACCOUNT_MONTH}&returnTo=/review/review-1`))
})

describe('TransactionRow receipt navigation (D4)', () => {
  it('shows "No receipt linked" and no receipt link when the row has 0 receipts', () => {
    const html = renderRow([])
    expect(html).toContain('No receipt linked')
    expect(html).not.toContain('receipt attached')
    expect(html).not.toContain('Missing required evidence')
    expect(receiptHref(html)).toBeNull()
  })

  it('links a single receipt exactly, stripping the nested returnTo from the current URL', () => {
    const html = renderRow([{ id: 'receipt-1' }])
    expect(html).toContain('1 receipt attached')
    // A native anchor is keyboard-focusable.
    expect(html).toMatch(/<a href="\/receipts\?/)
    const href = receiptHref(html)
    expect(href?.pathname).toBe('/receipts')
    expect(href?.searchParams.get('receiptId')).toBe('receipt-1')
    expect(href?.searchParams.get('transactionId')).toBe('tx-1')
    // The page's own returnTo=/review/... is stripped before validation, so
    // the receipt link returns to the exact account+month view, not a loop.
    expect(href?.searchParams.get('returnTo')).toBe(`/transactions?${ACCOUNT_MONTH}`)
  })

  it('links multiple receipts to this transaction only, without a receiptId', () => {
    const html = renderRow([{ id: 'receipt-1' }, { id: 'receipt-2' }])
    expect(html).toContain('2 receipts attached')
    const href = receiptHref(html)
    expect(href?.searchParams.get('transactionId')).toBe('tx-1')
    expect(href?.searchParams.has('receiptId')).toBe(false)
    expect(href?.searchParams.get('returnTo')).toBe(`/transactions?${ACCOUNT_MONTH}`)
  })

  it('omits returnTo when the current URL is not an allowlisted return destination', () => {
    nav.searchParams.mockReturnValue(new URLSearchParams('bogus=1'))
    const html = renderRow([{ id: 'receipt-1' }])
    const href = receiptHref(html)
    expect(href?.searchParams.get('receiptId')).toBe('receipt-1')
    expect(href?.searchParams.get('transactionId')).toBe('tx-1')
    expect(href?.searchParams.has('returnTo')).toBe(false)
  })

  it('omits returnTo outside the transactions page instead of inventing one', () => {
    nav.pathname.mockReturnValue('/receipts')
    const html = renderRow([{ id: 'receipt-1' }, { id: 'receipt-2' }])
    expect(html).toContain('2 receipts attached')
    const href = receiptHref(html)
    expect(href?.searchParams.get('transactionId')).toBe('tx-1')
    expect(href?.searchParams.has('returnTo')).toBe(false)
  })
})
