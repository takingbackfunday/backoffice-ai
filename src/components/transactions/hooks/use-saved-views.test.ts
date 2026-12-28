import { describe, expect, it, vi } from 'vitest'
import {
  applySavedViewGuarded,
  persistTransactionViews,
} from './use-saved-views'
import type { TransactionView, TransactionViewScope } from '@/lib/transactions/saved-views'

const scope: TransactionViewScope = {
  accountIds: new Set(['acc-1']),
  projectIds: new Set(['project-1']),
  categoryIds: new Set(['cat-1']),
  categoryGroupIds: new Set(['group-1']),
}

const view = (over: Partial<TransactionView>): TransactionView => ({
  id: 'view-1',
  name: 'Last month · Unassigned',
  filters: { datePreset: 'last-month', projectId: 'unassigned' },
  createdAt: '2026-12-01T10:00:00.000Z',
  ...over,
})

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

describe('applySavedViewGuarded (fail-closed)', () => {
  it('applies a view whose scope is intact', () => {
    const onApply = vi.fn()
    const result = applySavedViewGuarded(view({ filters: { accountId: 'acc-1', datePreset: 'last-month' } }), scope, onApply)
    expect(result.ok).toBe(true)
    expect(onApply).toHaveBeenCalledTimes(1)
  })

  it('never calls onApply when any referenced scope is missing', () => {
    const onApply = vi.fn()
    const result = applySavedViewGuarded(
      view({ filters: { accountId: 'acc-gone', categoryId: 'cat-1', projectId: 'project-gone' } }),
      scope,
      onApply,
    )
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.message).toContain('missing account, project')
    expect(onApply).not.toHaveBeenCalled()
  })
})

describe('persistTransactionViews', () => {
  const views = [view({})]

  it('POSTs the whole list to /api/preferences and returns the echoed list on 200', async () => {
    const fetchFn = vi.fn(async () => jsonResponse(200, { data: { transactionViews: views }, error: null }))
    const outcome = await persistTransactionViews(views, fetchFn as unknown as typeof fetch)
    expect(outcome).toEqual({ kind: 'success', views })
    const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('/api/preferences')
    expect(init.method).toBe('POST')
    expect(JSON.parse(String(init.body))).toEqual({ transactionViews: views })
  })

  it('surfaces the server error envelope and never claims success on failure', async () => {
    const fetchFn = async () => jsonResponse(400, { data: null, error: 'A saved view references a missing account.' })
    await expect(persistTransactionViews(views, fetchFn as never)).resolves.toEqual({
      kind: 'error',
      message: 'A saved view references a missing account.',
    })
  })

  it('network failure is an error, not success', async () => {
    const fetchFn = async () => { throw new TypeError('Failed to fetch') }
    const outcome = await persistTransactionViews(views, fetchFn as never)
    expect(outcome.kind).toBe('error')
  })
})
